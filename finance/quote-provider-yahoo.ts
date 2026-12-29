/**
 * Yahoo Finance as a quote provider.
 *
 * Yahoo has no public API; what everybody uses are the JSON endpoints
 * behind its website. They cost nothing, know German exchanges and funds,
 * and are delayed by about fifteen minutes. They also change without
 * notice, want a consent cookie and a crumb (see below), and answer 429
 * when asked too often. The service calls once per security and tick; a
 * 429 that a fresh session does not cure ends the tick, and the next one
 * waits for the backoff.
 *
 * Parsing is kept in pure functions so the shapes can be tested without
 * the network.
 */

import log from "encore.dev/log";

import {
  QuoteRateLimitedError,
  type HistoryRange,
  type QuoteProvider,
  type QuoteSeries,
  type QuoteSymbol,
  type SecurityType,
} from "./quote-provider";

const SEARCH_URL = "https://query2.finance.yahoo.com/v1/finance/search";
const CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
/** Yahoo refuses requests without a browser-like agent. */
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const TIMEOUT_MS = 15_000;

/**
 * German venues in the order a depot here prefers them: Xetra, then
 * Frankfurt (where Yahoo lists most funds), then the regional exchanges.
 */
const EXCHANGE_PREFERENCE = ["GER", "FRA", "STU", "MUN", "DUS", "HAM", "BER", "HAN"];

interface SearchQuote {
  symbol?: string;
  exchange?: string;
  exchDisp?: string;
  longname?: string;
  shortname?: string;
  quoteType?: string;
}

/** The best of the search's matches: a German listing first, else the first match. */
export function pickSymbol(quotes: SearchQuote[]): QuoteSymbol | null {
  const usable = quotes.filter((q) => q.symbol && q.quoteType !== "OPTION" && q.quoteType !== "FUTURE");
  if (usable.length === 0) return null;
  const ranked = [...usable].sort((a, b) => rank(a) - rank(b));
  const q = ranked[0]!;
  return {
    symbol: q.symbol!,
    name: q.longname ?? q.shortname ?? null,
    exchange: q.exchange ?? null,
    currency: null,
    securityType: yahooSecurityType(q.quoteType),
  };
}

/** Yahoo's quoteType as a security type. */
export function yahooSecurityType(quoteType: string | undefined): SecurityType | null {
  switch ((quoteType ?? "").toUpperCase()) {
    case "": return null;
    case "EQUITY": return "equity";
    case "ETF": return "etf";
    case "MUTUALFUND": return "fund";
    default: return "other";
  }
}

function rank(q: SearchQuote): number {
  const i = EXCHANGE_PREFERENCE.indexOf(q.exchange ?? "");
  return i === -1 ? EXCHANGE_PREFERENCE.length : i;
}

interface ChartResponse {
  chart?: {
    result?: Array<{
      meta?: { currency?: string; symbol?: string; regularMarketPrice?: number; regularMarketTime?: number };
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: Array<number | null> }> };
    }> | null;
    error?: { code?: string; description?: string } | null;
  };
}

/**
 * The series of a chart answer. Missing closes (a minute without a
 * trade) are skipped. The latest regular price is appended when it is
 * newer than the last bar, so a quote between bars is not lost.
 */
export function parseChart(body: ChartResponse, symbol: string): QuoteSeries {
  const err = body.chart?.error;
  if (err) throw new Error(`yahoo chart ${symbol}: ${err.code ?? "error"} ${err.description ?? ""}`.trim());
  const result = body.chart?.result?.[0];
  if (!result) throw new Error(`yahoo chart ${symbol}: empty answer`);
  const stamps = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const points = [];
  for (let i = 0; i < stamps.length; i++) {
    const price = closes[i];
    if (price === null || price === undefined || !Number.isFinite(price)) continue;
    points.push({ at: new Date(stamps[i]! * 1000).toISOString(), price });
  }
  const meta = result.meta;
  if (meta?.regularMarketPrice !== undefined && meta.regularMarketTime !== undefined) {
    const last = stamps[stamps.length - 1] ?? 0;
    if (meta.regularMarketTime > last && Number.isFinite(meta.regularMarketPrice)) {
      points.push({ at: new Date(meta.regularMarketTime * 1000).toISOString(), price: meta.regularMarketPrice });
    }
  }
  return { symbol, currency: meta?.currency ?? null, points };
}

