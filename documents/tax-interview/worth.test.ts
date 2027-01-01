import { describe, expect, it } from "vitest";
import { reasonableBurden, worthHints, type WorthInput, type WorthValue } from "./worth";

const v = (key: string, owner: string, euros: number): WorthValue => ({ key, owner, cents: euros * 100 });
const input = (values: WorthValue[], over: Partial<WorthInput> = {}): WorthInput => ({
  joint: false, persons: ["self"], children: 0, values, allowance: { single: 100000, joint: 200000 }, ...over,
});
const of = (i: WorthInput, question: string, scope = "self") => worthHints(i).find((w) => w.question === question && w.scope === scope);

describe("reasonableBurden (§ 33 Abs. 3 EStG, stage by stage)", () => {
  it("charges each stage at its own rate", () => {
    // Single without children: 5 % of 15.340 € + 6 % of the rest up to 51.130 € + 7 % above.
    expect(reasonableBurden(1534000, false, 0)).toBe(76700);
    expect(reasonableBurden(4000000, false, 0)).toBe(76700 + 147960);
    expect(reasonableBurden(6000000, false, 0)).toBe(76700 + 214740 + 62090);
  });

  it("is lower for a joint return and lower still with children", () => {
    const single = reasonableBurden(4000000, false, 0);
    const joint = reasonableBurden(4000000, true, 0);
    const twoKids = reasonableBurden(4000000, true, 2);
    const threeKids = reasonableBurden(4000000, true, 3);
    expect(joint).toBeLessThan(single);
    expect(twoKids).toBeLessThan(joint);
    expect(threeKids).toBeLessThan(twoKids);
  });
});

describe("Anlage KAP", () => {
  it("pays with unused allowance while tax was withheld, and proposes ja", () => {
    const w = of(input([v("kap.ertraege", "self", 1500), v("kap.sparer_pauschbetrag", "self", 400), v("kap.kapitalertragsteuer", "self", 270)]), "kapital.gate");
    expect(w).toMatchObject({ pays: true, propose: true });
    expect(w!.reason).toContain("600 €");
  });

  it("shares the allowance between spouses", () => {
    const values = [
      v("kap.ertraege", "self", 3000), v("kap.sparer_pauschbetrag", "self", 1000), v("kap.kapitalertragsteuer", "self", 500),
      v("kap.ertraege", "spouse", 200), v("kap.sparer_pauschbetrag", "spouse", 200),
    ];
    const w = of(input(values, { joint: true, persons: ["self", "spouse"] }), "kapital.gate");
    // The spouse left 800 € of the joint 2.000 €.
    expect(w).toMatchObject({ pays: true });
    expect(w!.reason).toContain("800 €");
    // The spouse paid no tax: nothing to say either way beyond the covered income.
    expect(of(input(values, { joint: true, persons: ["self", "spouse"] }), "kapital.gate", "spouse")).toMatchObject({ pays: false, propose: false });
  });

  it("does not pay when the allowance is used up, and proposes nein", () => {
    const w = of(input([v("kap.ertraege", "self", 5000), v("kap.sparer_pauschbetrag", "self", 1000), v("kap.kapitalertragsteuer", "self", 1000)]), "kapital.gate");
    expect(w).toMatchObject({ pays: false, propose: false });
    expect(w!.reason).toContain("Günstigerprüfung");
  });

  it("pays with foreign tax or a loss certificate, whatever the allowance", () => {
    const used = [v("kap.ertraege", "self", 5000), v("kap.sparer_pauschbetrag", "self", 1000), v("kap.kapitalertragsteuer", "self", 1000)];
    expect(of(input([...used, v("kap.auslaendische_steuer", "self", 30)]), "kapital.gate")).toMatchObject({ pays: true });
    expect(of(input([...used, v("kap.verluste_aktien", "self", 400)]), "kapital.gate")).toMatchObject({ pays: true });
  });

  it("says nothing without a Beleg", () => {
    expect(of(input([]), "kapital.gate")).toBeUndefined();
  });
});

