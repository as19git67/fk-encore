import { describe, expect, it } from "vitest";
import { describeMonths, formatMonth, kindergeldRate, monthsInYear, parseMonth, previousMonth } from "./kindergeld";

describe("parseMonth", () => {
  it.each([
    ["03/2025", 202503],
    ["3/2025", 202503],
    ["03.2025", 202503],
    ["03 / 2025", 202503],
    ["März 2025", 202503],
    ["märz 2025", 202503],
    ["Mär. 2025", 202503],
    ["Januar 2019", 201901],
    ["Dez 2024", 202412],
    ["01.03.2025", 202503],
  ])("%s → %i", (printed, key) => {
    expect(parseMonth(printed)).toBe(key);
  });

  it.each(["03/25", "13/2025", "Ma 2025", "2025", "ab sofort", "32.03.2025"])("refuses %s", (printed) => {
    expect(parseMonth(printed)).toBeNull();
  });
});

describe("months", () => {
  it("counts the months of a year a period covers", () => {
    expect(monthsInYear(2025, 201901, null)).toHaveLength(12);
    expect(monthsInYear(2025, 202503, 202509)).toEqual([202503, 202504, 202505, 202506, 202507, 202508, 202509]);
    expect(monthsInYear(2025, 202601, null)).toEqual([]);
    expect(monthsInYear(2025, 201901, 202412)).toEqual([]);
  });

  it("formats and steps back", () => {
    expect(formatMonth(202503)).toBe("03/2025");
    expect(previousMonth(202501)).toBe(202412);
    expect(previousMonth(202508)).toBe(202507);
    expect(describeMonths([202503, 202504, 202509])).toBe("03/2025–09/2025");
    expect(describeMonths([202512])).toBe("12/2025");
  });
});

describe("kindergeldRate", () => {
  it("takes the year's rate from the law, whatever the Bescheid printed", () => {
    expect(kindergeldRate(2025, 25000)).toMatchObject({ cents: 25500, fromBescheid: false, caveat: null });
    expect(kindergeldRate(2026, 25000).cents).toBe(25900);
  });

  it("takes the Bescheid's amount before 2023, and the newest rate after the table, each with a caveat", () => {
    expect(kindergeldRate(2021, 21900)).toMatchObject({ cents: 21900, fromBescheid: true });
    expect(kindergeldRate(2021, 21900).caveat).toContain("wievielte Kind");
    expect(kindergeldRate(2030, 25900)).toMatchObject({ cents: 25900, fromBescheid: false });
    expect(kindergeldRate(2030, 25900).caveat).toContain("noch nicht hinterlegt");
  });
});
