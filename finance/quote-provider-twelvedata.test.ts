import { describe, expect, it } from "vitest";

import {
  createTwelveDataProvider,
  parseQuote,
  parseSeries,
  pickTwelveDataSymbol,
  splitSymbol,
} from "./quote-provider-twelvedata";
import { QuoteRateLimitedError } from "./quote-provider";

describe("twelvedata parsing", () => {
  it("prefers a German listing and keeps the venue in the symbol", () => {
    const picked = pickTwelveDataSymbol([
      { symbol: "ABC", mic_code: "XNGS", exchange: "NASDAQ", currency: "USD", instrument_type: "Common Stock" },
      { symbol: "ABC", mic_code: "XETR", exchange: "XETR", currency: "EUR", instrument_type: "Common Stock" },
    ]);
    expect(picked?.symbol).toBe("ABC:XETR");
    expect(picked?.securityType).toBe("equity");
    expect(splitSymbol("ABC:XETR")).toEqual({ ticker: "ABC", mic: "XETR" });
    expect(splitSymbol("ABC")).toEqual({ ticker: "ABC", mic: null });
  });

  it("returns null for an empty search", () => {
    expect(pickTwelveDataSymbol([])).toBeNull();
  });

  it("reads a daily series oldest first and skips broken bars", () => {
    const s = parseSeries(
      [
        { datetime: "2026-12-17", close: "10.5" },
        { datetime: "2026-12-16", close: "10.25" },
        { datetime: "2026-12-15", close: "x" },
      ],
      "ABC:XETR",
      "EUR",
    );
    expect(s.points.map((p) => p.price)).toEqual([10.25, 10.5]);
  });

  it("reads a quote and tolerates a missing price", () => {
    expect(parseQuote({ timestamp: 1_766_000_000, close: "12.5", currency: "EUR" }, "A", null).points[0]?.price).toBe(12.5);
    expect(parseQuote({}, "A", null).points).toEqual([]);
  });
});

describe("twelvedata budget", () => {
  it("refuses as a rate limit once the day's calls are spent, without touching the network", async () => {
    const p = createTwelveDataProvider("k", { dailyCalls: 0, minIntervalMs: 0 });
    await expect(p.history("ABC:XETR", "intraday")).rejects.toBeInstanceOf(QuoteRateLimitedError);
    expect(p.usage().used).toBe(0);
  });
});
