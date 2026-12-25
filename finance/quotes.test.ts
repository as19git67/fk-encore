import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, sql } from "drizzle-orm";

import db from "../db/database";
import {
  financeAccount,
  financeAccountAccess,
  financeAccountHolding,
  financeAccountType,
  financeBankcontact,
  financeQuote,
  financeQuoteSymbol,
  users,
} from "../db/schema";
import { activePositions, buildQuoteTiles, getQuotes, rangeWindow, refreshQuotes, thin } from "./quotes";
import { refreshQuotesWithFallback } from "./quote-refresh";
import { refreshQuotesTick, resetQuoteBackoff } from "./quotes-cron";
import {
  QuoteRateLimitedError,
  setQuoteFallbacks,
  setQuoteProvider,
  type HistoryRange,
  type QuoteProvider,
  type QuoteSeries,
  type SecurityType,
} from "./quote-provider";

// Invented securities throughout.
const ISIN_A = "XF00SONNE005";
const ISIN_B = "XF00MONDE003";
const NOW = new Date("2026-02-04T10:00:00Z");

function setAuth(userID: string, perms: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID, permissions: perms });
}

beforeEach(async () => {
  await db.delete(financeQuote);
  await db.delete(financeQuoteSymbol);
  await db.delete(financeAccountHolding);
  await db.delete(financeAccountAccess);
  // Every account goes, so whatever hangs off one goes with it: a file that
  // ran before this one may have left transactions behind, and a plain
  // DELETE would trip over their foreign key.
  await db.execute(sql`TRUNCATE finance_account CASCADE`);
  await db.delete(financeBankcontact);
  await db.delete(users);
  setAuth("1", ["finance.view", "finance.admin"]);
});

afterEach(() => {
  setQuoteProvider(null);
  setQuoteFallbacks([]);
  resetQuoteBackoff();
});

