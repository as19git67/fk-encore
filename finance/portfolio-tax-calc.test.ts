import { describe, expect, it } from "vitest";

import { buildTaxYears, potOf, splitTax, type TaxTx } from "./portfolio-tax-calc";

let nextId = 1;
function tx(p: Partial<TaxTx> & Pick<TaxTx, "kind" | "executed_at" | "key">): TaxTx {
  return {
    id: nextId++,
    account_id: 1,
    name: null,
    amount: null,
    price: null,
    gross_amount: null,
    fees: null,
    tax: null,
    net_amount: null,
    ...p,
  };
}

const STOCK = "DE0000000001";
const FUND = "LU0000000002";
const UNKNOWN = "XS0000000003";
const KINDS = new Map<string, string | null>([
  [STOCK, "equity"],
  [FUND, "etf"],
]);

describe("potOf", () => {
  it("puts shares in the stock pot and everything else in the other pot", () => {
    expect(potOf("equity")).toEqual({ pot: "stock", guessed: false });
    expect(potOf("etf")).toEqual({ pot: "other", guessed: false });
    expect(potOf(null)).toEqual({ pot: "other", guessed: true });
  });
});

describe("splitTax", () => {
  it("splits when the single taxes add up and keeps the sign", () => {
    expect(splitTax(27.69, { kapitalertragsteuer: 25, solidaritaetszuschlag: 1.37, kirchensteuer: 1.32 })).toEqual({
      kapitalertragsteuer: 25,
      solidaritaetszuschlag: 1.37,
      kirchensteuer: 1.32,
    });
    expect(splitTax(-26.37, { kapitalertragsteuer: 25, solidaritaetszuschlag: 1.37 })).toEqual({
      kapitalertragsteuer: -25,
      solidaritaetszuschlag: -1.37,
    });
  });

  it("leaves the tax unsplit when the parts do not add up or are missing", () => {
    expect(splitTax(30, { kapitalertragsteuer: 25 })).toEqual({ unsplit: 30 });
    expect(splitTax(30, null)).toEqual({ unsplit: 30 });
  });
});

describe("buildTaxYears", () => {
  it("splits sales into the pots and offsets other losses against stock gains", () => {
    const years = buildTaxYears(
      [
        tx({ key: STOCK, kind: "buy", executed_at: "2024-01-10", amount: "10", price: "100" }),
        tx({ key: STOCK, kind: "sell", executed_at: "2024-05-10", amount: "10", gross_amount: "1500", fees: "10" }),
        tx({ key: FUND, kind: "buy", executed_at: "2024-01-10", amount: "10", price: "100" }),
        tx({ key: FUND, kind: "sell", executed_at: "2024-06-10", amount: "10", gross_amount: "800" }),
        tx({ key: FUND, kind: "dividend", executed_at: "2024-03-10", gross_amount: "50", tax: "13.19", net_amount: "36.81" }),
      ],
      KINDS,
    );
    expect(years).toHaveLength(1);
    const y = years[0]!;
    expect(y.pots.stock.gains).toBeCloseTo(490, 6);
    expect(y.pots.other.losses).toBeCloseTo(200, 6);
    expect(y.income).toBeCloseTo(50, 6);
    // 490 + (−200 + 50): the other pot's loss offsets the stock gain.
    expect(y.taxable).toBeCloseTo(340, 6);
    expect(y.carry_out).toEqual({ stock: 0, other: 0 });
    expect(y.taxes.unsplit).toBeCloseTo(13.19, 6);
  });

  it("keeps a stock loss in its pot and carries it into the next year", () => {
    const years = buildTaxYears(
      [
        tx({ key: STOCK, kind: "buy", executed_at: "2023-01-10", amount: "20", price: "100" }),
        tx({ key: STOCK, kind: "sell", executed_at: "2023-05-10", amount: "10", gross_amount: "700" }),
        tx({ key: FUND, kind: "dividend", executed_at: "2023-06-10", gross_amount: "100" }),
        tx({ key: STOCK, kind: "sell", executed_at: "2024-05-10", amount: "10", gross_amount: "1500" }),
      ],
      KINDS,
    );
    const [y2023, y2024] = years;
    // The stock loss of 300 does not touch the dividend.
    expect(y2023!.taxable).toBeCloseTo(100, 6);
    expect(y2023!.carry_out.stock).toBeCloseTo(300, 6);
    expect(y2024!.carry_in.stock).toBeCloseTo(300, 6);
    // 500 gain − 300 carried in.
    expect(y2024!.taxable).toBeCloseTo(200, 6);
    expect(y2024!.carry_out.stock).toBe(0);
  });

  it("flags a security of unknown kind and a sale of unknown cost", () => {
    const [y] = buildTaxYears(
      [
        tx({ key: UNKNOWN, kind: "in", executed_at: "2024-01-10", amount: "5" }),
        tx({ key: UNKNOWN, kind: "sell", executed_at: "2024-02-10", amount: "5", gross_amount: "500" }),
      ],
      KINDS,
    );
    expect(y!.sales[0]!.pot).toBe("other");
    expect(y!.sales[0]!.pot_guessed).toBe(true);
    expect(y!.sales[0]!.gain).toBeNull();
    expect(y!.pots.other.unknown_count).toBe(1);
    expect(y!.complete).toBe(false);
  });

  it("matches sales FIFO across several depots and splits the taxes by kind", () => {
    const sell = tx({
      key: STOCK,
      kind: "sell",
      executed_at: "2024-05-10",
      account_id: 2,
      amount: "5",
      gross_amount: "1000",
      tax: "26.38",
      net_amount: "973.62",
    });
    const [y] = buildTaxYears(
      [
        tx({ key: STOCK, kind: "buy", executed_at: "2024-01-10", account_id: 1, amount: "5", price: "10" }),
        tx({ key: STOCK, kind: "buy", executed_at: "2024-02-10", account_id: 2, amount: "5", price: "100" }),
        sell,
      ],
      KINDS,
      new Map([[sell.id, { kapitalertragsteuer: 25, solidaritaetszuschlag: 1.38 }]]),
    );
    // Depot 2's own lot, not depot 1's older one.
    expect(y!.sales[0]!.cost).toBeCloseTo(500, 6);
    expect(y!.pots.stock.gains).toBeCloseTo(500, 6);
    expect(y!.taxes.kapitalertragsteuer).toBeCloseTo(25, 6);
    expect(y!.taxes.solidaritaetszuschlag).toBeCloseTo(1.38, 6);
    expect(y!.taxes.unsplit).toBe(0);
  });
});
