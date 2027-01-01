import { describe, expect, it } from "vitest";
import { buildEuer, defaultEuerLines } from "./euer";
import { buildEuerForm, EUER_POSITIONS, euerForm, suggestPosition } from "./euer-form";
import { matchBookings } from "./business-belege";
import { calendarShares, depreciationOfFiscalYear, fiscalPeriod, fiscalYearOf } from "./fiscal-year";

const booking = (id: number, date: string, amount: string, tags: string[] = []) =>
  ({ id, booking_date: date, counterparty: "Beispiel GbR", purpose: null, amount, tags: ["Hof", ...tags], is_tax_relevant: true });

describe("the Wirtschaftsjahr", () => {
  it("runs from July to June and is named by both years", () => {
    expect(fiscalPeriod(2025, 7)).toEqual({ year: 2025, from: "2025-07-01", to: "2026-06-30", label: "2025/2026" });
    expect(fiscalPeriod(2025, 1)).toEqual({ year: 2025, from: "2025-01-01", to: "2025-12-31", label: "2025" });
    // May to April, over a leap day's month end.
    expect(fiscalPeriod(2023, 5).to).toBe("2024-04-30");
  });

  it("finds the year a date belongs to", () => {
    expect(fiscalYearOf("2026-06-30", 7)).toBe(2025);
    expect(fiscalYearOf("2026-07-01", 7)).toBe(2026);
    expect(fiscalYearOf("2026-01-01", 1)).toBe(2026);
  });

  it("writes off by the months of the Wirtschaftsjahr", () => {
    const asset = { acquisition_date: "2025-02-10", acquisition_cost: "12000", afa_rate_pct: "10" };
    // February to June 2025 are 5 months of 2024/2025.
    expect(depreciationOfFiscalYear(asset, 2024, 7)).toMatchObject({ months: 5, afa: "500.00", book_value: "11500.00" });
    expect(depreciationOfFiscalYear(asset, 2025, 7)).toMatchObject({ months: 12, afa: "1200.00" });
    // Sold in August 2026: two months of 2026/2027.
    expect(depreciationOfFiscalYear({ ...asset, disposal_date: "2026-08-20" }, 2026, 7)).toMatchObject({ months: 2, afa: "200.00" });
    expect(depreciationOfFiscalYear(asset, 2025, 1)).toMatchObject({ months: 11 });
  });

  it("splits a profit by months without losing a cent", () => {
    expect(calendarShares(100_001, 7)).toEqual({ beginning: 50_001, ending: 50_000, months: { beginning: 6, ending: 6 } });
    expect(calendarShares(-1_200, 10)).toMatchObject({ beginning: -300, ending: -900 });
    expect(calendarShares(5_000, 1)).toMatchObject({ beginning: 5_000, ending: 0 });
  });
});

