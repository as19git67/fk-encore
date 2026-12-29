import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";

import db from "../db/database";
import { financeNewsSource, financeProviderUsage, financeQuote, financeQuoteSymbol } from "../db/schema";
import { berlinDay, isTradingWeekday, refreshEodCloses } from "./quotes-eod";
import { setCloseProvider, type CloseProvider, type HistoryRange, type QuoteSymbol } from "./quote-provider";
import type { ActivePosition } from "./quotes";

// Invented securities throughout.
const A: ActivePosition = { key: "XF00SONNE005", isin: "XF00SONNE005", wkn: null, name: "Sonne AG", amount: 1, account_ids: [1] };
const B: ActivePosition = { key: "XF00MONDE003", isin: "XF00MONDE003", wkn: null, name: "Mond AG", amount: 1, account_ids: [1] };
// Wednesday evening, after the venues shut.
const NOW = new Date("2026-02-04T21:30:00Z");

function fake(dailyCalls: number, opts: { unknown?: string[] } = {}) {
  const calls = { resolve: 0, history: 0 };
  const provider: CloseProvider = {
    name: "eodhd",
    metering: { resolve: 1, news: 5, quote: 1, dailyCalls },
    async resolve(id) {
      calls.resolve++;
      if (opts.unknown?.includes(id.isin ?? "")) return null;
      const sym: QuoteSymbol = { symbol: `${id.isin}.XETRA`, name: null, exchange: "XETRA", currency: "EUR", securityType: "equity" };
      return sym;
    },
    async history(symbol: string, _range: HistoryRange) {
      calls.history++;
      return {
        symbol,
        currency: "EUR",
        points: [
          { at: "2026-02-03T16:30:00.000Z", price: 10 },
          { at: "2026-02-04T16:30:00.000Z", price: 11 },
        ],
      };
    },
  };
  return { provider, calls };
}

beforeEach(async () => {
  await db.delete(financeQuote);
  await db.delete(financeQuoteSymbol);
  await db.delete(financeNewsSource);
  await db.delete(financeProviderUsage);
});
afterEach(() => setCloseProvider(null));

describe("evening closes", () => {
  it("knows weekdays and the Berlin day", () => {
    expect(isTradingWeekday(new Date("2026-02-04T21:30:00Z"))).toBe(true);
    expect(isTradingWeekday(new Date("2026-02-07T12:00:00Z"))).toBe(false);
    expect(berlinDay(new Date("2026-02-04T23:30:00Z"))).toBe("2026-02-05");
  });

  it("resolves once, stores the closes, and asks only one call a day afterwards", async () => {
    const { provider, calls } = fake(20);
    setCloseProvider(provider);
    const first = await refreshEodCloses([A], NOW);
    expect(first).toMatchObject({ resolved: 1, asked: 1, points: 2 });
    expect(calls).toEqual({ resolve: 1, history: 1 });
    expect((await db.select().from(financeQuote)).every((q) => q.kind === "daily" && q.source === "eodhd")).toBe(true);

    // The next evening: the symbol is kept, no search.
    await db.delete(financeQuote);
    await refreshEodCloses([A], new Date("2026-02-05T21:30:00Z"));
    expect(calls).toEqual({ resolve: 1, history: 2 });
  });

  it("leaves a security alone whose close of today is already in", async () => {
    const { provider, calls } = fake(20);
    setCloseProvider(provider);
    await db.insert(financeQuoteSymbol).values({ position_key: A.key, provider: "onvista", symbol: "SONNE" });
    await db.insert(financeQuote).values({ position_key: A.key, at: "2026-02-04T16:00:00.000Z", price: "11", currency: "EUR", kind: "daily", source: "onvista" });
    const stats = await refreshEodCloses([A], NOW);
    expect(stats.already).toBe(1);
    expect(calls).toEqual({ resolve: 0, history: 0 });
  });

  it("keeps another source's close instead of drawing a second bar", async () => {
    const { provider } = fake(20);
    setCloseProvider(provider);
    await db.insert(financeQuoteSymbol).values({ position_key: A.key, provider: "yahoo", symbol: "SONNE" });
    await db.insert(financeQuote).values({ position_key: A.key, at: "2026-02-03T15:00:00.000Z", price: "9.9", currency: "EUR", kind: "daily", source: "yahoo" });
    await refreshEodCloses([A], NOW);
    const rows = await db.select().from(financeQuote).where(eq(financeQuote.position_key, A.key));
    expect(rows.filter((r) => r.at.startsWith("2026-02-03"))).toHaveLength(1);
    expect(rows.some((r) => r.source === "eodhd" && r.at.startsWith("2026-02-04"))).toBe(true);
  });

  it("stops at the daily allowance, known symbols first", async () => {
    const { provider, calls } = fake(3);
    setCloseProvider(provider);
    await db.insert(financeNewsSource).values({ position_key: B.key, provider: "eodhd", symbol: "XF00MONDE003.XETRA", resolved_at: NOW.toISOString() });
    const stats = await refreshEodCloses([A, B], NOW);
    // B: 1 call. A: search + closes = 2. Three calls in all.
    expect(calls).toEqual({ resolve: 1, history: 2 });
    expect(stats.budget_spent).toBe(false);
    const more = await refreshEodCloses([A, B], new Date(NOW.getTime() + 60_000));
    expect(more.asked).toBe(0);
  });

  it("does not ask again for a security the provider does not know", async () => {
    const { provider, calls } = fake(20, { unknown: [A.isin!] });
    setCloseProvider(provider);
    await refreshEodCloses([A], NOW);
    await refreshEodCloses([A], new Date("2026-02-05T21:30:00Z"));
    expect(calls.resolve).toBe(1);
    expect(calls.history).toBe(0);
  });

  it("does nothing without a close provider", async () => {
    const stats = await refreshEodCloses([A], NOW);
    expect(stats.asked).toBe(0);
  });
});