const RANGE_PARAMS: Record<HistoryRange, string> = {
  intraday: "range=1d&interval=5m",
  recent_days: "range=1mo&interval=1d",
  backfill: "range=5y&interval=1d",
};

/**
 * Yahoo answers the search (and some other endpoints) with 429 unless the
 * request carries a consent cookie and the "crumb" that goes with it —
 * whatever the request rate. The cookie comes from any page of
 * fc.yahoo.com (a 404 that still sets it), the crumb from getcrumb with
 * that cookie. Both are kept for a while and renewed once when a request
 * is refused; a refusal after that is a real rate limit.
 */
const COOKIE_URL = "https://fc.yahoo.com/";
const CRUMB_URL = "https://query1.finance.yahoo.com/v1/test/getcrumb";
const SESSION_TTL_MS = 60 * 60_000;

interface Session {
  cookie: string;
  crumb: string;
  at: number;
}

let session: Session | null = null;

function headers(cookie?: string): Record<string, string> {
  const h: Record<string, string> = { "User-Agent": USER_AGENT, Accept: "application/json, text/plain, */*" };
  if (cookie) h.Cookie = cookie;
  return h;
}

/** The cookie names of a set-cookie list, joined for a Cookie header. */
export function cookieHeader(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(";")[0]!.trim())
    .filter((c) => c.length > 0)
    .join("; ");
}

