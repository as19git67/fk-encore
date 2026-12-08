import { describe, expect, it } from "vitest";

import {
  findIbans,
  looksLikeInterestStatement,
  mergeInterestValues,
  parseInterestText,
  parseLlmInterest,
  pickInterestBooking,
  validateInterest,
  EMPTY_INTEREST,
} from "./interest-statement-extract";

// Synthetic statements only — no real bank, account or person.
const QUARTER = [
  "Beispielbank AG · Musterstraße 1 · 12345 Musterstadt",
  "Kontoauszug Tagesgeld Nr. 4/2026",
  "IBAN DE00 1234 5678 9012 3456 78",
  "Rechnungsabschluss vom 01.10.2026 bis 31.12.2026",
  "Habenzinsen 2,25 % 123,45 EUR",
  "Kapitalertragsteuer 0,00 EUR",
  "Solidaritätszuschlag 0,00 EUR",
  "Freistellungsauftrag in Anspruch genommen 123,45 EUR",
  "Habenzinsen 2026 gesamt 456,78 EUR",
].join("\n");

const FIXED_TERM = [
  "Beispielbank AG",
  "Zinsabrechnung Festgeld",
  "Konto DE00 0000 0000 0000 0000 00",
  "Laufzeit 15.03.2025 bis 15.03.2026",
  "Zinssatz 3,10 % p.a.",
  "Zinsgutschrift 1.310,00 EUR",
  "Bemessungsgrundlage Kapitalertragsteuer 310,00 EUR",
  "Kapitalertragsteuer 77,50 EUR",
  "Solidaritätszuschlag 4,26 EUR",
].join("\n");

describe("looksLikeInterestStatement", () => {
  it("takes statements that credit interest", () => {
    expect(looksLikeInterestStatement(QUARTER)).toBe(true);
    expect(looksLikeInterestStatement(FIXED_TERM)).toBe(true);
  });

  it("leaves securities papers and plain statements alone", () => {
    expect(looksLikeInterestStatement("Zinsgutschrift Anleihe ISIN DE0000000000 Nominale 1.000,00")).toBe(false);
    expect(looksLikeInterestStatement("Kontoauszug Girokonto Sollzinsen 3,20 EUR Entgelt 4,90 EUR")).toBe(false);
    expect(looksLikeInterestStatement(null)).toBe(false);
  });
});

describe("parseInterestText", () => {
  it("reads a quarter's statement with the year's total", () => {
    const r = parseInterestText(QUARTER);
    expect(r.values).toEqual({
      periodFrom: "2026-10-01",
      periodTo: "2026-12-31",
      interest: 123.45,
      ratePercent: 2.25,
      taxWithheld: 0,
      allowanceUsed: 123.45,
      yearTotal: 456.78,
    });
    expect(r.quote).toBe("Habenzinsen 2,25 % 123,45 EUR");
    expect(r.page).toBeNull();
  });

  it("reads a fixed-term deposit and sums the taxes, not the base", () => {
    const r = parseInterestText(FIXED_TERM);
    expect(r.values.periodFrom).toBe("2025-03-15");
    expect(r.values.periodTo).toBe("2026-03-15");
    expect(r.values.interest).toBe(1310);
    expect(r.values.ratePercent).toBe(3.1);
    expect(r.values.taxWithheld).toBe(81.76);
    expect(r.values.allowanceUsed).toBeNull();
    expect(r.values.yearTotal).toBeNull();
  });

  it("does not read debit interest as income", () => {
    const r = parseInterestText("Zinsabschluss\nSollzinsen 12,00 EUR\nÜberziehung Habenzinsen 3,00 EUR");
    expect(r.values.interest).toBeNull();
  });

  it("counts the page by form feeds", () => {
    const r = parseInterestText("Seite 1\fSeite 2\nZinsgutschrift 10,00 EUR");
    expect(r.page).toBe(2);
    expect(r.quote).toBe("Zinsgutschrift 10,00 EUR");
  });
});

describe("findIbans", () => {
  it("finds IBANs with and without spaces", () => {
    expect(findIbans(QUARTER)).toEqual(["DE00123456789012345678"]);
    expect(findIbans("Konto DE00000000000000000000 und mehr")).toEqual(["DE00000000000000000000"]);
  });
});

describe("validateInterest", () => {
  const today = "2026-12-08";
  it("drops figures no statement would state", () => {
    const v = validateInterest(
      {
        periodFrom: "2026-12-31",
        periodTo: "2026-01-01",
        interest: 100,
        ratePercent: 45,
        taxWithheld: 50,
        allowanceUsed: 150,
        yearTotal: 80,
      },
      today,
    );
    expect(v).toEqual({ ...EMPTY_INTEREST, interest: 100 });
  });

  it("drops a period that ends far in the future", () => {
    const v = validateInterest({ ...EMPTY_INTEREST, interest: 5, periodFrom: "2026-01-01", periodTo: "2027-12-31" }, today);
    expect(v.periodTo).toBeNull();
  });
});

describe("mergeInterestValues", () => {
  const today = "2026-12-08";
  it("lets the model fill gaps only with figures the text states", () => {
    const text = "Zinsabrechnung\nIhre Zinsen: 42,10 EUR\nZeitraum 01.01.2026 - 30.06.2026\nZinssatz 1,5 %";
    const regex = parseInterestText(text);
    expect(regex.values.interest).toBeNull();
    const llm = parseLlmInterest({
      interest: 42.1,
      periodFrom: "2026-01-01",
      periodTo: "2026-06-30",
      ratePercent: "1.5",
      yearTotal: 99.99, // not on the page
    });
    const m = mergeInterestValues(text, regex, llm, today);
    expect(m.method).toBe("llm");
    expect(m.values.interest).toBe(42.1);
    expect(m.values.yearTotal).toBeNull();
    expect(m.values.ratePercent).toBe(1.5);
    expect(m.quote).toBe("Ihre Zinsen: 42,10 EUR");
  });

  it("stays with the patterns when the model has nothing else", () => {
    const regex = parseInterestText(QUARTER);
    const m = mergeInterestValues(QUARTER, regex, null, today);
    expect(m.method).toBe("regex");
    expect(m.values.interest).toBe(123.45);
  });
});

describe("pickInterestBooking", () => {
  const base = { purpose: "Abschluss", entry_text: "Zinsen", transaction_code: null };
  it("finds the booking of the same credit, gross or after tax, nearest first", () => {
    const id = pickInterestBooking(
      { interest: 1310, taxWithheld: 81.76, periodTo: "2026-03-15", docDate: null },
      [
        { id: 1, booking_date: "2026-03-30", amount: 1228.24, ...base },
        { id: 2, booking_date: "2026-03-16", amount: 1228.24, ...base },
        { id: 3, booking_date: "2026-03-15", amount: 1310, purpose: "Miete", entry_text: "Gutschrift", transaction_code: null },
      ],
    );
    expect(id).toBe(2);
  });

  it("takes the ISO code and skips bookings linked elsewhere", () => {
    const cands = [
      { id: 7, booking_date: "2026-12-31T00:00:00", amount: 123.45, purpose: null, entry_text: null, transaction_code: "INTR" },
    ];
    const r = { interest: 123.45, taxWithheld: 0, periodTo: "2026-12-31", docDate: null };
    expect(pickInterestBooking(r, cands)).toBe(7);
    expect(pickInterestBooking(r, cands, new Set([7]))).toBeNull();
  });
});
