/**
 * What a rented property adds without a Beleg (steuer-vermietung, stages 2
 * and 3): the AfA from its details and the rent from its tagged bookings.
 * Synthetic names, accounts and amounts only.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";

vi.mock("./scan-worker", () => ({ triggerWorkers: vi.fn() }));
vi.mock("./relocate", () => ({ relocateDocument: vi.fn(async () => "") }));

import { getAuthData } from "~encore/auth";
import db from "../db/database";
import {
  documentTaxValue,
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeTag,
  financeTagTransaction,
  financeTransaction,
} from "../db/schema";
import { buildTaxFormValues } from "./tax-form-values";
import { afaRateBp, buildingAfa, rentFromBookings } from "./tax-property-income";
import { createTaxProperty, propertyChanges, updateTaxProperty } from "./tax-properties";

describe("afaRateBp", () => {
  it("follows § 7 Abs. 4 EStG by the year of completion and never guesses", () => {
    expect(afaRateBp(1910)).toBe(250);
    expect(afaRateBp(1925)).toBe(200);
    expect(afaRateBp(2022)).toBe(200);
    expect(afaRateBp(2023)).toBe(300);
    expect(afaRateBp(null)).toBeNull();
  });
});

describe("buildingAfa", () => {
  const p = { acquired_on: "2020-04-15", completed_year: 1995, building_cost_cents: 24_000_000, afa_rate_bp: null };

  it("counts the months from the month of purchase in the first year", () => {
    // 2 % of 240,000 € = 4,800 € a year; April to December = 9 months.
    expect(buildingAfa(p, 2020)).toMatchObject({ cents: 360_000, rate_bp: 200 });
    expect(buildingAfa(p, 2025)).toMatchObject({ cents: 480_000 });
    expect(buildingAfa(p, 2019)).toEqual({ cents: 0, missing: "angeschafft erst 04/2020" });
  });

  it("takes the user's own rate and stops at the building's cost", () => {
    const short = { ...p, acquired_on: "2020-01-01", afa_rate_bp: 5000, building_cost_cents: 1_000_000 };
    expect(buildingAfa(short, 2020).cents).toBe(500_000);
    expect(buildingAfa(short, 2021).cents).toBe(500_000);
    expect(buildingAfa(short, 2022).cents).toBe(0);
    const odd = { ...short, afa_rate_bp: 4000 };
    expect(buildingAfa(odd, 2021).cents).toBe(400_000);
    expect(buildingAfa(odd, 2022)).toMatchObject({ cents: 200_000, label: expect.stringContaining("Rest") });
  });

  it("says what is missing", () => {
    expect(buildingAfa({ ...p, completed_year: null }, 2025)).toEqual({ cents: 0, missing: "Baujahr oder AfA-Satz fehlt" });
    expect(buildingAfa({ ...p, building_cost_cents: null }, 2025)).toMatchObject({ cents: 0 });
    expect(buildingAfa({ ...p, acquired_on: null }, 2025)).toMatchObject({ cents: 0 });
  });
});

describe("rentFromBookings", () => {
  it("splits each payment by the lease", () => {
    const r = rentFromBookings([{ id: 1, cents: 100_000 }, { id: 2, cents: 100_000 }], { rent_cold_cents: 80_000, rent_utilities_cents: 20_000 });
    expect(r).toMatchObject({ cold: 160_000, utilities: 40_000, count: 2, outgoing: 0, notes: [] });
  });

  it("counts everything as rent without the lease, and leaves refunds for Zeile 21", () => {
    const r = rentFromBookings([{ id: 1, cents: 90_000 }, { id: 2, cents: -5_000 }], { rent_cold_cents: null, rent_utilities_cents: null });
    expect(r).toMatchObject({ cold: 90_000, utilities: 0, count: 1, outgoing: 1 });
    expect(r.notes.join(" ")).toContain("nicht getrennt");
    expect(r.notes.join(" ")).toContain("Zeile 21");
  });
});

describe("propertyChanges", () => {
  it("changes only the fields given and refuses nonsense", () => {
    expect(propertyChanges({ street: "  Beispielstraße 1 ", completed_year: null })).toEqual({ street: "Beispielstraße 1", completed_year: null });
    expect(() => propertyChanges({ acquired_on: "15.04.2020" })).toThrow("Anschaffungsdatum");
    expect(() => propertyChanges({ afa_rate_bp: 0 })).toThrow("AfA-Satz");
  });
});

const USER = 991700;
const OTHER = 991701;
const MIETE = 991702;
const YEAR = 2025;
const TAG = "Miete Beispielwohnung";
const SECOND_TAG = "Testobjekt Vermietung";

function auth(userID = USER) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions: ["module.documents", "documents.view", "documents.edit", "finance.view"] } as never);
}

let accountId = 0;
let hiddenAccountId = 0;

async function account(label: string, readers: number[]): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).where(sql`${financeAccountType.kind} <> 'bargeld'`).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ type_id: type!.id, currency_code: "EUR", account_number: `AN-${label}`, label })
    .returning({ id: financeAccount.id });
  for (const user_id of readers) await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id, level: "read" });
  return row!.id;
}

async function rent(accountOf: number, date: string, amount: string, n: number): Promise<void> {
  const [t] = await db
    .insert(financeTransaction)
    .values({ account_id: accountOf, booking_date: date, amount, currency_code: "EUR", counterparty: "Beispiel Mieterin", dedupe_hash: `rent-${accountOf}-${n}` })
    .returning({ id: financeTransaction.id });
  let [tag] = await db.select({ id: financeTag.id }).from(financeTag).where(eq(financeTag.name, TAG));
  if (!tag) [tag] = await db.insert(financeTag).values({ name: TAG }).returning({ id: financeTag.id });
  await db.insert(financeTagTransaction).values({ tag_id: tag!.id, transaction_id: t!.id });
}

async function cleanup() {
  await db.delete(documents).where(eq(documents.id, MIETE));
  await db.execute(sql`DELETE FROM tax_property WHERE user_id IN (${USER}, ${OTHER})`);
  const accounts = sql`SELECT id FROM finance_account WHERE label LIKE 'Testkonto Vermietung%'`;
  await db.execute(sql`DELETE FROM finance_transaction WHERE account_id IN (${accounts})`);
  await db.delete(financeAccount).where(sql`${financeAccount.label} LIKE 'Testkonto Vermietung%'`);
  await db.delete(financeTag).where(inArray(financeTag.name, [TAG, SECOND_TAG]));
}

describe("a rented property on the form", () => {
  beforeEach(async () => {
    for (const id of [USER, OTHER]) {
      await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    }
    await cleanup();
    accountId = await account("Testkonto Vermietung", [USER]);
    hiddenAccountId = await account("Testkonto Vermietung fremd", [OTHER]);
    for (let m = 1; m <= 12; m++) await rent(accountId, `${YEAR}-${String(m).padStart(2, "0")}-03`, "1000.00", m);
    // The last day of the year counts, the next year's first day does not.
    await rent(accountId, `${YEAR}-12-31 18:00:00`, "1000.00", 13);
    await rent(accountId, `${YEAR + 1}-01-01`, "1000.00", 14);
    await rent(hiddenAccountId, `${YEAR}-05-03`, "1000.00", 15);
  });
  afterAll(cleanup);

  it("adds the AfA and the tagged rent, split by the lease", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung Beispielstraße" });
    await updateTaxProperty({
      id: p.id, street: "Beispielstraße 1", postal_city: "12345 Musterstadt",
      acquired_on: "2020-04-15", completed_year: 1995, building_cost_cents: 24_000_000,
      booking_tags: [TAG], rent_cold_cents: 80_000, rent_utilities_cents: 20_000,
    });
    const r = await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false });
    const owner = `property:${p.id}`;
    const afa = r.values.find((v) => v.key === "werbungskosten_v.afa" && v.owner === owner)!;
    expect(afa).toMatchObject({ cents: 480_000, line: 33, owner_label: "Wohnung Beispielstraße (Beispielstraße 1, 12345 Musterstadt)" });
    expect(afa.answers[0]).toMatchObject({ origin: "property" });
    // 13 bookings of 1,000 € on the readable account: 80 % rent, 20 % Umlagen.
    expect(r.values.find((v) => v.key === "v.mieteinnahmen")).toMatchObject({ cents: 1_040_000, line: 13 });
    const umlagen = r.values.find((v) => v.key === "v.umlagen")!;
    expect(umlagen).toMatchObject({ cents: 260_000, line: 20 });
    expect(umlagen.answers[0]).toMatchObject({ origin: "bookings", tags: [TAG], count: 13 });
    // Without finance.view the bookings stay out; the AfA does not need them.
    const blind = await buildTaxFormValues(USER, YEAR, null, null);
    expect(blind.values.find((v) => v.key === "v.mieteinnahmen")).toBeUndefined();
    expect(blind.values.find((v) => v.key === "werbungskosten_v.afa")!.cents).toBe(480_000);
  });

  it("lets the statement of the Mietverwaltung win, and moves rent to Zeile 19 for relatives", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung Beispielstraße" });
    await updateTaxProperty({ id: p.id, booking_tags: [TAG], relatives: true });
    await db.execute(sql`
      INSERT INTO documents (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
        status, extracted_text, tax_role, tax_relevant, tax_year, document_type, title)
      VALUES (${MIETE}, ${USER}, 'sha-miete', 'd.pdf', 'application/pdf', 1, '/tmp/d-miete.pdf',
        'ready', 'Beispieltext', 'beleg', true, ${YEAR}, 'abrechnung', 'Abrechnung Mietverwaltung')`);
    await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${MIETE}, 'mietabrechnung')`);
    await db.insert(documentTaxValue).values({
      document_id: MIETE, tax_year: YEAR, owner: "none", evidence_kind: "mietabrechnung",
      field_key: "kaltmiete", value: 600_000, page: 1, status: "read",
    });
    const r = await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false });
    expect(r.values.find((v) => v.key === "v.mieteinnahmen")).toBeUndefined();
    const rel = r.values.find((v) => v.key === "v.mieteinnahmen_angehoerige")!;
    expect(rel).toMatchObject({ cents: 600_000, line: 19 });
    expect(rel.answers).toEqual([]);
    expect(rel.notes.join(" ")).toContain("Mietabrechnung");
  });

  it("counts a booking only when it carries every tag", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung Beispielstraße" });
    const { properties } = await updateTaxProperty({ id: p.id, booking_tags: [TAG, ` ${TAG.toUpperCase()} `, "", SECOND_TAG] });
    expect(properties[0]!.booking_tags).toEqual([TAG, SECOND_TAG]);
    const cents = async () => (await buildTaxFormValues(USER, YEAR, null, { financeAdmin: false })).values.find((v) => v.key === "v.mieteinnahmen");
    expect(await cents()).toBeUndefined();
    const [second] = await db.insert(financeTag).values({ name: SECOND_TAG }).returning({ id: financeTag.id });
    const own = await db.select({ id: financeTransaction.id }).from(financeTransaction).where(eq(financeTransaction.account_id, accountId)).orderBy(financeTransaction.id).limit(3);
    await db.insert(financeTagTransaction).values(own.map((t) => ({ tag_id: second!.id, transaction_id: t.id })));
    const rent = (await cents())!;
    expect(rent.cents).toBe(300_000);
    expect(rent.answers[0]!.label).toBe(`3 Buchungen mit den Tags „${TAG}“ und „${SECOND_TAG}“`);
  });

  it("reads only bookings on accounts the caller may read", async () => {
    auth(OTHER);
    const p = await createTaxProperty({ name: "Wohnung Beispielstraße" });
    await updateTaxProperty({ id: p.id, booking_tags: [TAG] });
    const r = await buildTaxFormValues(OTHER, YEAR, null, { financeAdmin: false });
    // Only the one booking on OTHER's own account.
    expect(r.values.find((v) => v.key === "v.mieteinnahmen")!.cents).toBe(100_000);
    await db.delete(financeAccountAccess).where(inArray(financeAccountAccess.account_id, [hiddenAccountId]));
    const none = await buildTaxFormValues(OTHER, YEAR, null, { financeAdmin: false });
    expect(none.values.find((v) => v.key === "v.mieteinnahmen")).toBeUndefined();
  });
});
