import { describe, expect, it } from "vitest";

import { openLotTotals, walkFifo, type FifoTx } from "./fifo";

let nextId = 1;
function tx(p: Partial<FifoTx> & Pick<FifoTx, "kind" | "executed_at">): FifoTx {
  return {
    id: nextId++,
    account_id: 1,
    amount: null,
    price: null,
    gross_amount: null,
    fees: null,
    tax: null,
    net_amount: null,
    ...p,
  };
}

describe("walkFifo", () => {
  it("matches a partial sale against the oldest lot first", () => {
    const { sales, depots } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "10", net_amount: "-1005" }),
      tx({ kind: "buy", executed_at: "2024-06-10", amount: "10", price: "150" }),
      tx({ kind: "sell", executed_at: "2025-03-01", amount: "4", gross_amount: "800", fees: "5", tax: "20", net_amount: "775" }),
    ]);
    expect(sales).toHaveLength(1);
    const s = sales[0]!;
    // 4 of the first lot, which cost 1005 with its fees: 402.
    expect(s.cost).toBeCloseTo(402, 6);
    expect(s.gain).toBeCloseTo(775 - 402, 6);
    // Before tax: gross − fees.
    expect(s.proceedsBeforeTax).toBeCloseTo(795, 6);
    expect(s.gainBeforeTax).toBeCloseTo(795 - 402, 6);
    expect(s.lots).toEqual([{ acquiredAt: "2024-01-10", quantity: 4, cost: expect.closeTo(402, 6) }]);
    const left = openLotTotals(depots.get(1));
    expect(left.quantity).toBe(16);
    expect(left.cost).toBeCloseTo(603 + 1500, 6);
  });

  it("spans several lots when a sale is larger than the oldest", () => {
    const { sales } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "5", price: "100" }),
      tx({ kind: "buy", executed_at: "2024-02-10", amount: "5", price: "200" }),
      tx({ kind: "sell", executed_at: "2024-03-10", amount: "7", net_amount: "1750" }),
    ]);
    // 5 × 100 + 2 × 200
    expect(sales[0]!.cost).toBeCloseTo(900, 6);
    expect(sales[0]!.lots.map((l) => [l.acquiredAt, l.quantity])).toEqual([
      ["2024-01-10", 5],
      ["2024-02-10", 2],
    ]);
  });

  it("sells shares bought the same day before a sale of that day", () => {
    const sell = tx({ kind: "sell", executed_at: "2024-01-10", amount: "5", net_amount: "600" });
    const buy = tx({ kind: "buy", executed_at: "2024-01-10", amount: "5", price: "100" });
    const { sales, depots } = walkFifo([sell, buy]);
    expect(sales[0]!.gain).toBeCloseTo(100, 6);
    expect(depots.get(1)!.complete).toBe(true);
  });

  it("scales the open lots on a split and keeps their cost", () => {
    const { sales, depots } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "10", price: "100" }),
      tx({ kind: "buy", executed_at: "2024-02-10", amount: "10", price: "200" }),
      // 1:2 split: twenty more shares.
      tx({ kind: "split", executed_at: "2024-05-01", amount: "20" }),
      tx({ kind: "sell", executed_at: "2024-06-01", amount: "20", net_amount: "1500" }),
    ]);
    // The first lot became 20 shares for 1000.
    expect(sales[0]!.cost).toBeCloseTo(1000, 6);
    expect(sales[0]!.lots[0]!.acquiredAt).toBe("2024-01-10");
    const left = openLotTotals(depots.get(1));
    expect(left.quantity).toBeCloseTo(20, 8);
    expect(left.cost).toBeCloseTo(2000, 6);
  });

  it("carries the lots of a transfer to the other depot", () => {
    const out = tx({ kind: "out", executed_at: "2024-04-01", account_id: 1, amount: "10" });
    // Booked by the receiving depot a few days earlier, without a price.
    const inn = tx({ kind: "in", executed_at: "2024-03-29", account_id: 2, amount: "10" });
    const { sales, depots } = walkFifo([
      tx({ kind: "buy", executed_at: "2023-01-10", account_id: 1, amount: "10", price: "50" }),
      inn,
      out,
      tx({ kind: "sell", executed_at: "2024-08-01", account_id: 2, amount: "10", net_amount: "900" }),
    ]);
    expect(sales[0]!.cost).toBeCloseTo(500, 6);
    expect(sales[0]!.lots[0]!.acquiredAt).toBe("2023-01-10");
    expect(depots.get(1)!.lots).toHaveLength(0);
    expect(depots.get(2)!.complete).toBe(true);
  });

  it("flags a transfer in without cost basis and leaves the gain unknown", () => {
    const { sales, depots } = walkFifo([
      tx({ kind: "in", executed_at: "2024-03-29", amount: "10" }),
      tx({ kind: "sell", executed_at: "2024-08-01", amount: "4", net_amount: "400" }),
    ]);
    expect(sales[0]!.cost).toBeNull();
    expect(sales[0]!.gain).toBeNull();
    expect(sales[0]!.proceeds).toBe(400);
    expect(depots.get(1)!.complete).toBe(false);
  });

  it("keeps lots per depot: a sale in one depot never consumes another's", () => {
    const { sales } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", account_id: 1, amount: "10", price: "10" }),
      tx({ kind: "buy", executed_at: "2024-02-10", account_id: 2, amount: "10", price: "20" }),
      tx({ kind: "sell", executed_at: "2024-03-10", account_id: 2, amount: "10", net_amount: "250" }),
    ]);
    expect(sales[0]!.accountId).toBe(2);
    expect(sales[0]!.cost).toBeCloseTo(200, 6);
  });

  it("marks a sale of more than was held as unknown", () => {
    const { sales, depots } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "5", price: "10" }),
      tx({ kind: "sell", executed_at: "2024-02-10", amount: "8", net_amount: "120" }),
    ]);
    expect(sales[0]!.gain).toBeNull();
    expect(depots.get(1)!.complete).toBe(false);
  });

  it("treats a corporate action as unknown", () => {
    const { depots } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "5", price: "10" }),
      tx({ kind: "corp_action", executed_at: "2024-02-10" }),
    ]);
    expect(depots.get(1)!.complete).toBe(false);
  });

  it("reads proceeds before tax from net plus tax when no gross is known", () => {
    const { sales } = walkFifo([
      tx({ kind: "buy", executed_at: "2024-01-10", amount: "1", price: "100" }),
      tx({ kind: "sell", executed_at: "2024-02-10", amount: "1", tax: "26.38", net_amount: "173.62" }),
    ]);
    expect(sales[0]!.proceedsBeforeTax).toBeCloseTo(200, 6);
    expect(sales[0]!.gainBeforeTax).toBeCloseTo(100, 6);
  });
});