async function openSession(): Promise<Session> {
  const page = await fetch(COOKIE_URL, { headers: headers(), redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const cookie = cookieHeader(page.headers.getSetCookie());
  if (!cookie) throw new Error("yahoo: no consent cookie received");
  const res = await fetch(CRUMB_URL, { headers: headers(cookie), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 429) throw new QuoteRateLimitedError();
  if (!res.ok) throw new Error(`yahoo ${res.status} for the crumb`);
  const crumb = (await res.text()).trim();
  if (!crumb || crumb.includes("<")) throw new Error("yahoo: no crumb received");
  return { cookie, crumb, at: Date.now() };
}

async function currentSession(renew = false): Promise<Session> {
  if (!renew && session && Date.now() - session.at < SESSION_TTL_MS) return session;
  session = await openSession();
  return session;
}

/** For tests: forget the session, or install one. */
export function setYahooSession(s: Session | null): void {
  session = s;
}

/**
 * After a refusal Yahoo is left alone for this long: asking again only
 * extends the block, and a tick every five minutes is what earned it.
 */
const COOL_DOWN_MS = 6 * 60 * 60_000;
/** Two requests at least this far apart. */
let minGapMs = 1_500;

let blockedUntil = 0;
let lastRequestAt = 0;

/** For tests: lift the cool-down and set the gap between requests. */
export function resetYahooCoolDown(gapMs = 1_500): void {
  blockedUntil = 0;
  lastRequestAt = 0;
  minGapMs = gapMs;
}

async function politely(): Promise<void> {
  const wait = lastRequestAt + minGapMs - Date.now();
  lastRequestAt = Math.max(Date.now(), lastRequestAt + minGapMs);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

/**
 * A plain request first, like the one anybody can make from a shell: the
 * chart endpoint answers it without cookie or crumb, and the crumb request
 * is the one Yahoo refuses first. Only a refusal (401/429) opens a session
 * and asks once more with it; a refusal after that starts the cool-down.
 */
async function getJson(url: string, opts: { coolDown?: boolean } = {}): Promise<unknown> {
  // Which kind of call it is, for the log; the query (an ISIN) stays out of it.
  const kind = url.includes("/search") ? "search" : "chart";
  if (Date.now() < blockedUntil) {
    log.info("yahoo is in its cool-down, no request", { kind, until: new Date(blockedUntil).toISOString() });
    throw new QuoteRateLimitedError("yahoo is in its cool-down after a refusal");
  }
  // Plain; with the kept session; with a fresh one when the kept one was refused.
  const kept = session && Date.now() - session.at < SESSION_TTL_MS;
  const tries: Array<"plain" | "kept" | "fresh"> = kept ? ["plain", "kept", "fresh"] : ["plain", "fresh"];
  const refused: string[] = [];
  for (const how of tries) {
    let s: Session | null = null;
    if (how !== "plain") {
      try {
        s = await currentSession(how === "fresh");
      } catch (err) {
        // No cookie or crumb to be had counts as a refusal, like a 429 on the call itself.
        refused.push(`${how}:${(err as Error).message}`);
        continue;
      }
    }
    await politely();
    const res = await fetch(s ? `${url}&crumb=${encodeURIComponent(s.crumb)}` : url, {
      headers: headers(s?.cookie),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 429 || res.status === 401) {
      refused.push(`${how}:${res.status}`);
      continue;
    }
    if (!res.ok) throw new Error(`yahoo ${res.status} for ${kind}`);
    return res.json();
  }
  log.warn("yahoo refused the request", { kind, attempts: refused.join(","), cool_down: opts.coolDown !== false });
  // A refused search does not start the cool-down: the chart may still answer.
  if (opts.coolDown !== false) blockedUntil = Date.now() + COOL_DOWN_MS;
  throw new QuoteRateLimitedError();
}

/**
 * The symbol Yahoo itself gives an ISIN: its chart endpoint takes an ISIN
 * in place of a ticker and names the ticker in `meta.symbol`. A plain
 * request, like the one that gets through from a shell. Yahoo picks the
 * listing, so this is the way out when the search is refused, not the
 * first choice (the search prefers a German listing).
 */
async function symbolFromChart(isin: string): Promise<QuoteSymbol | null> {
  const body = (await getJson(`${CHART_URL}/${encodeURIComponent(isin)}?range=1d&interval=1d`)) as ChartResponse;
  const meta = body.chart?.result?.[0]?.meta as { symbol?: string; currency?: string; instrumentType?: string } | undefined;
  if (!meta?.symbol) return null;
  return {
    symbol: meta.symbol,
    name: null,
    exchange: null,
    currency: meta.currency ?? null,
    securityType: yahooSecurityType(meta.instrumentType),
  };
}

export const yahooQuoteProvider: QuoteProvider = {
  name: "yahoo",

  async resolve(id) {
    // The ISIN finds the security exactly; a WKN only sometimes. The name
    // is a last resort that may find a namesake, so it is not tried.
    for (const q of [id.isin, id.wkn]) {
      if (!q) continue;
      const url = `${SEARCH_URL}?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0`;
      try {
        const body = (await getJson(url, { coolDown: false })) as { quotes?: SearchQuote[] };
        const picked = pickSymbol(body.quotes ?? []);
        if (picked) return picked;
      } catch (err) {
        if (!(err instanceof QuoteRateLimitedError) || !id.isin || q !== id.isin) throw err;
        // The search is refused: ask the chart endpoint for the ISIN instead.
        const viaChart = await symbolFromChart(id.isin);
        if (viaChart) return viaChart;
      }
    }
    return null;
  },

  async history(symbol, range) {
    const url = `${CHART_URL}/${encodeURIComponent(symbol)}?${RANGE_PARAMS[range]}&includePrePost=false`;
    const body = (await getJson(url)) as ChartResponse;
    return parseChart(body, symbol);
  },
};
