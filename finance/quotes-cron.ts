/**
 * Keeps the quotes of every held security current.
 *
 * Every five minutes while German markets trade (Xetra 9:00–17:30, the
 * regional exchanges until 22:00), hourly otherwise — a fund's price
 * changes once a day, and the provider is not to be asked for nothing.
 * After a rate limit the next tick waits a quarter of an hour. Each run
 * logs what it did, so a quiet log means no run, not a silent failure.
 *
 * The news run hourly; `refreshNews` keeps to the news provider's daily
 * budget itself, so an hourly run only spreads the calls over the day.
 */

import log from "encore.dev/log";

import { everyMs, schedule } from "../lib/local-cron";

import db from "../db/database";
import { financeAccount, financeAccountType } from "../db/schema";
import { eq, isNull, and } from "drizzle-orm";
import { activePositions, refreshQuotes } from "./quotes";
import { quoteFallbacks } from "./quote-provider";
import { refreshNews } from "./news";

console.log("[boot] finance/quotes-cron.ts: all imports resolved");

const TICK_MINUTES = 5;
const QUIET_MINUTES = 60;
/** A rate limit waits 15 min, then 30, 60, at most 2 h; a clean tick starts over. */
const BACKOFF_STEPS_MINUTES = [15, 30, 60, 120];
/** Pause between two securities of one tick. */
const PACE_MS = 1_000;

/** Whether a German exchange trades at this moment (Berlin time, weekdays 8–22). */
export function marketsOpen(now: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Berlin",
    weekday: "short",
    hour: "numeric",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  if (weekday === "Sat" || weekday === "Sun") return false;
  return hour >= 8 && hour < 22;
}

let backoffUntil: Date | null = null;
let backoffStep = 0;

/** The wait after the n-th rate limit in a row (n from 0). */
export function backoffMinutes(step: number): number {
  return BACKOFF_STEPS_MINUTES[Math.min(step, BACKOFF_STEPS_MINUTES.length - 1)]!;
}

/**
 * When the next tick fires: after a rate limit at the end of the backoff,
 * else in five minutes while markets trade and in an hour otherwise. The
 * cadence lives here, in the schedule, so that a run started by hand
 * (the admin's "run now") always runs.
 */
export function nextQuoteTick(after: Date, backoff: Date | null): Date {
  if (backoff && backoff > after) return backoff;
  return new Date(after.getTime() + (marketsOpen(after) ? TICK_MINUTES : QUIET_MINUTES) * 60_000);
}

export async function openDepotIds(): Promise<number[]> {
  const rows = await db
    .select({ id: financeAccount.id })
    .from(financeAccount)
    .innerJoin(financeAccountType, eq(financeAccountType.id, financeAccount.type_id))
    .where(and(eq(financeAccountType.kind, "depot"), isNull(financeAccount.closed_at)));
  return rows.map((r) => r.id);
}

/** How long a fallback that refuses is left alone. */
const FALLBACK_BACKOFF_MINUTES = 30;
const fallbackBackoff = new Map<string, Date>();
/** A fallback is asked at most this often: the unofficial sources are spared. */
const FALLBACK_INTERVAL_MINUTES = 60;
const fallbackLastRun = new Map<string, Date>();

/**
 * While the installed provider refuses, the next provider that does not
 * refuse takes the tick, so prices keep coming; the installed one is
 * tried again when its backoff ends.
 */
async function runFallback(now: Date): Promise<void> {
  for (const provider of quoteFallbacks()) {
    const until = fallbackBackoff.get(provider.name);
    if (until && now < until) continue;
    const last = fallbackLastRun.get(provider.name);
    if (last && now.getTime() - last.getTime() < FALLBACK_INTERVAL_MINUTES * 60_000) continue;
    fallbackLastRun.set(provider.name, now);
    const stats = await refreshQuotes(await activePositions(await openDepotIds()), now, { paceMs: PACE_MS, provider });
    if (stats.rate_limited) {
      fallbackBackoff.set(provider.name, new Date(now.getTime() + FALLBACK_BACKOFF_MINUTES * 60_000));
      log.warn("fallback quote provider rate limited too", { provider: provider.name, minutes: FALLBACK_BACKOFF_MINUTES });
      continue;
    }
    fallbackBackoff.delete(provider.name);
    log.info("quotes taken from the fallback provider", { provider: provider.name, points: stats.points });
    return;
  }
}

export async function refreshQuotesTick(now = new Date()): Promise<void> {
  if (backoffUntil && now < backoffUntil) {
    log.info("quote refresh: the provider asked to wait", { until: backoffUntil.toISOString(), fallbacks: quoteFallbacks().length });
    await runFallback(now);
    return;
  }
  const stats = await refreshQuotes(await activePositions(await openDepotIds()), now, { paceMs: PACE_MS });
  if (stats.rate_limited) {
    const minutes = backoffMinutes(backoffStep++);
    backoffUntil = new Date(now.getTime() + minutes * 60_000);
    log.warn("quote provider rate limited; next try later", { minutes, until: backoffUntil.toISOString() });
    await runFallback(now);
  } else {
    backoffUntil = null;
    backoffStep = 0;
  }
}

/** For tests: forget a backoff. */
export function resetQuoteBackoff(): void {
  backoffUntil = null;
  backoffStep = 0;
  fallbackBackoff.clear();
  fallbackLastRun.clear();
}

schedule({
  name: "finance-quotes-refresh",
  description: "Fetch current prices of the securities the depots hold",
  service: "finance",
  scheduleLabel: `every ${TICK_MINUTES}m while markets trade, hourly otherwise`,
  // With a fallback the cadence stays: the ticks during the backoff are the fallback's.
  nextFire: (after) => nextQuoteTick(after, quoteFallbacks().length > 0 ? null : backoffUntil),
  run: () => refreshQuotesTick(),
});

schedule({
  name: "finance-news-refresh",
  description: "Fetch news about the held equities within the news provider's daily budget",
  service: "finance",
  scheduleLabel: "every 1h",
  nextFire: everyMs(60 * 60_000),
  run: async () => {
    await refreshNews(await activePositions(await openDepotIds()));
  },
});
