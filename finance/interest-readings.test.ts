/**
 * Interest from bank statements (#1549, stage 2): reading after classify,
 * the account by IBAN or by the bank's exemption order, the link to the
 * FinTS booking, and accept / reject / correct / rescan. Data is synthetic.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("./llm-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./llm-client")>();
  return {
    ...actual,
    extractInterestStatement: vi.fn(async () => {
      throw new actual.LlmServiceUnavailableError("no model in tests");
    }),
  };
});

import { getAuthData } from "~encore/auth";
import { eq, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeExemptionOrder,
  financeExemptionOrderAccount,
  financeInterestReading,
  financeTransaction,
} from "../db/schema";
import { extractInterestStatement } from "./llm-client";
import { readInterestStatement } from "./interest-reading";
import {
  acceptInterestReading,
  correctInterestReading,
  listInterestReadings,
  rejectInterestReading,
  rescanInterestStatements,
} from "./interest-readings";

const ME = 7430;
const OTHER = 7431;
const VIEW = ["module.finance", "finance.view"];
const TODAY = "2027-01-10";

function setAuth(userID: number, permissions: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions });
}

async function ensureUser(id: number) {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
}

function syntheticIban(): string {
  const digits = Array.from({ length: 18 }, () => Math.floor(Math.random() * 10)).join("");
  return `DE00${digits}`;
}

async function account(label: string, owner: number, iban: string | null = null): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ type_id: type!.id, currency_code: "EUR", account_number: `acc-${label}-${Math.random()}`, label, iban })
    .returning({ id: financeAccount.id });
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return row!.id;
}

async function statement(userId: number, text: string, sender = "Beispielbank AG", docDate = "2027-01-02"): Promise<number> {
  const name = `zins-${Math.random().toString(36).slice(2)}`;
  const [row] = await db
    .insert(documents)
    .values({
      user_id: userId,
      sha256: name.padEnd(64, "0"),
      original_filename: `${name}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1,
      disk_path: `/tmp/${name}.pdf`,
      title: "Kontoauszug Tagesgeld",
      sender,
      doc_date: docDate,
      extracted_text: text,
      status: "ready",
    })
    .returning({ id: documents.id });
  return row!.id;
}

async function booking(accountId: number, date: string, amount: string, code: string | null, purpose: string): Promise<number> {
  const [row] = await db
    .insert(financeTransaction)
    .values({
      account_id: accountId,
      booking_date: `${date} 00:00:00`,
      amount,
      currency_code: "EUR",
      purpose,
      transaction_code: code,
      dedupe_hash: `zins-${Math.random()}`,
    })
    .returning({ id: financeTransaction.id });
  return row!.id;
}

function quarterText(iban: string): string {
  return [
    "Beispielbank AG · Musterstraße 1 · 12345 Musterstadt",
    "Kontoauszug Tagesgeld",
    `IBAN ${iban.replace(/(.{4})/g, "$1 ").trim()}`,
    "Rechnungsabschluss vom 01.10.2026 bis 31.12.2026",
    "Habenzinsen 2,25 % 123,45 EUR",
    "Kapitalertragsteuer 0,00 EUR",
    "Freistellungsauftrag in Anspruch genommen 123,45 EUR",
    "Habenzinsen 2026 gesamt 456,78 EUR",
  ].join("\n");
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
  vi.mocked(extractInterestStatement).mockClear();
  setAuth(ME, VIEW);
});

describe("interest readings", () => {
  it("reads a statement, finds the account by IBAN and links the FinTS booking", async () => {
    const iban = syntheticIban();
    const tagesgeld = await account("Tagesgeld", ME, iban);
    await booking(tagesgeld, "2026-12-31", "123.45", null, "Miete");
    const tx = await booking(tagesgeld, "2027-01-02", "123.45", "INTR", "Abschluss");
    const doc = await statement(ME, quarterText(iban));

    const out = await readInterestStatement(doc, { today: TODAY });
    expect(out.status).toBe("read");
    expect(extractInterestStatement).not.toHaveBeenCalled();

    const [r] = await db.select().from(financeInterestReading).where(eq(financeInterestReading.document_id, doc));
    expect(r).toMatchObject({
      account_id: tagesgeld,
      iban,
      bank_name: "Beispielbank AG",
      period_from: "2026-10-01",
      period_to: "2026-12-31",
      interest_cents: 12345,
      rate_bp: 225,
      tax_withheld_cents: 0,
      allowance_used_cents: 12345,
      year_total_cents: 45678,
      method: "regex",
      status: "proposed",
      transaction_id: tx,
      quote: "Habenzinsen 2,25 % 123,45 EUR",
    });
  });

  it("asks the model for what the patterns miss and finds the account through the bank's order", async () => {
    const festgeld = await account("Festgeld", ME);
    const [order] = await db
      .insert(financeExemptionOrder)
      .values({ user_id: ME, bank_name: "Beispielsparkasse", owner: "self", amount_cents: 50000, valid_from_tax_year: 2026 })
      .returning({ id: financeExemptionOrder.id });
    await db.insert(financeExemptionOrderAccount).values({ order_id: order!.id, account_id: festgeld });
    vi.mocked(extractInterestStatement).mockResolvedValueOnce({
      interest: 42.1,
      periodFrom: "2026-01-01",
      periodTo: "2026-06-30",
      ratePercent: 1.5,
      yearTotal: 999, // not in the text
    });
    const doc = await statement(
      ME,
      "Beispielsparkasse\nZinsabrechnung Festgeld\nIhre Zinsen: 42,10 EUR\nfür 01.01.2026 – 30.06.2026, Satz 1,5 %",
      "Beispielsparkasse",
    );

    await readInterestStatement(doc, { today: TODAY });
    const [r] = await db.select().from(financeInterestReading).where(eq(financeInterestReading.document_id, doc));
    expect(extractInterestStatement).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({
      account_id: festgeld,
      interest_cents: 4210,
      period_to: "2026-06-30",
      year_total_cents: null,
      method: "llm",
      quote: "Ihre Zinsen: 42,10 EUR",
    });
  });

  it("leaves securities papers and statements without interest alone", async () => {
    const coupon = await statement(ME, "Zinsgutschrift Anleihe ISIN DE0000000000 Nominale 1.000,00 Zinsen 25,00 EUR");
    const giro = await statement(ME, "Rechnungsabschluss Girokonto\nSollzinsen 3,20 EUR\nZinsabschluss ohne Habenzinsen");
    expect((await readInterestStatement(coupon, { today: TODAY })).status).toBe("none");
    expect((await readInterestStatement(giro, { today: TODAY, useLlm: false })).status).toBe("none");
  });

  it("lists readings of visible documents by year, and the user's decision stands", async () => {
    const iban = syntheticIban();
    const tagesgeld = await account("Tagesgeld", ME, iban);
    const doc = await statement(ME, quarterText(iban));
    await readInterestStatement(doc, { today: TODAY });

    const { readings } = await listInterestReadings({ year: 2026 });
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({ account_id: tagesgeld, account_label: "Tagesgeld", transaction_id: null });
    expect((await listInterestReadings({ year: 2025 })).readings).toHaveLength(0);

    setAuth(OTHER, VIEW);
    expect((await listInterestReadings({})).readings).toHaveLength(0);
    await expect(rejectInterestReading({ id: readings[0].id })).rejects.toThrow(/not found/);
    setAuth(ME, VIEW);

    // A correction to the net amount finds the booking after tax.
    const tx = await booking(tagesgeld, "2026-12-30", "100.00", null, "Zinsen Tagesgeld");
    const corrected = await correctInterestReading({ id: readings[0].id, interest_cents: 12000, tax_withheld_cents: 2000 });
    expect(corrected).toMatchObject({ interest_cents: 12000, method: "user", status: "accepted", transaction_id: tx, transaction_date: "2026-12-30" });
    await expect(correctInterestReading({ id: readings[0].id, period_from: "2027-01-01" })).rejects.toThrow(/period_from/);

    // Reading again does not overwrite what the user said.
    expect((await readInterestStatement(doc, { today: TODAY })).status).toBe("kept");
    expect((await rejectInterestReading({ id: readings[0].id })).status).toBe("rejected");
    expect((await acceptInterestReading({ id: readings[0].id })).status).toBe("accepted");
    expect((await listInterestReadings({ status: "accepted" })).readings[0].interest_cents).toBe(12000);
  });

  it("rescans the caller's statements that have no reading yet", async () => {
    const iban = syntheticIban();
    await account("Tagesgeld", ME, iban);
    const mine = await statement(ME, quarterText(iban));
    await statement(OTHER, quarterText(syntheticIban()));

    const first = await rescanInterestStatements({ use_llm: false });
    expect(first).toMatchObject({ read: 1, next_before: null });
    const rows = await db
      .select({ doc: financeInterestReading.document_id })
      .from(financeInterestReading)
      .innerJoin(documents, eq(documents.id, financeInterestReading.document_id))
      .where(inArray(documents.user_id, [ME, OTHER]));
    expect(rows.map((r) => r.doc)).toEqual([mine]);
    expect((await rescanInterestStatements({ use_llm: false })).read).toBe(0);
  });
});