describe("the lines of the Anlage EÜR", () => {
  const farm = { kind: "landwirtschaft", small_business: null };

  it.each([2025, 2026])("has a place and a Kennzahl of its own for every position in %i", (year) => {
    const form = euerForm(year);
    expect(form.exact).toBe(true);
    for (const p of EUER_POSITIONS) expect(form.places[p.key], p.key).toBeDefined();
    const kz = [...Object.values(form.places), form.total_income, form.total_expenses, form.result].map((p) => p.kennzahl);
    expect(new Set(kz).size).toBe(kz.length);
  });

  // Pinned as read off the Vordrucke: 2026 has a new Zeile 27, every later line moved down by one.
  it("keeps the lines of 2025 beside those of 2026", () => {
    const at = (year: number, key: string) => euerForm(year).places[key];
    expect(at(2025, "einnahmen_steuerfrei")).toEqual({ line: 16, kennzahl: "103" });
    expect(at(2026, "einnahmen_steuerfrei")).toEqual({ line: 16, kennzahl: "103" });
    expect(at(2025, "grundstuecke")).toEqual({ line: 41, kennzahl: "151" });
    expect(at(2026, "grundstuecke")).toEqual({ line: 42, kennzahl: "151" });
    expect(euerForm(2025)).toMatchObject({ year: 2025, exact: true, total_expenses: { line: 75 }, result: { line: 97 } });
    expect(euerForm(2026)).toMatchObject({ year: 2026, exact: true, total_expenses: { line: 76 }, result: { line: 98 } });
    expect(euerForm(2027)).toMatchObject({ year: 2026, exact: false });
  });

  it("suggests from the wording and guesses nothing it cannot know", () => {
    const of = (name: string, kind: "income" | "expense", business: { kind: string; small_business: boolean | null } = farm) => suggestPosition({ name, kind, tags: [] }, business);
    expect(of("Pachteinnahmen", "income")).toBe("einnahmen_steuerfrei");
    expect(of("Jagdpacht", "income")).toBeNull();
    expect(of("Jagdpacht", "income", { ...farm, small_business: true })).toBe("einnahmen_kleinunternehmer");
    expect(of("Grundsteuer", "expense")).toBe("grundstuecke");
    expect(of("Berufsgenossenschaft", "expense")).toBe("beitraege_versicherungen");
    expect(of("Instandhaltung", "expense")).toBe("grundstuecke");
    expect(of("Wartung", "expense", { kind: "photovoltaik", small_business: null })).toBe("erhaltung");
  });

  it("gathers the lines and the AfA by position and borrows the nearest Vordruck", () => {
    const form = buildEuerForm(2024, [
      { name: "Pacht", position: "einnahmen_steuerfrei", cents: 1000 },
      { name: "Jagdpacht", position: null, cents: 200 },
      { name: "Grundsteuer", position: "grundstuecke", cents: 300 },
      { name: "Instandhaltung", position: "grundstuecke", cents: 50 },
      { name: "Stall", position: "afa_unbeweglich", cents: 400 },
      { name: "Leer", position: "uebrige", cents: 0 },
    ]);
    expect(form).toMatchObject({ year: 2025, exact: false, open: [{ name: "Jagdpacht", cents: 200 }] });
    expect(form.rows.map((r) => [r.line, r.kennzahl, r.cents, r.parts])).toEqual([
      [16, "103", 1000, ["Pacht"]], [31, "136", 400, ["Stall"]], [41, "151", 350, ["Grundsteuer", "Instandhaltung"]],
    ]);
  });

  it("takes the user's position over the suggestion and says what the year leaves open", () => {
    const lines = [...defaultEuerLines("landwirtschaft"), { name: "Vermietung Halle", kind: "income" as const, tags: ["Halle"], position: "einnahmen_steuerpflichtig" }];
    const r = buildEuer({
      year: 2025, business: "Hof", tag: "Hof", lines, period: fiscalPeriod(2025, 7), kind: "landwirtschaft", smallBusiness: null, today: "2026-01-15", disposed: ["Anhänger"],
      bookings: [booking(1, "2025-07-03", "500.00", ["Pacht"]), booking(2, "2025-10-01", "100.00", ["Halle"]), booking(3, "2025-11-01", "80.00", ["Jagdpacht"])],
      afa: [{ asset_id: 1, name: "Stall", kind: "gebaeude", afa: 10000 }],
    });
    expect(r).toMatchObject({ label: "2025/2026", from: "2025-07-01", to: "2026-06-30", provisional: true, result: 58000 });
    expect(r.income.find((l) => l.name === "Vermietung Halle")).toMatchObject({ position: "einnahmen_steuerpflichtig", position_suggested: false });
    const hints = r.hints.join("\n");
    expect(hints).toContain("endet erst am 30.06.2026");
    expect(hints).toContain("„Jagdpacht“");
    expect(hints).toContain("Kleinunternehmer");
    expect(hints).toContain("Anhänger");
    expect(hints).toContain("1 Buchung innerhalb von zehn Tagen");
  });
});

describe("a Beleg against the bookings", () => {
  const list = [booking(1, "2025-08-01", "-25.00"), booking(2, "2025-11-15", "-25.00"), booking(3, "2026-02-15", "-25.00"), booking(4, "2025-09-01", "-310.00"), booking(5, "2025-10-01", "310.00")];

  it("finds one payment, by direction, and uses it once", () => {
    const used = new Set<number>();
    expect(matchBookings(31000, "expense", [], list, used)).toEqual({ state: "booked", booked_cents: 31000, booking_ids: [4] });
    expect(matchBookings(31000, "expense", [], list, used).state).toBe("open");
    expect(matchBookings(31000, "income", [], list, used).booking_ids).toEqual([5]);
  });

  it("finds quarterly instalments, also an incomplete set", () => {
    expect(matchBookings(10000, "expense", [], list, new Set())).toMatchObject({ state: "partly", booked_cents: 7500, booking_ids: [1, 2, 3] });
  });

  it("goes by the linked bookings where there are some", () => {
    expect(matchBookings(5000, "expense", [{ id: 9, cents: -5000 }], list, new Set())).toMatchObject({ state: "booked" });
    expect(matchBookings(5000, "expense", [{ id: 9, cents: -4000 }], list, new Set())).toMatchObject({ state: "partly", booked_cents: 4000 });
  });
});
