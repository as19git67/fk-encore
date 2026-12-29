/**
 * The evening closes from a metered provider (EODHD's free plan).
 *
 * The live sources can refuse for days; a day's close is one call per
 * security and enough to keep the charts and the portfolio moving. Once
 * the German venues have shut, each held security whose close of today is
 * still missing is asked once: its symbol from an earlier run (or one
 * search, kept for good), then the last month's closes in one request.
 * The calls are charged against the provider's daily allowance, and the
 * news leave that many calls free (`news.ts`), so the closes always fit.
 */

import log from "encore.dev/log";
import { and, eq, gte, inArray, isNull } from "drizzle-orm";

import { dailyAt, schedule } from "../lib/local-cron";
import db from "../db/database";
import { financeNewsSource, financeQuote, financeQuoteSymbol } from "../db/schema";
import { charge } from "./news";
import { openDepotIds } from "./quotes-cron";
import { activePositions, type ActivePosition } from "./quotes";
import { storeSeries } from "./quote-refresh";
import { QuoteRateLimitedError, closeProvider } from "./quote-provider";

console.log("[boot] finance/quotes-eod.ts: all imports resolved");

/** After the regional exchanges (22:00) have closed and the provider has the day's bars. */
const RUN_AT = { hour: 22, minute: 30, timeZone: "Europe/Berlin" } as const;
/** A security the provider did not know is asked again after this long. */
const RESOLVE_RETRY_MS = 7 * 24 * 60 * 60_000;
const PACE_MS = 1_000;
const WINDOW_DAYS = 31;

/** The calendar day in Berlin, "YYYY-MM-DD". */
export function berlinDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Whether German venues trade on this day (weekdays; holidays just bring no bar). */
export function isTradingWeekday(d: Date): boolean {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", weekday: "short" }).format(d);
  return wd !== "Sat" && wd !== "Sun";
}

export interface CloseStats {
  positions: number;
  already: number;
  asked: number;
  resolved: number;
  points: number;
  budget_spent: boolean;
  rate_limited: boolean;
  errors: string[];
}

