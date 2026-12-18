/**
 * Twelve Data as a quote provider.
 *
 * A documented API with a key (secret `TwelveDataApiKey`, env
 * `TWELVE_DATA_API_KEY`), sent only as the `apikey` URL parameter. The free
 * plan allows 8 credits a minute and 800 a day; one symbol in a search, a
 * quote or a series costs one credit. The provider therefore keeps its own
 * books: it spaces calls so a minute never sees more than eight, and it
 * stops (as a rate limit, so the service backs off and a fallback takes
 * over) once the day's budget is spent. The budget counts from midnight UTC,
 * which is when Twelve Data resets it.
 *
 * The free plan covers mainly US listings; other exchanges need a higher
 * plan, and an error saying so is treated as "no symbol" for that security.
 *
 * The provider's symbol is `TICKER:MIC` ("ABC:XNGS"). Parsing is in pure
 * functions so the shapes can be tested without the network.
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

const BASE_URL = "https://api.twelvedata.com";
const TIMEOUT_MS = 15_000;
/** 8 credits a minute, with a little room. */
const MIN_INTERVAL_MS = 7_700;
const DEFAULT_DAILY_CALLS = 780;

/** German venues first when the search lists several. */
const MIC_PREFERENCE = ["XETR", "XFRA", "XSTU", "XMUN", "XDUS", "XHAM", "XBER"];

interface SearchHit {
  symbol?: string;
  instrument_name?: string;
  exchange?: string;
  mic_code?: string;
  instrument_type?: string;
  currency?: string;
}

/** Twelve Data's type names as a security type. */
export function twelveDataSecurityType(type: string | undefined): SecurityType | null {
  const t = (type ?? "").toLowerCase();
  if (!t) return null;
  if (t.includes("common stock") || t === "stock" || t.includes("depositary")) return "equity";
  if (t === "etf") return "etf";
  if (t.includes("fund")) return "fund";
  return "other";
}

/** `TICKER:MIC` into its parts. */
export function splitSymbol(symbol: string): { ticker: string; mic: string | null } {
  const i = symbol.lastIndexOf(":");
  return i === -1 ? { ticker: symbol, mic: null } : { ticker: symbol.slice(0, i), mic: symbol.slice(i + 1) || null };
}

/** The best of a search's hits: a German listing first, else the first one. */
export function pickTwelveDataSymbol(hits: SearchHit[]): QuoteSymbol | null {
  const usable = hits.filter((h) => h.symbol);
  if (usable.length === 0) return null;
  const rank = (h: SearchHit) => {
    const i = MIC_PREFERENCE.indexOf((h.mic_code ?? "").toUpperCase());
    return i === -1 ? MIC_PREFERENCE.length : i;
  };
  const h = [...usable].sort((a, b) => rank(a) - rank(b))[0]!;
  return {
    symbol: h.mic_code ? `${h.symbol}:${h.mic_code}` : h.symbol!,
    name: h.instrument_name ?? null,
    exchange: h.exchange ?? h.mic_code ?? null,
    currency: h.currency ?? null,
    securityType: twelveDataSecurityType(h.instrument_type),
  };
}

interface Bar {
  datetime?: string;
  close?: string | number;
}

/** A daily series; a bar is dated at the day's close (16:30 UTC). */
export function parseSeries(values: Bar[], symbol: string, currency: string | null): QuoteSeries {
  const points = [];
  for (const b of values) {
    const price = typeof b.close === "number" ? b.close : Number(b.close);
    if (!b.datetime || !Number.isFinite(price)) continue;
    const day = b.datetime.slice(0, 10);
    points.push({ at: `${day}T16:30:00.000Z`, price });
  }
  return { symbol, currency, points: points.sort((a, b) => a.at.localeCompare(b.at)) };
}

interface Quote {
  timestamp?: number | string;
  close?: string | number;
  currency?: string;
}

/** The last price as a one-point series; empty when the answer has no price. */
export function parseQuote(body: Quote, symbol: string, currency: string | null): QuoteSeries {
  const ts = Number(body.timestamp);
  const price = Number(body.close);
  const cur = body.currency ?? currency;
  if (!Number.isFinite(ts) || !Number.isFinite(price) || ts <= 0) return { symbol, currency: cur, points: [] };
  return { symbol, currency: cur, points: [{ at: new Date(ts * 1000).toISOString(), price }] };
}

