import { describe, expect, it } from "vitest";
import { CASH_REASON, mapToForm, statesCashPayment, type EvidenceValue } from "./tax-form-mapping";

const v = (documentId: number, evidenceKind: string, field: string, value: number, owner: EvidenceValue["owner"] = "self", status: EvidenceValue["status"] = "read"): EvidenceValue =>
  ({ documentId, evidenceKind, field, value, owner, status });

const find = (m: ReturnType<typeof mapToForm>, key: string, owner: string) => m.values.find((x) => x.field.key === key && x.owner === owner);

describe("mapToForm", () => {
  it("never guesses whose a value is under joint assessment when the document names neither spouse", () => {
    const joint = mapToForm(2025, [v(1, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 3000000, "none")], { joint: true });
    const open = find(joint, "n.bruttoarbeitslohn", "person:?")!;
    expect(open.cents).toBe(3000000);
    expect(open.notes).toContain("Person zuordnen: der Beleg ist mit keinem der Ehegatten als Bezugsperson verknüpft.");
    expect(find(joint, "n.bruttoarbeitslohn", "self")).toBeUndefined();
    // Alone, there is only one person it can be.
    const single = mapToForm(2025, [v(1, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 3000000, "none")], { joint: false });
    expect(find(single, "n.bruttoarbeitslohn", "self")!.cents).toBe(3000000);
  });

  it("sums several employers per person and keeps where each value came from", () => {
    const m = mapToForm(2025, [
      v(1, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 3000000),
      v(2, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 1200000),
      v(3, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 2500000, "spouse"),
    ], { joint: true });
    const self = find(m, "n.bruttoarbeitslohn", "self")!;
    expect(self.cents).toBe(4200000);
    expect(self.contributions.map((c) => [c.documentId, c.cents])).toEqual([[1, 3000000], [2, 1200000]]);
    expect(self.notes).toContain("Vom Finanzamt elektronisch vorausgefüllt: nur prüfen.");
    expect(find(m, "n.bruttoarbeitslohn", "spouse")!.cents).toBe(2500000);
    // Each spouse files an Anlage N of their own: the same Kennzahl for both.
    expect([self.kennzahl, find(m, "n.bruttoarbeitslohn", "spouse")!.kennzahl]).toEqual(["110", "110"]);
  });

  it("puts the spouse's value under Person B's Kennzahl where one Vordruck holds both", () => {
    const m = mapToForm(2025, [
      v(1, "lohnsteuerbescheinigung", "rv_arbeitnehmer", 450000),
      v(3, "lohnsteuerbescheinigung", "rv_arbeitnehmer", 380000, "spouse"),
    ], { joint: true });
    expect(find(m, "vorsorge.rv_arbeitnehmer", "self")!.kennzahl).toBe("300");
    expect(find(m, "vorsorge.rv_arbeitnehmer", "spouse")!.kennzahl).toBe("400");
  });

  it("carries the stored value's id to its contribution, so it can be confirmed or corrected", () => {
    const m = mapToForm(2025, [{ ...v(1, "lohnsteuerbescheinigung", "lohnsteuer", 795040), id: 42 }], { joint: false });
    expect(find(m, "n.lohnsteuer", "self")!.contributions[0]!.valueId).toBe(42);
    expect(find(mapToForm(2025, [v(1, "lohnsteuerbescheinigung", "lohnsteuer", 795040)], { joint: false }), "n.lohnsteuer", "self")!.contributions[0]).not.toHaveProperty("valueId");
  });

  it("splits a shared bank certificate half and half under joint assessment", () => {
    const m = mapToForm(2025, [
      v(4, "jahressteuerbescheinigung", "ertraege", 120001, "joint"),
      v(4, "jahressteuerbescheinigung", "sparer_pauschbetrag", 120000, "joint"),
    ], { joint: true });
    expect(find(m, "kap.ertraege", "self")!.cents).toBe(60001);
    expect(find(m, "kap.ertraege", "spouse")!.cents).toBe(60001);
    expect(find(m, "kap.ertraege", "self")!.notes).toContain("Gemeinsamer Beleg: jedem Ehegatten zur Hälfte zugeordnet.");
    // Single assessment: the shared value stays with the taxpayer.
    expect(find(mapToForm(2025, [v(4, "jahressteuerbescheinigung", "ertraege", 120000, "joint")], { joint: false }), "kap.ertraege", "self")!.cents).toBe(120000);
  });

  it("warns when the banks together granted more than the Sparer-Pauschbetrag", () => {
    const m = mapToForm(2025, [
      v(5, "jahressteuerbescheinigung", "sparer_pauschbetrag", 150000),
      v(6, "jahressteuerbescheinigung", "sparer_pauschbetrag", 80000, "spouse"),
    ], { joint: true });
    expect(find(m, "kap.sparer_pauschbetrag", "self")!.notes.join(" ")).toContain("mehr als 1.000 €");
    expect(find(m, "kap.sparer_pauschbetrag", "spouse")!.notes.join(" ")).toContain("zusammen mehr als 2.000 €");
  });

  it("expects 5,5 % Soli on Kapitalertragsteuer, which has no Freigrenze", () => {
    const note = (m: ReturnType<typeof mapToForm>, key: string) => find(m, key, "self")!.notes.join(" ");
    const zero = mapToForm(2025, [
      v(8, "jahressteuerbescheinigung", "kapitalertragsteuer", 50000),
      v(8, "jahressteuerbescheinigung", "solidaritaetszuschlag", 0),
    ], { joint: false });
    expect(note(zero, "kap.solidaritaetszuschlag")).toContain("die Freigrenze gilt hier nicht");
    expect(note(zero, "kap.kapitalertragsteuer")).not.toContain("SolZG");
    // No Soli read at all: the note stands on the Kapitalertragsteuer.
    const missing = mapToForm(2025, [v(8, "jahressteuerbescheinigung", "kapitalertragsteuer", 50000)], { joint: false });
    expect(note(missing, "kap.kapitalertragsteuer")).toContain("etwa 27,50 €");
    // Two banks, each with its Soli: nothing to check.
    const right = mapToForm(2025, [
      v(8, "jahressteuerbescheinigung", "kapitalertragsteuer", 50000),
      v(8, "jahressteuerbescheinigung", "solidaritaetszuschlag", 2750),
      v(9, "jahressteuerbescheinigung", "kapitalertragsteuer", 10000),
      v(9, "jahressteuerbescheinigung", "solidaritaetszuschlag", 550),
    ], { joint: false });
    expect(note(right, "kap.solidaritaetszuschlag")).not.toContain("SolZG");
  });

  it("§ 35a: only the labour share, never a cash payment, with the reduction as a note", () => {
    const m = mapToForm(2025, [
      v(7, "handwerkerrechnung", "arbeitskosten", 80000),
      v(7, "handwerkerrechnung", "material", 40000),
      v(7, "handwerkerrechnung", "rechnungsbetrag", 120000),
      v(7, "handwerkerrechnung", "bargeld", 0),
      v(8, "handwerkerrechnung", "arbeitskosten", 30000),
      v(8, "handwerkerrechnung", "bargeld", 1),
      v(9, "nebenkostenabrechnung", "handwerker", 12000),
    ], { joint: true });
    const hw = find(m, "haushaltsnahe.handwerker", "return")!;
    expect(hw.cents).toBe(92000);
    expect(hw.contributions.map((c) => c.documentId)).toEqual([7, 9]);
    expect(hw.notes.join(" ")).toContain("§ 35a Abs. 3 EStG: Steuerermäßigung 20 % der Arbeitskosten, höchstens 1.200 € (hier 184,00 €)");
    expect(m.skipped.map((s) => [s.value.documentId, s.reason])).toContainEqual([8, "§ 35a Abs. 5 EStG: bar bezahlt, zählt nicht"]);
  });

  it("does not take a cash flag read from payment terms, and a bank booking proves a non-cash payment", () => {
    const cash = (documentId: number, quote: string | undefined, status: EvidenceValue["status"] = "read"): EvidenceValue =>
      ({ ...v(documentId, "handwerkerrechnung", "bargeld", 1, "self", status), ...(quote !== undefined ? { quote } : {}) });
    const m = mapToForm(2025, [
      v(20, "handwerkerrechnung", "arbeitskosten", 10000),
      cash(20, "Zahlbar innerhalb von 14 Tagen ohne Abzug"),
      v(21, "handwerkerrechnung", "arbeitskosten", 20000),
      cash(21, "Betrag bar erhalten"),
      v(22, "handwerkerrechnung", "arbeitskosten", 40000),
      cash(22, "Betrag bar erhalten"),
      v(23, "handwerkerrechnung", "arbeitskosten", 80000),
      cash(23, "Zahlbar ohne Abzug", "corrected"),
    ], { joint: true, paidByBank: new Set([22]) });
    const hw = find(m, "haushaltsnahe.handwerker", "return")!;
    expect(hw.contributions.map((c) => c.documentId)).toEqual([20, 22]);
    // Document 20 says nothing about the payment: check it. Document 22 has its booking.
    expect(hw.notes).toContain("Zahlungsart prüfen: nach § 35a Abs. 5 EStG zählt nur unbare Zahlung.");
    // What the user set stays.
    expect(m.skipped.filter((s) => s.reason === CASH_REASON).map((s) => s.value.documentId)).toEqual([21, 23]);
    expect(mapToForm(2025, [v(22, "handwerkerrechnung", "arbeitskosten", 40000)], { joint: true, paidByBank: new Set([22]) })
      .values[0]!.notes).not.toContain("Zahlungsart prüfen: nach § 35a Abs. 5 EStG zählt nur unbare Zahlung.");
  });

  it("reads a cash payment only where the passage says it was paid that way", () => {
    for (const q of ["Betrag bar erhalten", "Zahlungsart: Bar", "Barzahlung", "Betrag dankend erhalten"]) expect(statesCashPayment(q)).toBe(true);
    for (const q of ["Bei Barzahlung 3 % Skonto", "Barzahlungen werden nach § 35a EStG nicht anerkannt", "Zahlbar sofort ohne Abzug",
      "Bitte überweisen Sie den Betrag", "Bankverbindung: IBAN DE00 0000 0000 0000 0000 00", "Rechnungsbetrag", null]) expect(statesCashPayment(q)).toBe(false);
  });

  it("asks to check the payment when the invoice does not say", () => {
    const m = mapToForm(2025, [v(10, "dienstleistungsrechnung", "arbeitskosten", 2500000)], { joint: true });
    const hh = find(m, "haushaltsnahe.dienstleistungen", "return")!;
    expect(hh.notes).toContain("Zahlungsart prüfen: nach § 35a Abs. 5 EStG zählt nur unbare Zahlung.");
    expect(hh.notes.join(" ")).toContain("höchstens 4.000 € (hier 4.000,00 €)");
  });

  it("sends party donations to their own field", () => {
    const m = mapToForm(2025, [
      v(11, "zuwendungsbestaetigung", "betrag", 20000),
      v(12, "zuwendungsbestaetigung", "betrag", 10000),
      v(12, "zuwendungsbestaetigung", "partei", 1),
    ], { joint: true });
    expect(find(m, "sonder.spenden", "return")!.cents).toBe(20000);
    const party = find(m, "sonder.spenden_parteien", "return")!;
    expect(party.cents).toBe(10000);
    expect(party.notes.join(" ")).toContain("höchstens 1.650 €");
  });

  it("childcare by the year's rule, per child, and asks for a child it cannot tell", () => {
    const m = mapToForm(2025, [
      v(13, "kinderbetreuung", "betreuung", 600000, "child:1"),
      v(13, "kinderbetreuung", "verpflegung", 50000, "child:1"),
      v(14, "kinderbetreuung", "betreuung", 100000, "self"),
    ], { joint: true });
    const child = find(m, "kind.betreuungskosten", "child:1")!;
    expect(child.cents).toBe(600000);
    expect(child.notes.join(" ")).toContain("80 %, höchstens 4.800 € je Kind (hier 4.800,00 €)");
    expect(find(m, "kind.betreuungskosten", "child:?")!.notes).toContain("Kind zuordnen: der Beleg nennt kein Kind des Haushalts.");
    const before = mapToForm(2024, [v(13, "kinderbetreuung", "betreuung", 300000, "child:1")], { joint: true });
    expect(before.catalogueYear).toBe(2025);
    expect(find(before, "kind.betreuungskosten", "child:1")!.notes.join(" ")).toContain("zwei Drittel, höchstens 4.000 € je Kind (hier 2.000,00 €)");
  });

  it("leaves rejected values out and says why", () => {
    const m = mapToForm(2025, [
      v(15, "lohnsteuerbescheinigung", "lohnsteuer", 999999, "self", "rejected"),
      v(15, "lohnsteuerbescheinigung", "lohnsteuer", 795040, "self", "corrected"),
    ], { joint: true });
    expect(find(m, "n.lohnsteuer", "self")!.cents).toBe(795040);
    expect(m.skipped).toEqual([{ value: expect.objectContaining({ status: "rejected" }), reason: "rejected" }]);
  });

  it("orders the values as the form does, taxpayer before spouse", () => {
    const m = mapToForm(2025, [
      v(16, "zuwendungsbestaetigung", "betrag", 5000),
      v(17, "lohnsteuerbescheinigung", "lohnsteuer", 100000, "spouse"),
      v(17, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 1000000, "spouse"),
      v(18, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 2000000),
    ], { joint: true });
    expect(m.values.map((x) => `${x.field.key}|${x.owner}`)).toEqual([
      "n.bruttoarbeitslohn|self", "n.bruttoarbeitslohn|spouse", "n.lohnsteuer|spouse", "sonder.spenden|return",
    ]);
  });
});

