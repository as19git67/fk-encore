/**
 * Interest from bank statements into `finance_interest_reading`
 * (documentation/plans/freistellungsauftraege.md, stage 2, issue #1549).
 *
 * Runs after classify next to the depot reader and on the rescan. The text
 * goes through the patterns, the model reads what they missed, and both
 * pass the checks in interest-statement-extract.ts. The account is found by
 * IBAN first, then by the accounts of the bank's exemption order; when FinTS
 * booked the same credit the reading links to that booking, so the income
 * is counted once. A reading the user accepted, rejected or corrected is
 * never read over.
 */

import { and, desc, eq, gte, inArray, lte, ne, notInArray, sql, type SQL } from "drizzle-orm";
import { loadUserGroupIds } from "../lib/household";
import { visibleOrdersWhere } from "./exemption-order-access";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeAccountAccess,
  financeExemptionOrder,
  financeExemptionOrderAccount,
  financeInterestReading,
  financeTransaction,
} from "../db/schema";
import {
  findIbans,
  INTEREST_LLM_FIELDS,
  INTEREST_STATEMENT_PATTERN,
  looksLikeInterestStatement,
  mergeInterestValues,
  parseInterestText,
  parseLlmInterest,
  pickInterestBooking,
  SECURITIES_PAPER_PATTERN,
  BOOKING_WINDOW_DAYS,
  type InterestValues,
} from "./interest-statement-extract";
import { extractInterestStatement } from "./llm-client";

export interface ReadOptions {
  /** Ask the model when the patterns miss the interest or the period. Default true. */
  useLlm?: boolean;
  /** YYYY-MM-DD; the plausibility checks need it. Default: today. */
  today?: string;
}

export type ReadOutcome =
  | { status: "read"; readingId: number }
  /** The user decided on this reading already. */
  | { status: "kept"; readingId: number }
  /** Not an interest statement, or no interest on it. */
  | { status: "none" };

const toCents = (n: number | null): number | null => (n == null ? null : Math.round(n * 100));

const todayIso = () => new Date().toISOString().slice(0, 10);

function normalizeIban(s: string | null | undefined): string | null {
  return s ? s.replace(/\s/g, "").toUpperCase() : null;
}

