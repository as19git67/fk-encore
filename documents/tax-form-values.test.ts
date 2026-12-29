/**
 * The values of a year by form field (steuer-ausfuellhilfe, stage 3): the
 * sums over the stored evidence values, only from documents the caller may
 * see, joint assessment from the household, and confirming and correcting a
 * value. Synthetic documents and amounts only.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxValue, documents, financeAccount, financeAccountAccess, financeAccountType, financeTransaction, financeTransactionDocument } from "../db/schema";
import {
  buildTaxFormValues,
  confirmDocumentTaxValue,
  confirmTaxValue,
  correctDocumentTaxValue,
  correctTaxValue,
  getTaxFormValues,
  isJointReturn,
  ownerLabel,
} from "./tax-form-values";
import { runTaxValues, type TaxValueReader } from "./tax-values";

const USER = 991660;
const STRANGER = 991661;
const LOHN_A = 991662;
const LOHN_B = 991663;
const HANDWERK = 991664;
const FOREIGN = 991665;
const UNREAD = 991666;
const LAST_LOHN = 991667;
const LAST_SPENDE = 991668;
const KINDERGELD = 991669;
const DOCS = [LOHN_A, LOHN_B, HANDWERK, FOREIGN, UNREAD, LAST_LOHN, LAST_SPENDE, KINDERGELD];
// Every query is the test user's, so other files' 2025 documents do not count.
const YEAR = 2025;

async function insertDoc(id: number, owner: number, title: string, read = true, year = YEAR): Promise<void> {
  await db.execute(sql`
    INSERT INTO documents
      (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
       status, extracted_text, tax_role, tax_relevant, tax_year, document_type, title)
    VALUES
      (${id}, ${owner}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`},
       'ready', 'Beispieltext', 'beleg', true, ${year}, 'bescheinigung', ${title})`);
  if (read) await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${id}, 'lohnsteuerbescheinigung')`);
}

async function value(documentId: number, kind: string, field: string, cents: number, owner: string, status = "read", extra: { printed?: string; quote?: string; note?: string; year?: number } = {}): Promise<number> {
  const [row] = await db.insert(documentTaxValue).values({
    document_id: documentId,
    tax_year: extra.year ?? YEAR,
    owner,
    evidence_kind: kind,
    field_key: field,
    value: cents,
    printed: extra.printed ?? null,
    quote: extra.quote ?? null,
    page: 1,
    status: status as "read",
    note: extra.note ?? null,
  }).returning({ id: documentTaxValue.id });
  return row!.id;
}

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  await db.execute(sql`DELETE FROM user_subject_persons WHERE user_id IN (${USER}, ${STRANGER})`);
}

async function addSpouse(ownReturnFrom: number | null = null) {
  await db.execute(sql`INSERT INTO user_subject_persons (user_id, full_name, relation_tag, relation_kind, own_tax_return_from_tax_year)
    VALUES (${USER}, 'Erika Beispiel', 'Ehefrau', 'spouse', ${ownReturnFrom})`);
}

function auth(permissions: string[], userID = String(USER)) {
  vi.mocked(getAuthData).mockReturnValue({ userID, permissions } as never);
}

describe("values by form field", () => {
  let brutto = 0;
  let lohnsteuer = 0;
  let rejected = 0;

  beforeEach(async () => {
    for (const id of [USER, STRANGER]) {
      await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    }
    await cleanup();
    await insertDoc(LOHN_A, USER, "Lohnsteuerbescheinigung Beispiel GmbH");
    await insertDoc(LOHN_B, USER, "Lohnsteuerbescheinigung Muster AG");
    await insertDoc(HANDWERK, USER, "Rechnung Malerbetrieb");
    await insertDoc(FOREIGN, STRANGER, "Fremder Beleg");
    await insertDoc(UNREAD, USER, "Noch nicht gelesen", false);
    brutto = await value(LOHN_A, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 3000000, "self", "read", { printed: "30.000,00", quote: "3. Bruttoarbeitslohn 30.000,00" });
    lohnsteuer = await value(LOHN_A, "lohnsteuerbescheinigung", "lohnsteuer", 450000, "self");
    await value(LOHN_B, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 1200000, "self", "confirmed");
    await value(LOHN_B, "lohnsteuerbescheinigung", "rv_arbeitnehmer", 111600, "spouse");
    await value(HANDWERK, "handwerkerrechnung", "arbeitskosten", 64000, "joint");
    await value(HANDWERK, "handwerkerrechnung", "material", 30000, "joint");
    await value(HANDWERK, "handwerkerrechnung", "rechnungsbetrag", 99900, "joint", "rejected", { printed: "999,00", note: "Zahl steht nicht im Text" });
    rejected = await value(LOHN_A, "lohnsteuerbescheinigung", "kirchensteuer", 61200, "self", "rejected", { printed: "612,00", note: "Zahl steht nicht im Text" });
    await value(FOREIGN, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 9900000, "self");
  });
  afterAll(cleanup);

  it("sums the caller's evidence per field and owner, with line, Kennzahl and where each value came from", async () => {
    const r = await buildTaxFormValues(USER, YEAR);
    const brutto = r.values.find((v) => v.key === "n.bruttoarbeitslohn" && v.owner === "self")!;
    // The stranger's 99.000 € stay out.
    expect(brutto.cents).toBe(4200000);
    expect(brutto).toMatchObject({ line: 5, kennzahl: "110", place: "Zeile 5 · Kz 110", checked: true, prefilled: true, open: 1 });
    expect(brutto.anlage_name).toContain("Anlage N");
    expect(brutto.contributions.map((c) => [c.document_title, c.cents, c.status])).toEqual([
      ["Lohnsteuerbescheinigung Beispiel GmbH", 3000000, "read"],
      ["Lohnsteuerbescheinigung Muster AG", 1200000, "confirmed"],
    ]);
    expect(brutto.contributions[0]).toMatchObject({ printed: "30.000,00", quote: "3. Bruttoarbeitslohn 30.000,00", page: 1, field_label: "Bruttoarbeitslohn", evidence_kind_name: "Lohnsteuerbescheinigung" });
    expect(r.values.find((v) => v.key === "haushaltsnahe.handwerker")).toMatchObject({ owner: "return", cents: 64000, place: "Zeile 9 · Kz 214" });
    expect(r).toMatchObject({ year: YEAR, exact: true, joint: false, documents_read: 3, documents_unread: 1 });
  });

  it("says which value of the same document a part is contained in", async () => {
    await value(LOHN_B, "jahressteuerbescheinigung", "ertraege", 150000, "self");
    await value(LOHN_B, "jahressteuerbescheinigung", "gewinne_aktien", 30000, "self");
    await value(LOHN_A, "jahressteuerbescheinigung", "gewinne_aktien", 20000, "self");
    const r = await buildTaxFormValues(USER, YEAR);
    const byDoc = Object.fromEntries(r.values.find((v) => v.key === "kap.gewinne_aktien")!.contributions.map((c) => [c.document_id, c]));
    expect(byDoc[LOHN_B]!.part_of).toEqual({ label: "Höhe der Kapitalerträge", cents: 150000, own_line: true });
    expect(byDoc[LOHN_B]!.field_help).toContain("nur der Gewinn aus dem Verkauf von Aktien");
    // Never the total of another certificate.
    expect(byDoc[LOHN_A]!.part_of).toMatchObject({ cents: null });
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn")!.contributions[0]).toMatchObject({ field_help: null, part_of: null });
    // The invoice total was rejected: it is not quoted as the whole.
    expect(r.values.find((v) => v.key === "haushaltsnahe.handwerker")!.contributions[0]!.part_of).toMatchObject({ cents: null, own_line: false });
  });

  it("lists a rejected value for correction, and leaves out what only steers a rule", async () => {
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.skipped.map((s) => [s.value_id, s.field_label, s.reason])).toEqual([
      [rejected, "Einbehaltene Kirchensteuer des Arbeitnehmers", "Zahl steht nicht im Text"],
    ]);
  });

  it("skips a cash payment with the passage it was read from, and counts it once a bank booking is linked", async () => {
    const flag = await value(HANDWERK, "handwerkerrechnung", "bargeld", 1, "joint", "read", { quote: "Betrag bar erhalten" });
    const cash = (await buildTaxFormValues(USER, YEAR)).skipped.find((s) => s.document_id === HANDWERK)!;
    expect(cash).toMatchObject({ field_label: "Arbeits-, Fahrt- und Maschinenkosten (Lohnanteil)", cash_flag_value_id: flag });
    expect(cash.reason).toBe("§ 35a Abs. 5 EStG: bar bezahlt, zählt nicht (gelesen aus „Betrag bar erhalten“)");

    const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "giro"));
    const [account] = await db.insert(financeAccount)
      .values({ bankcontact_id: null, type_id: type!.id, currency_code: "EUR", account_number: "TAX-CASH-1", label: "Giro Test" })
      .returning({ id: financeAccount.id });
    try {
      const [tx] = await db.insert(financeTransaction)
        .values({ account_id: account!.id, booking_date: "2025-05-02", amount: "-999.00", currency_code: "EUR", counterparty: "Malerbetrieb Beispiel", dedupe_hash: "taxcash".padEnd(64, "0") })
        .returning({ id: financeTransaction.id });
      await db.insert(financeTransactionDocument).values({ transaction_id: tx!.id, document_id: HANDWERK });
      const r = await buildTaxFormValues(USER, YEAR);
      expect(r.skipped.find((s) => s.document_id === HANDWERK)).toBeUndefined();
      expect(r.values.find((v) => v.key === "haushaltsnahe.handwerker")!.cents).toBe(64000);
    } finally {
      await db.delete(financeTransaction).where(eq(financeTransaction.account_id, account!.id));
      await db.delete(financeAccount).where(eq(financeAccount.id, account!.id));
    }
  });

  it("assesses jointly while a spouse has no return of their own, and puts Person B under the 400s", async () => {
    expect(await isJointReturn(USER, YEAR, null)).toBe(false);
    await addSpouse();
    expect(await isJointReturn(USER, YEAR, null)).toBe(true);
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.values.find((v) => v.key === "vorsorge.rv_arbeitnehmer")).toMatchObject({ owner: "spouse", owner_label: "Person B (Ehegatte)", kennzahl: "400", place: "Zeile 4 · Kz 400" });
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn")!.owner_label).toBe("Person A (Sie)");
    expect(r.joint).toBe(true);
  });

  it("takes a premium's year from its bookings, on accounts the caller may read, and names the change", async () => {
    const PREMIUM = LAST_SPENDE + 100;
    await db.delete(documents).where(eq(documents.id, PREMIUM));
    await insertDoc(PREMIUM, USER, "Beitragsrechnung Unfallversicherung", false);
    await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${PREMIUM}, 'versicherungsbeitrag')`);
    await value(PREMIUM, "versicherungsbeitrag", "beitrag", 1290, "joint");
    const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "giro"));
    const [account] = await db.insert(financeAccount)
      .values({ bankcontact_id: null, type_id: type!.id, currency_code: "EUR", account_number: "TAX-PREMIUM-1", label: "Giro Beiträge" })
      .returning({ id: financeAccount.id });
    try {
      for (let m = 1; m <= 12; m++) {
        const [tx] = await db.insert(financeTransaction)
          .values({ account_id: account!.id, booking_date: `2025-${String(m).padStart(2, "0")}-01`, amount: m < 7 ? "-12.90" : "-14.10", currency_code: "EUR", counterparty: "Beispiel Versicherung", dedupe_hash: `taxprem-${m}-`.padEnd(64, "0") })
          .returning({ id: financeTransaction.id });
        await db.insert(financeTransactionDocument).values({ transaction_id: tx!.id, document_id: PREMIUM });
      }
      // Without finance.view nothing can be summed, and nothing is guessed.
      const blind = await buildTaxFormValues(USER, YEAR);
      expect(blind.values.find((v) => v.key === "vorsorge.unfall_haftpflicht_risiko")).toBeUndefined();
      expect(blind.skipped.find((s) => s.document_id === PREMIUM)!.reason).toMatch(/ohne Zugriff auf Finanzen/);
      // An account the caller may not read does not count either.
      const noAccess = await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false });
      expect(noAccess.skipped.find((s) => s.document_id === PREMIUM)!.reason).toMatch(/keine verknüpfte Buchung/);
      await db.insert(financeAccountAccess).values({ account_id: account!.id, user_id: USER, level: "read" });
      const r = await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false });
      const v = r.values.find((x) => x.key === "vorsorge.unfall_haftpflicht_risiko")!;
      expect(v).toMatchObject({ cents: 6 * 1290 + 6 * 1410, place: "Zeile 46 · Kz 502" });
      expect(v.contributions[0]!.basis!.replace(/\s/g, " ")).toBe("Summe von 12 Abbuchungen 2025; ab 01.07.2025 14,10 € statt 12,90 €");
      // A Versicherungsschein of an earlier year serves the years it is paid in.
      await db.execute(sql`UPDATE documents SET tax_year = 2023, document_type = 'vertrag' WHERE id = ${PREMIUM}`);
      await db.execute(sql`UPDATE document_tax_value SET tax_year = 2023 WHERE document_id = ${PREMIUM}`);
      const carried = await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false });
      expect(carried.values.find((x) => x.key === "vorsorge.unfall_haftpflicht_risiko")!.cents).toBe(6 * 1290 + 6 * 1410);
      // …but not a year it was not paid in.
      const before = await buildTaxFormValues(USER, 2024, null, { financeAdmin: false });
      expect(before.values.find((x) => x.key === "vorsorge.unfall_haftpflicht_risiko")).toBeUndefined();
    } finally {
      await db.delete(financeTransaction).where(eq(financeTransaction.account_id, account!.id));
      await db.delete(financeAccount).where(eq(financeAccount.id, account!.id));
      await db.delete(documents).where(eq(documents.id, PREMIUM));
    }
  });

  it("asks whose a value is when the document names neither spouse, and follows a person linked later", async () => {
    await addSpouse();
    await db.execute(sql`INSERT INTO user_subject_persons (user_id, full_name, relation_tag, relation_kind)
      VALUES (${USER}, 'Max Beispiel', 'Ich', 'self')`);
    await db.execute(sql`UPDATE document_tax_value SET owner = 'none' WHERE document_id = ${LOHN_B}`);
    const open = await buildTaxFormValues(USER, YEAR);
    expect(open.values.find((v) => v.key === "n.bruttoarbeitslohn" && v.owner === "person:?")).toMatchObject({
      owner_label: "Person nicht zugeordnet",
      cents: 1200000,
    });
    // The user links the spouse: the value moves without a re-read.
    await db.execute(sql`INSERT INTO document_subject_persons (document_id, subject_person_id)
      SELECT ${LOHN_B}, id FROM user_subject_persons WHERE user_id = ${USER} AND relation_kind = 'spouse'`);
    const linked = await buildTaxFormValues(USER, YEAR);
    expect(linked.values.find((v) => v.key === "n.bruttoarbeitslohn" && v.owner === "spouse")!.cents).toBe(1200000);
    expect(linked.values.some((v) => v.owner === "person:?")).toBe(false);
  });

  it("gives an unassigned value to the user while no Bezugsperson can name the user", async () => {
    await addSpouse();
    await db.execute(sql`UPDATE document_tax_value SET owner = 'none' WHERE document_id = ${LOHN_B}`);
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn" && v.owner === "self")!.cents).toBe(3000000 + 1200000);
  });

  it("counts a Kindergeldbescheid of an earlier year in every year its period reaches, with the Familienkasse", async () => {
    await insertDoc(KINDERGELD, USER, "Kindergeldbescheid", true, 2019);
    await db.update(documents).set({ correspondent_display: "Familienkasse Musterstadt" }).where(eq(documents.id, KINDERGELD));
    await value(KINDERGELD, "kindergeldbescheid", "monatsbetrag", 19400, "none", "read", { year: 2019, printed: "194,00" });
    await value(KINDERGELD, "kindergeldbescheid", "ab_monat", 201905, "none", "read", { year: 2019, printed: "05/2019" });
    const claim = (await buildTaxFormValues(USER, YEAR)).values.find((v) => v.key === "kind.kindergeld_anspruch")!;
    expect(claim).toMatchObject({ owner: "child:?", cents: 12 * 25500, place: "Zeile 6 · Kz 15" });
    expect(claim.contributions[0]).toMatchObject({ document_title: "Kindergeldbescheid", value_cents: 19400, cents: 12 * 25500 });
    expect(claim.notes).toContain("Zeile 7: zuständige Familienkasse laut Bescheid: Familienkasse Musterstadt.");
    // Before the period began the Bescheid is no loss and not listed.
    const before = await buildTaxFormValues(USER, 2018);
    expect(before.values.find((v) => v.key === "kind.kindergeld_anspruch")).toBeUndefined();
    expect(before.skipped.some((s) => s.document_id === KINDERGELD)).toBe(false);
  });

  it("marks every place unchecked in a year without a catalogue of its own", async () => {
    const later = 2034;
    await db.execute(sql`UPDATE documents SET tax_year = ${later} WHERE id = ${LOHN_A}`);
    await db.execute(sql`UPDATE document_tax_value SET tax_year = ${later} WHERE document_id = ${LOHN_A}`);
    const r = await buildTaxFormValues(USER, later);
    expect(r).toMatchObject({ exact: false, catalogue_year: 2025 });
    expect(r.values.every((v) => v.place === "Kennzahl prüfen" && !v.checked)).toBe(true);
  });

  it("is single again from the year the spouse files alone", async () => {
    await addSpouse(YEAR);
    expect(await isJointReturn(USER, YEAR, null)).toBe(false);
    expect(await isJointReturn(USER, YEAR - 1, null)).toBe(true);
  });

  it("confirms a value, which then survives a re-read", async () => {
    expect(await confirmTaxValue(USER, lohnsteuer)).toEqual({ id: lohnsteuer, status: "confirmed", value_cents: 450000 });
    const reader: TaxValueReader = { async pickKind() { return null; }, async readValues() { return {}; } };
    await runTaxValues(LOHN_A, reader);
    const left = await db.select({ id: documentTaxValue.id, status: documentTaxValue.status }).from(documentTaxValue).where(eq(documentTaxValue.document_id, LOHN_A));
    // The read value went with the re-read; the confirmed one stayed.
    expect(left).toEqual([{ id: lohnsteuer, status: "confirmed" }]);
  });

  it("corrects a value, also a rejected one, and the sums follow", async () => {
    await correctTaxValue(USER, brutto, 3100000);
    await correctTaxValue(USER, rejected, 94000);
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn")!.cents).toBe(4300000);
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn")!.contributions[0]!.status).toBe("corrected");
    const [row] = await db.select().from(documentTaxValue).where(eq(documentTaxValue.id, brutto));
    expect(row).toMatchObject({ status: "corrected", value: 3100000, corrected_by: USER });
    // Confirming a corrected value keeps the correction.
    expect((await confirmTaxValue(USER, brutto)).status).toBe("corrected");
  });

  it("refuses values of documents the caller cannot see, and amounts that are no amounts", async () => {
    const foreign = (await db.select({ id: documentTaxValue.id }).from(documentTaxValue).where(eq(documentTaxValue.document_id, FOREIGN)))[0]!.id;
    await expect(confirmTaxValue(USER, foreign)).rejects.toThrow("not found");
    await expect(correctTaxValue(USER, foreign, 100)).rejects.toThrow("not found");
    await expect(correctTaxValue(USER, brutto, -5)).rejects.toThrow("value_cents");
    await expect(correctTaxValue(USER, brutto, 12.5)).rejects.toThrow("value_cents");
  });

  it("needs documents.view to read and documents.edit to change", async () => {
    auth(["module.documents"]);
    await expect(getTaxFormValues({ year: YEAR })).rejects.toThrow();
    auth(["module.documents", "documents.view"]);
    expect((await getTaxFormValues({ year: YEAR })).values.length).toBeGreaterThan(0);
    await expect(getTaxFormValues({ year: 1800 })).rejects.toThrow("year");
    await expect(confirmDocumentTaxValue({ id: lohnsteuer })).rejects.toThrow();
    auth(["module.documents", "documents.view", "documents.edit"]);
    expect((await correctDocumentTaxValue({ id: lohnsteuer, value_cents: 460000 })).status).toBe("corrected");
    // Another user's Steuerakte is not found.
    await expect(getTaxFormValues({ year: YEAR, tax_return_person: 1 })).rejects.toThrow("not found");
  });
});

describe("last year beside this year", () => {
  beforeEach(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${USER}, ${`u${USER}@test.local`}, ${`User${USER}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    await cleanup();
    await insertDoc(LOHN_A, USER, "Lohnsteuerbescheinigung Beispiel GmbH");
    await value(LOHN_A, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 4200000, "self");
    await insertDoc(LAST_LOHN, USER, "Lohnsteuerbescheinigung Vorjahr", true, YEAR - 1);
    await value(LAST_LOHN, "lohnsteuerbescheinigung", "bruttoarbeitslohn", 3950000, "self", "confirmed", { year: YEAR - 1 });
    await insertDoc(LAST_SPENDE, USER, "Zuwendungsbestätigung Beispielverein", true, YEAR - 1);
    await value(LAST_SPENDE, "zuwendungsbestaetigung", "betrag", 20000, "joint", "confirmed", { year: YEAR - 1 });
  });
  afterAll(cleanup);

  it("puts last year's value beside this year's and lists what came last year but not yet", async () => {
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.values.find((v) => v.key === "n.bruttoarbeitslohn")!.previous_cents).toBe(3950000);
    expect(r.previous).toEqual({
      year: YEAR - 1,
      missing: [{
        key: "sonder.spenden",
        anlage_name: expect.stringContaining("Sonderausgaben"),
        label: "Zuwendungen an steuerbegünstigte Organisationen",
        owner_label: "Erklärung",
        place: "Zeile 5 · Kz 123",
        unit: "cents",
        previous_cents: 20000,
        previous_documents: [{ document_id: LAST_SPENDE, document_title: "Zuwendungsbestätigung Beispielverein", issuer: null }],
        kinds: [{ key: "zuwendungsbestaetigung", name: expect.any(String) }],
      }],
    });
  });

  it("has no comparison without values last year", async () => {
    await db.delete(documents).where(inArray(documents.id, [LAST_LOHN, LAST_SPENDE]));
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.previous).toBeNull();
    expect(r.values[0]!.previous_cents).toBeNull();
  });
});

describe("ownerLabel", () => {
  it("names the owners as the forms do", () => {
    expect(ownerLabel("self", true)).toBe("Person A (Sie)");
    expect(ownerLabel("self", false)).toBe("Sie");
    expect(ownerLabel("spouse", true)).toBe("Person B (Ehegatte)");
    expect(ownerLabel("return", true)).toBe("Gemeinsam");
    expect(ownerLabel("child:7", false, new Map([["child:7", "Kind Beispiel"]]))).toBe("Kind Beispiel");
    expect(ownerLabel("child:?", false)).toBe("Kind nicht zugeordnet");
  });
});