async function insertDepot(label = "Depot"): Promise<number> {
  const [bc] = await db
    .insert(financeBankcontact)
    .values({ name: "Test", blz: "1", login: "u", server_url: "https://x" })
    .returning({ id: financeBankcontact.id });
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "depot")).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ bankcontact_id: bc!.id, type_id: type!.id, currency_code: "EUR", account_number: label, label })
    .returning({ id: financeAccount.id });
  // The portfolio covers the caller's own depots (a `write` entry); the
  // default caller, user 1, owns every account a test creates.
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (1, 'u1@test.local', 'User1', 'x') ON CONFLICT (id) DO NOTHING`);
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: 1, level: "write" });
  return row!.id;
}

async function insertHolding(accountId: number, asOf: string, isin: string | null, amount: string, wkn: string | null = null, name = "Beispiel") {
  await db.insert(financeAccountHolding).values({
    account_id: accountId,
    as_of: asOf,
    isin,
    wkn,
    name,
    amount,
    price: "10",
    value: "100",
    currency: "EUR",
  });
}

/** A provider that answers from memory and counts what it was asked. */
function memoryProvider(opts: {
  symbols?: Record<string, string>;
  series?: (symbol: string, range: HistoryRange) => QuoteSeries;
  failWith?: Error;
  securityType?: SecurityType | null;
} = {}): QuoteProvider & { calls: { resolve: string[]; history: [string, HistoryRange][] } } {
  const calls = { resolve: [] as string[], history: [] as [string, HistoryRange][] };
  return {
    name: "memory",
    calls,
    async resolve(id) {
      calls.resolve.push(id.isin ?? id.wkn ?? "");
      const symbol = opts.symbols?.[id.isin ?? id.wkn ?? ""];
      return symbol ? { symbol, name: `Name of ${symbol}`, exchange: "GER", currency: "EUR", securityType: opts.securityType === undefined ? "equity" : opts.securityType } : null;
    },
    async history(symbol, range) {
      calls.history.push([symbol, range]);
      if (opts.failWith) throw opts.failWith;
      return opts.series?.(symbol, range) ?? { symbol, currency: "EUR", points: [] };
    },
  };
}

const hours = (n: number) => new Date(NOW.getTime() - n * 60 * 60_000).toISOString();
const day = (n: number) => hours(n * 24);
const minute = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

// Closes up to twelve hours ago (today's running bar), minutes up to now.
function seriesOf(symbol: string, range: HistoryRange): QuoteSeries {
  const points =
    range === "intraday"
      ? [{ at: minute(10), price: 10.5 }, { at: minute(5), price: 10.6 }, { at: minute(0), price: 10.8 }]
      : range === "recent_days"
        ? [{ at: day(2), price: 10.2 }, { at: hours(12), price: 10.4 }]
        : [{ at: day(400), price: 8 }, { at: day(30), price: 9 }, { at: day(2), price: 10.2 }, { at: hours(12), price: 10.4 }];
  return { symbol, currency: "EUR", points };
}

describe("activePositions", () => {
  it("lists each held security once, from the latest snapshot of each depot", async () => {
    const d1 = await insertDepot("D1");
    const d2 = await insertDepot("D2");
    await insertHolding(d1, "2026-02-01", ISIN_A, "5");
    await insertHolding(d1, "2026-02-03", ISIN_A, "6");
    await insertHolding(d1, "2026-02-03", ISIN_B, "0");
    await insertHolding(d2, "2026-02-03", ISIN_A, "4");
    await insertHolding(d2, "2026-02-03", null, "3", "SNN001", "Nur WKN");
    await insertHolding(d2, "2026-02-03", null, "3", null, "Ohne Kennung");

    const positions = await activePositions([d1, d2]);
    expect(positions.map((p) => [p.key, p.amount]).sort()).toEqual([
      ["SNN001", 3],
      [ISIN_A, 10],
    ]);
  });
});

describe("refreshQuotes", () => {
  it("resolves once, backfills once, and fetches the day on every run", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    const provider = memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" }, series: seriesOf });
    setQuoteProvider(provider);
    const positions = await activePositions([d]);

    const first = await refreshQuotes(positions, NOW);
    expect(first).toMatchObject({ positions: 1, resolved: 1, unresolved: 0, fetched: 2, points: 7, rate_limited: false, errors: [] });
    expect(provider.calls.resolve).toEqual([ISIN_A]);
    expect(provider.calls.history).toEqual([["SNN.DE", "backfill"], ["SNN.DE", "intraday"]]);

    const [sym] = await db.select().from(financeQuoteSymbol);
    expect(sym).toMatchObject({ position_key: ISIN_A, symbol: "SNN.DE", provider: "memory", name: "Name of SNN.DE" });
    expect(sym!.backfilled_at).not.toBeNull();

    // Same minute again: nothing new is stored, the closes are fresh.
    const second = await refreshQuotes(positions, NOW);
    expect(second).toMatchObject({ fetched: 1, points: 0 });
    expect(provider.calls.resolve).toHaveLength(1);
    expect(provider.calls.history[2]).toEqual(["SNN.DE", "intraday"]);

    const rows = await db.select().from(financeQuote);
    expect(rows.filter((r) => r.kind === "daily")).toHaveLength(4);
    expect(rows.filter((r) => r.kind === "intraday")).toHaveLength(3);
  });

  it("writes a day's bar over when fetched again, and refreshes the closes once the newest is a day old", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    const provider = memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" }, series: seriesOf });
    setQuoteProvider(provider);
    const positions = await activePositions([d]);
    await refreshQuotes(positions, NOW);

    const later = new Date(NOW.getTime() + 2 * 24 * 60 * 60_000);
    setQuoteProvider(
      memoryProvider({
        symbols: { [ISIN_A]: "SNN.DE" },
        series: (symbol, range) => ({ symbol, currency: "EUR", points: range === "recent_days" ? [{ at: hours(12), price: 10.9 }] : [] }),
      }),
    );
    const stats = await refreshQuotes(positions, later);
    expect(stats.fetched).toBe(2);
    const [bar] = await db.select({ price: financeQuote.price }).from(financeQuote).where(eq(financeQuote.at, hours(12)));
    expect(bar!.price).toBe("10.900000");
  });

  it("records a security the provider does not know and asks again after a day, or at once by hand", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_B, "5");
    const provider = memoryProvider({});
    setQuoteProvider(provider);
    const positions = await activePositions([d]);

    const stats = await refreshQuotes(positions, NOW);
    expect(stats).toMatchObject({ resolved: 0, unresolved: 1, fetched: 0 });
    const [sym] = await db.select().from(financeQuoteSymbol);
    expect(sym).toMatchObject({ symbol: null, failure: "no symbol found" });

    await refreshQuotes(positions, new Date(NOW.getTime() + 12 * 60 * 60_000));
    expect(provider.calls.resolve).toHaveLength(1);
    await refreshQuotes(positions, new Date(NOW.getTime() + 25 * 60 * 60_000));
    expect(provider.calls.resolve).toHaveLength(2);
    // Asked by hand: at once.
    await refreshQuotes(positions, new Date(NOW.getTime() + 26 * 60 * 60_000), { retryUnresolved: true });
    expect(provider.calls.resolve).toHaveLength(3);
  });

  it("ends the run on a rate limit and keeps the other errors per position", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    await insertHolding(d, "2026-02-03", ISIN_B, "5");
    const limited = memoryProvider({ symbols: { [ISIN_A]: "A.DE", [ISIN_B]: "B.DE" }, failWith: new QuoteRateLimitedError() });
    setQuoteProvider(limited);
    const positions = await activePositions([d]);
    const stats = await refreshQuotes(positions, NOW);
    expect(stats.rate_limited).toBe(true);
    expect(limited.calls.history).toHaveLength(1);

    const broken = memoryProvider({ symbols: { [ISIN_A]: "A.DE", [ISIN_B]: "B.DE" }, failWith: new Error("boom") });
    setQuoteProvider(broken);
    const again = await refreshQuotes(positions, NOW);
    expect(again.rate_limited).toBe(false);
    expect(again.errors).toHaveLength(2);
    expect(broken.calls.history).toHaveLength(2);
  });

  it("takes the tick from a fallback provider while the installed one refuses", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    const refusing = memoryProvider({ symbols: { [ISIN_A]: "A.DE" }, failWith: new QuoteRateLimitedError() });
    const backup = { ...memoryProvider({ symbols: { [ISIN_A]: "A.F" }, series: seriesOf }), name: "backup" };
    setQuoteProvider(refusing);
    setQuoteFallbacks([backup]);

    await refreshQuotesTick(NOW);
    expect(backup.calls.history.length).toBeGreaterThan(0);
    const rows = await db.select().from(financeQuote).where(eq(financeQuote.position_key, ISIN_A));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.source))).toEqual(new Set(["backup"]));

    // During the backoff the installed provider is left alone.
    const callsBefore = refusing.calls.history.length;
    await refreshQuotesTick(new Date(NOW.getTime() + 5 * 60_000));
    expect(refusing.calls.history).toHaveLength(callsBefore);
    // The fallback is asked at most hourly.
    const backupCalls = backup.calls.history.length;
    await refreshQuotesTick(new Date(NOW.getTime() + 10 * 60_000));
    expect(backup.calls.history).toHaveLength(backupCalls);
    await refreshQuotesTick(new Date(NOW.getTime() + 61 * 60_000));
    expect(backup.calls.history.length).toBeGreaterThan(backupCalls);
  });

  it("a refresh by hand uses the fallback too when the installed provider refuses", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    setQuoteProvider(memoryProvider({ symbols: { [ISIN_A]: "A.DE" }, failWith: new QuoteRateLimitedError() }));
    const backup = { ...memoryProvider({ symbols: { [ISIN_A]: "A.F" }, series: seriesOf }), name: "backup" };
    setQuoteFallbacks([backup]);

    const stats = await refreshQuotesWithFallback(await activePositions([d]), NOW, { retryUnresolved: true });
    expect(stats.rate_limited).toBe(false);
    expect(stats.fallback).toBe("backup");
    expect(stats.points).toBeGreaterThan(0);
  });

  it("asks a new provider afresh and drops the old backfill mark", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    await db.insert(financeQuoteSymbol).values({
      position_key: ISIN_A,
      provider: "other",
      symbol: "OLD",
      resolved_at: NOW.toISOString(),
      backfilled_at: NOW.toISOString(),
    });
    const provider = memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" }, series: seriesOf });
    setQuoteProvider(provider);
    await refreshQuotes(await activePositions([d]), NOW);
    expect(provider.calls.history[0]).toEqual(["SNN.DE", "backfill"]);
    const [sym] = await db.select().from(financeQuoteSymbol);
    expect(sym).toMatchObject({ provider: "memory", symbol: "SNN.DE" });
  });

  it("asks again for the type of a symbol resolved without one, keeping its history", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    await db.insert(financeQuoteSymbol).values({
      position_key: ISIN_A,
      provider: "memory",
      symbol: "SNN.DE",
      resolved_at: new Date(NOW.getTime() - 2 * 24 * 60 * 60_000).toISOString(),
      backfilled_at: NOW.toISOString(),
    });
    const provider = memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" } });
    setQuoteProvider(provider);
    await refreshQuotes(await activePositions([d]), NOW);
    expect(provider.calls.resolve).toEqual([ISIN_A]);
    // No second backfill: the symbol did not change.
    expect(provider.calls.history.map(([, r]) => r)).not.toContain("backfill");
    const [sym] = await db.select().from(financeQuoteSymbol);
    expect(sym).toMatchObject({ security_type: "equity" });
    expect(sym!.backfilled_at).not.toBeNull();
  });

  it("prunes the day's minutes after a month, never the closes", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "5");
    await db.insert(financeQuoteSymbol).values({ position_key: ISIN_A, provider: "memory", symbol: "SNN.DE", backfilled_at: NOW.toISOString() });
    await db.insert(financeQuote).values([
      { position_key: ISIN_A, at: day(40), price: "9", kind: "intraday", source: "memory" },
      { position_key: ISIN_A, at: day(40), price: "9", kind: "daily", source: "memory" },
      { position_key: ISIN_A, at: day(1), price: "10", kind: "intraday", source: "memory" },
    ]);
    setQuoteProvider(memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" } }));
    await refreshQuotes(await activePositions([d]), NOW);
    const rows = await db.select({ kind: financeQuote.kind, at: financeQuote.at }).from(financeQuote);
    expect(rows.map((r) => r.kind).sort()).toEqual(["daily", "intraday"]);
  });
});

describe("rangeWindow and thin", () => {
  it("draws a day and a week from the minutes, longer ranges from the closes", () => {
    expect(rangeWindow("1d", NOW)).toEqual({ from: day(1), kind: "intraday" });
    expect(rangeWindow("1w", NOW).kind).toBe("intraday");
    expect(rangeWindow("1m", NOW).kind).toBe("daily");
    expect(rangeWindow("max", NOW)).toEqual({ from: null, kind: "daily" });
  });

  it("thins a long series and keeps its last point", () => {
    const points = Array.from({ length: 1000 }, (_, i) => i);
    const out = thin(points, 300);
    expect(out.length).toBeLessThanOrEqual(301);
    expect(out[0]).toBe(0);
    expect(out[out.length - 1]).toBe(999);
    expect(thin([1, 2, 3], 300)).toEqual([1, 2, 3]);
  });
});

describe("buildQuoteTiles and getQuotes", () => {
  it("gives each held security its last price, value and change over the range", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "10");
    await insertHolding(d, "2026-02-03", ISIN_B, "2");
    setQuoteProvider(memoryProvider({ symbols: { [ISIN_A]: "SNN.DE" }, series: seriesOf }));
    await refreshQuotes(await activePositions([d]), NOW);

    const tiles = await buildQuoteTiles([d], "1d", NOW);
    // By depot, then name: the security without a symbol keeps its holding's name.
    expect(tiles.map((t) => t.key)).toEqual([ISIN_B, ISIN_A]);
    const a = tiles[1]!;
    expect(a).toMatchObject({
      name: "Name of SNN.DE",
      amount: "10.00000000",
      currency: "EUR",
      status: "ok",
      last: { at: minute(0), price: "10.800000" },
      value: "108.00",
      // Against the close before the day's minutes.
      change: { absolute: "0.40", percent: "3.85" },
    });
    expect(a.points.map((p) => p.price)).toEqual(["10.400000", "10.500000", "10.600000", "10.800000"]);

    const b = tiles[0]!;
    expect(b).toMatchObject({ status: "unresolved", last: null, value: null, change: null, points: [] });

    // A year's range: closes, change against the oldest in the window.
    const year = (await buildQuoteTiles([d], "1y", NOW)).find((t) => t.key === ISIN_A)!;
    // The closes, then the newest price finishing the line.
    expect(year.points.map((p) => p.price)).toEqual(["9.000000", "10.200000", "10.400000", "10.800000"]);
    expect(year.change).toEqual({ absolute: "1.80", percent: "20.00" });
    expect(year.last!.price).toBe("10.800000");
  });

  it("draws a day or a week from the closes while there are no minutes", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "1");
    await db.insert(financeQuoteSymbol).values({ position_key: ISIN_A, provider: "memory", symbol: "SNN.DE", backfilled_at: NOW.toISOString() });
    await db.insert(financeQuote).values([
      { position_key: ISIN_A, at: day(10), price: "9", kind: "daily", source: "memory" },
      { position_key: ISIN_A, at: day(4), price: "9.5", kind: "daily", source: "memory" },
      { position_key: ISIN_A, at: day(2), price: "10", kind: "daily", source: "memory" },
      { position_key: ISIN_A, at: minute(30), price: "10.2", kind: "intraday", source: "memory" },
    ]);

    const week = await buildQuoteTiles([d], "1w", NOW);
    expect(week[0]!.points.map((p) => p.price)).toEqual(["9.500000", "10.000000", "10.200000"]);
    expect(week[0]!.change).toEqual({ absolute: "0.70", percent: "7.37" });

    // No close within the day: the one before it is where the line starts.
    const today = await buildQuoteTiles([d], "1d", NOW);
    expect(today[0]!.points.map((p) => p.price)).toEqual(["10.000000", "10.200000"]);
    expect(today[0]!.change).toEqual({ absolute: "0.20", percent: "2.00" });

    // A closed market without any minutes still shows the closes.
    await db.delete(financeQuote).where(eq(financeQuote.kind, "intraday"));
    const closed = await buildQuoteTiles([d], "1w", NOW);
    expect(closed[0]!.points.map((p) => p.price)).toEqual(["9.500000", "10.000000"]);
  });

  it("lists the tiles by depot, then name, as the portfolio lists its positions", async () => {
    const zeta = await insertDepot("Zeta-Depot");
    const alpha = await insertDepot("Alpha-Depot");
    await insertHolding(zeta, "2026-02-03", ISIN_A, "100", null, "Aaa Beispiel");
    await insertHolding(alpha, "2026-02-03", ISIN_B, "1", null, "Zzz Beispiel");
    await insertHolding(alpha, "2026-02-03", "XF0000000018", "1", null, "Mmm Beispiel");

    const labels = new Map([[zeta, "Zeta-Depot"], [alpha, "Alpha-Depot"]]);
    const tiles = await buildQuoteTiles([zeta, alpha], "1d", NOW, null, labels);
    expect(tiles.map((t) => [t.depot, t.name])).toEqual([
      ["Alpha-Depot", "Mmm Beispiel"],
      ["Alpha-Depot", "Zzz Beispiel"],
      ["Zeta-Depot", "Aaa Beispiel"],
    ]);
  });

  it("serves the caller's depots and refuses an unknown range", async () => {
    const d = await insertDepot();
    await insertHolding(d, "2026-02-03", ISIN_A, "1");
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (7, 'q7@test.local', 'Q', 'x')`);
    await db.insert(financeAccountAccess).values({ account_id: d, user_id: 7, level: "write" });
    setAuth("7", ["finance.view"]);

    const resp = await getQuotes({ range: "1m" });
    expect(resp.range).toBe("1m");
    expect(resp.tiles.map((t) => t.status)).toEqual(["pending"]);
    expect(resp.as_of).toBeNull();

    await expect(getQuotes({ range: "2h" })).rejects.toThrow(/range/);
  });
});
