/**
 * Finding a missing Beleg: this year's documents, last year's sender first,
 * nothing that is already this kind for the year or a Beleg of another year.
 * Synthetic documents only.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { documents } from "../db/schema";
import { findTaxCandidates, rankCandidates, sameSender, type CandidateRow } from "./tax-find";

const row = (over: Partial<CandidateRow>): CandidateRow => ({
  id: 1, title: "Dokument", filename: "d.pdf", sender: null, issuer: null, docDate: "2034-03-01",
  documentType: "rechnung", taxRole: "keine", taxYear: null, readKind: null, ...over,
});

describe("sameSender", () => {
  it("matches one name inside the other, ignoring case and punctuation", () => {
    expect(sameSender("Beispielverein e.V.", "beispielverein")).toBe(true);
    expect(sameSender("Musterbank", "Beispielverein")).toBe(false);
    expect(sameSender("AB", "AB")).toBe(false);
  });
});

describe("rankCandidates", () => {
  it("puts last year's sender first and says why", () => {
    const out = rankCandidates([
      row({ id: 1, documentType: "bescheinigung", docDate: "2034-05-01" }),
      row({ id: 2, issuer: "Beispielverein e.V.", docDate: "2034-02-01" }),
    ], "zuwendungsbestaetigung", 2034, "Beispielverein");
    expect(out.map((c) => c.document_id)).toEqual([2, 1]);
    expect(out[0]!.reasons).toContain("gleicher Absender wie im Vorjahr");
    expect(out[1]!.reasons).toEqual(["passende Dokumentart"]);
  });

  it("leaves out what is already this kind for the year", () => {
    const out = rankCandidates([
      row({ id: 1, taxRole: "beleg", taxYear: 2034, readKind: "zuwendungsbestaetigung" }),
      row({ id: 2, taxRole: "beleg", taxYear: 2034, readKind: "handwerkerrechnung" }),
    ], "zuwendungsbestaetigung", 2034, null);
    expect(out.map((c) => c.document_id)).toEqual([2]);
    expect(out[0]!.kind_name).toBeTruthy();
  });
});

const USER_ID = 991760;
const [THIS_YEAR, NEXT_SPRING, LAST_YEARS_BELEG, OLD] = [991761, 991762, 991763, 991764];
const DOCS = [THIS_YEAR, NEXT_SPRING, LAST_YEARS_BELEG, OLD];
const YEAR = 2034;

describe("findTaxCandidates", () => {
  beforeEach(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${USER_ID}, ${`u${USER_ID}@test.local`}, ${`User${USER_ID}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    await db.delete(documents).where(inArray(documents.id, DOCS));
    const doc = (id: number, date: string, role: string, taxYear: number | null, issuer: string) => sql`
      (${id}, ${USER_ID}, ${`sha-${id}`}, ${`d-${id}.pdf`}, 'application/pdf', 1, ${`/tmp/d-${id}.pdf`}, 'ready',
       ${role}, ${role === "beleg"}, ${taxYear}, 'bescheinigung', ${date}, ${issuer}, ${`Brief ${id}`})`;
    await db.execute(sql`
      INSERT INTO documents
        (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status,
         tax_role, tax_relevant, tax_year, document_type, doc_date, correspondent_display, title)
      VALUES ${doc(THIS_YEAR, "2034-06-01", "keine", null, "Musterbank")},
             ${doc(NEXT_SPRING, "2035-02-10", "keine", null, "Beispielverein e.V.")},
             ${doc(LAST_YEARS_BELEG, "2034-02-01", "beleg", 2033, "Beispielverein e.V.")},
             ${doc(OLD, "2032-01-01", "keine", null, "Beispielverein e.V.")}`);
  });
  afterAll(async () => {
    await db.delete(documents).where(inArray(documents.id, DOCS));
  });

  it("finds this year's documents and next spring's, last year's sender first", async () => {
    const res = await findTaxCandidates(USER_ID, YEAR, "zuwendungsbestaetigung", "Beispielverein", null, null);
    expect(res.candidates.map((c) => c.document_id)).toEqual([NEXT_SPRING, THIS_YEAR]);
  });

  it("narrows by free text", async () => {
    const res = await findTaxCandidates(USER_ID, YEAR, "zuwendungsbestaetigung", null, "Musterbank", null);
    expect(res.candidates.map((c) => c.document_id)).toEqual([THIS_YEAR]);
  });

  it("sees nothing of another user's documents", async () => {
    const res = await findTaxCandidates(USER_ID + 100, YEAR, "zuwendungsbestaetigung", null, null, null);
    expect(res.candidates).toEqual([]);
  });
});
