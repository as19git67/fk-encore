import { describe, expect, it } from "vitest";
import type { EuerReport } from "../finance/euer";
import { businessShares } from "./tax-business-profit";

const report = (year: number, label: string, result: number) =>
  ({ year, label, result, booking_count: 3, provisional: false, afa: { sum: 0 } }) as unknown as EuerReport;
const farm = (fiscal_year_start: number, operator: "self" | "joint" = "self") => ({ id: 1, name: "Musterhof", fiscal_year_start, operator });

describe("a farm's profit on the Anlage L", () => {
  it("puts the two Wirtschaftsjahre of a July farm on the two lines", () => {
    const shares = businessShares(farm(7), report(2025, "2025/2026", 80000), report(2026, "2026/2027", 60000), false);
    expect(shares.map((s) => [s.formKey, s.cents])).toEqual([["l.gewinn_wj_vorjahr", 40000], ["l.gewinn_wj_laufend", 30000]]);
  });

  it("puts a farm on the calendar year on the first line, which the form names for it", () => {
    const shares = businessShares(farm(1, "joint"), null, report(2026, "2026", 60001), true);
    expect(shares.map((s) => [s.formKey, s.owner, s.cents, s.notes])).toEqual([
      ["l.gewinn_wj_vorjahr", "self", 30001, []],
      ["l.gewinn_wj_vorjahr", "spouse", 30000, []],
    ]);
  });
});
