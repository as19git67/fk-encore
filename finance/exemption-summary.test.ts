/** Orders against the saver's allowance (#1549, stage 1). Data is synthetic. */

import { describe, it, expect } from "vitest";

import { allowanceFor, summarizeOrders, validIn, type SummaryOrder } from "./exemption-summary";
import { householdOf } from "./tax-household";

const ALLOWANCES = [
  { valid_from_tax_year: 2009, single_cents: 80100, joint_cents: 160200 },
  { valid_from_tax_year: 2023, single_cents: 100000, joint_cents: 200000 },
];

let next = 1;
function order(p: Partial<SummaryOrder> & Pick<SummaryOrder, "bank_name" | "owner" | "amount_cents">): SummaryOrder {
  return { id: next++, valid_from_tax_year: 2020, valid_to_tax_year: null, ...p };
}

describe("allowanceFor", () => {
  it("takes the newest row in force for the year", () => {
    expect(allowanceFor(ALLOWANCES, 2022)?.single_cents).toBe(80100);
    expect(allowanceFor(ALLOWANCES, 2023)?.joint_cents).toBe(200000);
    expect(allowanceFor(ALLOWANCES, 2030)?.valid_from_tax_year).toBe(2023);
    expect(allowanceFor(ALLOWANCES, 2005)).toBeNull();
  });
});

describe("validIn", () => {
  it("counts the first and last year of the span", () => {
    const o = { valid_from_tax_year: 2023, valid_to_tax_year: 2024 };
    expect([2022, 2023, 2024, 2025].map((y) => validIn(o, y))).toEqual([false, true, true, false]);
    expect(validIn({ valid_from_tax_year: 2023, valid_to_tax_year: null }, 2040)).toBe(true);
  });
});

describe("householdOf", () => {
  const self = { relation_kind: "self", full_name: "Max Muster", own_tax_return_from_tax_year: null };
  const spouse = { relation_kind: "spouse", full_name: "Erika Muster", own_tax_return_from_tax_year: null };

  it("is joint when the settings say so, or unset with a spouse who files no own return", () => {
    expect(householdOf(2025, "zusammen", [self]).joint).toBe(true);
    expect(householdOf(2025, "unknown", [self, spouse]).joint).toBe(true);
    expect(householdOf(2025, "einzeln", [self, spouse]).joint).toBe(false);
    expect(householdOf(2025, "unknown", [self]).joint).toBe(false);
  });

  it("is single per person once the spouse files their own return", () => {
    const own = { ...spouse, own_tax_return_from_tax_year: 2024 };
    expect(householdOf(2023, "unknown", [self, own]).joint).toBe(true);
    const h = householdOf(2024, "unknown", [self, own]);
    expect(h.joint).toBe(false);
    expect(h.persons.map((p) => p.role)).toEqual(["self", "spouse"]);
  });
});

describe("summarizeOrders", () => {
  const joint = householdOf(2025, "zusammen", []);
  const single = householdOf(2025, "einzeln", [{ relation_kind: "spouse", full_name: "Erika Muster", own_tax_return_from_tax_year: null }]);
  const alone = householdOf(2025, "unknown", []);

  it("sums all orders of the year against the joint allowance, grouped by bank", () => {
    const s = summarizeOrders(2025, joint, ALLOWANCES, [
      order({ bank_name: "Beispielbank", owner: "joint", amount_cents: 120000 }),
      order({ bank_name: "beispielbank ", owner: "self", amount_cents: 10000, valid_from_tax_year: 2026 }),
      order({ bank_name: "Musterbank", owner: "self", amount_cents: 50000 }),
      order({ bank_name: "Altbank", owner: "joint", amount_cents: 30000, valid_to_tax_year: 2024 }),
    ]);
    expect(s.pools).toEqual([{ key: "joint", limit_cents: 200000, used_cents: 170000, remaining_cents: 30000, order_ids: [expect.any(Number), expect.any(Number)] }]);
    expect(s.banks.map((b) => [b.bank_name, b.amount_cents])).toEqual([["Beispielbank", 120000], ["Musterbank", 50000]]);
    expect(s.warnings).toEqual([]);
    expect(s.remaining_cents).toBe(30000);
  });

  it("warns when the orders run over the allowance", () => {
    const s = summarizeOrders(2025, alone, ALLOWANCES, [
      order({ bank_name: "Beispielbank", owner: "self", amount_cents: 80000 }),
      order({ bank_name: "Musterbank", owner: "self", amount_cents: 30000 }),
    ]);
    expect(s.pools.map((p) => [p.key, p.remaining_cents])).toEqual([["self", -10000]]);
    expect(s.warnings.map((w) => w.code)).toEqual(["over_allowance"]);
    expect(s.warnings[0].message).toContain("100,00 €");
  });

  it("keeps one pool per person when assessed separately and flags a joint order", () => {
    const s = summarizeOrders(2025, single, ALLOWANCES, [
      order({ bank_name: "Beispielbank", owner: "self", amount_cents: 100000 }),
      order({ bank_name: "Musterbank", owner: "spouse", amount_cents: 40000 }),
      order({ bank_name: "Musterbank", owner: "joint", amount_cents: 20000 }),
    ]);
    expect(s.pools.map((p) => [p.key, p.used_cents, p.remaining_cents])).toEqual([["self", 100000, 0], ["spouse", 40000, 60000]]);
    expect(s.warnings.map((w) => w.code)).toEqual(["joint_without_joint_assessment"]);
    expect(s.limit_cents).toBe(200000);
  });

  it("flags a spouse's order without a spouse and two orders of one person at one bank", () => {
    const s = summarizeOrders(2025, alone, ALLOWANCES, [
      order({ bank_name: "Beispielbank", owner: "self", amount_cents: 10000 }),
      order({ bank_name: "Beispielbank", owner: "self", amount_cents: 20000 }),
      order({ bank_name: "Musterbank", owner: "spouse", amount_cents: 5000 }),
    ]);
    expect(s.warnings.map((w) => w.code).sort()).toEqual(["duplicate_order", "spouse_without_spouse"]);
  });

  it("says when no allowance is known for the year", () => {
    const s = summarizeOrders(2005, alone, ALLOWANCES, []);
    expect(s.allowance).toBeNull();
    expect(s.warnings.map((w) => w.code)).toEqual(["no_allowance"]);
  });
});
