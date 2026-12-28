/**
 * What the "Noch offen" bar counts: uncertain Belege, Belege without a kind,
 * unchecked and missing values. Synthetic documents only.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { documents } from "../db/schema";
import { loadTaxOpen, openOf, UNCERTAIN_BELOW, type OpenInput } from "./tax-open";

const input = (over: Partial<OpenInput>): OpenInput => ({
  id: 1,
  title: "Beleg",
  confidence: 0.9,
  reviewed: false,
  documentType: "rechnung",
  sections: ["haushaltsnahe"],
  reading: { kind: "handwerkerrechnung" },
  values: [],
  ...over,
});

describe("openOf", () => {
  it("leaves out a Beleg with nothing open", () => {
    expect(openOf(input({ values: [{ kind: "handwerkerrechnung", status: "confirmed" }] }))).toBeNull();
  });

  it("counts unchecked and missing values of the kind it was read as, not of another", () => {
    const open = openOf(input({
      values: [
        { kind: "handwerkerrechnung", status: "read" },
        { kind: "handwerkerrechnung", status: "rejected" },
        { kind: "lohnsteuerbescheinigung", status: "read" },
      ],
    }));
    expect(open).toMatchObject({ unchecked: 1, missing: 1, uncertain: false, no_kind: false });
  });

  it("calls a Beleg uncertain below the threshold until the user looked at it", () => {
    expect(openOf(input({ confidence: UNCERTAIN_BELOW - 0.01 }))?.uncertain).toBe(true);
    expect(openOf(input({ confidence: UNCERTAIN_BELOW }))).toBeNull();
    expect(openOf(input({ confidence: 0.3, reviewed: true }))).toBeNull();
  });

  it("flags a missing kind only where a kind was on offer", () => {
    expect(openOf(input({ reading: { kind: null } }))?.no_kind).toBe(true);
    expect(openOf(input({ reading: { kind: null }, sections: ["eine-andere-sektion"] }))).toBeNull();
    expect(openOf(input({ reading: undefined }))).toBeNull();
  });
});

const USER_ID = 991750;
const DOCS = [991751, 991752, 991753];
const YEAR = 2033;

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
}

describe("loadTaxOpen", () => {
  beforeEach(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${USER_ID}, ${`u${USER_ID}@test.local`}, ${`User${USER_ID}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    await cleanup();
    const [a, b, c] = DOCS;
    await db.execute(sql`
      INSERT INTO documents
        (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status,
         tax_role, tax_relevant, tax_year, document_type, classification_confidence, doc_date)
      VALUES
        (${a}, ${USER_ID}, ${`sha-${a}`}, 'a.pdf', 'application/pdf', 1, ${`/tmp/d-${a}.pdf`}, 'ready', 'beleg', true, ${YEAR}, 'rechnung', 0.9, '2033-03-01'),
        (${b}, ${USER_ID}, ${`sha-${b}`}, 'b.pdf', 'application/pdf', 1, ${`/tmp/d-${b}.pdf`}, 'ready', 'beleg', true, ${YEAR}, 'rechnung', 0.4, '2033-05-01'),
        (${c}, ${USER_ID}, ${`sha-${c}`}, 'c.pdf', 'application/pdf', 1, ${`/tmp/d-${c}.pdf`}, 'ready', 'keine', false, ${YEAR}, 'rechnung', 0.2, '2033-06-01')`);
    await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${a}, 'handwerkerrechnung')`);
    await db.execute(sql`
      INSERT INTO document_tax_value (document_id, tax_year, owner, evidence_kind, field_key, value, status)
      VALUES (${a}, ${YEAR}, 'self', 'handwerkerrechnung', 'arbeitskosten', 18000, 'read'),
             (${a}, ${YEAR}, 'self', 'handwerkerrechnung', 'rechnungsbetrag', 22000, 'confirmed')`);
  });
  afterAll(cleanup);

  it("lists the open Belege of the year, newest first, and leaves out what is no Beleg", async () => {
    const res = await loadTaxOpen(USER_ID, YEAR, null);
    expect(res.documents.map((d) => d.document_id)).toEqual([DOCS[1], DOCS[0]]);
    expect(res.counts).toEqual({ uncertain: 1, no_kind: 0, unchecked: 1, missing: 0 });
  });

  it("sees nothing of another user's documents", async () => {
    expect((await loadTaxOpen(USER_ID + 100, YEAR, null)).documents).toEqual([]);
  });
});
