/**
 * Thin facade over `lib-fints` for the finance module.
 *
 * Responsibilities:
 *   - load a finance_bankcontact row (with encrypted credentials) and
 *     decrypt the PIN on the way into the FinTS dialog;
 *   - expose a single `runSynchronize()` that works both ways: start a
 *     fresh sync dialog, or resume one that was suspended by a TAN
 *     challenge on the previous call;
 *   - map the boolean-flag-heavy lib-fints `ClientResponse` into our
 *     state-discriminated `DialogResult` so callers (statements
 *     endpoint, sync cron) can switch on a single field;
 *   - retry network-level failures with a small exponential backoff;
 *     PIN and dialog errors (e.g. FinTS code 9910 = wrong PIN) do NOT
 *     retry — the user has to fix credentials first.
 *
 * Statement / balance fetching and the specialised `…WithTan` paths
 * for those come in Etappe 3 — this module only handles the
 * synchronize dialog for now.
 *
 * Architecture: documentation/finance-fints-integration.md §2.
 */

import { assertOutbound } from "../lib/environment";
import { eq } from "drizzle-orm";
import {
  FinTSClient,
  FinTSConfig,
  type BankingInformation,
  type BankAnswer,
} from "lib-fints";
import { secret } from "encore.dev/config";

import db from "../db/database";
import { financeBankcontact } from "../db/schema";
import { decryptCredentials } from "./encryption";
import { parseSepaFields } from "./sepa-parser";
import type {
  DialogResult,
  FetchResult,
  FintsAccountSnapshot,
  FintsHoldingData,
  FintsTransactionData,
  SyncOptions,
} from "./types";

console.log("[boot] finance/fints-client.ts: all imports resolved");

// Product registration with ZKA (Deutsche Kreditwirtschaft) is mandatory
// per PSD2. Dev / CI defaults let tests run without registering; prod
// deployments MUST set both secrets to real ZKA-issued values.
const productId = secret("FinanceFintsProductId");
const productVersion = secret("FinanceFintsProductVersion");

const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = [2_000, 4_000];

/**
 * How the wrapper names an account towards lib-fints: always the entry
 * from `upd.bankAccounts` itself, never its bare number. Since lib-fints
 * 1.5 a number shared by several accounts (comdirect reports giro and
 * depot under one number, told apart only by subAccountId) throws
 * instead of resolving to the first match.
 */
export type FintsAccountRef = string | RawBankAccount;

/** Subset of lib-fints surface the wrapper uses — lets tests swap the constructor without module-level mocking. */
export interface FintsClientSurface {
  synchronize(): Promise<import("lib-fints").SynchronizeResponse>;
  synchronizeWithTan(
    tanReference: string,
    tan?: string,
  ): Promise<import("lib-fints").SynchronizeResponse>;
  selectTanMethod(id: number): unknown;
  config: {
    bankingInformation: BankingInformation;
    availableTanMethods: import("lib-fints").TanMethod[];
    selectedTanMethod?: import("lib-fints").TanMethod;
  };
  getAccountStatements(
    account: FintsAccountRef,
    from?: Date,
    to?: Date,
  ): Promise<import("lib-fints").StatementResponse>;
  getAccountStatementsWithTan(
    tanReference: string,
    tan?: string,
  ): Promise<import("lib-fints").StatementResponse>;
  getAccountBalance(
    account: FintsAccountRef,
  ): Promise<import("lib-fints").AccountBalanceResponse>;
  getAccountBalanceWithTan(
    tanReference: string,
    tan?: string,
  ): Promise<import("lib-fints").AccountBalanceResponse>;
  canGetCreditCardStatements(account?: FintsAccountRef): boolean;
  getCreditCardStatements(
    account: FintsAccountRef,
    from?: Date,
  ): Promise<import("lib-fints").StatementResponse & {
    balance?: { balance: number; date: Date; currency: string };
    statements?: Array<{
      transactionDate: Date;
      valueDate: Date;
      currency: string;
      amount: number;
      purpose: string;
      originalCurrency: string;
      originalAmount: number;
      exchangeRate: number;
    }>;
  }>;
  getCreditCardStatementsWithTan(
    tanReference: string,
    tan?: string,
  ): Promise<import("lib-fints").StatementResponse & {
    balance?: { balance: number; date: Date; currency: string };
    statements?: Array<{
      transactionDate: Date;
      valueDate: Date;
      currency: string;
      amount: number;
      purpose: string;
      originalCurrency: string;
      originalAmount: number;
      exchangeRate: number;
    }>;
  }>;
  /** Whether the cached BPD advertises HKWPD (Wertpapierdepot) for the given
   *  account, i.e. depots/securities accounts that lib-fints can fetch. */
  canGetPortfolio?(account?: FintsAccountRef): boolean;
  /** Fetch the portfolio statement (MT535) for a depot. Total value is
   *  exposed as `portfolioStatement.totalValue`; we treat it as the
   *  account's "balance" for sync purposes. */
  getPortfolio?(
    account: FintsAccountRef,
    currency?: string,
    priceQuality?: "1" | "2",
    maxEntries?: number,
  ): Promise<import("lib-fints").PortfolioResponse>;
  getPortfolioWithTan?(
    tanReference: string,
    tan?: string,
  ): Promise<import("lib-fints").PortfolioResponse>;
}

/** Constructor shape the wrapper needs; the default uses `lib-fints`. */
export type FintsClientFactory = (config: FinTSConfig) => FintsClientSurface;

// The one place a real FinTS client is made: off in the dev stack unless
// DEV_OUTBOUND_FINTS=on (lib/environment.ts).
const defaultFactory: FintsClientFactory = (config) => {
  assertOutbound("fints");
  return new FinTSClient(config) as unknown as FintsClientSurface;
};

