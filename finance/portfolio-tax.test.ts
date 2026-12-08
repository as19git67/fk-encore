import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  documentTaxValue,
  financeAccount,
  financeAccountAccess,
  financeAccountHolding,
  financeAccountType,
  financeBankcontact,
  financeDepotTransaction,
  financeDepotTransactionDocument,
  financeFxRate,
  financeQuoteSymbol,
} from "../db/schema";
import { getPortfolioTax } from "./portfolio-tax";
import { getPortfolio } from "./portfolio";

// Synthetic securities and amounts only.
const STOCK = "DE000TEST0001";
const FUND = "LU000TEST0002";
const US_STOCK = "US000TEST0003";

function setAuth(userID: string, perms: string[]) {
  vi.mocked(getAuthData).mockReturnValue({ userID, permissions: perms });
}

async function ensureUser(id: number): Promise<void> {
  await db.execute(
    sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`,
  );
}

// Users of their own, so depots other test files leave behind for user 1
// never reach the caller's portfolio — and this file only cleans up its own.
const ME = 7520;
const OTHER = 7521;

beforeEach(async () => {
  await ensureUser(ME);
  await ensureUser(OTHER);
  const access = await db
    .select({ account_id: financeAccountAccess.account_id })
    .from(financeAccountAccess)
    .where(inArray(financeAccountAccess.user_id, [ME, OTHER]));
  const accountIds = access.map((a) => a.account_id);
  if (accountIds.length) {
    const contacts = await db
      .select({ id: financeAccount.bankcontact_id })
      .from(financeAccount)
      .where(inArray(financeAccount.id, accountIds));
    await db.delete(financeDepotTransaction).where(inArray(financeDepotTransaction.account_id, accountIds));
    await db.delete(financeAccountHolding).where(inArray(financeAccountHolding.account_id, accountIds));
    await db.delete(financeAccountAccess).where(inArray(financeAccountAccess.account_id, accountIds));
    await db.delete(financeAccount).where(inArray(financeAccount.id, accountIds));
    const contactIds = contacts.map((c) => c.id).filter((x): x is number => x !== null);
    if (contactIds.length) await db.delete(financeBankcontact).where(inArray(financeBankcontact.id, contactIds));
  }
  const docs = await db.select({ id: documents.id }).from(documents).where(inArray(documents.user_id, [ME, OTHER]));
  if (docs.length) {
    await db.delete(documentTaxValue).where(inArray(documentTaxValue.document_id, docs.map((d) => d.id)));
    await db.delete(documents).where(inArray(documents.id, docs.map((d) => d.id)));
  }
  await db.delete(financeQuoteSymbol).where(inArray(financeQuoteSymbol.position_key, [STOCK, FUND, US_STOCK]));
  await db.delete(financeFxRate).where(eq(financeFxRate.source, "test"));
  setAuth(String(ME), ["finance.view", "documents.view"]);
});

async function depot(label: string, owner: number, currency = "EUR"): Promise<number> {
  const [bc] = await db
    .insert(financeBankcontact)
    .values({ name: `Bank ${label}`, blz: "1", login: "u", server_url: "https://x" })
    .returning({ id: financeBankcontact.id });
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(eq(financeAccountType.kind, "depot")).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ bankcontact_id: bc!.id, type_id: type!.id, currency_code: currency, account_number: `depot-${label}`, label })
    .returning({ id: financeAccount.id });
  await ensureUser(owner);
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return row!.id;
}

async function addTx(accountId: number, p: Partial<typeof financeDepotTransaction.$inferInsert> & { kind: string; executed_at: string; isin: string }): Promise<number> {
  const [row] = await db
    .insert(financeDepotTransaction)
    .values({ account_id: accountId, source: "manual", ...p })
    .returning({ id: financeDepotTransaction.id });
  return row!.id;
}

async function kind(key: string, type: string): Promise<void> {
  await db.insert(financeQuoteSymbol).values({ position_key: key, isin: key, provider: "test", security_type: type });
}

let docN = 0;
async function addDocument(text: string, userId = ME): Promise<number> {
  docN += 1;
  const name = `doc-${docN}-${Math.random().toString(36).slice(2)}`;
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
      extracted_text: text,
    })
    .returning({ id: documents.id });
  return row!.id;
}

describe("GET /finance/portfolio/tax", () => {
  it("splits the year into the pots, splits the taxes and stands beside the bank's certificate", async () => {
    const a = await depot("Depot A", ME);
    const b = await depot("Depot B", ME);
    await kind(STOCK, "equity");
    await kind(FUND, "etf");

    // Stock: bought in A, sold in A with tax.
    await addTx(a, { isin: STOCK, kind: "buy", executed_at: "2024-01-10", amount: "10", price: "100", net_amount: "-1000" });
    const sell = await addTx(a, {
      isin: STOCK,
      kind: "sell",
      executed_at: "2024-05-10",
      amount: "10",
      gross_amount: "1300",
      fees: "0",
      tax: "79.13",
      net_amount: "1220.87",
    });
    const doc = await addDocument(
      [
        "Wertpapierabrechnung Verkauf",
        "Kurswert 1.300,00 EUR",
        "Kapitalertragsteuer 75,00 EUR",
        "Solidaritätszuschlag 4,13 EUR",
        "Ausmachender Betrag 1.220,87 EUR",
      ].join("\n"),
    );
    await db.insert(financeDepotTransactionDocument).values({ depot_transaction_id: sell, document_id: doc });

    // Fund in B: a loss, and a dividend.
    await addTx(b, { isin: FUND, kind: "buy", executed_at: "2024-01-10", amount: "10", price: "50", net_amount: "-500" });
    await addTx(b, { isin: FUND, kind: "sell", executed_at: "2024-07-10", amount: "10", gross_amount: "400", net_amount: "400" });
    await addTx(b, { isin: FUND, kind: "dividend", executed_at: "2024-08-10", gross_amount: "20", net_amount: "20" });

    // The bank's certificate for 2024.
    const cert = await addDocument("Jahressteuerbescheinigung 2024");
    for (const [field, cents] of [
      ["kapitalertragsteuer", 7500],
      ["solidaritaetszuschlag", 413],
      ["gewinne_aktien", 30000],
    ] as const) {
      await db.insert(documentTaxValue).values({
        document_id: cert,
        tax_year: 2024,
        owner: "self",
        evidence_kind: "jahressteuerbescheinigung",
        field_key: field,
        value: cents,
      });
    }

    const resp = await getPortfolioTax({ year: 2024 });
    expect(resp.years).toEqual([2024]);
    expect(resp.pots.stock).toMatchObject({ gains: "300.00", losses: "0.00", sale_count: 1 });
    expect(resp.pots.other).toMatchObject({ gains: "0.00", losses: "100.00", sale_count: 1 });
    expect(resp.income).toBe("20.00");
    // 300 + (−100 + 20)
    expect(resp.taxable).toBe("220.00");
    expect(resp.taxes.kapitalertragsteuer).toBe("75.00");
    expect(resp.taxes.solidaritaetszuschlag).toBe("4.13");
    expect(resp.taxes.unsplit).toBe("0.00");
    expect(resp.complete).toBe(true);
    expect(resp.certificates).toHaveLength(1);
    const line = (field: string) => resp.cross_check.find((c) => c.field === field);
    expect(line("kapitalertragsteuer")).toMatchObject({ certificates: "75.00", depots: "75.00" });
    expect(line("gewinne_aktien")).toMatchObject({ certificates: "300.00", depots: "300.00" });
  });

  it("covers only the caller's own depots, and no certificates without documents.view", async () => {
    const mine = await depot("Mein Depot", ME);
    const theirs = await depot("Fremdes Depot", OTHER);
    await kind(STOCK, "equity");
    await addTx(mine, { isin: STOCK, kind: "buy", executed_at: "2024-01-10", amount: "1", price: "100" });
    await addTx(mine, { isin: STOCK, kind: "sell", executed_at: "2024-02-10", amount: "1", gross_amount: "150" });
    await addTx(theirs, { isin: STOCK, kind: "buy", executed_at: "2024-01-10", amount: "1", price: "100" });
    await addTx(theirs, { isin: STOCK, kind: "sell", executed_at: "2024-02-10", amount: "1", gross_amount: "900" });

    setAuth(String(ME), ["finance.view"]);
    const resp = await getPortfolioTax({ year: 2024, accounts: `${mine},${theirs}` });
    expect(resp.account_ids).toEqual([mine]);
    expect(resp.pots.stock.gains).toBe("50.00");
    expect(resp.certificates).toBeNull();
  });

  it("converts a depot in dollars at the rate of each day", async () => {
    const usd = await depot("US-Depot", ME, "USD");
    await kind(US_STOCK, "equity");
    await db.insert(financeFxRate).values([
      { currency: "USD", day: "2024-01-10", per_eur: "1.25", source: "test" },
      { currency: "USD", day: "2024-06-14", per_eur: "1.00", source: "test" },
    ]);
    // Bought for 1250 $ = 1000 €, sold for 1100 $ = 1100 €: a gain in euros.
    await addTx(usd, { isin: US_STOCK, kind: "buy", executed_at: "2024-01-10", amount: "10", net_amount: "-1250", currency: "USD" });
    await addTx(usd, { isin: US_STOCK, kind: "sell", executed_at: "2024-06-14", amount: "10", gross_amount: "1100", currency: "USD" });
    // A sale on a day without a rate.
    await addTx(usd, { isin: US_STOCK, kind: "buy", executed_at: "2023-01-10", amount: "1", price: "10", currency: "USD" });

    const resp = await getPortfolioTax({ year: 2024 });
    expect(resp.currency).toBe("EUR");
    expect(resp.sales[0]).toMatchObject({ proceeds: "1100.00" });
    expect(resp.fx_missing).toEqual([{ currency: "USD", day: "2023-01-10" }]);
    expect(resp.complete).toBe(false);
  });
});

describe("GET /finance/portfolio in euros", () => {
  it("converts holdings and transactions of a foreign depot and says so", async () => {
    const usd = await depot("US-Depot", ME, "USD");
    await db.insert(financeFxRate).values([
      { currency: "USD", day: "2024-01-10", per_eur: "1.25", source: "test" },
      { currency: "USD", day: "2024-06-14", per_eur: "1.00", source: "test" },
    ]);
    await addTx(usd, { isin: US_STOCK, kind: "buy", executed_at: "2024-01-10", amount: "10", net_amount: "-1250", currency: "USD" });
    await db.insert(financeAccountHolding).values({
      account_id: usd,
      as_of: "2024-06-14",
      isin: US_STOCK,
      name: "Beispiel Inc.",
      amount: "10",
      price: "150",
      value: "1500",
      currency: "USD",
      // The bank's Einstandskurs in dollars: the lots, priced at the buy's day, go first.
      acquisition_price: "125",
    });

    const resp = await getPortfolio({});
    expect(resp.currency).toBe("EUR");
    expect(resp.fx.converted).toBe(true);
    const p = resp.positions[0]!;
    expect(p.value).toBe("1500.00");
    expect(p.cost_basis).toBe("1000.00");
    expect(p.cost_basis_source).toBe("tx-fifo");
  });
});
