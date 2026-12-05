/**
 * Exchange rates to the euro (#1701).
 *
 * The portfolio and its tax view report in euros. A cost is converted at
 * the rate of the day it was paid, a value at the rate of the valuation day
 * (§ 20 Abs. 4 Satz 1 EStG converts both sides of a sale at their own day).
 * The rates are the ECB's euro reference rates, stored per day in
 * `finance_fx_rate` by the job `finance-fx-rates`; no rate is ever a number
 * in the code. A day without a rate (weekend, holiday) takes the newest rate
 * before it, at most MAX_RATE_AGE_DAYS old; older than that the amount has
 * no rate and the caller flags it.
 */

import log from "encore.dev/log";
import { and, gte, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import { financeFxRate } from "../db/schema";
import { dailyAt, schedule } from "../lib/local-cron";

console.log("[boot] finance/fx.ts: all imports resolved");

export const BASE_CURRENCY = "EUR";
/** How old the newest rate before a day may be (a long holiday weekend plus slack). */
export const MAX_RATE_AGE_DAYS = 7;

export const ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
export const ECB_HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml";
const ECB_SOURCE = "ecb";

export interface FxRateRow {
  currency: string;
  day: string;
  per_eur: number;
}

/** A missing rate: the currency and the day an amount needed one. */
export interface MissingRate {
  currency: string;
  day: string;
}

function dayNumber(day: string): number {
  return Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86_400_000;
}

export function normalizeCurrency(raw: string | null | undefined): string | null {
  const c = raw?.trim().toUpperCase();
  return c && /^[A-Z]{3}$/.test(c) ? c : null;
}

/** Rates in memory, looked up per currency and day. */
export class FxRates {
  private readonly byCurrency = new Map<string, Array<{ day: number; date: string; perEur: number }>>();
  readonly missing: MissingRate[] = [];
  private readonly missingSeen = new Set<string>();

  constructor(rows: Iterable<FxRateRow>) {
    for (const r of rows) {
      const c = normalizeCurrency(r.currency);
      if (!c || !(r.per_eur > 0)) continue;
      const list = this.byCurrency.get(c) ?? [];
      list.push({ day: dayNumber(r.day), date: r.day.slice(0, 10), perEur: r.per_eur });
      this.byCurrency.set(c, list);
    }
    for (const list of this.byCurrency.values()) list.sort((a, b) => a.day - b.day);
  }

  /** Units of `currency` per euro on `day`; 1 for the euro; null without a rate. */
  perEur(currency: string | null | undefined, day: string): number | null {
    const c = normalizeCurrency(currency) ?? BASE_CURRENCY;
    if (c === BASE_CURRENCY) return 1;
    const list = this.byCurrency.get(c);
    const d = dayNumber(day);
    if (list && Number.isFinite(d)) {
      // Newest rate on or before the day.
      let lo = 0;
      let hi = list.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid]!.day <= d) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (found >= 0 && d - list[found]!.day <= MAX_RATE_AGE_DAYS) return list[found]!.perEur;
    }
    const key = `${c}|${day.slice(0, 10)}`;
    if (!this.missingSeen.has(key)) {
      this.missingSeen.add(key);
      this.missing.push({ currency: c, day: day.slice(0, 10) });
    }
    return null;
  }

  /** `amount` in euros, or null when the currency has no rate for the day. */
  toEur(amount: number, currency: string | null | undefined, day: string): number | null {
    const rate = this.perEur(currency, day);
    return rate === null ? null : amount / rate;
  }
}

/** The stored rates of the currencies, from `from` on (minus the lookback). */
export async function loadFxRates(currencies: Iterable<string | null | undefined>, from: string | null = null): Promise<FxRates> {
  const wanted = [...new Set([...currencies].map(normalizeCurrency).filter((c): c is string => !!c && c !== BASE_CURRENCY))];
  if (wanted.length === 0) return new FxRates([]);
  const since = from
    ? new Date((dayNumber(from) - MAX_RATE_AGE_DAYS) * 86_400_000).toISOString().slice(0, 10)
    : null;
  const rows = await db
    .select({ currency: financeFxRate.currency, day: financeFxRate.day, per_eur: financeFxRate.per_eur })
    .from(financeFxRate)
    .where(since ? and(inArray(financeFxRate.currency, wanted), gte(financeFxRate.day, since)) : inArray(financeFxRate.currency, wanted));
  return new FxRates(rows.map((r) => ({ currency: r.currency, day: r.day, per_eur: Number(r.per_eur) })));
}

/**
 * The rates in an ECB reference-rate file:
 * `<Cube time="2026-01-02"><Cube currency="USD" rate="1.0321"/>…</Cube>`.
 */
export function parseEcbXml(xml: string): FxRateRow[] {
  const out: FxRateRow[] = [];
  const dayRe = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>([\s\S]*?)<\/Cube>/g;
  let m: RegExpExecArray | null;
  while ((m = dayRe.exec(xml)) !== null) {
    const day = m[1]!;
    const rateRe = /<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([0-9.]+)["']\s*\/>/g;
    let r: RegExpExecArray | null;
    while ((r = rateRe.exec(m[2]!)) !== null) {
      const perEur = Number(r[2]);
      if (Number.isFinite(perEur) && perEur > 0) out.push({ currency: r[1]!, day, per_eur: perEur });
    }
  }
  return out;
}

export async function storeFxRates(rows: FxRateRow[], source = ECB_SOURCE): Promise<number> {
  const chunk = 1000;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    await db
      .insert(financeFxRate)
      .values(part.map((r) => ({ currency: r.currency, day: r.day, per_eur: r.per_eur.toFixed(8), source })))
      .onConflictDoUpdate({
        target: [financeFxRate.currency, financeFxRate.day],
        set: { per_eur: sql`excluded.per_eur`, source: sql`excluded.source`, fetched_at: sql`now()` },
      });
  }
  return rows.length;
}

/**
 * Fetches the ECB's reference rates: the whole history while the table
 * holds less than a quarter, the last 90 days afterwards.
 */
export async function refreshFxRates(fetchImpl: typeof fetch = fetch): Promise<{ stored: number; url: string }> {
  const [{ oldest }] = await db
    .select({ oldest: sql<string | null>`MIN(${financeFxRate.day})::text` })
    .from(financeFxRate);
  const quarterAgo = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);
  const url = !oldest || oldest > quarterAgo ? ECB_HISTORY_URL : ECB_DAILY_URL;
  const resp = await fetchImpl(url, { headers: { Accept: "application/xml" } });
  if (!resp.ok) throw new Error(`ECB rates: HTTP ${resp.status}`);
  const rows = parseEcbXml(await resp.text());
  if (rows.length === 0) throw new Error("ECB rates: no rate in the answer");
  const stored = await storeFxRates(rows);
  log.info("fx rates refreshed", { url, stored });
  return { stored, url };
}

schedule({
  name: "finance-fx-rates",
  description: "Fetch the ECB's euro reference rates for converting depots in other currencies",
  service: "finance",
  scheduleLabel: "daily 16:30 Europe/Berlin",
  // The ECB publishes around 16:00 CET.
  nextFire: dailyAt(16, 30, "Europe/Berlin"),
  run: () => refreshFxRates(),
});
