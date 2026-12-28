/**
 * The server links an insurance premium Beleg's debits by itself: by the
 * document's number, by the mandate, by the model's pick with a matching
 * amount, and never on accounts the owner cannot read or after the user
 * unlinked a pair. Synthetic documents, accounts and amounts only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import {
  documentTaxValue,
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeDocumentMatchSuggestion,
  financeTransaction,
  financeTransactionDocument,
} from "../db/schema";
import { linkNewBookingToPremiums, linkPremiumBookings, rememberUnlinked, type PremiumPicker } from "./premium-links";

const USER = 991680;
const BY_NUMBER = 991681;
const BY_MODEL = 991682;
const NOT_PREMIUM = 991683;
const RAISED = 991684;
const DOCS = [BY_NUMBER, BY_MODEL, NOT_PREMIUM, RAISED];
let readable = 0;
let hidden = 0;

const never: PremiumPicker = { pick: async () => { throw new Error("model must not be asked"); } };

async function insertDoc(id: number, kind: string | null, refs: Array<{ kind: string; value: string; normalized: string }>, sender: string, docDate = "2023-12-01"): Promise<void> {
  await db.execute(sql`
    INSERT INTO documents
      (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status, extracted_text,
       tax_role, tax_relevant, tax_year, document_type, title, sender, doc_date, reference_numbers)
    VALUES
      (${id}, ${USER}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`}, 'ready', 'Versicherungsschein Beispieltarif',
       'beleg', true, 2023, 'vertrag', 'Versicherungsschein', ${sender}, ${docDate}, ${JSON.stringify(refs.map((r) => ({ ...r, source: "regex" })))}::jsonb)`);
  if (kind) await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${id}, ${kind})`);
}

async function debit(account: number, date: string, amount: string, extra: Record<string, string | null>, tag: string): Promise<number> {
  const [tx] = await db.insert(financeTransaction).values({
    account_id: account, booking_date: date, amount, currency_code: "EUR", dedupe_hash: `premlink-${tag}-`.padEnd(64, "0"), ...extra,
  }).returning({ id: financeTransaction.id });
  return tx!.id;
}

async function linkedTo(documentId: number): Promise<number[]> {
  const rows = await db.select({ id: financeTransactionDocument.transaction_id }).from(financeTransactionDocument).where(eq(financeTransactionDocument.document_id, documentId));
  return rows.map((r) => Number(r.id)).sort((a, b) => a - b);
}

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  for (const id of [readable, hidden]) if (id) {
    await db.delete(financeTransaction).where(eq(financeTransaction.account_id, id));
    await db.delete(financeAccount).where(eq(financeAccount.id, id));
  }
}

describe("linking premium debits", () => {
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${USER}, ${`u${USER}@test.local`}, 'Premium', 'x') ON CONFLICT (id) DO NOTHING`);
    await db.delete(documents).where(inArray(documents.id, DOCS));
    const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "giro"));
    [readable, hidden] = await Promise.all(["PREMLINK-1", "PREMLINK-2"].map(async (n) => {
      const [a] = await db.insert(financeAccount).values({ bankcontact_id: null, type_id: type!.id, currency_code: "EUR", account_number: n, label: n }).returning({ id: financeAccount.id });
      return a!.id;
    }));
    await db.insert(financeAccountAccess).values({ account_id: readable, user_id: USER, level: "read" });

    await insertDoc(BY_NUMBER, "versicherungsbeitrag", [{ kind: "insurance", value: "UV 900.123-4", normalized: "UV9001234" }], "Beispiel Unfall AG");
    await insertDoc(BY_MODEL, "versicherungsbeitrag", [], "Beispiel Kranken a.G.");
    await insertDoc(NOT_PREMIUM, "lohnsteuerbescheinigung", [{ kind: "insurance", value: "UV 900.123-4", normalized: "UV9001234" }], "Beispiel GmbH");
    await db.insert(documentTaxValue).values({ document_id: BY_MODEL, tax_year: 2023, owner: "joint", evidence_kind: "versicherungsbeitrag", field_key: "beitrag", value: 2150, status: "read" });

    const uv = { creditor_id: "DE00ZZZ00000000901", mandate_ref: "MREF-UV-1", counterparty: "Beispiel Unfall AG" };
    ids.uvJan = await debit(readable, "2025-01-02", "-12.90", { ...uv, purpose: "Beitrag UV 900.123-4" }, "uv1");
    ids.uvJul = await debit(readable, "2025-07-02", "-14.10", { ...uv, purpose: "Beitrag Juli" }, "uv2");
    ids.uvHidden = await debit(hidden, "2025-02-02", "-12.90", { ...uv, purpose: "Beitrag UV 900.123-4" }, "uv3");
    const kv = { creditor_id: "DE00ZZZ00000000902", mandate_ref: "MREF-KV-7", counterparty: "Beispiel Kranken" };
    ids.kv1 = await debit(readable, "2025-01-15", "-21.50", { ...kv, purpose: "Zusatztarif" }, "kv1");
    ids.kv2 = await debit(readable, "2025-02-15", "-21.50", { ...kv, purpose: "Zusatztarif" }, "kv2");
    ids.power1 = await debit(readable, "2025-01-20", "-60.00", { creditor_id: "DE00ZZZ00000000903", mandate_ref: "S-1", counterparty: "Musterwerk", purpose: "Strom" }, "p1");
    ids.power2 = await debit(readable, "2025-02-20", "-60.00", { creditor_id: "DE00ZZZ00000000903", mandate_ref: "S-1", counterparty: "Musterwerk", purpose: "Strom" }, "p2");
  });
  afterAll(cleanup);

  it("links by the document's number and the mandate, only on accounts the owner reads, without the model", async () => {
    expect(await linkPremiumBookings(BY_NUMBER, never)).toEqual({ via: "reference", linked: 2 });
    expect(await linkedTo(BY_NUMBER)).toEqual([ids.uvJan!, ids.uvJul!].sort((a, b) => a - b));
    // A second run finds nothing new.
    expect(await linkPremiumBookings(BY_NUMBER, never)).toEqual({ via: "reference", linked: 0 });
  });

  it("leaves documents that are not premium Belege alone", async () => {
    expect(await linkPremiumBookings(NOT_PREMIUM, never)).toEqual({ via: "none", linked: 0 });
    expect(await linkedTo(NOT_PREMIUM)).toEqual([]);
  });

  it("asks the model only without a number, and links its pick when the amount is the stated premium", async () => {
    let asked = "";
    const picker: PremiumPicker = { pick: async (prompt) => { asked = prompt; const n = prompt.split("\n").find((l) => /^\d+\. Empfänger: Beispiel Kranken/.test(l))!; return { group: Number(n.split(".")[0]) }; } };
    expect(await linkPremiumBookings(BY_MODEL, picker)).toEqual({ via: "model", linked: 2 });
    expect(asked).toContain("21.50");
    expect(await linkedTo(BY_MODEL)).toEqual([ids.kv1!, ids.kv2!].sort((a, b) => a - b));
  });

  it("keeps a pick whose amounts differ as a suggestion only", async () => {
    await db.delete(financeTransactionDocument).where(eq(financeTransactionDocument.document_id, BY_MODEL));
    const picker: PremiumPicker = { pick: async (prompt) => { const n = prompt.split("\n").find((l) => /^\d+\. Empfänger: Musterwerk/.test(l))!; return { group: Number(n.split(".")[0]) }; } };
    expect(await linkPremiumBookings(BY_MODEL, picker)).toEqual({ via: "suggested", linked: 0 });
    expect(await linkedTo(BY_MODEL)).toEqual([]);
    const s = await db.select().from(financeDocumentMatchSuggestion).where(eq(financeDocumentMatchSuggestion.document_id, BY_MODEL));
    expect(s.map((r) => [Number(r.transaction_id), r.outcome])).toEqual([[ids.power2!, "pending"]]);
    await db.delete(financeDocumentMatchSuggestion).where(eq(financeDocumentMatchSuggestion.document_id, BY_MODEL));
  });

  it("links a new debit of a known mandate at once, and never one the user took off", async () => {
    const uv = { creditor_id: "DE00ZZZ00000000901", mandate_ref: "MREF-UV-1", counterparty: "Beispiel Unfall AG" };
    const aug = await debit(readable, "2025-08-02", "-14.10", { ...uv, purpose: "Beitrag August" }, "uv4");
    expect(await linkNewBookingToPremiums(aug)).toBe(1);
    expect(await linkedTo(BY_NUMBER)).toContain(aug);
    // On an account the owner cannot read: nothing.
    expect(await linkNewBookingToPremiums(ids.uvHidden!)).toBe(0);
    // Unlinked by hand: stays off, also on the next full run.
    await db.delete(financeTransactionDocument).where(sql`${financeTransactionDocument.transaction_id} = ${aug} AND ${financeTransactionDocument.document_id} = ${BY_NUMBER}`);
    await rememberUnlinked(aug, BY_NUMBER);
    expect(await linkPremiumBookings(BY_NUMBER, never)).toEqual({ via: "reference", linked: 0 });
    expect(await linkedTo(BY_NUMBER)).not.toContain(aug);
  });

  it("gives the debits from its date on to a newer Beleg of the same contract, and leaves links set by hand alone", async () => {
    // Back to a clean state for the contract: all its debits on the old Beleg, by the server.
    await db.delete(financeDocumentMatchSuggestion).where(eq(financeDocumentMatchSuggestion.document_id, BY_NUMBER));
    await db.delete(financeTransactionDocument).where(eq(financeTransactionDocument.document_id, BY_NUMBER));
    await linkPremiumBookings(BY_NUMBER, never);
    const before = await linkedTo(BY_NUMBER);
    expect(before).toEqual(expect.arrayContaining([ids.uvJan!, ids.uvJul!]));

    // A Beitragsrechnung after the raise, same Versicherungsnummer, dated in June.
    await insertDoc(RAISED, "versicherungsbeitrag", [{ kind: "insurance", value: "UV 900.123-4", normalized: "UV9001234" }], "Beispiel Unfall AG", "2025-06-20");
    await linkPremiumBookings(RAISED, never);
    const newer = await linkedTo(RAISED);
    expect(newer).toContain(ids.uvJul!);
    expect(newer).not.toContain(ids.uvJan!);
    // Each debit stays with one Beleg only: no double count in the year's value.
    const older = await linkedTo(BY_NUMBER);
    expect(older).toContain(ids.uvJan!);
    expect(older).not.toContain(ids.uvJul!);
    // The old Beleg run again does not take them back.
    await linkPremiumBookings(BY_NUMBER, never);
    expect(await linkedTo(BY_NUMBER)).not.toContain(ids.uvJul!);

    // A new debit after the raise goes to the newer Beleg only.
    const uv = { creditor_id: "DE00ZZZ00000000901", mandate_ref: "MREF-UV-1", counterparty: "Beispiel Unfall AG" };
    const sep = await debit(readable, "2025-09-02", "-14.10", { ...uv, purpose: "Beitrag September" }, "uv5");
    await linkNewBookingToPremiums(sep);
    expect(await linkedTo(RAISED)).toContain(sep);
    expect(await linkedTo(BY_NUMBER)).not.toContain(sep);

    // A debit the user linked by hand to the old Beleg stays there.
    await db.delete(financeTransactionDocument).where(eq(financeTransactionDocument.transaction_id, sep));
    await db.insert(financeTransactionDocument).values({ transaction_id: sep, document_id: BY_NUMBER });
    await linkPremiumBookings(RAISED, never);
    expect(await linkedTo(BY_NUMBER)).toContain(sep);
    expect(await linkedTo(RAISED)).not.toContain(sep);
  });
});
