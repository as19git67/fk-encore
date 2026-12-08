/**
 * Exemption orders per bank against the household's allowance (#1549,
 * stage 1): CRUD, summary with the joint assessment, the caller's own
 * orders only, accounts and documents the caller may see. Data is synthetic.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, sql } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeBankcontact,
  financeExemptionOrder,
  financeSaverAllowance,
  userAssessmentSettings,
  userSubjectPersons,
} from "../db/schema";
import {
  createExemptionOrder,
  deleteExemptionOrder,
  getExemptionSummary,
  listExemptionOrders,
  listSaverAllowances,
  putSaverAllowance,
  updateExemptionOrder,
} from "./exemption-orders";

const ME = 7410;
const OTHER = 7411;
const VIEW = ["module.finance", "finance.view"];

function setAuth(userID: number, permissions: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions });
}

async function ensureUser(id: number) {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
}

async function account(label: string, owner: number): Promise<{ id: number; bankcontact: number }> {
  const [bc] = await db.insert(financeBankcontact).values({ name: `Bank ${label}`, blz: "1", login: "u", server_url: "https://x" }).returning({ id: financeBankcontact.id });
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ bankcontact_id: bc!.id, type_id: type!.id, currency_code: "EUR", account_number: `acc-${label}`, label })
    .returning({ id: financeAccount.id });
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return { id: row!.id, bankcontact: bc!.id };
}

async function letter(userId: number): Promise<number> {
  const name = `fsa-${Math.random().toString(36).slice(2)}`;
  const [row] = await db
    .insert(documents)
    .values({ user_id: userId, sha256: name.padEnd(64, "0"), original_filename: `${name}.pdf`, mime_type: "application/pdf", size_bytes: 1, disk_path: `/tmp/${name}.pdf`, title: "Bestätigung Freistellungsauftrag", status: "ready" })
    .returning({ id: documents.id });
  return row!.id;
}

beforeEach(async () => {
  await ensureUser(ME);
  await ensureUser(OTHER);
  await db.delete(financeExemptionOrder);
  await db.delete(userAssessmentSettings).where(eq(userAssessmentSettings.user_id, ME));
  await db.delete(userSubjectPersons).where(eq(userSubjectPersons.user_id, ME));
  setAuth(ME, VIEW);
});

describe("exemption orders", () => {
  it("seeds the allowance and lets only an admin change it", async () => {
    const { items } = await listSaverAllowances();
    expect(items.find((r) => r.valid_from_tax_year === 2023)).toEqual({ valid_from_tax_year: 2023, single_cents: 100000, joint_cents: 200000 });
    await expect(putSaverAllowance({ valid_from_tax_year: 2099, single_cents: 1, joint_cents: 2 })).rejects.toThrow(/finance.admin/);
    setAuth(ME, [...VIEW, "finance.admin"]);
    await putSaverAllowance({ valid_from_tax_year: 2099, single_cents: 120000, joint_cents: 240000 });
    expect((await listSaverAllowances()).items.at(-1)).toMatchObject({ valid_from_tax_year: 2099, single_cents: 120000 });
    await db.delete(financeSaverAllowance).where(eq(financeSaverAllowance.valid_from_tax_year, 2099));
  });

  it("keeps orders per bank with accounts and confirmation, and sums them against the joint allowance", async () => {
    await db.insert(userSubjectPersons).values([
      { user_id: ME, full_name: "Max Muster", relation_tag: "ich", relation_kind: "self" },
      { user_id: ME, full_name: "Erika Muster", relation_tag: "ehefrau", relation_kind: "spouse" },
    ]);
    const giro = await account("Giro Beispielbank", ME);
    const doc = await letter(ME);
    const a = await createExemptionOrder({
      bank_name: "Beispielbank", bankcontact_id: giro.bankcontact, owner: "joint", amount_cents: 150000,
      valid_from_tax_year: 2023, account_ids: [giro.id], document_id: doc, note: " Stand 2023 ",
    });
    expect(a).toMatchObject({ bank_name: "Beispielbank", bankcontact_name: "Bank Giro Beispielbank", note: "Stand 2023", document_title: "Bestätigung Freistellungsauftrag" });
    expect(a.accounts.map((x) => x.id)).toEqual([giro.id]);
    await createExemptionOrder({ bank_name: "Musterbank", owner: "spouse", amount_cents: 80000, valid_from_tax_year: 2024 });

    const s = await getExemptionSummary({ year: 2025 });
    expect(s.household).toMatchObject({ joint: true, assessment: "unknown" });
    expect(s.pools).toEqual([expect.objectContaining({ key: "joint", limit_cents: 200000, used_cents: 230000, remaining_cents: -30000 })]);
    expect(s.warnings.map((w) => w.code)).toEqual(["over_allowance"]);
    expect(s.banks.map((b) => b.bank_name)).toEqual(["Beispielbank", "Musterbank"]);

    // Close the old order at 2024 and give 2025 a lower one: the year fits again.
    await updateExemptionOrder({ id: a.id, valid_to_tax_year: 2024 });
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "joint", amount_cents: 120000, valid_from_tax_year: 2025, account_ids: [giro.id] });
    const fits = await getExemptionSummary({ year: 2025 });
    expect(fits.remaining_cents).toBe(0);
    expect(fits.warnings).toEqual([]);
    expect((await getExemptionSummary({ year: 2024 })).used_cents).toBe(230000);
  });

  it("uses one allowance per person when the settings say einzeln", async () => {
    await db.insert(userSubjectPersons).values({ user_id: ME, full_name: "Erika Muster", relation_tag: "ehefrau", relation_kind: "spouse" });
    await db.insert(userAssessmentSettings).values({ user_id: ME, assessment_type: "einzeln", valid_from_tax_year: 2025 });
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "joint", amount_cents: 50000, valid_from_tax_year: 2023 });
    expect((await getExemptionSummary({ year: 2024 })).household.joint).toBe(true);
    const s = await getExemptionSummary({ year: 2025 });
    expect(s.pools.map((p) => p.key)).toEqual(["self", "spouse"]);
    expect(s.warnings.map((w) => w.code)).toEqual(["joint_without_joint_assessment"]);
  });

  it("refuses bad input, foreign accounts, foreign documents and foreign orders", async () => {
    const theirs = await account("Fremdkonto", OTHER);
    const theirDoc = await letter(OTHER);
    await expect(createExemptionOrder({ bank_name: " ", owner: "self", amount_cents: 1, valid_from_tax_year: 2025 })).rejects.toThrow(/bank_name/);
    await expect(createExemptionOrder({ bank_name: "B", owner: "self", amount_cents: -1, valid_from_tax_year: 2025 })).rejects.toThrow(/amount_cents/);
    await expect(createExemptionOrder({ bank_name: "B", owner: "self", amount_cents: 1, valid_from_tax_year: 2025, valid_to_tax_year: 2024 })).rejects.toThrow(/valid_to/);
    await expect(createExemptionOrder({ bank_name: "B", owner: "self", amount_cents: 1, valid_from_tax_year: 2025, account_ids: [theirs.id] })).rejects.toThrow(/not found/);
    await expect(createExemptionOrder({ bank_name: "B", owner: "self", amount_cents: 1, valid_from_tax_year: 2025, document_id: theirDoc })).rejects.toThrow(/not found/);

    setAuth(OTHER, VIEW);
    const other = await createExemptionOrder({ bank_name: "Musterbank", owner: "self", amount_cents: 10000, valid_from_tax_year: 2025 });
    setAuth(ME, VIEW);
    expect((await listExemptionOrders({})).items).toEqual([]);
    await expect(updateExemptionOrder({ id: other.id, amount_cents: 1 })).rejects.toThrow(/not found/);
    await expect(deleteExemptionOrder({ id: other.id })).rejects.toThrow(/not found/);
    await expect(listExemptionOrders({ user_id: OTHER })).rejects.toThrow(/finance.admin/);
    setAuth(ME, [...VIEW, "finance.admin"]);
    expect((await listExemptionOrders({ user_id: OTHER })).items.map((o) => o.id)).toEqual([other.id]);
  });

  it("deletes an order with its account links", async () => {
    const giro = await account("Giro Löschbank", ME);
    const o = await createExemptionOrder({ bank_name: "Löschbank", owner: "self", amount_cents: 10000, valid_from_tax_year: 2025, account_ids: [giro.id] });
    await deleteExemptionOrder({ id: o.id });
    expect((await listExemptionOrders({})).items).toEqual([]);
  });
});
