import { describe, expect, it } from "vitest";

import { buildProposal, distribute, senderMatchesBank, taxOn, type ProposalBankIn } from "./exemption-proposal";
import { householdOf, poolRate, withholdingRate } from "./tax-household";

const bank = (p: Partial<ProposalBankIn> & Pick<ProposalBankIn, "bank_name">): ProposalBankIn => ({
  pool: "joint",
  order_cents: 0,
  has_order: true,
  order_id: 1,
  order_count: 1,
  expected_cents: 0,
  incomplete: false,
  ...p,
});

describe("taxOn", () => {
  it("is 26.375 % of the overshoot and nothing below the order", () => {
    expect(taxOn(150_000, 100_000)).toBe(13_188);
    expect(taxOn(50_000, 100_000)).toBe(0);
  });

  it("takes the rate with church tax and taxes uncovered joint-account income in full", () => {
    expect(taxOn(150_000, 100_000, 0.28)).toBe(14_000);
    // 30 000 of the 150 000 are a joint account's: 120 000 − 100 000 plus 30 000 taxed.
    expect(taxOn(150_000, 100_000, 0.28, 30_000)).toBe(14_000);
    expect(taxOn(100_000, 100_000, 0.28, 30_000)).toBe(8_400);
  });
});

describe("withholdingRate and poolRate", () => {
  it("is 26.375 % without church tax and lower Kapitalertragsteuer plus church tax with it", () => {
    expect(withholdingRate(null)).toBeCloseTo(0.26375, 6);
    expect(withholdingRate(8)).toBeCloseTo(1.135 / 4.08, 6);
    expect(withholdingRate(9)).toBeCloseTo(1.145 / 4.09, 6);
  });

  it("splits a joint order half to each spouse", () => {
    const h = householdOf(2025, "zusammen", [
      { relation_kind: "self", full_name: "Max Muster", own_tax_return_from_tax_year: null, church_tax_pct: 9 },
      { relation_kind: "spouse", full_name: "Erika Muster", own_tax_return_from_tax_year: null, church_tax_pct: null },
    ]);
    expect(poolRate(h, "self")).toBeCloseTo(withholdingRate(9), 6);
    expect(poolRate(h, "spouse")).toBeCloseTo(0.26375, 6);
    expect(poolRate(h, "joint")).toBeCloseTo((withholdingRate(9) + 0.26375) / 2, 6);
  });
});

describe("distribute", () => {
  it("splits in proportion, in 10 € steps, and hands out every step", () => {
    const out = distribute(200_000, [300, 100]);
    expect(out).toEqual([150_000, 50_000]);
    const odd = distribute(200_000, [1, 1, 1]);
    expect(odd.reduce((s, x) => s + x, 0)).toBe(200_000);
    expect(odd.every((x) => x % 1000 === 0)).toBe(true);
  });

  it("gives nothing to banks without weight", () => {
    expect(distribute(100_000, [0, 5, -3])).toEqual([0, 100_000, 0]);
    expect(distribute(100_000, [0, 0])).toEqual([0, 0]);
  });
});

describe("senderMatchesBank", () => {
  it("matches when one name contains the other, letters only", () => {
    expect(senderMatchesBank("Beispielbank AG", "Beispielbank")).toBe(true);
    expect(senderMatchesBank("Musterbank eG", "Beispielbank")).toBe(false);
    expect(senderMatchesBank(null, "Beispielbank")).toBe(false);
  });
});

