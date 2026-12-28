/**
 * The Beleg dialog's server side: the user names the kind of evidence, the
 * next reading takes that kind, values the model missed can be stated, and
 * one read returns everything the dialog shows. Synthetic documents only.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

vi.mock("./scan-worker", () => ({ triggerWorkers: vi.fn() }));
vi.mock("./relocate", () => ({ relocateDocument: vi.fn(async () => "") }));
vi.mock("./llm-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./llm-client")>()),
  jsonPrompt: vi.fn(async () => { throw new Error("no model in tests"); }),
}));

import db from "../db/database";
import { documentScanQueue, documentTaxReading, documentTaxSections, documentTaxValue, documents } from "../db/schema";
import { findEvidenceKind } from "./tax-evidence-kinds";
import { checkStatedValue, chooseEvidenceKind, loadTaxBeleg, sectionsForKind, stateTaxValue } from "./tax-beleg";
import { runTaxValues, type TaxValueReader } from "./tax-values";

const LOHN = findEvidenceKind("lohnsteuerbescheinigung")!;
const HANDWERK = findEvidenceKind("handwerkerrechnung")!;
const KINDERGELD = findEvidenceKind("kindergeldbescheid")!;

const USER_ID = 991740;
const DOC = 991741;
const YEAR = 2032;

const INVOICE_TEXT = [
  "Rechnung Nr. 0000-001",
  "Beispiel Sanitär GmbH, Beispielstraße 1, 12345 Musterstadt",
  "Wartung Heizungsanlage, Arbeitslohn 180,00",
  "Material 40,00",
  "Rechnungsbetrag 220,00",
].join("\n");

async function cleanup() {
  await db.delete(documents).where(eq(documents.id, DOC));
}

async function sections(): Promise<string[]> {
  const rows = await db.select({ s: documentTaxSections.tax_section }).from(documentTaxSections).where(eq(documentTaxSections.document_id, DOC));
  return rows.map((r) => r.s).sort();
}

/** A reader that would always say Lohnsteuerbescheinigung: the model's wrong guess. */
const wrongModel = (answer: unknown): TaxValueReader & { picked: number } => {
  const r = {
    picked: 0,
    async pickKind(kinds: readonly { key: string }[]) {
      r.picked++;
      return kinds.find((k) => k.key === "lohnsteuerbescheinigung") as never ?? null;
    },
    async readValues() {
      return answer;
    },
  };
  return r;
};

describe("sectionsForKind", () => {
  it("takes the kind's sections and keeps only those no kind claims", () => {
    expect(sectionsForKind(HANDWERK, ["anlage-n", "vorsorgeaufwand"])).toEqual(["haushaltsnahe"]);
    expect(sectionsForKind(LOHN, [])).toEqual(["anlage-n", "vorsorgeaufwand"]);
    expect(sectionsForKind(HANDWERK, ["haushaltsnahe", "eine-andere-sektion"])).toEqual(["haushaltsnahe", "eine-andere-sektion"]);
  });
});

describe("checkStatedValue", () => {
  const field = (kind: typeof HANDWERK, key: string) => kind.fields.find((f) => f.key === key)!;

  it("takes cents, flags and months, and nothing else", () => {
    expect(checkStatedValue(field(HANDWERK, "arbeitskosten"), 18000)).toBe(18000);
    expect(() => checkStatedValue(field(HANDWERK, "arbeitskosten"), -1)).toThrow();
    expect(() => checkStatedValue(field(HANDWERK, "arbeitskosten"), 1.5)).toThrow();
    expect(checkStatedValue(field(HANDWERK, "bargeld"), 1)).toBe(1);
    expect(() => checkStatedValue(field(HANDWERK, "bargeld"), 2)).toThrow();
    expect(checkStatedValue(field(KINDERGELD, "ab_monat"), 203201)).toBe(203201);
    expect(() => checkStatedValue(field(KINDERGELD, "ab_monat"), 203213)).toThrow();
    expect(() => checkStatedValue(field(KINDERGELD, "ab_monat"), 2032)).toThrow();
  });
});