describe("mapToForm: premiums paid in instalments", () => {
  const premium = (documentId: number, value: number, status: EvidenceValue["status"] = "read") =>
    v(documentId, "versicherungsbeitrag", "beitrag", value, "self", status);
  const flag = (documentId: number, field: string) => v(documentId, "versicherungsbeitrag", field, 1);
  const paid = (cents: number, count: number, changes: string[] = []) => ({ cents, count, changes });

  it("takes the year's value from the bookings, never from the instalment", () => {
    const m = mapToForm(2025, [premium(1, 1290)], { joint: false, paidInYear: new Map([[1, paid(16200, 12, ["ab 01.07.2025 14,10 € statt 12,90 €"])]]) });
    const value = find(m, "vorsorge.unfall_haftpflicht_risiko", "return")!;
    expect(value.cents).toBe(16200);
    expect(value.field.kennzahl).toBe("502");
    expect(value.contributions[0]!.basis).toBe("Summe von 12 Abbuchungen 2025; ab 01.07.2025 14,10 € statt 12,90 €");
  });

  it("leaves the value open without bookings in the year, and says why", () => {
    const m = mapToForm(2025, [premium(1, 1290)], { joint: false, paidInYear: new Map() });
    expect(find(m, "vorsorge.unfall_haftpflicht_risiko", "return")).toBeUndefined();
    expect(m.skipped[0]!.reason).toMatch(/hochgerechnet wird nie/);
    const blind = mapToForm(2025, [premium(1, 1290)], { joint: false });
    expect(blind.skipped[0]!.reason).toMatch(/ohne Zugriff auf Finanzen/);
  });

  it("lets a value the user corrected win over the bookings", () => {
    const m = mapToForm(2025, [premium(1, 20000, "corrected")], { joint: false, paidInYear: new Map([[1, paid(16200, 12)]]) });
    const value = find(m, "vorsorge.unfall_haftpflicht_risiko", "return")!;
    expect(value.cents).toBe(20000);
    expect(value.contributions[0]!.basis).toBeUndefined();
  });

  it("sends a health top-up to the Wahlleistungen and BU to its own line", () => {
    const m = mapToForm(2025, [premium(1, 2500), flag(1, "kv_zusatz"), premium(2, 4000), flag(2, "berufsunfaehigkeit")], {
      joint: false,
      paidInYear: new Map([[1, paid(30000, 12)], [2, paid(48000, 12)]]),
    });
    expect(find(m, "vorsorge.kv_wahlleistungen", "self")!.cents).toBe(30000);
    expect(find(m, "vorsorge.berufsunfaehigkeit", "return")!.cents).toBe(48000);
  });

  it("halves a shared top-up under joint assessment and says so", () => {
    const shared = v(1, "versicherungsbeitrag", "beitrag", 2500, "joint");
    const m = mapToForm(2025, [shared, flag(1, "kv_zusatz")], { joint: true, paidInYear: new Map([[1, paid(30000, 12)]]) });
    expect(find(m, "vorsorge.kv_wahlleistungen", "self")!.cents).toBe(15000);
    expect(find(m, "vorsorge.kv_wahlleistungen", "self")!.contributions[0]!.basis).toBe("Summe von 12 Abbuchungen 2025, davon die Hälfte von 300,00 €");
  });

  it("never reads the Basis of a full private health insurance off its invoice", () => {
    const m = mapToForm(2025, [premium(1, 40000), flag(1, "kv_basis")], { joint: false, paidInYear: new Map([[1, paid(480000, 12)]]) });
    expect(m.values).toHaveLength(0);
    expect(m.skipped[0]!.reason).toMatch(/Beitragsbescheinigung des Versicherers/);
  });

  it("says when the health insurance already uses up the Höchstbetrag", () => {
    const m = mapToForm(2025, [
      v(1, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 5000000),
      v(1, "lohnsteuerbescheinigung", "kv_arbeitnehmer", 330000),
      v(1, "lohnsteuerbescheinigung", "pv_arbeitnehmer", 80000),
      premium(2, 1290),
    ], { joint: false, paidInYear: new Map([[2, paid(16200, 12)]]) });
    const notes = find(m, "vorsorge.unfall_haftpflicht_risiko", "return")!.notes.join(" ");
    expect(notes).toMatch(/4\.100,00 €.*schöpft den Höchstbetrag von 1\.900,00 €.*voraussichtlich nicht aus/);
  });

  it("names what is left of the Höchstbetrag, and that the KV is missing when nothing was read", () => {
    const low = mapToForm(2025, [v(1, "beitragsbescheinigung_kv", "kv_basis", 150000), premium(2, 1290)], { joint: false, paidInYear: new Map([[2, paid(16200, 12)]]) });
    expect(find(low, "vorsorge.unfall_haftpflicht_risiko", "return")!.notes.join(" ")).toMatch(/höchstens 1\.300,00 €/);
    const none = mapToForm(2025, [premium(2, 1290)], { joint: false, paidInYear: new Map([[2, paid(16200, 12)]]) });
    expect(find(none, "vorsorge.unfall_haftpflicht_risiko", "return")!.notes.join(" ")).toMatch(/noch nicht erfasst/);
  });
});