interface RunOptions extends SyncOptions {
  /** Test seam: override the FinTSClient constructor. */
  clientFactory?: FintsClientFactory;
  /** Test seam: sleep function (for deterministic backoff testing). */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs a FinTS synchronize dialog for the given bankcontact.
 *
 *   Resume path : `tanReference` + `bankingInformation` (+optional
 *                 `tanAnswer`) — submit the TAN the user just typed,
 *                 continue the suspended dialog. No fresh push.
 *
 *   Warm path   : when `bankcontact.banking_information` is cached
 *                 *and* a `tan_method` is configured, build the
 *                 client via `FinTSConfig.fromBankingInformation`.
 *                 The bank recognises our `systemId` and — under
 *                 PSD2's 90-day rule for read-only ops — usually
 *                 lets us through without a TAN. Single
 *                 `synchronize()` call. If it does demand a TAN,
 *                 the decoupled-poll helper handles pushTAN; coupled
 *                 methods bubble up as `tan-required` for the UI.
 *
 *   Cold path   : no cached BI (or warm path threw) — the original
 *                 two-call dance with `forFirstTimeUse`. The first
 *                 `synchronize()` is retry-wrapped because it has no
 *                 user-visible side effects yet; the second sync +
 *                 decoupled poll runs exactly once to avoid a
 *                 duplicate push (see commit 183762e).
 *
 * After every `state="idle"` outcome we persist the live
 * `client.config.bankingInformation` back to the bankcontact row so
 * the next sync hits the warm path.
 */
/**
 * Process-level cache of live FinTSClient instances, keyed by
 * bankcontact id. Mirrors Finanzkraft's #fintsInstance singleton:
 * once the bank has accepted our SCA on a given client, we keep that
 * client around and reuse it for follow-up syncs / statement
 * fetches. The bank sees a continuing dialog (no fresh systemId, no
 * fresh authenticate) and — for read-only operations within PSD2's
 * 90-day window — lets us through without another TAN push.
 *
 * TTL bounds the leak: a long-idle entry is evicted on the next
 * lookup so we don't keep open dialogs forever and the bank can
 * garbage-collect its side too.
 *
 * Lost on container restart, which is fine — the warm path then
 * rebuilds the client from the persisted bankingInformation, also
 * usually without a TAN.
 */
interface CachedClientEntry {
  client: FintsClientSurface;
  expiresAt: number;
}
const liveClientCache = new Map<number, CachedClientEntry>();
const LIVE_CLIENT_TTL_MS = 30 * 60_000; // 30 min — covers human follow-ups

/**
 * Public read-side of the in-memory client cache. Used by the
 * mid-fetch resume path in tan-sessions.complete to grab the same
 * live client that paused for the TAN — so we can continue the
 * dialog with `getAccountStatementsWithTan(ref, tan)` instead of
 * starting a fresh init dialog (which would trigger a new TAN).
 *
 * Returns null if the entry has expired or never existed; the
 * caller surfaces that as state="error" so the UI prompts the user
 * to retrigger sync.
 */
export function takeCachedClient(bankcontactId: number): FintsClientSurface | null {
  const entry = liveClientCache.get(bankcontactId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    liveClientCache.delete(bankcontactId);
    return null;
  }
  // Refresh the TTL on access — active use keeps it alive.
  entry.expiresAt = Date.now() + LIVE_CLIENT_TTL_MS;
  return entry.client;
}

function rememberClient(
  bankcontactId: number,
  client: FintsClientSurface,
): void {
  liveClientCache.set(bankcontactId, {
    client,
    expiresAt: Date.now() + LIVE_CLIENT_TTL_MS,
  });
}

/**
 * Drop a client from the in-memory cache. Used after credential
 * changes, bankcontact deletions, or any branch where the cached
 * client would no longer represent a valid bank-side session.
 */
export function evictCachedClient(bankcontactId: number): void {
  liveClientCache.delete(bankcontactId);
}

/**
 * Keep a client that just finished a successful dialog available for
 * the next sync: back into the hot cache (fresh TTL) and its
 * bankingInformation persisted so a cold process still gets the warm
 * path. Used by the mid-fetch TAN resume in tan-sessions, which
 * otherwise would let the SCA-approved session go stale and make the
 * next sync ask for a TAN again.
 */
export async function keepClientAfterDialog(
  bankcontactId: number,
  client: FintsClientSurface,
): Promise<void> {
  rememberClient(bankcontactId, client);
  const bi = client.config?.bankingInformation;
  if (bi) await persistBankingInformation(bankcontactId, bi);
}

/**
 * Test hook: clear every cached client. Tests that build a fresh
 * mock client per case need this to avoid leaks between cases.
 */
export function __resetFintsClientCacheForTests(): void {
  liveClientCache.clear();
}

export async function runSynchronize(
  bankcontactId: number,
  opts: RunOptions = {},
): Promise<DialogResult> {
  const bankcontact = await loadBankcontact(bankcontactId);
  const pin = bankcontact.credentials_encrypted
    ? decryptCredentials(bankcontact.credentials_encrypted)
    : "";

  const factory = opts.clientFactory ?? defaultFactory;
  const sleep = opts.sleep ?? defaultSleep;

  const isResume = typeof opts.tanReference === "string"
    && !!opts.bankingInformation;

  // ── Hot path: in-memory cached client ─────────────────────────────
  // Skipped for resume (the user just typed a TAN, the request has
  // an explicit bankingInformation that may differ from our cache)
  // and when a test injected its own clientFactory (those tests
  // expect their factory to actually run).
  if (!isResume && !opts.clientFactory) {
    const cached = takeCachedClient(bankcontactId);
    if (cached) {
      console.log(
        `[fints] hot-cache hit for bankcontact=${bankcontactId} — ` +
          `reusing live client, no synchronize() roundtrip`,
      );
      return {
        state: "idle",
        client: cached,
        bankingInformation: cached.config.bankingInformation as unknown as Record<string, unknown>,
      };
    }
  }

  // ── Resume path ────────────────────────────────────────────────────
  // lib-fints keeps the open dialog on the client instance
  // (`FinTSClient.currentDialog`); `synchronizeWithTan` continues *that*
  // dialog and throws "no customer dialog was started which can
  // continue" on any other instance. Rebuilding a client from the
  // persisted bankingInformation therefore cannot work — the TAN has to
  // go back to the very client that raised the challenge, which
  // liveClientCache holds for us.
  if (isResume) {
    const live = takeCachedClient(bankcontactId);
    if (!live) {
      console.warn(
        `[fints] resume sync for bankcontact=${bankcontactId} → no live ` +
          `client left (container restart or TTL expiry); the bank-side ` +
          `dialog is gone too`,
      );
      return {
        state: "error",
        errorCode: "live-client-evicted",
        errorMessage:
          "Die laufende Bank-Sitzung wurde geschlossen, bevor die TAN " +
          "ankam — bitte den Sync erneut starten.",
      };
    }
    // Deliberately not retry-wrapped: a failed continuation cannot be
    // repaired by repeating it (the dialog is either open or gone), and
    // retrying only delays the answer by the backoff budget.
    let result: DialogResult;
    try {
      const response = await live.synchronizeWithTan(
        opts.tanReference!,
        opts.tanAnswer,
      );
      result = mapResponse(response, live.config.bankingInformation);
      if (result.state === "idle") result.client = live;
    } catch (err) {
      result = {
        state: "error",
        errorCode: "resume-failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    if (result.state === "tan-required") {
      // Chained challenge — keep the client around for the next attempt.
      rememberClient(bankcontactId, live);
    }
    if (result.state === "idle" && result.client) {
      await persistBankingInformation(
        bankcontactId,
        (result.client as FintsClientSurface).config.bankingInformation,
      );
      rememberClient(bankcontactId, result.client as FintsClientSurface);
      console.log(
        `[fints] resume sync ok for bankcontact=${bankcontactId}, ` +
          `bankingInformation cached for next warm-start, ` +
          `live client cached for hot-path reuse`,
      );
    } else {
      // The TAN the user just typed did NOT finish the dialog. Log it
      // — without this the only trace of a rejected TAN is an HTTP 200
      // on completeTanSession, which looks like success in the access
      // log and leaves the "why does it ask again?" question open.
      console.warn(
        `[fints] resume sync for bankcontact=${bankcontactId} → ` +
          `state=${result.state}` +
          (result.errorCode ? ` code=${result.errorCode}` : "") +
          (result.errorMessage ? ` msg=${result.errorMessage}` : ""),
      );
    }
    return result;
  }

  // ── Warm path ──────────────────────────────────────────────────────
  // Skipped without preconditions: needs both cached BI *and* a
  // configured TAN method (the BI carries the systemId; the method id
  // tells lib-fints which TAN procedure to keep selected).
  const cachedBi = bankcontact.banking_information;
  const cachedTanMethodId = bankcontact.tan_method
    ? parseInt(bankcontact.tan_method, 10)
    : NaN;
  if (cachedBi && Number.isFinite(cachedTanMethodId)) {
    console.log(
      `[fints] warm-start sync for bankcontact=${bankcontactId} — ` +
        `reusing cached bankingInformation, single synchronize()`,
    );
    try {
      const warm = await runWarmSync(
        bankcontact,
        pin,
        cachedBi as Record<string, unknown>,
        cachedTanMethodId,
        factory,
        sleep,
      );
      if (warm.state === "idle" && warm.client) {
        await persistBankingInformation(
          bankcontactId,
          (warm.client as FintsClientSurface).config.bankingInformation,
        );
        rememberClient(bankcontactId, warm.client as FintsClientSurface);
        console.log(
          `[fints] warm sync ok for bankcontact=${bankcontactId} ` +
            `(no TAN required), bankingInformation refreshed, ` +
            `live client cached for hot-path reuse`,
        );
        return warm;
      }
      // tan-required / coupled — the UI / TAN flow takes over. The
      // client carries the open lib-fints dialog that
      // `synchronizeWithTan` must continue, so it has to stay in the
      // cache until the user submits; a rebuilt client would fail with
      // "no customer dialog was started which can continue".
      if (warm.state === "tan-required") {
        if (warm.client) {
          rememberClient(bankcontactId, warm.client as FintsClientSurface);
        }
        console.log(
          `[fints] warm sync for bankcontact=${bankcontactId} → ` +
            `tan-required (PSD2 90-day window likely expired), live ` +
            `client cached for the TAN continuation`,
        );
        return warm;
      }
      // state=error from a warm sync usually means the bank rejected
      // the cached systemId or the session is otherwise stale.
      // Fall through to the cold path below.
      console.warn(
        `[fints] warm sync for bankcontact=${bankcontactId} returned ` +
          `state=error (${warm.errorCode}); falling back to cold init`,
      );
    } catch (err) {
      console.warn(
        `[fints] warm sync for bankcontact=${bankcontactId} threw; ` +
          `falling back to cold init: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  // ── Cold path ──────────────────────────────────────────────────────
  // Splits into two phases:
  //
  //   (a) RETRY-WRAPPED  : forFirstTimeUse + BPD-only synchronize().
  //                         This part is side-effect-free from the
  //                         user's perspective (no TAN / push yet).
  //                         Transient transport errors retry freely.
  //
  //   (b) NO-RETRY       : selectTanMethod + UPD-synchronize +
  //                         decoupled poll. A retry here would build
  //                         a second FinTSConfig.forFirstTimeUse and
  //                         trigger a *second* TAN push at the bank.
  //                         Any failure past this point surfaces as
  //                         state="error" without retry.
  console.log(
    `[fints] cold-start sync for bankcontact=${bankcontactId} — ` +
      `forFirstTimeUse + two-call dance` +
      (cachedBi ? ` (cached BI was discarded after warm path failed)` : ``),
  );
  let client: FintsClientSurface;
  try {
    const firstSync = await runWithRetry(async () => {
      const config = FinTSConfig.forFirstTimeUse(
        productId(),
        productVersion(),
        bankcontact.server_url,
        bankcontact.blz,
        bankcontact.login,
        pin,
      );
      const c = factory(config);
      const bpdResponse = await c.synchronize();
      throwOnTransportFailure(bpdResponse);
      const mapped = mapResponse(bpdResponse, c.config.bankingInformation);
      mapped.client = c;
      return mapped;
    }, sleep);

    if (firstSync.state !== "idle" || !firstSync.client) {
      const { client: _c, ...rest } = firstSync;
      // Rare, but real (some banks challenge on the BPD sync already):
      // the dialog that raised the challenge lives on this client, so
      // the TAN continuation needs it back.
      if (rest.state === "tan-required" && _c) {
        rememberClient(bankcontactId, _c as FintsClientSurface);
      }
      return rest;
    }
    client = firstSync.client as FintsClientSurface;
  } catch (err) {
    return {
      state: "error",
      errorCode: "transport",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }

  // --- Phase (b): from here on, no retry, no second forFirstTimeUse ---

  if (!bankcontact.tan_method) {
    return {
      state: "error",
      errorCode: "no-tan-method",
      errorMessage:
        "No TAN method configured on bankcontact. Pick one from the " +
        "available methods returned by the bank and update the " +
        "bankcontact before retrying.",
    };
  }
  const tanMethodId = parseInt(bankcontact.tan_method, 10);
  const available = client.config.availableTanMethods ?? [];
  if (!available.some((m) => m.id === tanMethodId)) {
    const list = available.length
      ? available.map((m) => `${m.id} (${m.name})`).join(", ")
      : "none returned by bank";
    return {
      state: "error",
      errorCode: "unknown-tan-method",
      errorMessage:
        `Configured TAN method '${tanMethodId}' is not offered by the bank. ` +
        `Available: ${list}. Re-probe via the UI's "Abrufen" button and ` +
        `pick an available one.`,
    };
  }
  client.selectTanMethod(tanMethodId);

  try {
    const updResponse = await client.synchronize();
    const finalResponse = await pollDecoupledIfNeeded(
      client,
      updResponse,
      sleep,
    );
    const result = mapResponse(finalResponse, client.config.bankingInformation);
    if (result.state === "idle") {
      result.client = client;
      await persistBankingInformation(
        bankcontactId,
        client.config.bankingInformation,
      );
      rememberClient(bankcontactId, client);
      console.log(
        `[fints] cold sync ok for bankcontact=${bankcontactId}, ` +
          `bankingInformation cached for next warm-start`,
      );
    } else if (result.state === "tan-required") {
      // Same reason as the warm path: the TAN continuation only works
      // on this instance, so it must survive until the user submits.
      rememberClient(bankcontactId, client);
      console.log(
        `[fints] cold sync for bankcontact=${bankcontactId} → ` +
          `tan-required, live client cached for the TAN continuation`,
      );
    }
    return result;
  } catch (err) {
    return {
      state: "error",
      errorCode: "post-first-sync-transport",
      errorMessage:
        "FinTS dialog failed after the bank was already asked for a " +
        "TAN. Not retrying to avoid a duplicate push. Details: " +
        (err instanceof Error ? err.message : String(err)),
    };
  }
}

/**
 * Warm-start path. One synchronize() call against a config built from
 * the cached bankingInformation. Decoupled-TAN polling kicks in if the
 * bank still wants approval; coupled TAN bubbles up to the UI.
 *
 * Throws on transport errors so the caller can fall back to cold init.
 */
async function runWarmSync(
  bankcontact: typeof financeBankcontact.$inferSelect,
  pin: string,
  cachedBi: Record<string, unknown>,
  tanMethodId: number,
  factory: FintsClientFactory,
  sleep: (ms: number) => Promise<void>,
): Promise<DialogResult> {
  const config = FinTSConfig.fromBankingInformation(
    productId(),
    productVersion(),
    cachedBi as unknown as BankingInformation,
    bankcontact.login,
    pin,
    tanMethodId,
  );
  const client = factory(config);
  const response = await client.synchronize();
  const finalResponse = await pollDecoupledIfNeeded(client, response, sleep);
  const mapped = mapResponse(finalResponse, client.config.bankingInformation);
  // Also handed back on tan-required: the caller has to keep this exact
  // instance alive, since it owns the dialog the TAN continues.
  if (mapped.state !== "error") mapped.client = client;
  return mapped;
}

/**
 * Replace the cached bankingInformation on a bankcontact. Called after
 * any successful FinTS dialog so the next sync hits the warm path.
 */
async function persistBankingInformation(
  bankcontactId: number,
  bi: BankingInformation,
): Promise<void> {
  await db
    .update(financeBankcontact)
    .set({ banking_information: bi as unknown as Record<string, unknown> })
    .where(eq(financeBankcontact.id, bankcontactId));
}

/**
 * Drop the cached bankingInformation. Called when credentials change
 * (PIN updates) since the bank may invalidate the systemId tied to
 * the old PIN, and a stale cache would just produce wrong-PIN-style
 * errors on the next warm sync.
 */
export async function clearBankingInformationCache(
  bankcontactId: number,
): Promise<void> {
  await db
    .update(financeBankcontact)
    .set({ banking_information: null })
    .where(eq(financeBankcontact.id, bankcontactId));
}

/**
 * If the current FinTS response demands a TAN *and* the selected
 * method is decoupled, waits for the user's device-side approval by
 * polling `synchronizeWithTan(ref)` (no TAN) according to the bank-
 * supplied cadence (`decoupled.waitingSeconds…`, `maxStatusRequests`).
 *
 * Returns the last SynchronizeResponse, which the caller maps via
 * mapResponse() exactly as if it had come straight from the initial
 * synchronize() — so a successful decoupled approval becomes
 * state="idle" and a timeout becomes state="tan-required" (with no
 * tanReference persisted — there is no user-typed TAN to collect).
 *
 * Coupled methods (chipTAN, SMS etc.) return `response` unchanged;
 * those still flow through the UI's TanDialog.
 */
/**
 * Generic decoupled-TAN poll loop. Used by every operation that can
 * trigger a pushTAN approval (synchronize, getAccountStatements,
 * getAccountBalance, …). The continuation `withTan(ref)` is whatever
 * the operation's `…WithTan(ref)` counterpart is, called without a
 * user-supplied code (decoupled methods derive the approval from the
 * separate device).
 *
 * Returns the final response. If the bank still wants TAN after the
 * `maxStatusRequests` budget, that's surfaced as the un-approved
 * response (callers map it to "tan-required" / soft error). Coupled
 * methods (chipTAN, SMS, …) return the initial response unchanged —
 * those still need a real TAN from the user.
 */
async function pollDecoupled<
  T extends {
    requiresTan: boolean;
    success?: boolean;
    tanReference?: string;
  },
>(
  client: FintsClientSurface,
  initial: T,
  withTan: (ref: string) => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  if (!initial.requiresTan) return initial;
  const selected = client.config.selectedTanMethod;
  if (!selected?.isDecoupled || !selected.decoupled) return initial;
  const ref = initial.tanReference;
  if (!ref) return initial;

  const d = selected.decoupled;
  await sleep((d.waitingSecondsBeforeFirstStatusRequest ?? 0) * 1000);

  let latest = await withTan(ref);
  let polls = 1;
  while (latest.requiresTan && polls < (d.maxStatusRequests ?? 1)) {
    await sleep((d.waitingSecondsBetweenStatusRequests ?? 0) * 1000);
    latest = await withTan(ref);
    polls++;
  }
  return latest;
}

/**
 * Thin wrapper used by the synchronize() paths.
 */
async function pollDecoupledIfNeeded(
  client: FintsClientSurface,
  response: import("lib-fints").SynchronizeResponse,
  sleep: (ms: number) => Promise<void>,
): Promise<import("lib-fints").SynchronizeResponse> {
  return pollDecoupled(
    client,
    response,
    (ref) => client.synchronizeWithTan(ref),
    sleep,
  );
}


// -----------------------------------------------------------------------
// Probe for available TAN methods (pre-sync UI lookup)
// -----------------------------------------------------------------------

export interface ProbeTanMethod {
  id: number;
  name: string;
  isDecoupled: boolean;
}

export interface ProbeTanMethodsResult {
  /** Matches DialogResult so callers can handle the TAN / error
   *  branches uniformly with the regular sync flow. */
  state: "ok" | "tan-required" | "error";
  methods?: ProbeTanMethod[];
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Runs *only* the first synchronize() dialog — the one that populates
 * BPD including the list of TAN methods the bank offers for this
 * user. No TAN method is selected afterwards, so the bank isn't
 * asked for UPD (account list) and the user doesn't see a TAN
 * challenge on the pre-sync pass.
 *
 * This is what powers the "TAN-Verfahren abrufen"-button in
 * BankcontactDetailView: the admin doesn't have to know the numeric
 * FinTS ID of the method upfront anymore.
 */
export async function probeTanMethods(
  bankcontactId: number,
  opts: { clientFactory?: FintsClientFactory; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ProbeTanMethodsResult> {
  const bankcontact = await loadBankcontact(bankcontactId);
  const pin = bankcontact.credentials_encrypted
    ? decryptCredentials(bankcontact.credentials_encrypted)
    : "";

  const factory = opts.clientFactory ?? defaultFactory;
  const sleep = opts.sleep ?? defaultSleep;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const config = FinTSConfig.forFirstTimeUse(
        productId(),
        productVersion(),
        bankcontact.server_url,
        bankcontact.blz,
        bankcontact.login,
        pin,
      );
      const client = factory(config);

      const response = await client.synchronize();
      throwOnTransportFailure(response);
      // If the first sync itself demands a TAN, hand that back — the
      // caller (UI) has to tell the user to remove the TAN lock on
      // their account before the probe can go through. Rare in
      // practice; most banks only challenge on the second sync.
      if (response.requiresTan) {
        return {
          state: "tan-required",
          errorCode: "tan-before-probe",
          errorMessage:
            "Bank requires a TAN before exposing the method list. " +
            "Please reach out to the bank to reset the session.",
        };
      }
      if (!response.success) {
        const first = response.bankAnswers.find((a) => a.code !== 0)
          ?? response.bankAnswers[0];
        return {
          state: "error",
          errorCode: first ? String(first.code) : "unknown",
          errorMessage: first?.text ?? "FinTS probe failed",
        };
      }
      const methods = (client.config.availableTanMethods ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        isDecoupled: m.isDecoupled,
      }));
      return { state: "ok", methods };
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) await sleep(RETRY_BACKOFF_MS[attempt]);
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  return {
    state: "error",
    errorCode: "transport",
    errorMessage: `FinTS transport error after ${MAX_RETRIES + 1} attempts: ${msg}`,
  };
}

// -----------------------------------------------------------------------
// Statements + balance fetch (after a successful init dialog)
// -----------------------------------------------------------------------

/**
 * Iterates the accounts known to the client (lib-fints populates
 * `config.bankingInformation.upd.bankAccounts` during synchronize),
 * fetches statements + balance for each, and returns them as a
 * structured snapshot ready for persistence.
 *
 * Linked-only fetch: when `opts.linkedAccountNumbers` is set, we
 * only call getAccountStatements / getAccountBalance for bank-side
 * accounts whose `accountNumber` is in that set. Unlinked accounts
 * still appear in the result (so persistFetchResult can offer them
 * up as "noch nicht zugeordnete Konten" in the UI), just without
 * statements / balance — and crucially without the per-account
 * SCA push that would otherwise hit the user's phone for accounts
 * they don't even want in fk-encore.
 *
 * Mid-flight decoupled TAN: PSD2's SCA rules let the bank demand a
 * fresh approval per "Umsatzabfrage" (statement query), independently
 * of the init-dialog TAN. When `getAccountStatements` (or
 * `getAccountBalance`) comes back with `requiresTan=true` *and* the
 * selected method is decoupled (pushTAN, BestSign, …), we poll the
 * `…WithTan(ref)` continuation until the user approves on their
 * device or the bank's `maxStatusRequests` budget is spent. For
 * coupled methods (chipTAN/SMS) we still record the soft error and
 * leave the per-account data missing — the UI doesn't yet have a
 * mid-fetch TAN dialog.
 */
export interface RunFetchOptions {
  /**
   * lib-fints accountNumbers of bank-side accounts that are linked
   * to a finance_account. Only these get the heavy statements +
   * balance calls. When omitted (e.g. legacy callers), every
   * bank-side account is fetched — original behaviour.
   */
  linkedAccountNumbers?: ReadonlySet<string>;
  /**
   * Per-account "fetch transactions starting from" date. The caller
   * (statements.fetchAndPersist) builds this from
   *   max(latest finance_transaction.booking_date for the account) - overlap
   * so re-syncs only ask the bank for new bookings (deduped via
   * finance_transaction.dedupe_hash). Accounts with no entry get a
   * configurable default — typically `new Date(now - 90 days)` to
   * cover PSD2's read-only window.
   *
   * Without these, comdirect & friends sometimes return arbitrary
   * archival data (years-old transactions instead of the latest
   * ones), because each bank picks its own "default" range when
   * none is specified.
   */
  fromByAccountNumber?: ReadonlyMap<string, Date>;
  /** Fallback `from` for accounts not in the map. */
  defaultFrom?: Date;
  sleep?: (ms: number) => Promise<void>;
}

export async function runFetchAccounts(
  client: FintsClientSurface,
  optsOrSleep:
    | RunFetchOptions
    | ((ms: number) => Promise<void>) = {},
): Promise<FetchResult> {
  // Back-compat: callers used to pass `sleep` directly as the second
  // arg. Detect a function and rewrap.
  const opts: RunFetchOptions = typeof optsOrSleep === "function"
    ? { sleep: optsOrSleep }
    : optsOrSleep;
  const sleep = opts.sleep ?? defaultSleep;

  const bi = client.config.bankingInformation;
  const accounts =
    (bi as unknown as {
      upd?: { bankAccounts?: RawBankAccount[] };
    }).upd?.bankAccounts ?? [];

  const snapshots: FintsAccountSnapshot[] = [];
  let partial = false;
  // Some banks (e.g. comdirect) report the same accountNumber twice
  // in upd.bankAccounts with different subAccountIds (giro + Visa
  // sub-account on the same number). Snapshots and persistence are
  // keyed on the number, so a second account of the *same kind* would
  // collide with the first and cost another SCA push for nothing.
  // However, a depot (SecuritiesAccount)
  // sharing a number with a giro (CheckingAccount) uses a completely
  // different FinTS segment (HKWPD vs HKKAZ), so those must not be
  // deduped. Key on accountNumber:accountType.
  console.log(
    `[fints] bank reported ${accounts.length} account(s): ` +
      accounts
        .map(
          (a) =>
            `${a.accountNumber}(type=${a.accountType ?? "?"}, ` +
            `sub=${a.subAccountId ?? "-"})`,
        )
        .join(", "),
  );
  const seenKeys = new Set<string>();
  const dedupedAccounts: RawBankAccount[] = [];
  for (const account of accounts) {
    const eKind = effectiveAccountKind(client, account);
    const key = `${account.accountNumber}:${eKind}`;
    if (seenKeys.has(key)) {
      console.log(
        `[fints] skipping duplicate bank-side account ${account.accountNumber} ` +
          `(subAccountId=${account.subAccountId ?? "<none>"}, ` +
          `effectiveKind=${eKind}) — same number+kind already queued`,
      );
      continue;
    }
    seenKeys.add(key);
    dedupedAccounts.push(account);
  }

  // A linked account the bank does not list cannot be fetched: lib-fints
  // only queries accounts of the UPD. Without this the sync reported
  // "ok" and the account silently stopped getting bookings.
  const reported = new Set(accounts.map((a) => a.accountNumber));
  const notReported = opts.linkedAccountNumbers
    ? [...opts.linkedAccountNumbers].filter((n) => !reported.has(n)).sort()
    : [];
  if (notReported.length > 0) {
    partial = true;
    console.warn(
      `[fints] ${notReported.length} linked account(s) not reported by the ` +
        `bank for this login, nothing fetched for them: ${notReported.join(", ")}`,
    );
  }
  const notReportedField = notReported.length > 0 ? { notReported } : {};

  for (let i = 0; i < dedupedAccounts.length; i++) {
    const account = dedupedAccounts[i];
    const fetch = opts.linkedAccountNumbers
      ? opts.linkedAccountNumbers.has(account.accountNumber)
      : true;
    const from = fetch
      ? opts.fromByAccountNumber?.get(account.accountNumber) ?? opts.defaultFrom
      : undefined;
    const r = await fetchOneAccount(client, account, sleep, { fetch, from });
    if (r.snapshot.errors.length > 0) {
      partial = true;
    }
    snapshots.push(r.snapshot);

    if (r.pendingTan) {
      // Coupled TAN (photoTAN/chipTAN) demanded mid-fetch. Stop the
      // loop, hand the queue + the TAN info back to the caller; the
      // resume path picks up from this account after the user submits.
      // Current account and queue are stored as bankAccountKey()s so
      // the resume resolves the same records, even where several share
      // one account number.
      const remaining = dedupedAccounts.slice(i + 1).map(bankAccountKey);
      return {
        accounts: snapshots,
        partial: true,
        bankAccountKinds: bankAccountKinds(client, accounts),
        ...notReportedField,
        pendingTan: {
          ...r.pendingTan,
          accountNumber: account.accountNumber,
          accountKey: bankAccountKey(account),
          remainingAccountNumbers: remaining,
        },
      };
    }
  }

  return {
    accounts: snapshots,
    partial,
    bankAccountKinds: bankAccountKinds(client, accounts),
    ...notReportedField,
  };
}

/**
 * Identifies one entry of `upd.bankAccounts` across a TAN pause.
 *
 * The paused account and the queue behind it are stored as strings in
 * the TAN session and looked up again on resume. Number alone is not
 * enough (comdirect reports giro and Visa under one number), and
 * number + accountType is not either: comdirect reports both as
 * "Miscellaneous", so both resolved to the first record — the resumed
 * Visa snapshot came back as the giro, and persist could no longer
 * match it to its finance_account ("noch nicht zugeordnet" right after
 * the TAN). The subAccountId is what tells them apart.
 *
 * Format "number:type:sub". Older sessions hold "number" or
 * "number:type"; findBankAccount still accepts those.
 */
export function bankAccountKey(a: {
  accountNumber: string;
  accountType?: string;
  subAccountId?: string;
}): string {
  return `${a.accountNumber}:${a.accountType ?? ""}:${a.subAccountId ?? ""}`;
}

function findBankAccount(
  all: RawBankAccount[],
  key: string,
): RawBankAccount | undefined {
  const [number, type, sub] = key.split(":");
  return all.find(
    (a) =>
      a.accountNumber === number &&
      (type === undefined || (a.accountType ?? "") === type) &&
      (sub === undefined || (a.subAccountId ?? "") === sub),
  );
}

/**
 * Every bank-side account with its effective kind, for persist's
 * fallback matching. A resume only carries part of the accounts, so
 * persist cannot see the siblings that share an account number in the
 * snapshots alone.
 */
function bankAccountKinds(
  client: FintsClientSurface,
  all: RawBankAccount[],
): Array<{ accountNumber: string; accountKind: string }> {
  return all.map((a) => ({
    accountNumber: a.accountNumber,
    accountKind: effectiveAccountKind(client, a),
  }));
}

interface RawBankAccount {
  accountNumber: string;
  /** FinTS sub-account discriminator. Number and subAccountId together
   *  identify the account; lib-fints matches on both when it is handed
   *  this record (see FintsAccountRef). */
  subAccountId?: string;
  iban?: string;
  currency?: string;
  accountType?: string;
  holder1?: string;
  product?: string;
}

interface FetchOneResult {
  snapshot: FintsAccountSnapshot;
  /**
   * Set when the per-account statements call hit a coupled-TAN
   * (photoTAN, chipTAN, …) that the decoupled-poll helper can't
   * unblock. The runFetchAccounts loop stops, the caller persists a
   * tan_session row of kind="statements", returns "tan-required" to
   * the UI, and resumes via tan-sessions.complete after the user
   * submits the TAN.
   */
  pendingTan?: {
    tanReference: string;
    tanChallenge?: string;
    tanMediaName?: string;
    tanPhotoMime?: string;
    tanPhotoBase64?: string;
  };
}

async function fetchOneAccount(
  client: FintsClientSurface,
  account: RawBankAccount,
  sleep: (ms: number) => Promise<void>,
  opts: { fetch: boolean; from?: Date } = { fetch: true },
): Promise<FetchOneResult> {
  let accountKind = effectiveAccountKind(client, account);

  const currency = account.currency ?? "EUR";
  const label = buildAccountLabel(account, accountKind);

  const snapshot: FintsAccountSnapshot = {
    accountNumber: account.accountNumber,
    iban: account.iban ?? null,
    accountKind,
    currency,
    label,
    balance: null,
    transactions: [],
    holdings: [],
    errors: [],
  };

  // Unlinked accounts: return metadata only. The persist layer will
  // route them into stats.unknown so the UI can offer link / import.
  // No statements / balance call → no per-account SCA push.
  if (!opts.fetch) {
    return { snapshot };
  }

  // Depots / securities accounts use HKWPD for portfolio data, not
  // HKKAZ / HKSAL. lib-fints' getAccountStatements rejects them with
  // "does not support account statements", so route the fetch through
  // getPortfolio instead. We persist the portfolio's totalValue as the
  // account balance — that surfaces the depot value in the overview
  // alongside Giro/Tagesgeld balances. Holdings themselves aren't
  // persisted yet (would need a new table); the per-position data
  // sits in console.log for now so it's diagnosable.
  if (accountKind === "depot") {
    return await fetchDepotPortfolio(client, account, snapshot, sleep);
  }

  // Use the dedicated credit-card FinTS transaction (DKKKU) for
  // kreditkarte accounts when the bank supports it. This returns
  // CreditCardStatement objects which carry original-currency fields
  // and are structured differently from MT940/CAMT statements.
  console.log(`[fints] account ${account.accountNumber}: type=${account.accountType}, sub=${account.subAccountId ?? "-"}, kind=${accountKind}`);
  const isCreditCard = accountKind === "kreditkarte";
  const canGetCC = isCreditCard &&
    typeof client.canGetCreditCardStatements === "function" &&
    client.canGetCreditCardStatements(account);

  const useCreditCardPath = isCreditCard && canGetCC;

  console.log(`[fints] account ${account.accountNumber}: ${isCreditCard ? "credit-card" : "bank-account"}, canGetCC=${canGetCC}`);
  console.log(`[fints] account ${account.accountNumber}: credit-card path=${useCreditCardPath}`);

  try {
    let stmtResp;
    if (useCreditCardPath) {
      console.log(
        `[fints] credit-card statements ${account.accountNumber}` +
          (opts.from ? `: from=${opts.from.toISOString().slice(0, 10)}` : ""),
      );
      stmtResp = await client.getCreditCardStatements(
        account,
        opts.from,
      );
    } else if (opts.from) {
      console.log(
        `[fints] statements ${account.accountNumber}: from=` +
          opts.from.toISOString().slice(0, 10),
      );
      stmtResp = await client.getAccountStatements(
        account,
        opts.from,
      );
    } else {
      stmtResp = await client.getAccountStatements(account);
    }
    // Bank requires SCA for the statement query? Poll the decoupled
    // continuation until the user approves on their device, then
    // continue as if the first call had succeeded.
    if (stmtResp.requiresTan) {
      console.log(
        `[fints] statements ${account.accountNumber} → tan-required, ` +
          `polling decoupled approval`,
      );
      stmtResp = await pollDecoupled(
        client,
        stmtResp,
        useCreditCardPath
          ? (ref) => client.getCreditCardStatementsWithTan(ref)
          : (ref) => client.getAccountStatementsWithTan(ref),
        sleep,
      );
    }
    if (stmtResp.requiresTan) {
      // Coupled method (photoTAN/chipTAN/SMS) or decoupled-poll
      // exhausted its budget. Hand the TAN info up — the runFetch
      // loop stops here and the caller persists a session.
      const ref = stmtResp.tanReference;
      if (!ref) {
        snapshot.errors.push("statements-tan-required-no-ref");
        return { snapshot };
      }
      console.log(
        `[fints] statements ${account.accountNumber} → coupled-TAN, ` +
          `pausing fetch loop, returning to UI`,
      );
      return {
        snapshot,
        pendingTan: {
          accountNumber: account.accountNumber,
          tanReference: ref,
          tanChallenge: stmtResp.tanChallenge,
          tanMediaName: stmtResp.tanMediaName,
          tanPhotoMime: stmtResp.tanPhoto?.mimeType,
          tanPhotoBase64: stmtResp.tanPhoto
            ? Buffer.from(stmtResp.tanPhoto.image).toString("base64")
            : undefined,
        },
      };
    } else if (stmtResp.success === false) {
      snapshot.errors.push(failureText("statements-error", stmtResp));
      return { snapshot };
    } else if (useCreditCardPath) {
      const ccStmt = stmtResp as typeof stmtResp & {
        statements?: Array<{
          transactionDate: Date; valueDate: Date; currency: string;
          amount: number; purpose: string; originalCurrency: string;
          originalAmount: number; exchangeRate: number;
        }>;
        balance?: { balance: number; date: Date; currency: string };
      };
      snapshot.transactions = mapCreditCardStatements(ccStmt.statements ?? []);
      // Credit card response also carries the current balance.
      if (ccStmt.balance) {
        snapshot.balance = {
          asOf: toIsoDate(ccStmt.balance.date),
          amount: toAmountString(ccStmt.balance.balance),
          currency: ccStmt.balance.currency || currency,
        };
      }
    } else {
      snapshot.transactions = mapStatements(stmtResp.statements ?? [], currency);
    }
  } catch (err) {
    snapshot.errors.push(
      `statements-exception:${(err as Error).message ?? String(err)}`,
    );
  }

  // Credit card path already populates balance from getCreditCardStatements.
  // Skip the separate HKSAL balance call to avoid a potential error.
  if (useCreditCardPath && snapshot.balance) {
    return { snapshot };
  }

  try {
    let balResp = await client.getAccountBalance(account);
    if (balResp.requiresTan) {
      console.log(
        `[fints] balance ${account.accountNumber} → tan-required, ` +
          `polling decoupled approval`,
      );
      balResp = await pollDecoupled(
        client,
        balResp,
        (ref) => client.getAccountBalanceWithTan(ref),
        sleep,
      );
    }
    if (balResp.requiresTan) {
      snapshot.errors.push("balance-tan-required");
    } else if (balResp.success === false) {
      snapshot.errors.push(failureText("balance-error", balResp));
    } else if (balResp.balance) {
      snapshot.balance = {
        asOf: toIsoDate(balResp.balance.date),
        amount: toAmountString(balResp.balance.balance),
        currency: balResp.balance.currency ?? currency,
      };
    }
  } catch (err) {
    snapshot.errors.push(
      `balance-exception:${(err as Error).message ?? String(err)}`,
    );
  }

  return { snapshot };
}

/**
 * Fetch the portfolio statement for a depot account via HKWPD/HIWPD.
 * Returns the snapshot pre-populated with `balance` set to the
 * portfolio's totalValue (so the depot shows up in the overview like
 * any other account). If the bank's BPD doesn't list HKWPD support,
 * we silently skip — depots that the bank doesn't expose this way
 * stay empty rather than tripping the partial flag.
 *
 * Holdings themselves aren't persisted yet; they're console.logged so
 * the per-position data is diagnosable but no schema migration is
 * required for this initial integration.
 */
async function fetchDepotPortfolio(
  client: FintsClientSurface,
  account: RawBankAccount,
  snapshot: FintsAccountSnapshot,
  sleep: (ms: number) => Promise<void>,
): Promise<FetchOneResult> {
  if (typeof client.canGetPortfolio !== "function" ||
      typeof client.getPortfolio !== "function") {
    console.log(
      `[fints] account ${account.accountNumber}: kind=depot, ` +
        `lib-fints surface lacks getPortfolio — skipping`,
    );
    return { snapshot };
  }

  return await fetchDepotPortfolioInner(client, account, snapshot, sleep);
}

async function fetchDepotPortfolioInner(
  client: FintsClientSurface,
  account: RawBankAccount,
  snapshot: FintsAccountSnapshot,
  sleep: (ms: number) => Promise<void>,
): Promise<FetchOneResult> {
  if (!client.canGetPortfolio!(account)) {
    console.log(
      `[fints] account ${account.accountNumber}: kind=depot, bank ` +
        `does not advertise HKWPD — skipping`,
    );
    return { snapshot };
  }

  console.log(`[fints] portfolio ${account.accountNumber}`);
  try {
    let resp = await client.getPortfolio(account);
    if (resp.requiresTan && client.getPortfolioWithTan) {
      console.log(
        `[fints] portfolio ${account.accountNumber} → tan-required, ` +
          `polling decoupled approval`,
      );
      resp = await pollDecoupled(
        client,
        resp,
        (ref) => client.getPortfolioWithTan!(ref),
        sleep,
      );
    }
    if (resp.requiresTan) {
      const ref = resp.tanReference;
      if (!ref) {
        snapshot.errors.push("portfolio-tan-required-no-ref");
        return { snapshot };
      }
      return {
        snapshot,
        pendingTan: {
          accountNumber: account.accountNumber,
          tanReference: ref,
          tanChallenge: resp.tanChallenge,
          tanMediaName: resp.tanMediaName,
          tanPhotoMime: resp.tanPhoto?.mimeType,
          tanPhotoBase64: resp.tanPhoto
            ? Buffer.from(resp.tanPhoto.image).toString("base64")
            : undefined,
        },
      };
    }
    if (resp.success === false) {
      snapshot.errors.push(failureText("portfolio-error", resp));
      return { snapshot };
    }

    const stmt = resp.portfolioStatement;
    if (stmt && typeof stmt.totalValue === "number") {
      snapshot.balance = {
        asOf: toIsoDate(new Date()),
        amount: toAmountString(stmt.totalValue),
        currency: stmt.currency ?? snapshot.currency,
      };
      console.log(
        `[fints] portfolio ${account.accountNumber}: ` +
          `totalValue=${stmt.totalValue} ${stmt.currency ?? snapshot.currency}, ` +
          `holdings=${stmt.holdings?.length ?? 0}`,
      );
      for (const h of stmt.holdings ?? []) {
        const holding: FintsHoldingData = {
          isin: h.isin ?? null,
          wkn: h.wkn ?? null,
          name: h.name ?? null,
          amount: h.amount != null ? String(h.amount) : null,
          price: h.price != null ? String(h.price) : null,
          value: h.value != null ? toAmountString(h.value) : null,
          currency: h.currency ?? null,
          acquisitionDate: h.acquisitionDate ? toIsoDate(h.acquisitionDate) : null,
          acquisitionPrice: h.acquisitionPrice != null ? String(h.acquisitionPrice) : null,
        };
        snapshot.holdings.push(holding);
        console.log(
          `[fints] portfolio ${account.accountNumber} holding: ` +
            `isin=${holding.isin ?? "?"} wkn=${holding.wkn ?? "?"} ` +
            `name=${(holding.name ?? "").slice(0, 40)} ` +
            `amount=${holding.amount ?? 0} value=${holding.value ?? 0} ${holding.currency ?? ""}`,
        );
      }
    } else {
      console.log(
        `[fints] portfolio ${account.accountNumber}: response had no ` +
          `parsed totalValue (rawMT535=${resp.rawMT535Data ? "yes" : "no"})`,
      );
    }
  } catch (err) {
    snapshot.errors.push(
      `portfolio-exception:${(err as Error).message ?? String(err)}`,
    );
  }
  return { snapshot };
}

/**
 * Resume a mid-fetch dialog after the user submitted a TAN. The
 * caller (tan-sessions.complete with kind="statements") has the live
 * client cached and the fetch_context that records the
 * `currentAccountNumber` we paused on plus the queue of accounts
 * waiting behind it.
 *
 * Steps:
 *   1. continue the paused statements call via
 *      getAccountStatementsWithTan(ref, tan).
 *   2. if the bank returns *another* TAN challenge (wrong TAN, or
 *      bank wants a follow-up): bubble back as { pendingTan } so the
 *      caller can refresh the session row and re-prompt.
 *   3. on success: process the statements + the per-account balance
 *      for the current account, then continue the loop with the
 *      remaining accounts via runFetchAccounts-style iteration.
 */
export async function resumeFetchAfterTan(
  client: FintsClientSurface,
  ctx: {
    tanReference: string;
    tan?: string;
    currentAccountNumber: string;
    remainingAccountNumbers: string[];
    /**
     * Same fetch plan the paused run used (see
     * statements.buildFetchPlan). Without it the queued accounts would
     * be fetched unfiltered and without a `from` date — which means an
     * SCA push for accounts the user never linked, and an
     * out-of-90-day-window query for the linked ones, i.e. a fresh TAN
     * challenge for every single account behind the one we paused on.
     */
    linkedAccountNumbers?: ReadonlySet<string>;
    fromByAccountNumber?: ReadonlyMap<string, Date>;
    defaultFrom?: Date;
  },
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<FetchResult> {
  const bi = client.config.bankingInformation as unknown as {
    upd?: { bankAccounts?: RawBankAccount[] };
  };
  const allAccounts = bi.upd?.bankAccounts ?? [];

  const kinds = bankAccountKinds(client, allAccounts);

  // Find the bank account record we paused on so the snapshot carries
  // the right metadata (label/kind/iban). `currentAccountNumber` holds
  // a bankAccountKey(); see there for why the number alone is wrong.
  const currentAccount = findBankAccount(allAccounts, ctx.currentAccountNumber);
  if (!currentAccount) {
    return {
      accounts: [],
      partial: true,
    };
  }

  const accountKind = effectiveAccountKind(client, currentAccount);
  const currency = currentAccount.currency ?? "EUR";
  const snapshot: FintsAccountSnapshot = {
    accountNumber: currentAccount.accountNumber,
    iban: currentAccount.iban ?? null,
    accountKind,
    currency,
    label: buildAccountLabel(currentAccount, accountKind),
    balance: null,
    transactions: [],
    holdings: [],
    errors: [],
  };

  const isCCResume =
    accountKind === "kreditkarte" &&
    typeof client.canGetCreditCardStatements === "function" &&
    client.canGetCreditCardStatements(currentAccount);

  let stmtResp;
  try {
    stmtResp = isCCResume
      ? await client.getCreditCardStatementsWithTan(ctx.tanReference, ctx.tan)
      : await client.getAccountStatementsWithTan(ctx.tanReference, ctx.tan);
  } catch (err) {
    snapshot.errors.push(
      `statements-exception:${(err as Error).message ?? String(err)}`,
    );
    return { accounts: [snapshot], partial: true, bankAccountKinds: kinds };
  }

  // Decoupled fall-through (e.g. user took too long but the bank now
  // accepts a polled status check).
  if (stmtResp.requiresTan) {
    stmtResp = await pollDecoupled(
      client,
      stmtResp,
      isCCResume
        ? (ref) => client.getCreditCardStatementsWithTan(ref)
        : (ref) => client.getAccountStatementsWithTan(ref),
      sleep,
    );
  }
  if (stmtResp.requiresTan) {
    // Bank still wants another TAN — could be wrong TAN or chained
    // SCA. Bubble back so the session refreshes with the new
    // challenge / photo.
    const ref = stmtResp.tanReference;
    if (!ref) {
      snapshot.errors.push("statements-tan-required-no-ref");
      return { accounts: [snapshot], partial: true, bankAccountKinds: kinds };
    }
    return {
      accounts: [snapshot],
      partial: true,
      bankAccountKinds: kinds,
      pendingTan: {
        tanReference: ref,
        tanChallenge: stmtResp.tanChallenge,
        tanMediaName: stmtResp.tanMediaName,
        tanPhotoMime: stmtResp.tanPhoto?.mimeType,
        tanPhotoBase64: stmtResp.tanPhoto
          ? Buffer.from(stmtResp.tanPhoto.image).toString("base64")
          : undefined,
        accountNumber: currentAccount.accountNumber,
        accountKey: bankAccountKey(currentAccount),
        remainingAccountNumbers: ctx.remainingAccountNumbers,
      },
    };
  }
  if (!stmtResp.success) {
    snapshot.errors.push(failureText("statements-error", stmtResp));
  } else if (isCCResume) {
    const ccStmt = stmtResp as typeof stmtResp & {
      statements?: Array<{
        transactionDate: Date; valueDate: Date; currency: string;
        amount: number; purpose: string; originalCurrency: string;
        originalAmount: number; exchangeRate: number;
      }>;
      balance?: { balance: number; date: Date; currency: string };
    };
    snapshot.transactions = mapCreditCardStatements(ccStmt.statements ?? []);
    if (ccStmt.balance) {
      snapshot.balance = {
        asOf: toIsoDate(ccStmt.balance.date),
        amount: toAmountString(ccStmt.balance.balance),
        currency: ccStmt.balance.currency || currency,
      };
    }
  } else {
    snapshot.transactions = mapStatements(
      stmtResp.statements ?? [],
      currency,
    );
  }

  // Balance for the resumed account — typically already in the same
  // session, no fresh TAN.
  try {
    let balResp = await client.getAccountBalance(currentAccount);
    if (balResp.requiresTan) {
      balResp = await pollDecoupled(
        client,
        balResp,
        (ref) => client.getAccountBalanceWithTan(ref),
        sleep,
      );
    }
    if (balResp.requiresTan) {
      snapshot.errors.push("balance-tan-required");
    } else if (balResp.success === false) {
      snapshot.errors.push(failureText("balance-error", balResp));
    } else if (balResp.balance) {
      snapshot.balance = {
        asOf: toIsoDate(balResp.balance.date),
        amount: toAmountString(balResp.balance.balance),
        currency: balResp.balance.currency ?? currency,
      };
    }
  } catch (err) {
    snapshot.errors.push(
      `balance-exception:${(err as Error).message ?? String(err)}`,
    );
  }

  // Resume the loop with the queued accounts. Each one is a fresh
  // getAccountStatements call on the same client; if the bank
  // demands TAN again, fetchOneAccount returns pendingTan as before.
  // Queue entries may be "number:type" compound keys (new) or plain
  // account numbers (old sessions serialized before this change).
  const snapshots: FintsAccountSnapshot[] = [snapshot];
  let partial = snapshot.errors.length > 0;
  for (let i = 0; i < ctx.remainingAccountNumbers.length; i++) {
    const acc = findBankAccount(allAccounts, ctx.remainingAccountNumbers[i]);
    if (!acc) continue;
    const fetch = ctx.linkedAccountNumbers
      ? ctx.linkedAccountNumbers.has(acc.accountNumber)
      : true;
    const from = fetch
      ? ctx.fromByAccountNumber?.get(acc.accountNumber) ?? ctx.defaultFrom
      : undefined;
    const r = await fetchOneAccount(client, acc, sleep, { fetch, from });
    if (r.snapshot.errors.length > 0) partial = true;
    snapshots.push(r.snapshot);
    if (r.pendingTan) {
      const remaining = ctx.remainingAccountNumbers.slice(i + 1);
      return {
        accounts: snapshots,
        partial: true,
        pendingTan: {
          ...r.pendingTan,
          accountNumber: acc.accountNumber,
          accountKey: bankAccountKey(acc),
          remainingAccountNumbers: remaining,
        },
      };
    }
  }

  return { accounts: snapshots, partial, bankAccountKinds: kinds };
}

/** Map lib-fints AccountType (enum string) → finance_account_kind value. */
function mapAccountKind(accountType: string | undefined): string {
  switch (accountType) {
    case "CheckingAccount":
      return "giro";
    case "SavingsAccount":
      return "tagesgeld";
    case "FixedDepositAccount":
      return "festgeld";
    case "SecuritiesAccount":
      return "depot";
    case "LoanMortgageAccount":
      return "kredit";
    case "CreditCardAccount":
    case "CreditCard":
      return "kreditkarte";
    case "HomeSavingsContract":
      return "bausparen";
    default:
      return "sonstige";
  }
}

/**
 * Compute the effective account kind for a bank-side account. Falls
 * back to subAccountId-based heuristics when the bank reports all
 * accounts as "Miscellaneous" (e.g. comdirect, 1822direkt).
 */
function effectiveAccountKind(
  client: FintsClientSurface,
  account: RawBankAccount,
): string {
  let kind = mapAccountKind(account.accountType);
  if (kind !== "sonstige") return kind;

  const sub = (account.subAccountId ?? "").toLowerCase();
  if (sub.includes("depot") || sub.includes("wertpapier")) {
    return "depot";
  }
  if (
    typeof client.canGetCreditCardStatements === "function" &&
    client.canGetCreditCardStatements(account)
  ) {
    return "kreditkarte";
  }
  return kind;
}

/**
 * Human-readable label for an account snapshot, surfaced in the
 * bankcontact's "Noch nicht zugeordnete Bank-Konten" block and used
 * as the default label when the user imports the snapshot as a new
 * finance_account. Strategy:
 *
 *   1. A bank-supplied `product` name ("Girokonto Plus") wins.
 *   2. Otherwise the German kind label derived from the account type
 *      ("Giro", "Tagesgeld", …) — not the raw English enum.
 *   3. Appended: "– <Kontoinhaber>" when the bank returned one.
 *
 * Uses `||` fallbacks (not `??`) so empty strings don't leak
 * through — lib-fints does emit `""` for absent fields on some
 * banks, which previously collapsed the label down to just the
 * account number.
 */
function buildAccountLabel(
  account: RawBankAccount,
  accountKind: string,
): string {
  const product = account.product?.trim() || "";
  const typeLabel = product || GERMAN_KIND_LABEL[accountKind] || "Konto";
  const holder = account.holder1?.trim() || "";
  const suffix = holder ? ` – ${holder}` : "";
  return `${typeLabel} ${account.accountNumber}${suffix}`.trim();
}

const GERMAN_KIND_LABEL: Record<string, string> = {
  giro: "Girokonto",
  tagesgeld: "Tagesgeld",
  festgeld: "Festgeld",
  kredit: "Kredit",
  depot: "Depot",
  bausparen: "Bausparen",
  kreditkarte: "Kreditkarte",
  sonstige: "Konto",
};

function mapCreditCardStatements(
  statements: Array<{
    transactionDate: Date;
    valueDate: Date;
    currency: string;
    amount: number;
    purpose: string;
    originalCurrency: string;
    originalAmount: number;
    exchangeRate: number;
    /** Some banks provide a unique transaction ID. */
    id?: string;
    transactionId?: string;
  }>,
): FintsTransactionData[] {
  return statements.map((s) => {
    const isForeignCurrency =
      s.originalCurrency &&
      s.originalCurrency !== s.currency &&
      s.originalAmount !== 0;
    return {
      bookingDate: toIsoDate(s.transactionDate),
      valueDate: toIsoDate(s.valueDate),
      amount: toAmountString(s.amount),
      currency: s.currency,
      purpose: s.purpose?.trim() || null,
      counterparty: null,
      counterpartyIban: null,
      end_to_end_ref: null,
      mandate_ref: null,
      creditor_id: null,
      funds_code: null,
      transaction_type: null,
      transaction_code: null,
      entry_text: null,
      prima_nota_no: null,
      bankRef: s.transactionId || s.id || null,
      originalAmount: isForeignCurrency ? toAmountString(s.originalAmount) : null,
      originalCurrency: isForeignCurrency ? s.originalCurrency : null,
      exchangeRate: isForeignCurrency && s.exchangeRate
        ? s.exchangeRate.toFixed(6)
        : null,
      raw: s as unknown as Record<string, unknown>,
    };
  });
}

function mapStatements(
  statements: Array<{
    transactions?: Array<{
        valueDate?: Date | string;
        entryDate?: Date | string;
        amount?: number;
        purpose?: string;
        remoteName?: string;
        remoteIdentifier?: string;
        remoteAccountNumber?: string;
        bankReference?: string;
        endToEndReference?: string;
        mandateReference?: string;
        creditorIdentifier?: string;
        fundsCode?: string;
        transactionType?: string;
        transactionCode?: string;
        entryText?: string;
        primanota?: string;
        [key: string]: unknown;
      }>;
  }>,
  currency: string,
): FintsTransactionData[] {
  const out: FintsTransactionData[] = [];
  for (const stmt of statements) {
    for (const t of stmt.transactions ?? []) {
      if (t.amount === undefined || t.entryDate === undefined) continue;
      const purpose = t.purpose?.trim() || null;
      const sepa = parseSepaFields(purpose);

      out.push({
        bookingDate: toIsoDate(t.entryDate),
        valueDate: t.valueDate ? toIsoDate(t.valueDate) : null,
        amount: toAmountString(t.amount),
        currency,
        purpose,
        counterparty: t.remoteName?.trim() || null,
        counterpartyIban: t.remoteIdentifier?.trim() || t.remoteAccountNumber?.trim() || sepa.iban || null,
        counterparty_bic: t.remoteBankCode?.trim() || sepa.bic || null,
        counterparty_bank_id: sepa.bankId || null,
        end_to_end_ref: t.endToEndReference?.trim() || sepa.endToEndRef || null,
        mandate_ref: t.mandateReference?.trim() || sepa.mandateRef || null,
        creditor_id: t.creditorIdentifier?.trim() || sepa.creditorId || null,
        originator_name: sepa.originatorName || null,
        recipient_name: sepa.recipientName || null,
        funds_code: t.fundsCode?.trim() || null,
        transaction_type: t.transactionType?.trim() || null,
        transaction_code: t.transactionCode?.trim() || null,
        entry_text: t.entryText?.trim() || null,
        prima_nota_no: t.primanota?.trim() || null,
        bankRef: t.bankReference?.trim() || sepa.reference || sepa.customerRef || null,
        originalAmount: null,
        originalCurrency: null,
        exchangeRate: null,
        raw: t as Record<string, unknown>,
      });
    }
  }
  return out;
}

function toIsoDate(d: Date | string): string {
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  if (typeof d === "string") return d.slice(0, 10);
  return "";
}

function toAmountString(n: number): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(2);
}

// -----------------------------------------------------------------------
// Internals
// -----------------------------------------------------------------------

async function loadBankcontact(
  id: number,
): Promise<typeof financeBankcontact.$inferSelect> {
  const rows = await db
    .select()
    .from(financeBankcontact)
    .where(eq(financeBankcontact.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new Error(`finance_bankcontact ${id} not found`);
  }
  return row;
}

/**
 * Maps a lib-fints ClientResponse to our DialogResult. See
 * documentation/finance-fints-integration.md §2.3 for the code table —
 * non-zero first bankAnswer.code becomes errorCode when
 * success=false.
 */
function mapResponse(
  response: {
    success: boolean;
    requiresTan: boolean;
    tanChallenge?: string;
    tanReference?: string;
    tanMediaName?: string;
    tanPhoto?: { mimeType: string; image: Uint8Array };
    bankAnswers: BankAnswer[];
    error?: { message: string };
  },
  bankingInformation: BankingInformation,
): DialogResult {
  if (response.requiresTan) {
    const photo = response.tanPhoto;
    return {
      state: "tan-required",
      bankingInformation: bankingInformation as unknown as Record<string, unknown>,
      tanChallenge: response.tanChallenge,
      tanReference: response.tanReference,
      tanMediaName: response.tanMediaName,
      tanPhotoMime: photo?.mimeType,
      tanPhotoBase64: photo
        ? Buffer.from(photo.image).toString("base64")
        : undefined,
    };
  }
  if (response.success) {
    return {
      state: "idle",
      bankingInformation: bankingInformation as unknown as Record<string, unknown>,
    };
  }
  if (isTransportFailure(response)) {
    return {
      state: "error",
      errorCode: "transport",
      errorMessage: `FinTS transport error: ${response.error.message}`,
    };
  }
  // success=false: pick the first non-zero bank answer as the error
  const first = response.bankAnswers.find((a) => a.code !== 0)
    ?? response.bankAnswers[0];
  return {
    state: "error",
    errorCode: first ? String(first.code) : "unknown",
    errorMessage: first?.text ?? response.error?.message ?? "FinTS dialog failed",
  };
}

/** What a failed lib-fints response says about itself. */
interface FailedResponse {
  bankAnswers: BankAnswer[];
  error?: { message: string };
}

/**
 * Since lib-fints 1.6 a failed exchange with the bank (network error,
 * timeout, HTTP error status, a reply that is no FinTS message) no
 * longer throws: the dialog ends and the response carries `error` and
 * no bank answer. A reply that arrived but could not be processed (a
 * statement that does not parse) also carries `error`, but with the
 * bank's answers, and is not a transport failure.
 */
function isTransportFailure<T extends FailedResponse>(
  response: T,
): response is T & { error: { message: string } } {
  return response.error !== undefined && response.bankAnswers.length === 0;
}

/** Thrown for a transport failure inside a retry-wrapped step, so the retry runs as it did when lib-fints threw. */
export class FintsTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FintsTransportError";
  }
}

function throwOnTransportFailure(response: FailedResponse): void {
  if (isTransportFailure(response)) throw new FintsTransportError(response.error.message);
}

/** The line a failed statement, balance or portfolio request leaves in `snapshot.errors`. */
function failureText(prefix: string, response: FailedResponse): string {
  if (isTransportFailure(response)) return `${prefix}:transport ${response.error.message}`;
  const first = response.bankAnswers.find((a) => a.code !== 0);
  return `${prefix}:${first?.code ?? "unknown"} ${first?.text ?? response.error?.message ?? ""}`.trim();
}

/**
 * Retries the inner function on transport-level exceptions (network
 * errors, timeouts). Dialog-level failures — signalled via
 * DialogResult with state="error" — are NOT retried; the caller sees
 * them on the first try.
 */
async function runWithRetry(
  fn: () => Promise<DialogResult>,
  sleep: (ms: number) => Promise<void>,
): Promise<DialogResult> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_BACKOFF_MS[attempt]);
      }
    }
  }
  // Budget exhausted — surface as an "error" DialogResult rather than
  // a thrown exception, so callers can treat transport failures
  // uniformly with dialog failures.
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  return {
    state: "error",
    errorCode: "transport",
    errorMessage: `FinTS transport error after ${MAX_RETRIES + 1} attempts: ${msg}`,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