describe("further insurances (§ 10 Abs. 4 EStG)", () => {
  it("does not pay when the Basis-KV/PV uses up the cap", () => {
    const w = of(input([v("n.bruttoarbeitslohn", "self", 50000), v("vorsorge.kv_arbeitnehmer", "self", 4000), v("vorsorge.pv_arbeitnehmer", "self", 900)]), "vorsorge.weitere");
    expect(w).toMatchObject({ pays: false });
    expect(w!.reason).toContain("1.900 €");
  });

  it("names what is left below the cap", () => {
    const w = of(input([v("n.bruttoarbeitslohn", "self", 10000), v("vorsorge.kv_arbeitnehmer", "self", 800), v("vorsorge.pv_arbeitnehmer", "self", 200)]), "vorsorge.weitere");
    expect(w).toMatchObject({ pays: true });
    expect(w!.reason).toContain("900 €");
  });
});

describe("illness costs (§ 33 Abs. 3 EStG)", () => {
  const wage = v("n.bruttoarbeitslohn", "self", 41230); // 40.000 € after the Pauschbetrag

  it("does not pay below the reasonable burden", () => {
    const w = of(input([wage, v("agb.krankheitskosten", "return", 1500), v("agb.krankheitskosten_erstattung", "return", 200)]), "agb.krankheit", "return");
    expect(w).toMatchObject({ pays: false });
    expect(w!.reason).toContain("1.300 €");
    expect(w!.reason).toContain("2.247 €");
  });

  it("pays above it", () => {
    expect(of(input([wage, v("agb.krankheitskosten", "return", 3000)]), "agb.krankheit", "return")).toMatchObject({ pays: true });
  });

  it("names the burden while no costs are known, and nothing without wages", () => {
    expect(of(input([wage]), "agb.krankheit", "return")).toMatchObject({ pays: null });
    expect(of(input([v("agb.krankheitskosten", "return", 1500)]), "agb.krankheit", "return")).toBeUndefined();
  });

  it("counts Werbungskosten above the Pauschbetrag", () => {
    const w = of(input([wage, v("werbungskosten.sonstige", "self", 3230), v("agb.krankheitskosten", "return", 100)]), "agb.krankheit", "return");
    expect(w!.reason).toContain("38.000 €");
  });
});

describe("Tarifermäßigung § 32c EStG", () => {
  const hint = (cents: (number | null)[]) =>
    of(input([], { farmYears: cents.map((c, i) => ({ year: 2023 + i, cents: c })) }), "b.tarifermaessigung_32c", "return");

  it("names the farm's income of the three years and proposes the application", () => {
    expect(hint([100000, 900000, 200000])).toMatchObject({ pays: null, propose: true });
    expect(hint([100000, 900000, 200000])!.reason).toContain("2023 1.000 €, 2024 9.000 €, 2025 2.000 €");
  });

  it("says which years it does not know, and nothing without any", () => {
    expect(hint([null, null, 200000])!.reason).toContain("Für 2023 und 2024 ist in der App nichts gebucht");
    expect(hint([null, null, null])).toBeUndefined();
    expect(of(input([]), "b.tarifermaessigung_32c", "return")).toBeUndefined();
  });

  it("proposes the application for a loss beside a profit, and names the condition", () => {
    const h = hint([100000, -50000, 200000])!;
    expect(h.propose).toBe(true);
    expect(h.reason).toContain("Mit dem Verlust aus 2024 kann sich der Antrag besonders lohnen");
    expect(h.reason).toContain("nicht in den vorigen Dreijahreszeitraum zurückgetragen");
  });

  it("proposes nothing without a year in profit", () => {
    const all = hint([-100000, -50000, 0])!;
    expect(all.propose).toBeUndefined();
    expect(all.reason).toContain("nichts zu erstatten");
    const gap = hint([null, -50000, null])!;
    expect(gap.propose).toBeUndefined();
    expect(gap.reason).toContain("nur, wenn in einem der drei Jahre ein Gewinn");
  });
});