/** Reads one document. Never throws on a model outage: the patterns' reading stands. */
export async function readInterestStatement(documentId: number, options: ReadOptions = {}): Promise<ReadOutcome> {
  const [doc] = await db
    .select({
      status: documents.status,
      text: documents.extracted_text,
      user_id: documents.user_id,
      sender: documents.sender,
      doc_date: documents.doc_date,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!doc || doc.status !== "ready" || !doc.text || !looksLikeInterestStatement(doc.text)) return { status: "none" };

  const [existing] = await db
    .select({ id: financeInterestReading.id, status: financeInterestReading.status, method: financeInterestReading.method })
    .from(financeInterestReading)
    .where(eq(financeInterestReading.document_id, documentId))
    .limit(1);
  if (existing && (existing.status !== "proposed" || existing.method === "user")) {
    return { status: "kept", readingId: existing.id };
  }

  const text = doc.text;
  const today = options.today ?? todayIso();
  const regex = parseInterestText(text);
  let llm: InterestValues | null = null;
  if (options.useLlm !== false && (regex.values.interest == null || regex.values.periodTo == null)) {
    try {
      llm = parseLlmInterest(await extractInterestStatement(text, INTEREST_LLM_FIELDS));
    } catch (err) {
      console.warn(`[finance] interest statement model reading failed for document=${documentId}:`, err);
    }
  }
  const merged = mergeInterestValues(text, regex, llm, today);
  const v = merged.values;
  if (v.interest == null) return { status: "none" };

  const match = await matchAccount(doc.user_id, text, doc.sender);
  const transactionId = match.accountId
    ? await bookingFor(match.accountId, documentId, {
        interest: v.interest,
        taxWithheld: v.taxWithheld,
        periodTo: v.periodTo,
        docDate: doc.doc_date,
      })
    : null;

  const row = {
    document_id: documentId,
    account_id: match.accountId,
    iban: match.iban,
    bank_name: match.bankName,
    period_from: v.periodFrom,
    period_to: v.periodTo,
    interest_cents: toCents(v.interest)!,
    rate_bp: v.ratePercent == null ? null : Math.round(v.ratePercent * 100),
    tax_withheld_cents: toCents(v.taxWithheld),
    allowance_used_cents: toCents(v.allowanceUsed),
    year_total_cents: toCents(v.yearTotal),
    method: merged.method,
    status: "proposed" as const,
    transaction_id: transactionId,
    quote: merged.quote,
    page: merged.page,
  };
  const [saved] = await db
    .insert(financeInterestReading)
    .values(row)
    .onConflictDoUpdate({
      target: financeInterestReading.document_id,
      set: { ...row, updated_at: sql`now()` },
    })
    .returning({ id: financeInterestReading.id });
  return { status: "read", readingId: saved.id };
}

interface AccountMatch {
  accountId: number | null;
  iban: string | null;
  bankName: string | null;
}

/**
 * The account a statement belongs to, among the accounts the document's
 * owner can see: by an IBAN on the statement, else the one account of an
 * exemption order whose bank the statement names. Nothing is guessed: two
 * candidates leave the account open.
 */
export async function matchAccount(userId: number, text: string, sender: string | null): Promise<AccountMatch> {
  const ibans = findIbans(text);
  const visible = db
    .select({ id: financeAccountAccess.account_id })
    .from(financeAccountAccess)
    .where(eq(financeAccountAccess.user_id, userId));

  if (ibans.length > 0) {
    const rows = await db
      .select({ id: financeAccount.id, iban: financeAccount.iban })
      .from(financeAccount)
      .where(
        and(
          inArray(sql<string>`upper(replace(${financeAccount.iban}, ' ', ''))`, ibans),
          inArray(financeAccount.id, visible),
        ),
      );
    for (const iban of ibans) {
      const hit = rows.find((r) => normalizeIban(r.iban) === iban);
      if (hit) return { accountId: hit.id, iban, bankName: sender };
    }
  }

  const orders = await db
    .select({ bank: financeExemptionOrder.bank_name, account_id: financeExemptionOrderAccount.account_id })
    .from(financeExemptionOrder)
    .innerJoin(financeExemptionOrderAccount, eq(financeExemptionOrderAccount.order_id, financeExemptionOrder.id))
    .where(and(visibleOrdersWhere(userId, await loadUserGroupIds(userId)), inArray(financeExemptionOrderAccount.account_id, visible)));
  const hay = text.toLowerCase();
  const from = (sender ?? "").toLowerCase();
  const named = orders.filter((o) => {
    const bank = o.bank.trim().toLowerCase();
    return bank.length >= 3 && (hay.includes(bank) || (from.length >= 3 && (from.includes(bank) || bank.includes(from))));
  });
  const accounts = [...new Set(named.map((o) => o.account_id))];
  return {
    accountId: accounts.length === 1 ? accounts[0] : null,
    iban: ibans[0] ?? null,
    bankName: sender ?? named[0]?.bank ?? null,
  };
}

/** The FinTS booking of this credit that no other reading claims, or null. */
export async function bookingFor(
  accountId: number,
  documentId: number,
  r: { interest: number; taxWithheld: number | null; periodTo: string | null; docDate: string | null },
): Promise<number | null> {
  const ref = r.periodTo ?? r.docDate;
  if (!ref) return null;
  const shift = (days: number) => {
    const d = new Date(`${ref}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const candidates = await db
    .select({
      id: financeTransaction.id,
      booking_date: financeTransaction.booking_date,
      amount: financeTransaction.amount,
      purpose: financeTransaction.purpose,
      entry_text: financeTransaction.entry_text,
      transaction_code: financeTransaction.transaction_code,
    })
    .from(financeTransaction)
    .where(
      and(
        eq(financeTransaction.account_id, accountId),
        gte(financeTransaction.booking_date, shift(-BOOKING_WINDOW_DAYS - 1)),
        lte(financeTransaction.booking_date, `${shift(BOOKING_WINDOW_DAYS)} 23:59:59`),
        sql`${financeTransaction.amount} > 0`,
      ),
    );
  if (candidates.length === 0) return null;
  const taken = await db
    .select({ id: financeInterestReading.transaction_id })
    .from(financeInterestReading)
    .where(
      and(
        inArray(financeInterestReading.transaction_id, candidates.map((c) => c.id)),
        ne(financeInterestReading.document_id, documentId),
      ),
    );
  return pickInterestBooking(
    r,
    candidates.map((c) => ({ ...c, amount: Number(c.amount) })),
    new Set(taken.map((t) => t.id!)),
  );
}

export interface RescanResult {
  scanned: number;
  read: number;
  /** Continue with `before` set to this; null when nothing is left. */
  next_before: number | null;
}

/**
 * Every ready document among `scope` that reads like an interest statement
 * and has no reading yet, newest first, until `limit` or the time budget.
 */
export async function readPendingInterestStatements(
  scope: SQL,
  options: ReadOptions & { limit?: number; before?: number | null; budgetMs?: number } = {},
): Promise<RescanResult> {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const read = db.select({ id: financeInterestReading.document_id }).from(financeInterestReading);
  const conditions: SQL[] = [
    scope,
    eq(documents.status, "ready"),
    sql`${documents.extracted_text} ~* ${INTEREST_STATEMENT_PATTERN}`,
    sql`${documents.extracted_text} !~* ${SECURITIES_PAPER_PATTERN}`,
    notInArray(documents.id, read),
  ];
  if (options.before != null) conditions.push(sql`${documents.id} < ${options.before}`);
  const found = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(...conditions))
    .orderBy(desc(documents.id))
    .limit(limit + 1);

  const started = Date.now();
  const result: RescanResult = { scanned: 0, read: 0, next_before: null };
  for (const [i, f] of found.entries()) {
    if (i === limit || (options.budgetMs != null && Date.now() - started > options.budgetMs)) {
      result.next_before = f.id + 1;
      break;
    }
    result.scanned += 1;
    const out = await readInterestStatement(f.id, options);
    if (out.status === "read") result.read += 1;
  }
  return result;
}