export interface TwelveDataProvider extends QuoteProvider {
  readonly name: "twelvedata";
  /** Calls made today (UTC) and the day's budget. */
  usage(): { day: string; used: number; limit: number };
}

/** An error Twelve Data reports in the body, with or without an HTTP error status. */
interface ApiError {
  code?: number;
  status?: string;
  message?: string;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function createTwelveDataProvider(
  key: string,
  opts: { dailyCalls?: number; minIntervalMs?: number; now?: () => Date } = {},
): TwelveDataProvider {
  const limit = opts.dailyCalls ?? DEFAULT_DAILY_CALLS;
  const interval = opts.minIntervalMs ?? MIN_INTERVAL_MS;
  const now = opts.now ?? (() => new Date());
  let day = isoDay(now());
  let used = 0;
  let nextSlot = 0;
  let queue: Promise<unknown> = Promise.resolve();

  /** Count one call against today's budget, or refuse. */
  function spend(): void {
    const today = isoDay(now());
    if (today !== day) {
      day = today;
      used = 0;
    }
    if (used >= limit) throw new QuoteRateLimitedError(`twelvedata daily budget of ${limit} calls is spent`);
    used++;
    if (used % 50 === 0 || used === limit) log.info("twelvedata calls today", { used, limit });
  }

  /** One call at a time, at least `interval` apart. */
  function paced<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const wait = nextSlot - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      nextSlot = Date.now() + interval;
      return job();
    });
    queue = run.catch(() => undefined);
    return run;
  }

  async function get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    spend();
    return paced(async () => {
      const qs = new URLSearchParams({ ...params, apikey: key });
      const res = await fetch(`${BASE_URL}${path}?${qs.toString()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      let body: (Record<string, unknown> & ApiError) | null = null;
      try {
        body = (await res.json()) as Record<string, unknown> & ApiError;
      } catch {
        body = null;
      }
      const code = body?.status === "error" && typeof body.code === "number" ? body.code : res.status;
      // 429: credits for the minute or the day are spent.
      if (code === 429) throw new QuoteRateLimitedError(`twelvedata 429 for ${path}`);
      // The key stays out of every message.
      if (code === 404 || code === 400) return { status: "error", code, message: body?.message ?? "" };
      if (!res.ok || body?.status === "error") throw new Error(`twelvedata ${code} for ${path}`);
      return body ?? {};
    });
  }

  const currencies = new Map<string, string | null>();

  async function search(q: string): Promise<SearchHit[]> {
    const body = await get("/symbol_search", { symbol: q, outputsize: "20" });
    return Array.isArray(body.data) ? (body.data as SearchHit[]) : [];
  }

  return {
    name: "twelvedata",
    usage: () => ({ day, used, limit }),

    async resolve(id) {
      // The ISIN finds the security exactly when Twelve Data knows it; the name is the second try.
      for (const q of [id.isin, id.wkn, id.name]) {
        if (!q) continue;
        const picked = pickTwelveDataSymbol(await search(q));
        if (picked) {
          currencies.set(picked.symbol, picked.currency);
          return picked;
        }
        if (q === id.isin) continue;
        break;
      }
      return null;
    },

    async history(symbol, range: HistoryRange) {
      const { ticker, mic } = splitSymbol(symbol);
      const base: Record<string, string> = { symbol: ticker };
      if (mic) base.mic_code = mic;
      const currency = currencies.get(symbol) ?? null;
      if (range === "intraday") {
        const body = await get("/quote", base);
        return parseQuote(body as Quote, symbol, currency);
      }
      const body = await get("/time_series", {
        ...base,
        interval: "1day",
        outputsize: range === "backfill" ? "1300" : "30",
        order: "ASC",
      });
      const meta = body.meta as { currency?: string } | undefined;
      return parseSeries(Array.isArray(body.values) ? (body.values as Bar[]) : [], symbol, meta?.currency ?? currency);
    },
  };
}