describe("buildProposal", () => {
  it("compares each bank and moves the allowance to where the income is", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 200_000 }],
      banks: [
        bank({ bank_name: "Beispielbank", order_cents: 150_000, expected_cents: 30_000 }),
        bank({ bank_name: "Musterbank", order_id: 2, order_cents: 50_000, expected_cents: 90_000 }),
      ],
      certificates: [],
      readings: [],
    });
    const [a, b] = p.banks;
    expect(a).toMatchObject({ delta_cents: 120_000, tax_expected_cents: 0, proposed_cents: 50_000, change_cents: -100_000 });
    expect(b).toMatchObject({ delta_cents: -40_000, tax_expected_cents: 10_550, proposed_cents: 150_000, change_cents: 100_000 });
    expect(p.tax_expected_cents).toBe(10_550);
    expect(p.tax_after_proposal_cents).toBe(0);
    expect(p.warnings.map((w) => w.code)).toEqual(["unused_allowance", "tax_expected"]);
  });

  it("proposes an order for a bank without one only above 10 €", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 100_000 }],
      banks: [
        bank({ bank_name: "A", order_cents: 100_000, expected_cents: 40_000 }),
        bank({ bank_name: "B", has_order: false, order_id: null, order_count: 0, expected_cents: 900 }),
        bank({ bank_name: "C", has_order: false, order_id: null, order_count: 0, expected_cents: 10_000 }),
      ],
      certificates: [],
      readings: [],
    });
    expect(p.banks.map((b) => b.proposed_cents)).toEqual([80_000, 0, 20_000]);
  });

  it("keeps the orders when nothing is expected and keeps pools apart", () => {
    const p = buildProposal({
      pools: [
        { key: "self", limit_cents: 100_000 },
        { key: "spouse", limit_cents: 100_000 },
      ],
      banks: [
        bank({ bank_name: "A", pool: "self", order_cents: 100_000, expected_cents: 0 }),
        bank({ bank_name: "B", pool: "spouse", order_cents: 20_000, expected_cents: 50_000 }),
      ],
      certificates: [],
      readings: [],
    });
    expect(p.banks[0].proposed_cents).toBeNull();
    expect(p.banks[1].proposed_cents).toBe(100_000);
  });

  it("flags a certificate or statements over the order and leaves unmatched certificates", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 200_000 }],
      banks: [bank({ bank_name: "Beispielbank", order_cents: 50_000, expected_cents: 40_000, incomplete: true })],
      certificates: [
        { document_id: 1, sender: "Beispielbank AG", title: "Jahressteuerbescheinigung", allowance_used_cents: 80_000, withheld_cents: 0 },
        { document_id: 2, sender: "Andere Bank", title: "Jahressteuerbescheinigung", allowance_used_cents: 1000, withheld_cents: 0 },
      ],
      readings: [{ bank_name: "Beispielbank", document_id: 3, allowance_used_cents: 60_000 }],
    });
    expect(p.banks[0].certificates.map((c) => c.document_id)).toEqual([1]);
    expect(p.unmatched_certificates.map((c) => c.document_id)).toEqual([2]);
    const codes = p.warnings.map((w) => w.code);
    expect(codes).toContain("certificate_over_order");
    expect(codes).toContain("reading_over_order");
    expect(codes).toContain("projection_incomplete");
  });

  it("asks to split by hand when a bank has several orders", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 100_000 }],
      banks: [bank({ bank_name: "A", order_id: null, order_count: 2, order_cents: 100_000, expected_cents: 50_000 })],
      certificates: [],
      readings: [],
    });
    expect(p.warnings.map((w) => w.code)).toContain("several_orders");
  });

  it("warns about a joint account at a bank with a single order and keeps its income out of the weights", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 100_000 }],
      banks: [
        bank({
          bank_name: "A",
          order_cents: 50_000,
          expected_cents: 60_000,
          rate: 0.28,
          uncovered_cents: 40_000,
          uncovered: [{ holder: "joint", holder_name: "euch beiden", labels: ["Gemeinschaftskonto"], cents: 40_000, order_owner: "Max" }],
        }),
        bank({ bank_name: "B", order_id: 2, order_cents: 50_000, expected_cents: 20_000 }),
      ],
      certificates: [],
      readings: [],
    });
    const a = p.banks[0];
    expect(a.uncovered_cents).toBe(40_000);
    expect(a.tax_expected_cents).toBe(11_200);
    // Coverable 20 000 at each bank: the allowance splits half and half.
    expect(p.banks.map((b) => b.proposed_cents)).toEqual([50_000, 50_000]);
    const w = p.warnings.find((x) => x.code === "joint_account_single_order")!;
    expect(w.message).toContain("Gemeinschaftskonto");
    expect(w.message).toContain("Max");
    expect(w.message).toContain("400,00 €");
  });

  it("warns when an account of the spouse sits at a bank whose only order is for the other spouse", () => {
    const p = buildProposal({
      pools: [{ key: "joint", limit_cents: 100_000 }],
      banks: [
        bank({
          bank_name: "A",
          order_cents: 50_000,
          expected_cents: 30_000,
          rate: 0.26375,
          uncovered_cents: 10_000,
          uncovered: [{ holder: "spouse", holder_name: "Erika", labels: ["Sparbuch"], cents: 10_000, order_owner: "Max" }],
        }),
      ],
      certificates: [],
      readings: [],
    });
    expect(p.banks[0].tax_expected_cents).toBe(Math.round(10_000 * 0.26375));
    const w = p.warnings.find((x) => x.code === "holder_not_covered")!;
    expect(w.message).toContain("Sparbuch gehört Erika");
    expect(w.message).toContain("nur für Max");
    expect(w.message).toContain("100,00 €");
  });
});
