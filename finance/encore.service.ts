/**
 * Service boot for the finance module.
 *
 * Side-effect imports register scheduled jobs with `lib/local-cron.ts`
 * on module load. We then call `startLocalCron()` once to arm the
 * timers. Encore.ts CronJobs themselves don't fire in our self-host
 * docker setup (no Encore Cloud control plane), so we run our own
 * scheduler — see lib/local-cron.ts.
 *
 * Architecture: documentation/finance-service-layout.md.
 */

import { Service } from "encore.dev/service";

import { startLocalCron } from "../lib/local-cron";
// Side-effect: registers DB persistence + realtime fan-out hooks for
// the scheduler before any startLocalCron() runs.
import "../lib/scheduled-jobs-hooks";
// Side-effect: attaches the shared secret to every outbound call to the
// internal Python services. See lib/internal-service-auth.ts.
import "../lib/internal-service-auth";

console.log("[boot] finance/encore.service.ts: begin");

// Side-effect imports — each module calls schedule() at top-level:
//   - statements-cron:    finance-sync-statements (5m), finance-tan-cleanup (1h)
//   - export-cron:        finance-export-snapshot (daily 03:00 UTC)
//   - tag-cleanup-cron:   finance-ai-tag-cleanup (daily 05:00 UTC)
import "./statements-cron";
import "./export-cron";
// Side-effect: starts the AI tag suggestion worker loop.
import "./tag-worker";
// Side-effect: registers the daily AI-tag cleanup cron.
import "./tag-cleanup-cron";
import "./document-match-cleanup-cron";
import "./depot-model-retry-cron";
// Side-effect: registers the monthly snapshot of the retirement forecast (#1342).
import "./forecast-snapshot-cron";
// Side-effect: registers the refresh of the held securities' quotes.
import "./quotes-cron";
import "./fx";
import { setNewsProviders, setQuoteFallbacks, setQuoteProvider, type NewsProvider } from "./quote-provider";
import { yahooQuoteProvider } from "./quote-provider-yahoo";
import { createYahooNewsProvider } from "./quote-provider-yahoo-news";
import { onvistaQuoteProvider } from "./quote-provider-onvista";
import { eodhdFromEnvironment } from "./quote-provider-eodhd-config";
import { twelveDataFromEnvironment } from "./quote-provider-twelvedata-config";


// Prices come from Onvista. Yahoo answers a server's requests with 429
// whatever the rate (it wants a browser's TLS fingerprint), so it stays
// only as a choice: FINANCE_QUOTE_PROVIDER=yahoo. EODHD serves prices when
// chosen (FINANCE_QUOTE_PROVIDER=eodhd) and its token is set. News come
// from EODHD whenever the token is set, and from Yahoo's RSS feed after it
// unless FINANCE_YAHOO_NEWS=off.
{
  const eodhd = eodhdFromEnvironment();
  const twelve = twelveDataFromEnvironment();
  const choice = process.env.FINANCE_QUOTE_PROVIDER;
  setQuoteProvider(
    choice === "eodhd" && eodhd ? eodhd : choice === "twelvedata" && twelve ? twelve : choice === "yahoo" ? yahooQuoteProvider : onvistaQuoteProvider,
  );
  // While the chosen provider refuses (429), the next one takes the tick.
  // FINANCE_QUOTE_FALLBACK: comma list of yahoo, eodhd, twelvedata, onvista; "off" for none.
  // Default: Yahoo behind Onvista, and Onvista behind a chosen other one.
  const primary = choice === "eodhd" && eodhd ? "eodhd" : choice === "twelvedata" && twelve ? "twelvedata" : choice === "yahoo" ? "yahoo" : "onvista";
  const wanted = (process.env.FINANCE_QUOTE_FALLBACK || (primary === "onvista" ? "yahoo" : "onvista"))
    .split(",").map((x) => x.trim()).filter((x) => x && x !== "off" && x !== primary);
  setQuoteFallbacks(
    wanted.flatMap((x) => (x === "yahoo" ? [yahooQuoteProvider] : x === "onvista" ? [onvistaQuoteProvider] : x === "eodhd" && eodhd ? [eodhd] : x === "twelvedata" && twelve ? [twelve] : [])),
  );
  const news: NewsProvider[] = [];
  if (eodhd) news.push(eodhd);
  if (process.env.FINANCE_YAHOO_NEWS !== "off") news.push(createYahooNewsProvider());
  setNewsProviders(news);
}

// Arm all timers registered above. Synchronous, fire-and-forget jobs
// run on their own timers from here on.
startLocalCron();

console.log("[boot] finance/encore.service.ts: registering Service");
export default new Service("finance");
console.log("[boot] finance/encore.service.ts: end");