describe("Kindergeld (Anlage Kind, Zeile 6)", () => {
  const kg = (documentId: number, fields: Record<string, number>, owner: EvidenceValue["owner"] = "child:7", status: EvidenceValue["status"] = "read") =>
    Object.entries(fields).map(([field, value]) => v(documentId, "kindergeldbescheid", field, value, owner, status));
  const claim = (m: ReturnType<typeof mapToForm>, owner = "child:7") => find(m, "kind.kindergeld_anspruch", owner);

  it("counts the months of the year an old Bescheid still covers at the year's rate", () => {
    const m = mapToForm(2025, kg(1, { monatsbetrag: 21900, ab_monat: 201901 }), { joint: true, issuers: new Map([[1, "Familienkasse Musterstadt"]]) });
    const c = claim(m)!;
    expect(c.cents).toBe(12 * 25500);
    expect(c).toMatchObject({ kennzahl: "15" });
    expect(c.field.line).toBe(6);
    expect(c.contributions[0]!.basis).toBe("12 Monate (01/2025–12/2025) × 255,00 € (Satz 2025, § 66 Abs. 1 EStG)");
    expect(c.notes).toContain("Zeile 7: zuständige Familienkasse laut Bescheid: Familienkasse Musterstadt.");
    expect(c.notes.some((n) => n.startsWith("Kein Ende im Bescheid gelesen"))).toBe(true);
    expect(c.notes.some((n) => n.startsWith("§ 31 EStG"))).toBe(true);
  });

  it("stops at the end of the period and at the month before a cancellation", () => {
    expect(claim(mapToForm(2025, kg(1, { monatsbetrag: 25500, ab_monat: 202503, bis_monat: 202509 }), { joint: false }))!.cents).toBe(7 * 25500);
    const cancelled = claim(mapToForm(2025, kg(1, { monatsbetrag: 25500, ab_monat: 201901, aufgehoben_ab: 202508 }), { joint: false }))!;
    expect(cancelled.cents).toBe(7 * 25500);
    expect(cancelled.notes.some((n) => n.startsWith("Kein Ende"))).toBe(false);
  });

  it("counts months two Bescheide cover only once, for the newer one", () => {
    const m = mapToForm(2025, [...kg(1, { monatsbetrag: 25000, ab_monat: 201901 }), ...kg(2, { monatsbetrag: 25500, ab_monat: 202501 })], { joint: false });
    const c = claim(m)!;
    expect(c.cents).toBe(12 * 25500);
    expect(c.contributions.map((x) => [x.documentId, x.cents])).toEqual([[2, 12 * 25500], [1, 0]]);
    expect(c.contributions[1]!.basis).toContain("schon durch einen neueren Bescheid abgedeckt");
  });

  it("leaves out a Bescheid whose period does not reach the year, and asks for a start it could not read", () => {
    const m = mapToForm(2025, [
      ...kg(1, { monatsbetrag: 25000, ab_monat: 201901, bis_monat: 202412 }),
      ...kg(2, { monatsbetrag: 25500 }),
      ...kg(3, { ab_monat: 202501 }, "child:7", "rejected"),
      v(3, "kindergeldbescheid", "monatsbetrag", 25500, "child:7"),
    ], { joint: false });
    expect(claim(m)).toBeUndefined();
    expect(m.skipped.map((s) => [s.value.documentId, s.reason.slice(0, 25)])).toEqual([
      [3, "Anspruch aus dem Zeitraum"],
      [2, "Anspruch aus dem Zeitraum"],
      [1, "Zeitraum des Bescheids re"],
    ]);
  });

  it("needs the Bescheid's amount before 2023, when the rate depended on the child", () => {
    const m = mapToForm(2021, kg(1, { monatsbetrag: 21900, ab_monat: 201901 }), { joint: false });
    expect(claim(m)!.cents).toBe(12 * 21900);
    expect(claim(m)!.notes.some((n) => n.includes("wievielte Kind"))).toBe(true);
    const misread = mapToForm(2021, [...kg(1, { ab_monat: 201901 }), v(1, "kindergeldbescheid", "monatsbetrag", 21900, "child:7", "rejected")], { joint: false });
    expect(claim(misread)).toBeUndefined();
    // From 2023 on the misread amount does not matter: the law gives the rate.
    const now = mapToForm(2025, [...kg(1, { ab_monat: 201901 }), v(1, "kindergeldbescheid", "monatsbetrag", 99, "child:7", "rejected")], { joint: false });
    expect(claim(now)!.cents).toBe(12 * 25500);
  });

  it("asks which child when the Bescheid names none", () => {
    const m = mapToForm(2025, kg(1, { monatsbetrag: 25500, ab_monat: 202501 }, "none"), { joint: true });
    expect(claim(m, "child:?")!.notes).toContain("Kind zuordnen: der Beleg nennt kein Kind des Haushalts.");
  });
});
