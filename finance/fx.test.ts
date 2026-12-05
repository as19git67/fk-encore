import { describe, expect, it } from "vitest";

import { FxRates, parseEcbXml } from "./fx";
import { toEuroInputs } from "./portfolio-fx";
import type { DepotTxRow, HoldingRow } from "./portfolio";

// Synthetic rates, made up for the tests.
const RATES = new FxRates([
  { currency: "USD", day: "2024-01-10", per_eur: 1.25 },
  { currency: "USD", day: "2024-06-14", per_eur: 1.0 },
  { currency: "XYZ", day: "2020-01-01", per_eur: 2 },
]);

describe("FxRates", () => {
  it("is 1 for the euro and takes the newest rate on or before the day", () => {
    const r = new FxRates([{ currency: "USD", day: "2024-06-14", per_eur: 1.25 }]);
    expect(r.perEur("EUR", "2024-06-15")).toBe(1);
    expect(r.perEur(null, "2024-06-15")).toBe(1);
    // A weekend uses Friday's rate.
    expect(r.perEur("usd", "2024-06-16")).toBe(1.25);
    expect(r.toEur(125, "USD", "2024-06-14")).toBeCloseTo(100, 8);
  });

  it("has no rate before the first one or after a gap of more than a week, and says so", () => {
    const r = new FxRates([{ currency: "USD", day: "2024-06-14", per_eur: 1.25 }]);
    expect(r.perEur("USD", "2024-06-13")).toBeNull();
    expect(r.perEur("USD", "2024-06-30")).toBeNull();
    expect(r.perEur("USD", "2024-06-30")).toBeNull();
    expect(r.missing).toEqual([
      { currency: "USD", day: "2024-06-13" },
      { currency: "USD", day: "2024-06-30" },
    ]);
  });
});

describe("parseEcbXml", () => {
  it("reads every day and currency", () => {
    const xml = `<?xml version="1.0"?><gesmes:Envelope><Cube>
      <Cube time="2024-06-14"><Cube currency="USD" rate="1.0700"/><Cube currency="CHF" rate="0.9550"/></Cube>
      <Cube time="2024-06-13"><Cube currency="USD" rate="1.0800"/></Cube>
    </Cube></gesmes:Envelope>`;
    expect(parseEcbXml(xml)).toEqual([
      { currency: "USD", day: "2024-06-14", per_eur: 1.07 },
      { currency: "CHF", day: "2024-06-14", per_eur: 0.955 },
      { currency: "USD", day: "2024-06-13", per_eur: 1.08 },
    ]);
  });
});

function txRow(p: Partial<DepotTxRow>): DepotTxRow {
  return {
    id: 1,
    account_id: 7,
    isin: "US0000000001",
    wkn: null,
    name: "Beispiel Inc.",
    kind: "buy",
    executed_at: "2024-01-10",
    amount: "10",
    price: "50",
    gross_amount: "500",
    fees: "5",
    tax: null,
    net_amount: "-505",
    currency: null,
    source: "manual",
    linked_transaction_id: null,
    note: null,
    ...p,
  };
}

function holdingRow(p: Partial<HoldingRow>): HoldingRow {
  return {
    account_id: 7,
    as_of: "2024-06-14",
    isin: "US0000000001",
    wkn: null,
    name: "Beispiel Inc.",
    amount: "10",
    price: "60",
    value: "600",
    currency: null,
    acquisition_price: "50.5",
    ...p,
  };
}

describe("toEuroInputs", () => {
  const depots = [
    { id: 7, currency_code: "USD" },
    { id: 8, currency_code: "EUR" },
  ];

  it("converts cost at the transaction day and value at the snapshot day", () => {
    const out = toEuroInputs(depots, [holdingRow({})], [txRow({})], new Map(), RATES);
    expect(out.converted).toBe(true);
    const t = out.txs[0]!;
    expect(t.currency).toBe("EUR");
    expect(t.net_amount).toBe("-404.00");
    expect(t.price).toBe("40.000000");
    expect(t.amount).toBe("10");
    const h = out.holdings[0]!;
    expect(h.value).toBe("600.00");
    expect(h.fx_converted).toBe(true);
  });

  it("leaves euro rows untouched", () => {
    const tx = txRow({ account_id: 8 });
    const out = toEuroInputs(depots, [], [tx], new Map(), RATES);
    expect(out.txs[0]).toBe(tx);
    expect(out.converted).toBe(false);
  });

  it("drops the amounts of a row without a rate and lists the missing rate", () => {
    const out = toEuroInputs(depots, [], [txRow({ executed_at: "2023-01-05" })], new Map(), RATES);
    expect(out.txs[0]!.net_amount).toBeNull();
    expect(out.txs[0]!.amount).toBe("10");
    expect(out.missing).toEqual([{ currency: "USD", day: "2023-01-05" }]);
  });

  it("converts a quote at its day", () => {
    const out = toEuroInputs(depots, [], [], new Map([["US0000000001", { at: "2024-06-14T15:00:00Z", price: 70, currency: "USD" }]]), RATES);
    expect(out.quotes.get("US0000000001")).toEqual({ at: "2024-06-14T15:00:00Z", price: 70, currency: "EUR" });
  });
});