describe("the Beleg dialog", () => {
  beforeEach(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${USER_ID}, ${`u${USER_ID}@test.local`}, ${`User${USER_ID}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    await cleanup();
    await db.execute(sql`
      INSERT INTO documents
        (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
         status, extracted_text, tax_role, tax_relevant, tax_year, document_type)
      VALUES
        (${DOC}, ${USER_ID}, ${`sha-${DOC}`}, 'rechnung.pdf', 'application/pdf', 1, ${`/tmp/d-${DOC}.pdf`},
         'ready', ${INVOICE_TEXT}, 'beleg', true, ${YEAR}, 'bescheinigung')`);
    await db.execute(sql`INSERT INTO document_tax_sections (document_id, tax_section) VALUES (${DOC}, 'anlage-n')`);
  });
  afterAll(cleanup);

  it("reads the document as the kind the user chose and drops what belonged to the wrong one", async () => {
    // The model read the invoice as a Lohnsteuerbescheinigung, and the user confirmed a value of it.
    await runTaxValues(DOC, wrongModel({ values: [{ field: "bruttoarbeitslohn", printed: "220,00" }] }));
    await db.update(documentTaxValue).set({ status: "confirmed" }).where(eq(documentTaxValue.document_id, DOC));
    expect((await loadTaxBeleg(USER_ID, DOC, false)).kind).toEqual({ key: "lohnsteuerbescheinigung", name: LOHN.name, chosen_by: "model" });

    await chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", null);
    expect(await sections()).toEqual(["haushaltsnahe"]);
    const [doc] = await db.select().from(documents).where(eq(documents.id, DOC));
    expect(doc).toMatchObject({ tax_role: "beleg", tax_year: YEAR, tax_reviewed: true, tax_review_needed: false });

    const model = wrongModel({ values: [{ field: "arbeitskosten", printed: "180,00" }, { field: "rechnungsbetrag", printed: "220,00" }] });
    expect(await runTaxValues(DOC, model)).toEqual({ kind: "handwerkerrechnung", read: 2, rejected: 0 });
    expect(model.picked).toBe(0);

    const values = await db.select().from(documentTaxValue).where(eq(documentTaxValue.document_id, DOC));
    expect(values.map((v) => [v.evidence_kind, v.field_key, Number(v.value)]).sort()).toEqual([
      ["handwerkerrechnung", "arbeitskosten", 18000],
      ["handwerkerrechnung", "rechnungsbetrag", 22000],
    ]);
    const [reading] = await db.select().from(documentTaxReading).where(eq(documentTaxReading.document_id, DOC));
    expect(reading).toMatchObject({ evidence_kind: "handwerkerrechnung", kind_source: "user" });
  });

  it("lets the model choose again once the document leaves the kind's sections", async () => {
    await chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", null);
    await db.delete(documentTaxSections).where(eq(documentTaxSections.document_id, DOC));
    await db.insert(documentTaxSections).values({ document_id: DOC, tax_section: "anlage-n" });
    const model = wrongModel({ values: [] });
    await runTaxValues(DOC, model);
    expect(model.picked).toBe(1);
  });

  it("refuses a kind it does not know and a document without a year", async () => {
    await expect(chooseEvidenceKind(USER_ID, DOC, false, "gibt-es-nicht", null)).rejects.toThrow(/unknown evidence kind/);
    await db.update(documents).set({ tax_year: null }).where(eq(documents.id, DOC));
    await expect(chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", null)).rejects.toThrow(/tax_year/);
    await chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", YEAR);
    const [doc] = await db.select().from(documents).where(eq(documents.id, DOC));
    expect(doc!.tax_year).toBe(YEAR);
  });

  it("stores a value the model missed as corrected, and a re-read keeps it", async () => {
    await expect(stateTaxValue(USER_ID, DOC, false, "arbeitskosten", 18000)).rejects.toThrow(/kind of evidence/);
    await chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", null);
    await expect(stateTaxValue(USER_ID, DOC, false, "bruttoarbeitslohn", 1)).rejects.toThrow(/no field/);

    const stated = await stateTaxValue(USER_ID, DOC, false, "arbeitskosten", 17500);
    expect(stated).toMatchObject({ value: 17500, status: "corrected", printed: null });
    // Stating it again changes the same row.
    const again = await stateTaxValue(USER_ID, DOC, false, "arbeitskosten", 18000);
    expect(again.id).toBe(stated.id);

    await runTaxValues(DOC, wrongModel({ values: [{ field: "arbeitskosten", printed: "180,00" }, { field: "rechnungsbetrag", printed: "220,00" }] }));
    // The job ran by hand here; the queue still holds the one the choice put there.
    await db.delete(documentScanQueue).where(eq(documentScanQueue.document_id, DOC));
    const beleg = await loadTaxBeleg(USER_ID, DOC, false);
    expect(beleg.kind).toEqual({ key: "handwerkerrechnung", name: HANDWERK.name, chosen_by: "user" });
    expect(beleg.reading).toBe("done");
    const byKey = new Map(beleg.fields.map((f) => [f.key, f]));
    expect(byKey.get("arbeitskosten")!.value).toMatchObject({ value: 18000, status: "corrected" });
    expect(byKey.get("rechnungsbetrag")!.value).toMatchObject({ value: 22000, status: "read" });
    expect(byKey.get("material")!.value).toBeNull();
    expect(byKey.get("arbeitskosten")!.part_of).toEqual({ key: "rechnungsbetrag", label: "Rechnungsbetrag brutto", own_line: false });
    expect(beleg.kinds.find((k) => k.key === "handwerkerrechnung")).toMatchObject({ payment: "required" });
  });

  it("tells a pending reading apart from none", async () => {
    expect((await loadTaxBeleg(USER_ID, DOC, false)).reading).toBe("never");
    await chooseEvidenceKind(USER_ID, DOC, false, "handwerkerrechnung", null);
    expect((await loadTaxBeleg(USER_ID, DOC, false)).reading).toBe("pending");
  });
});