export async function refreshEodCloses(positions: ActivePosition[], now = new Date()): Promise<CloseStats> {
  const stats: CloseStats = { positions: positions.length, already: 0, asked: 0, resolved: 0, points: 0, budget_spent: false, rate_limited: false, errors: [] };
  const provider = closeProvider();
  if (!provider || positions.length === 0) return stats;
  const { dailyCalls, resolve: resolveCost, quote: quoteCost = 1 } = provider.metering;
  const today = berlinDay(now);
  const keys = positions.map((p) => p.key);
  const from = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60_000).toISOString();

  // The prices hang on the symbol row; a security nobody has asked about yet gets one.
  for (const p of positions) {
    await db
      .insert(financeQuoteSymbol)
      .values({ position_key: p.key, isin: p.isin, wkn: p.wkn, provider: provider.name, symbol: null })
      .onConflictDoNothing({ target: financeQuoteSymbol.position_key });
  }
  const quoteRows = new Map(
    (await db.select().from(financeQuoteSymbol).where(inArray(financeQuoteSymbol.position_key, keys))).map((r) => [r.position_key, r]),
  );
  const sourceRows = new Map(
    (await db
      .select()
      .from(financeNewsSource)
      .where(and(inArray(financeNewsSource.position_key, keys), eq(financeNewsSource.provider, provider.name)))).map((r) => [r.position_key, r]),
  );
  const dailies = await db
    .select({ key: financeQuote.position_key, at: financeQuote.at, source: financeQuote.source })
    .from(financeQuote)
    .where(and(inArray(financeQuote.position_key, keys), eq(financeQuote.kind, "daily"), gte(financeQuote.at, from)));
  const daysOf = (key: string, own: boolean) =>
    new Set(dailies.filter((d) => d.key === key && (d.source === provider.name) === own).map((d) => berlinDay(new Date(d.at))));

  const knownSymbol = (p: ActivePosition): string | null => {
    const q = quoteRows.get(p.key);
    if (q?.provider === provider.name && q.symbol) return q.symbol;
    return sourceRows.get(p.key)?.symbol ?? null;
  };

  // Today's close already in: nothing to ask. Known symbols first — they cost the least.
  const open = positions.filter((p) => {
    const have = new Set([...daysOf(p.key, true), ...daysOf(p.key, false)]);
    if (have.has(today)) {
      stats.already++;
      return false;
    }
    return true;
  });
  open.sort((a, b) => Number(!!knownSymbol(b)) - Number(!!knownSymbol(a)) || a.key.localeCompare(b.key));

  let first = true;
  for (const p of open) {
    try {
      let symbol = knownSymbol(p);
      if (!symbol) {
        const failedAt = sourceRows.get(p.key)?.failed_at;
        if (failedAt && now.getTime() - Date.parse(failedAt) < RESOLVE_RETRY_MS) continue;
        if (!(await charge(provider.name, resolveCost, dailyCalls, now))) {
          stats.budget_spent = true;
          break;
        }
        if (!first) await new Promise((r) => setTimeout(r, PACE_MS));
        first = false;
        const found = await provider.resolve({ isin: p.isin, wkn: p.wkn, name: p.name });
        const values = {
          position_key: p.key,
          provider: provider.name,
          symbol: found?.symbol ?? null,
          resolved_at: found ? now.toISOString() : null,
          failed_at: found ? null : now.toISOString(),
        };
        // The news' own bookkeeping (`checked_at`) stays as it is.
        await db
          .insert(financeNewsSource)
          .values(values)
          .onConflictDoUpdate({ target: [financeNewsSource.position_key, financeNewsSource.provider], set: values });
        if (!found) continue;
        stats.resolved++;
        symbol = found.symbol;
        // A fund among the securities must not draw news calls: say what it is.
        if (found.securityType) {
          await db
            .update(financeQuoteSymbol)
            .set({ security_type: found.securityType })
            .where(and(eq(financeQuoteSymbol.position_key, p.key), isNull(financeQuoteSymbol.security_type)));
        }
      }

      if (!(await charge(provider.name, quoteCost, dailyCalls, now))) {
        stats.budget_spent = true;
        break;
      }
      if (!first) await new Promise((r) => setTimeout(r, PACE_MS));
      first = false;
      const series = await provider.history(symbol, "recent_days", { isin: p.isin, wkn: p.wkn });
      stats.asked++;
      // A day another source has already closed keeps that close: two bars a day would draw twice.
      const foreign = daysOf(p.key, false);
      const points = series.points.filter((pt) => !foreign.has(berlinDay(new Date(pt.at))));
      const currency = series.currency ?? quoteRows.get(p.key)?.currency ?? null;
      stats.points += await storeSeries(p.key, points, currency, "daily", provider.name);
    } catch (err) {
      if (err instanceof QuoteRateLimitedError) {
        stats.rate_limited = true;
        log.warn("close provider refused; ending the run", { provider: provider.name, position: p.key, err: err.message });
        break;
      }
      const message = (err as Error).message ?? String(err);
      stats.errors.push(`${p.key}: ${message}`);
      log.warn("close fetch failed for a position", { position: p.key, err: message });
    }
  }
  log.info("evening closes done", { provider: provider.name, ...stats, errors: stats.errors.length });
  return stats;
}

export async function runEveningCloses(now = new Date()): Promise<CloseStats | null> {
  if (!closeProvider() || !isTradingWeekday(now)) return null;
  return refreshEodCloses(await activePositions(await openDepotIds()), now);
}

schedule({
  name: "finance-quotes-closes",
  description: "Fetch the day's closes of the held securities after the German venues have shut",
  service: "finance",
  scheduleLabel: "weekdays 22:30 Berlin",
  nextFire: dailyAt(RUN_AT.hour, RUN_AT.minute, RUN_AT.timeZone),
  run: () => runEveningCloses(),
});
