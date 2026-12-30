/**
 * The check after the guided tax return end to end: asked for, the model's
 * verdict arrives, values go through as "von der App geprüft", and a
 * correction takes them back. Synthetic documents and amounts only.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import db from "../../db/database";
import { documentScanQueue, documentTaxValue, documents } from "../../db/schema";
import { buildTaxFormValues, correctTaxValue } from "../tax-form-values";
import { loadTaxOpen } from "../tax-open";
import { evaluateTaxCheck, refreshTaxCheckIfStale, requestTaxCheck } from "./check";
import { MIN_DECISIONS } from "./rules";
import { buildVerdictPrompt, runTaxCheckVerdict, type TaxCheckJudge } from "./verdict";
import { findEvidenceKind } from "../tax-evidence-kinds";

const USER = 991780;
const LOHN = 991781;
const HISTORY = Array.from({ length: MIN_DECISIONS }, (_, i) => 991782 + i);
const DOCS = [LOHN, ...HISTORY];
const YEAR = 2031;

async function insertDoc(id: number, year: number, date: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO documents
      (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
       status, extracted_text, tax_role, tax_relevant, tax_year, document_type, title, doc_date)
    VALUES
      (${id}, ${USER}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`},
       'ready', 'Lohnsteuerbescheinigung Beispiel GmbH 3. Bruttoarbeitslohn 30.000,00', 'beleg', true, ${year}, 'bescheinigung',
       'Lohnsteuerbescheinigung', ${date})`);
  await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${id}, 'lohnsteuerbescheinigung')`);
}

async function value(documentId: number, year: number, status: "read" | "confirmed", decidedBy: number | null = null): Promise<number> {
  const [row] = await db.insert(documentTaxValue).values({
    document_id: documentId,
    tax_year: year,
    owner: "self",
    evidence_kind: "lohnsteuerbescheinigung",
    field_key: "bruttoarbeitslohn",
    value: 3_000_000,
    printed: "30.000,00",
    quote: "3. Bruttoarbeitslohn 30.000,00",
    page: 1,
    status,
    corrected_by: decidedBy,
  }).returning({ id: documentTaxValue.id });
  return row!.id;
}

const judge = (verdict: string, reason = "Passt zur Art."): TaxCheckJudge => ({ judge: async () => ({ verdict, reason }) });

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  await db.execute(sql`DELETE FROM tax_return_check WHERE user_id = ${USER}`);
}

describe("check after the guided tax return", () => {
  let read = 0;

  beforeEach(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${USER}, ${`u${USER}@test.local`}, ${`User${USER}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    await cleanup();
    await insertDoc(LOHN, YEAR, `${YEAR + 1}-02-10`);
    read = await value(LOHN, YEAR, "read");
  });
  afterAll(cleanup);

  it("judges nothing until it is asked for", async () => {
    const r = await evaluateTaxCheck(USER, YEAR, null, null);
    expect(r).toMatchObject({ requested_at: null, values: [] });
    const form = await buildTaxFormValues(USER, YEAR);
    expect(form.values[0]!.contributions[0]!.app_check).toBeNull();
  });

  it("asks the model, and waits for it", async () => {
    const r = await requestTaxCheck(USER, YEAR, null, null);
    expect(r.requested_at).not.toBeNull();
    expect(r).toMatchObject({ accepted: 0, flagged: 1, pending: 1 });
    expect(r.values[0]!.findings).toContain("Die Prüfung durch das KI-Modell steht noch aus.");
    const jobs = await db.select().from(documentScanQueue)
      .where(and(eq(documentScanQueue.document_id, LOHN), eq(documentScanQueue.service, "tax_check")));
    expect(jobs).toHaveLength(1);
  });

  it("lets a value through once the model and the user's record agree, and marks it in the form", async () => {
    for (const [i, id] of HISTORY.entries()) {
      await insertDoc(id, YEAR - 3, `${YEAR - 2}-01-${String(i + 1).padStart(2, "0")}`);
      await value(id, YEAR - 3, "confirmed", USER);
    }
    await requestTaxCheck(USER, YEAR, null, null);
    expect(await runTaxCheckVerdict(LOHN, judge("schluessig"))).toEqual({ verdict: "schluessig", reason: "Passt zur Art." });

    // The verdict made the stored check stale; the next look evaluates again.
    await refreshTaxCheckIfStale(USER, YEAR, null, null);
    const form = await buildTaxFormValues(USER, YEAR);
    const brutto = form.values.find((v) => v.key === "n.bruttoarbeitslohn")!;
    expect(brutto).toMatchObject({ open: 0, app_checked: 1 });
    expect(brutto.contributions[0]!.app_check).toEqual({ accepted: true, findings: [] });
    expect((await loadTaxOpen(USER, YEAR, null)).counts.unchecked).toBe(0);

    // A correction is the user's word: the app's acceptance no longer holds.
    await correctTaxValue(USER, read, 3_100_000);
    const after = await buildTaxFormValues(USER, YEAR);
    expect(after.values.find((v) => v.key === "n.bruttoarbeitslohn")!.contributions[0]).toMatchObject({ status: "corrected", app_check: null });
  });

  it("keeps a doubtful verdict as the reason to look", async () => {
    await requestTaxCheck(USER, YEAR, null, null);
    await runTaxCheckVerdict(LOHN, judge("fraglich", "Das ist eine Gehaltsabrechnung, keine Bescheinigung."));
    const r = await evaluateTaxCheck(USER, YEAR, null, null);
    expect(r.documents).toEqual([{ document_id: LOHN, verdict: "fraglich", reason: "Das ist eine Gehaltsabrechnung, keine Bescheinigung." }]);
    expect(r.values[0]!.findings).toContain("KI-Modell: fraglich – Das ist eine Gehaltsabrechnung, keine Bescheinigung.");
    expect((await loadTaxOpen(USER, YEAR, null)).counts.unchecked).toBe(1);
  });

  it("refuses an answer that is no verdict", async () => {
    await expect(runTaxCheckVerdict(LOHN, judge("bestimmt"))).rejects.toThrow("no verdict");
  });

  it("shows the model the kind and the values, never asking it for a number", () => {
    const prompt = buildVerdictPrompt(findEvidenceKind("lohnsteuerbescheinigung")!, YEAR, [{ label: "Bruttoarbeitslohn", shown: "30.000,00" }], "Text");
    expect(prompt).toContain("„Lohnsteuerbescheinigung“ für das Steuerjahr 2031");
    expect(prompt).toContain("- Bruttoarbeitslohn: 30.000,00");
    expect(prompt).toContain("Nenne im Satz keine Beträge.");
  });
});
