/**
 * Comparison and proposal for exemption orders (#1549, stage 4): the
 * endpoint over orders, the income forecast, a Jahressteuerbescheinigung
 * and the allowance per statement readings. Data is synthetic.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  documentTaxValue,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeExemptionOrder,
  financeInterestReading,
  financeTransaction,
  userSubjectPersons,
} from "../db/schema";
import { createExemptionOrder, putChurchTax } from "./exemption-orders";
import { withholdingRate } from "./tax-household";
import { getExemptionProposal } from "./exemption-proposal-api";

const ME = 7450;
const OTHER = 7451;
const VIEW = ["module.finance", "finance.view"];

function setAuth(userID: number, permissions: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions });
}

async function ensureUser(id: number) {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
}

async function account(label: string, owner: number): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "tagesgeld"));
  const [row] = await db
    .insert(financeAccount)
    .values({ type_id: type!.id, currency_code: "EUR", account_number: `acc-${label}-${Math.random()}`, label })
    .returning({ id: financeAccount.id });
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return row!.id;
}

async function interest(accountId: number, date: string, amount: string): Promise<number> {
  const [row] = await db.insert(financeTransaction).values({
    account_id: accountId,
    booking_date: `${date} 00:00:00`,
    amount,
    currency_code: "EUR",
    purpose: "Habenzinsen",
    dedupe_hash: `ep-${Math.random()}`,
  }).returning({ id: financeTransaction.id });
  return row!.id;
}

async function certificate(userId: number, sender: string, year: number, allowanceCents: number) {
  const name = `jsb-${Math.random().toString(36).slice(2)}`;
  const [doc] = await db
    .insert(documents)
    .values({
      user_id: userId,
      sha256: name.padEnd(64, "0"),
      original_filename: `${name}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1,
      disk_path: `/tmp/${name}.pdf`,
      title: "Jahressteuerbescheinigung",
      sender,
      status: "ready",
    })
    .returning({ id: documents.id });
  await db.insert(documentTaxValue).values({
    document_id: doc!.id,
    tax_year: year,
    owner: "self",
    evidence_kind: "jahressteuerbescheinigung",
    field_key: "sparer_pauschbetrag",
    value: allowanceCents,
  });
  return doc!.id;
}

beforeEach(async () => {
  await ensureUser(ME);
  await ensureUser(OTHER);
  const mine = await db
    .select({ id: financeAccountAccess.account_id })
    .from(financeAccountAccess)
    .where(inArray(financeAccountAccess.user_id, [ME, OTHER]));
  const accountIds = mine.map((r) => r.id);
  await db.delete(documents).where(inArray(documents.user_id, [ME, OTHER]));
  await db.delete(financeExemptionOrder).where(inArray(financeExemptionOrder.user_id, [ME, OTHER]));
  await db.delete(userSubjectPersons).where(inArray(userSubjectPersons.user_id, [ME, OTHER]));
  if (accountIds.length) {
    await db.delete(financeTransaction).where(inArray(financeTransaction.account_id, accountIds));
    await db.delete(financeAccount).where(inArray(financeAccount.id, accountIds));
  }
  setAuth(ME, VIEW);
});

describe("exemption proposal", () => {
  it("moves the allowance to the bank with the income and flags the certificate", async () => {
    const a = await account("Tagesgeld A", ME);
    const tx = await interest(a, "2025-06-30", "30.00");
    const order = await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 80_000, valid_from_tax_year: 2025, account_ids: [a] });
    const b = await account("Tagesgeld B", ME);
    await interest(b, "2025-12-31", "500.00");
    const cert = await certificate(ME, "Beispielbank AG", 2025, 90_000);
    const stmt = await certificate(ME, "Beispielbank AG", 2026, 0); // a document to hang the reading on
    await db.insert(financeInterestReading).values({
      document_id: stmt,
      account_id: a,
      method: "regex",
      status: "accepted",
      period_to: "2025-12-31",
      interest_cents: 3_000,
      allowance_used_cents: 85_000,
      transaction_id: tx,
    });

    const res = await getExemptionProposal({ year: 2025 });
    const byName = new Map(res.banks.map((x) => [x.bank_name, x]));
    const own = byName.get("Beispielbank")!;
    expect(own.readings_allowance_cents).toBe(85_000);
    expect(own).toMatchObject({ order_id: order.id, order_cents: 80_000, expected_cents: 3_000, tax_expected_cents: 0, proposed_cents: 6_000 });
    expect(own.certificates.map((c) => c.document_id)).toEqual([cert]);
    const loose = byName.get("Tagesgeld B")!;
    expect(loose).toMatchObject({ has_order: false, expected_cents: 50_000, tax_expected_cents: 13_188, proposed_cents: 94_000, account_ids: [b] });
    expect(res.tax_after_proposal_cents).toBe(0);
    expect(res.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["unused_allowance", "tax_expected", "certificate_over_order", "reading_over_order"]));
  });

  it("never reads another user's certificates", async () => {
    const a = await account("Tagesgeld C", ME);
    await interest(a, "2025-06-30", "30.00");
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 10_000, valid_from_tax_year: 2025, account_ids: [a] });
    await certificate(OTHER, "Beispielbank AG", 2025, 90_000);
    const res = await getExemptionProposal({ year: 2025 });
    expect(res.banks[0].certificates).toEqual([]);
    expect(res.unmatched_certificates).toEqual([]);
  });

  it("adds church tax and leaves a joint account at a single-order bank uncovered", async () => {
    await db.insert(userSubjectPersons).values([
      { user_id: ME, full_name: "Max Muster", relation_tag: "ich", relation_kind: "self" },
      { user_id: ME, full_name: "Erika Muster", relation_tag: "ehefrau", relation_kind: "spouse" },
    ]);
    await putChurchTax({ role: "self", church_tax_pct: 9 });
    const giro = await account("Gemeinschaftskonto", ME);
    await db.update(financeAccount).set({ holder: "joint", holder_set_by: ME }).where(eq(financeAccount.id, giro));
    await interest(giro, "2025-06-30", "500.00");
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 100_000, valid_from_tax_year: 2025, account_ids: [giro] });

    const res = await getExemptionProposal({ year: 2025 });
    expect(res.church_tax).toEqual([
      { role: "self", name: "Max Muster", church_tax_pct: 9 },
      { role: "spouse", name: "Erika Muster", church_tax_pct: null },
    ]);
    const b = res.banks[0];
    expect(b.rate).toBeCloseTo(withholdingRate(9), 6);
    expect(b.uncovered_cents).toBe(50_000);
    expect(b.tax_expected_cents).toBe(Math.round(50_000 * withholdingRate(9)));
    const w = res.warnings.find((x) => x.code === "joint_account_single_order")!;
    expect(w.message).toContain("Gemeinschaftskonto");
    expect(w.message).toContain("Max Muster");
  });

  it("covers a joint account with a joint order and refuses church tax without the person", async () => {
    const giro = await account("Gemeinschaftskonto", ME);
    await db.update(financeAccount).set({ holder: "joint", holder_set_by: ME }).where(eq(financeAccount.id, giro));
    await interest(giro, "2025-06-30", "500.00");
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "joint", amount_cents: 100_000, valid_from_tax_year: 2025, account_ids: [giro] });
    const res = await getExemptionProposal({ year: 2025 });
    expect(res.banks[0]).toMatchObject({ uncovered_cents: 0, tax_expected_cents: 0 });
    expect(res.warnings.map((w) => w.code)).not.toContain("joint_account_single_order");
    await expect(putChurchTax({ role: "spouse", church_tax_pct: 8 })).rejects.toThrow(/Bezugspersonen/);
    await expect(putChurchTax({ role: "self", church_tax_pct: 7 })).rejects.toThrow(/8, 9 or null/);
  });

  it("counts accounts without FinTS by their estimate and flags the spouse's account under one's own order", async () => {
    const year = new Date().getFullYear();
    const savings = await account("Sparbuch Ehegatte", ME);
    await db
      .update(financeAccount)
      .set({ holder: "spouse", holder_set_by: ME, bank_name: "Musterbank", expected_interest_cents: 20_000 })
      .where(eq(financeAccount.id, savings));
    await interest(savings, `${year}-01-15`, "50.00");
    await createExemptionOrder({ bank_name: "Musterbank", owner: "self", amount_cents: 50_000, valid_from_tax_year: year, account_ids: [savings] });
    const loose = await account("Tagesgeld Ehegatte", ME);
    await db
      .update(financeAccount)
      .set({ holder: "spouse", holder_set_by: ME, bank_name: "Altbank", expected_interest_cents: 5_000 })
      .where(eq(financeAccount.id, loose));

    const res = await getExemptionProposal({ year });
    const byName = new Map(res.banks.map((x) => [x.bank_name, x]));
    // 50 € found, 150 € still expected by the estimate of 200 €.
    expect(byName.get("Musterbank")).toMatchObject({ expected_cents: 20_000, uncovered_cents: 20_000 });
    expect(byName.get("Altbank")).toMatchObject({ has_order: false, expected_cents: 5_000, uncovered_cents: 0 });
    const w = res.warnings.find((x) => x.code === "holder_not_covered")!;
    expect(w.message).toContain("Sparbuch Ehegatte gehört deinem Ehepartner");
  });
});
