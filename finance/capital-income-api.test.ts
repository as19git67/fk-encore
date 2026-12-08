/**
 * Expected capital income per bank (#1549, stage 3): the forecast endpoint
 * over orders, interest bookings, statement readings, balances and the
 * account's manual rate. Data is synthetic.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountBalance,
  financeAccountType,
  financeExemptionOrder,
  financeInterestReading,
  financeTransaction,
} from "../db/schema";
import { getCapitalIncomeForecast } from "./capital-income-api";
import { createExemptionOrder } from "./exemption-orders";
import { updateAccount } from "./accounts";

const ME = 7440;
const OTHER = 7441;
const VIEW = ["module.finance", "finance.view"];

function setAuth(userID: number, permissions: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions });
}

async function ensureUser(id: number) {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
}

async function account(label: string, owner: number, kind = "tagesgeld"): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, kind));
  const [row] = await db
    .insert(financeAccount)
    .values({ type_id: type!.id, currency_code: "EUR", account_number: `acc-${label}-${Math.random()}`, label })
    .returning({ id: financeAccount.id });
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return row!.id;
}

async function booking(accountId: number, date: string, amount: string, purpose = "Habenzinsen"): Promise<number> {
  const [row] = await db
    .insert(financeTransaction)
    .values({
      account_id: accountId,
      booking_date: `${date} 00:00:00`,
      amount,
      currency_code: "EUR",
      purpose,
      transaction_code: null,
      dedupe_hash: `fc-${Math.random()}`,
    })
    .returning({ id: financeTransaction.id });
  return row!.id;
}

async function readingFor(accountId: number, periodTo: string, interestCents: number, rateBp: number | null, txId: number | null) {
  const name = `fc-${Math.random().toString(36).slice(2)}`;
  const [doc] = await db
    .insert(documents)
    .values({
      user_id: ME,
      sha256: name.padEnd(64, "0"),
      original_filename: `${name}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1,
      disk_path: `/tmp/${name}.pdf`,
      title: "Kontoauszug",
      doc_date: periodTo,
      status: "ready",
    })
    .returning({ id: documents.id });
  const [r] = await db
    .insert(financeInterestReading)
    .values({
      document_id: doc!.id,
      account_id: accountId,
      method: "regex",
      status: "accepted",
      period_to: periodTo,
      interest_cents: interestCents,
      tax_withheld_cents: 0,
      rate_bp: rateBp,
      transaction_id: txId,
    })
    .returning({ id: financeInterestReading.id });
  return { readingId: r!.id, documentId: doc!.id };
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
  if (accountIds.length) {
    await db.delete(financeTransaction).where(inArray(financeTransaction.account_id, accountIds));
    await db.delete(financeAccount).where(inArray(financeAccount.id, accountIds));
  }
  setAuth(ME, VIEW);
});

describe("capital income forecast", () => {
  it("counts a matched booking once and compares the bank with its order", async () => {
    const acc = await account("Tagesgeld A", ME);
    const tx = await booking(acc, "2025-12-31", "90.00");
    const { readingId, documentId } = await readingFor(acc, "2025-12-31", 12_000, 225, tx);
    await booking(acc, "2025-06-30", "30.00");
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 10_000, valid_from_tax_year: 2025, account_ids: [acc] });

    const res = await getCapitalIncomeForecast({ year: 2025 });
    expect(res.banks).toHaveLength(1);
    const b = res.banks[0];
    expect(b.bank_name).toBe("Beispielbank");
    expect(b.interest_cents).toBe(15_000);
    expect(b.interest_projected_cents).toBe(0); // the year is over
    expect(b.total_cents).toBe(15_000);
    expect(b.headroom_cents).toBe(-5_000);
    const matched = b.sources.find((s) => s.id === tx)!;
    expect(matched).toMatchObject({ kind: "booking", amount_cents: 12_000, reading_id: readingId, document_id: documentId });
    expect(b.accounts[0]).toMatchObject({ account_id: acc, rate_bp: 225, rate_source: "reading" });
  });

  it("projects a year ahead from the balance and the manual rate", async () => {
    const acc = await account("Tagesgeld B", ME);
    await db.insert(financeAccountBalance).values({ account_id: acc, as_of: "2026-01-31T00:00:00Z", balance: "10000.00", source: "manual" });
    setAuth(ME, [...VIEW, "finance.accounts.manage"]);
    await updateAccount({ id: acc, interest_rate_bp: 150, interest_rate_note: "Aktionszins" });
    setAuth(ME, VIEW);
    await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 20_000, valid_from_tax_year: 2025, account_ids: [acc] });

    const res = await getCapitalIncomeForecast({ year: 2099 });
    const b = res.banks[0];
    expect(b.interest_projected_cents).toBe(15_000);
    expect(b.accounts[0]).toMatchObject({ rate_bp: 150, rate_source: "manual", interest_rate_note: "Aktionszins", incomplete: false });
    expect(b.headroom_cents).toBe(5_000);
  });

  it("flags an account with interest but no rate and lists loose banks only with income", async () => {
    const withInterest = await account("Tagesgeld C", ME);
    await booking(withInterest, "2025-03-31", "20.00");
    await account("Giro ohne Zinsen", ME, "giro");

    const res = await getCapitalIncomeForecast({ year: 2025 });
    expect(res.banks).toHaveLength(1);
    expect(res.banks[0]).toMatchObject({ has_order: false, order_cents: null, headroom_cents: null, interest_cents: 2_000 });

    const ahead = await getCapitalIncomeForecast({ year: 2099 });
    expect(ahead.banks).toHaveLength(0);
  });

  it("never shows another user's accounts", async () => {
    const theirs = await account("Fremdes Tagesgeld", OTHER);
    await booking(theirs, "2025-03-31", "50.00");
    const res = await getCapitalIncomeForecast({ year: 2025 });
    expect(res.banks).toHaveLength(0);
  });

  it("rejects an interest rate out of range", async () => {
    const acc = await account("Tagesgeld D", ME);
    setAuth(ME, [...VIEW, "finance.accounts.manage"]);
    await expect(updateAccount({ id: acc, interest_rate_bp: 0 })).rejects.toThrow();
    await expect(updateAccount({ id: acc, interest_rate_bp: 2001 })).rejects.toThrow();
  });
});
