// The Umsatznachweis against the database: which bookings go in, the share
// of a collective transfer, the gaps of a year, and the PDF.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { sql } from "drizzle-orm";

import db from "../db/database";
import {
  documentTaxReading,
  documentTaxValue,
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeTransaction,
  users,
} from "../db/schema";
import { documentProof, fieldProofSummaries, paymentProofGaps } from "./payment-proof";
import { paymentProofPdfBytes } from "./payment-proof-pdf";
import { setDocumentLinkShare } from "./payment-proof-api";

let owner: number;
let stranger: number;
let accountId: number;
let strangerAccountId: number;

async function insertUser(email: string): Promise<number> {
  const [row] = await db.insert(users).values({ email, name: email, password_hash: "x" }).returning({ id: users.id });
  return row!.id;
}

async function insertBeleg(userId: number, name: string, values: Record<string, number>, kind = "handwerkerrechnung"): Promise<number> {
  const [row] = await db
    .insert(documents)
    .values({
      user_id: userId,
      sha256: name.padEnd(64, "0"),
      original_filename: `${name}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1,
      disk_path: `/tmp/${name}.pdf`,
      title: name,
      status: "ready",
      tax_role: "beleg",
      tax_relevant: true,
      tax_year: 2026,
    })
    .returning({ id: documents.id });
  const id = row!.id;
  await db.insert(documentTaxReading).values({ document_id: id, evidence_kind: kind });
  for (const [field, value] of Object.entries(values)) {
    await db.insert(documentTaxValue).values({ document_id: id, tax_year: 2026, owner: "return", evidence_kind: kind, field_key: field, value });
  }
  return id;
}

let txCounter = 0;
async function insertBooking(account: number, date: string, amount: string, over: Partial<typeof financeTransaction.$inferInsert> = {}): Promise<number> {
  const [tx] = await db
    .insert(financeTransaction)
    .values({
      account_id: account,
      booking_date: date,
      amount,
      currency_code: "EUR",
      counterparty: "Beispiel Handwerk GmbH",
      purpose: "Rechnung RE-0001",
      dedupe_hash: `tx${txCounter++}`.padEnd(64, "0"),
      ...over,
    })
    .returning({ id: financeTransaction.id });
  return Number(tx!.id);
}

async function link(transactionId: number, documentId: number, share: string | null = null) {
  await db.execute(sql`INSERT INTO finance_transaction_document (transaction_id, document_id, share) VALUES (${transactionId}, ${documentId}, ${share})`);
}

async function insertAccount(label: string): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(sql`kind = 'giro'`).limit(1);
  const [account] = await db
    .insert(financeAccount)
    .values({ bankcontact_id: null, type_id: type!.id, currency_code: "EUR", account_number: label, label, iban: null })
    .returning({ id: financeAccount.id });
  return account!.id;
}

const viewer = () => ({ userId: owner, financeAdmin: false });

beforeEach(async () => {
  await db.execute(sql`DELETE FROM finance_transaction_document`);
  await db.execute(sql`DELETE FROM finance_document_match_suggestion`);
  await db.delete(financeTransaction);
  await db.delete(financeAccountAccess);
  await db.delete(financeAccount);
  await db.delete(documents);
  await db.delete(users);

  owner = await insertUser("owner@test.local");
  stranger = await insertUser("stranger@test.local");
  accountId = await insertAccount("Giro");
  strangerAccountId = await insertAccount("Fremdes Giro");
  await db.insert(financeAccountAccess).values({ account_id: accountId, user_id: owner, level: "write" });
  await db.insert(financeAccountAccess).values({ account_id: strangerAccountId, user_id: stranger, level: "write" });
  vi.mocked(getAuthData).mockReturnValue({ userID: String(owner), permissions: ["finance.view", "documents.view"] });
});

describe("documentProof", () => {
  it("shows the linked payment of the year with its sum", async () => {
    const doc = await insertBeleg(owner, "rechnung-maler", { arbeitskosten: 80_000, rechnungsbetrag: 120_000 });
    await link(await insertBooking(accountId, "2026-04-02", "-1200.00"), doc);

    const p = (await documentProof(viewer(), doc))!;
    expect(p.year).toBe(2026);
    expect(p.sum_cents).toBe(-120_000);
    expect(p.form_cents).toBe(80_000);
    expect(p.accounts[0]!.rows[0]!.source).toBe("manual");
    expect(p.hints.map((h) => h.kind)).toContain("form_differs");
  });

  it("leaves out bookings on accounts the viewer may not read", async () => {
    const doc = await insertBeleg(owner, "rechnung", { rechnungsbetrag: 10_000 });
    await link(await insertBooking(strangerAccountId, "2026-04-02", "-100.00"), doc);
    const p = (await documentProof(viewer(), doc))!;
    expect(p.accounts).toHaveLength(0);
    expect(p.hints.map((h) => h.kind)).toContain("no_payment");
  });

  it("does not show a Beleg the viewer may not see", async () => {
    const doc = await insertBeleg(stranger, "fremd", { rechnungsbetrag: 10_000 });
    expect(await documentProof(viewer(), doc)).toBeNull();
  });

  it("renders a PDF", async () => {
    const doc = await insertBeleg(owner, "rechnung-pdf", { arbeitskosten: 5_000, rechnungsbetrag: 9_000 });
    await link(await insertBooking(accountId, "2026-04-02", "-90.00"), doc);
    const bytes = await paymentProofPdfBytes((await documentProof(viewer(), doc))!, "2026-12-27");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("setDocumentLinkShare", () => {
  it("stores the part of a collective transfer and counts only it", async () => {
    const a = await insertBeleg(owner, "rechnung-a", { rechnungsbetrag: 30_000 });
    const b = await insertBeleg(owner, "rechnung-b", { rechnungsbetrag: 70_000 });
    const tx = await insertBooking(accountId, "2026-05-01", "-1000.00");
    await link(tx, a);
    await link(tx, b);

    expect((await documentProof(viewer(), a))!.hints.map((h) => h.kind)).toContain("shared_unsplit");
    const res = await (setDocumentLinkShare as any)({ transaction_id: tx, document_id: a, share: 300 });
    expect(res.share).toBe("300.00");
    const p = (await documentProof(viewer(), a))!;
    expect(p.sum_cents).toBe(-30_000);
    expect(p.hints.map((h) => h.kind)).not.toContain("paid_differs");
  });

  it("refuses shares above the booking", async () => {
    const a = await insertBeleg(owner, "rechnung-a", { rechnungsbetrag: 30_000 });
    const b = await insertBeleg(owner, "rechnung-b", { rechnungsbetrag: 70_000 });
    const tx = await insertBooking(accountId, "2026-05-01", "-1000.00");
    await link(tx, a, "800.00");
    await link(tx, b);
    await expect((setDocumentLinkShare as any)({ transaction_id: tx, document_id: b, share: 300 })).rejects.toThrow(/more than/);
  });

  it("refuses a booking on another's account", async () => {
    const a = await insertBeleg(owner, "rechnung-a", { rechnungsbetrag: 30_000 });
    const tx = await insertBooking(strangerAccountId, "2026-05-01", "-300.00");
    await link(tx, a);
    await expect((setDocumentLinkShare as any)({ transaction_id: tx, document_id: a, share: 100 })).rejects.toThrow(/not found/);
  });
});

describe("paymentProofGaps", () => {
  it("lists Belege without payment and tax-relevant bookings without Beleg", async () => {
    const paid = await insertBeleg(owner, "bezahlt", { arbeitskosten: 10_000, rechnungsbetrag: 10_000 });
    await link(await insertBooking(accountId, "2026-02-01", "-100.00"), paid);
    const unpaid = await insertBeleg(owner, "offen", { arbeitskosten: 20_000, rechnungsbetrag: 20_000 });
    await insertBeleg(owner, "lohnsteuer", { bruttoarbeitslohn: 1_000_000 }, "lohnsteuerbescheinigung");
    // A medical bill needs no payment proof for the Finanzamt: it stays out.
    await insertBeleg(owner, "arzt", { betrag: 4_000 }, "krankheitskosten");
    const loose = await insertBooking(accountId, "2026-06-01", "-50.00", { is_tax_relevant: true });

    const gaps = await paymentProofGaps(viewer(), 2026);
    expect(gaps.documents_total).toBe(2);
    expect(gaps.documents_ok).toBe(1);
    expect(gaps.documents.map((d) => d.document_id)).toEqual([unpaid]);
    expect(gaps.covered).toEqual([{ document_id: paid, paid_cents: 10_000, bookings: 1 }]);
    expect(gaps.documents[0]!.hints[0]!.serious).toBe(true);
    expect(gaps.bookings.map((b) => b.transaction_id)).toEqual([loose]);
  });
});

describe("fieldProofSummaries", () => {
  it("counts linked bookings of the year per form value, none for a value without", async () => {
    const paid = await insertBeleg(owner, "bezahlt", { arbeitskosten: 10_000, rechnungsbetrag: 10_000 });
    await link(await insertBooking(accountId, "2026-02-01", "-100.00"), paid);
    await link(await insertBooking(accountId, "2025-12-01", "-30.00"), paid);
    const unpaid = await insertBeleg(owner, "offen", { arbeitskosten: 20_000 });
    const foreign = await insertBeleg(owner, "fremd", { arbeitskosten: 5_000 });
    const wage = await insertBeleg(owner, "lohn", { bruttoarbeitslohn: 1_000_000 }, "lohnsteuerbescheinigung");
    await link(await insertBooking(accountId, "2026-01-31", "2500.00"), wage);
    await link(await insertBooking(strangerAccountId, "2026-03-01", "-50.00"), foreign);

    const value = (key: string, docs: number[]) => ({
      key, owner: "self", label: key, anlage_name: "Anlage", owner_label: "Ich", place: "Zeile 1", cents: 10_000,
      contributions: docs.map((document_id) => ({ document_id })),
    });
    const out = await fieldProofSummaries(viewer(), 2026, [value("a", [paid]), value("b", [unpaid]), value("c", [foreign]), value("d", [wage])]);
    const by = Object.fromEntries(out.map((f) => [f.key, f]));
    // Only the booking of 2026 counts; the one of 2025 belongs to another year.
    expect(by.a).toMatchObject({ bookings: 1, paid_cents: 10_000, payment: "required" });
    // The Finanzamt asks for no payment behind a Lohnsteuerbescheinigung.
    expect(by.d).toBeUndefined();
    expect(by.b!.bookings).toBe(0);
    expect(by.b!.serious).toBeGreaterThan(0);
    // A booking on an account the viewer may not read is no proof for them.
    expect(by.c!.bookings).toBe(0);
  });
});
