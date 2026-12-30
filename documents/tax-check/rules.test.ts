/** The rules of the check after the guided tax return. Synthetic values only. */

import { describe, expect, it } from "vitest";
import {
  fieldKey,
  fieldTrust,
  judgeValues,
  MIN_DECISIONS,
  parseVerdict,
  previousFinding,
  ruleFindings,
  type CheckedDocument,
  type CheckedFormValue,
  type CheckedValue,
  type FieldDecision,
} from "./rules";

const value = (over: Partial<CheckedValue> = {}): CheckedValue => ({
  valueId: 1,
  documentId: 10,
  kind: "lohnsteuerbescheinigung",
  field: "bruttoarbeitslohn",
  owner: "self",
  cents: 3_000_000,
  quote: "3. Bruttoarbeitslohn 30.000,00",
  page: 1,
  partOf: null,
  basis: null,
  ...over,
});

const decisions = (n: number, corrected = 0, kind = "lohnsteuerbescheinigung", field = "bruttoarbeitslohn"): FieldDecision[] =>
  Array.from({ length: n }, (_, i) => ({
    kind,
    field,
    status: i < corrected ? "corrected" : "confirmed",
    at: `2025-01-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
  }));

const sound: CheckedDocument = { date: "2026-02-10", paymentMissing: false, verdict: { verdict: "schluessig", reason: "Passt." } };

describe("fieldTrust", () => {
  it("trusts a field only after enough of the user's own decisions, practically all confirming", () => {
    expect(fieldTrust(decisions(MIN_DECISIONS - 1)).get(fieldKey("lohnsteuerbescheinigung", "bruttoarbeitslohn"))!.trusted).toBe(false);
    expect(fieldTrust(decisions(MIN_DECISIONS)).get(fieldKey("lohnsteuerbescheinigung", "bruttoarbeitslohn"))!.trusted).toBe(true);
    expect(fieldTrust(decisions(MIN_DECISIONS, 1)).get(fieldKey("lohnsteuerbescheinigung", "bruttoarbeitslohn"))!.trusted).toBe(false);
  });

  it("weighs the recent decisions: one new correction among twenty is still trusted, two are not", () => {
    const old = decisions(20);
    const latest = (n: number): FieldDecision[] =>
      Array.from({ length: n }, (_, i) => ({ kind: "lohnsteuerbescheinigung", field: "bruttoarbeitslohn", status: "corrected", at: `2026-03-0${i + 1}T10:00:00Z` }));
    const k = fieldKey("lohnsteuerbescheinigung", "bruttoarbeitslohn");
    expect(fieldTrust([...old, ...latest(1)]).get(k)).toMatchObject({ decisions: 20, wrong: 1, trusted: true });
    expect(fieldTrust([...old, ...latest(2)]).get(k)).toMatchObject({ decisions: 20, wrong: 2, trusted: false });
  });
});

describe("ruleFindings", () => {
  it("passes a value that is anchored, owned and dated in the year", () => {
    expect(ruleFindings(2025, value(), sound)).toEqual([]);
  });

  it("names each rule that fails", () => {
    const found = ruleFindings(
      2025,
      value({ owner: "person:?", quote: null, partOf: { label: "Rechnungsbetrag brutto", cents: 1_000 } }),
      { date: "2023-12-01", paymentMissing: true },
    );
    expect(found).toEqual([
      "Person nicht zugeordnet.",
      "Betrag nicht im Beleg verankert.",
      "Größer als „Rechnungsbetrag brutto“ auf demselben Beleg.",
      "Belegdatum 01.12.2023 liegt nicht in 2025 oder Anfang 2026.",
      "Keine Zahlung aufs Konto verknüpft.",
    ]);
  });

  it("asks for the rented property of an Anlage V value", () => {
    expect(ruleFindings(2025, value({ owner: "property:?" }), sound)).toEqual(["Objekt nicht zugeordnet."]);
  });

  it("does not ask for an anchor where the form takes the bookings", () => {
    expect(ruleFindings(2025, value({ quote: null, page: null, basis: "Summe von 12 Abbuchungen 2025" }), sound)).toEqual([]);
  });
});

describe("previousFinding", () => {
  const fv = (cents: number, previousCents: number | null, unit: "cents" | "count" = "cents"): CheckedFormValue =>
    ({ label: "Bruttoarbeitslohn", unit, cents, previousCents, values: [] });

  it("lets ordinary changes pass and flags a strong move", () => {
    expect(previousFinding(fv(3_300_000, 3_000_000))).toBeNull();
    expect(previousFinding(fv(10_000, 5_000))).toBeNull(); // small amounts move freely
    expect(previousFinding(fv(6_000_000, 3_000_000))).toContain("Weicht stark vom Vorjahr ab");
    expect(previousFinding(fv(3_000_000, null))).toBeNull();
  });

  it("counts days as days", () => {
    expect(previousFinding(fv(220, 210, "count"))).toBeNull();
    expect(previousFinding(fv(100, 210, "count"))).toBe("Weicht stark vom Vorjahr ab (210 → 100).");
  });
});

describe("judgeValues", () => {
  const input = (doc: CheckedDocument, trusted = true) => ({
    year: 2025,
    formValues: [{ label: "Bruttoarbeitslohn", unit: "cents" as const, cents: 3_000_000, previousCents: 2_900_000, values: [value()] }],
    documents: new Map([[10, doc]]),
    trust: fieldTrust(decisions(trusted ? MIN_DECISIONS : 3)),
  });

  it("accepts a value when the rules pass, the model says schlüssig and the field is trusted", () => {
    expect(judgeValues(input(sound))).toEqual([{ valueId: 1, accepted: true, findings: [] }]);
  });

  it("waits for the model, and keeps a doubtful verdict with its reason", () => {
    expect(judgeValues(input({ date: "2026-02-10", paymentMissing: false }))[0]!.findings).toEqual(["Die Prüfung durch das KI-Modell steht noch aus."]);
    const doubtful = judgeValues(input({ ...sound, verdict: { verdict: "fraglich", reason: "Das ist eine Mahnung." } }))[0]!;
    expect(doubtful).toMatchObject({ accepted: false, findings: ["KI-Modell: fraglich – Das ist eine Mahnung."] });
  });

  it("does not accept a field the user has not checked often enough yet", () => {
    expect(judgeValues(input(sound, false))[0]!.findings).toEqual(["Für dieses Feld hast du erst 3 von 10 Werten selbst geprüft."]);
  });
});

describe("parseVerdict", () => {
  it("takes one of the three verdicts and a short sentence, nothing else", () => {
    expect(parseVerdict({ verdict: "schluessig", reason: " Passt  zur Art. " })).toEqual({ verdict: "schluessig", reason: "Passt zur Art." });
    expect(parseVerdict({ verdict: "Schlüssig", reason: "" })).toEqual({ verdict: "schluessig", reason: "" });
    expect(parseVerdict({ verdict: "gut", reason: "x" })).toBeNull();
    expect(parseVerdict("schluessig")).toBeNull();
    expect(parseVerdict({ verdict: "fraglich", reason: "x".repeat(400) })!.reason).toHaveLength(240);
  });
});
