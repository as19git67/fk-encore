/**
 * Details of a rented property from old tax returns and contracts
 * (steuer-vermietung, stage 4). Synthetic names, addresses and amounts only.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";

vi.mock("./scan-worker", () => ({ triggerWorkers: vi.fn() }));
vi.mock("./relocate", () => ({ relocateDocument: vi.fn(async () => "") }));

import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentCategories, documents } from "../db/schema";
import { checkFacts, parsePrintedDate, propertySourceKind, propertyWindows, type PropertyFacts } from "./property-facts";
import { runPropertyFacts } from "./property-facts-job";
import { addressKey, proposalsFor, readingsFor, relativeTenant, rentTag, type Reading } from "./property-proposals";
import { batchSetAttributes } from "./batch-ops";
import { answerPropertyProposals, getPropertyProposals, readPropertyDocuments } from "./property-proposals-api";
import { createTaxProperty, getTaxProperties } from "./tax-properties";

const FORM = (street: string, afa: string, rate = "2,00 %") => `Anlage V
Einkünfte aus Vermietung und Verpachtung
Straße, Hausnummer ${street}
12345 Musterstadt
Angeschafft am 15.04.2010 Fertig gestellt am
Absetzung für Abnutzung für Gebäude linear ${rate} ${afa}
`;

const NONE: PropertyFacts = {
  street: null, postal_city: null, acquired_on: null, completed_year: null, afa_cents: null, afa_rate_bp: null,
  degressive: false, building_price_cents: null, rent_cold_cents: null, rent_utilities_cents: null, tenant: null,
};
const EMPTY = {
  street: null, postal_city: null, acquired_on: null, completed_year: null, building_cost_cents: null, afa_rate_bp: null,
  booking_tag: null, rent_cold_cents: null, rent_utilities_cents: null, relatives: false,
};
let nextId = 1;
const reading = (facts: Partial<PropertyFacts>, r: Partial<Reading> = {}): Reading => ({
  document_id: nextId++, title: "Beispieldokument", kind: "anlage_v", tax_year: null, doc_date: null, assigned: null, ...r, facts: { ...NONE, ...facts },
});
const none = new Set<string>();

describe("propertySourceKind and propertyWindows", () => {
  it("takes a filed Anlage V and the contracts of a rented property, never a Bescheid", () => {
    expect(propertySourceKind("finanzen-steuern", FORM("Beispielstraße 1", "3.000"))).toBe("anlage_v");
    expect(propertySourceKind("kapitalanlage-immobilie-mietvertrag", "Mietvertrag")).toBe("mietvertrag");
    expect(propertySourceKind("wohnen-haus-kaufvertrag", "Kaufvertrag")).toBeNull();
    expect(propertySourceKind(null, `Bescheid für 2020 über Einkommensteuer\n${FORM("Beispielstraße 1", "3.000")}`)).toBeNull();
    expect(propertySourceKind("finanzen-steuern", "Anlage Vorsorgeaufwand")).toBeNull();
  });

  it("cuts one window per Anlage V", () => {
    const text = `${"Mantelbogen ".repeat(500)}${FORM("Beispielstraße 1", "3.000")}${"x ".repeat(3000)}${FORM("Musterweg 2", "4.000")}`;
    const parts = propertyWindows("anlage_v", text);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("Beispielstraße 1");
    expect(parts[0]).not.toContain("Musterweg 2");
    expect(parts[1]).toContain("Musterweg 2");
    expect(parts[1]).not.toContain("Beispielstraße 1");
  });
});

describe("checkFacts", () => {
  it("keeps what the text prints and drops the rest", () => {
    const text = FORM("Beispielstraße 1", "3.000");
    expect(checkFacts("anlage_v", {
      street: "Beispielstraße 1", postal_city: "54321 Anderswo", acquired_on: "15.04.2010", completed_on: null,
      afa: "3.000", afa_rate: "2,00 %", afa_method: "linear", tenant: "Beispielstraße",
    }, text)).toEqual({ ...NONE, street: "Beispielstraße 1", acquired_on: "2010-04-15", afa_cents: 300_000, afa_rate_bp: 200 });
    expect(checkFacts("anlage_v", { afa: "9.999", street: "null" }, text)).toBeNull();
    expect(checkFacts("anlage_v", "nonsense", text)).toBeNull();
  });

  it("reads dates as forms print them", () => {
    expect(parsePrintedDate("15042010")).toBe("2010-04-15");
    expect(parsePrintedDate("1 5 0 4 2 0 1 0")).toBe("2010-04-15");
    expect(parsePrintedDate("1. März 2011")).toBe("2011-03-01");
    expect(parsePrintedDate("31.02.2010")).toBeNull();
    expect(parsePrintedDate("2010")).toBeNull();
  });
});

describe("readingsFor", () => {
  const a = reading({ street: "Beispielstr. 1" });
  const b = reading({ street: "Musterweg 2" });

  it("matches by address, however it is written", () => {
    expect(addressKey("Beispielstr. 1, WE 3")).toBe(addressKey("Beispielstraße 1"));
    expect(addressKey("Beispielstraße 1")).not.toBe(addressKey("Beispielstraße 11"));
    expect(readingsFor({ id: 1, street: "Beispielstraße 1" }, [{ id: 1, street: "Beispielstraße 1" }], [a, b]).readings).toEqual([a]);
  });

  it("asks when several addresses could be it, and never takes another property's", () => {
    const p = { id: 1, street: null };
    const open = readingsFor(p, [p], [a, b]);
    expect(open.readings).toEqual([]);
    expect(open.choices.map((c) => c.street)).toEqual(["Beispielstr. 1", "Musterweg 2"]);
    expect(readingsFor(p, [p], [a, b], open.choices[1]!.key).readings).toEqual([b]);
    const other = { id: 2, street: "Musterweg 2" };
    expect(readingsFor(p, [p, other], [a, b])).toEqual({ readings: [a], choices: [] });
    // Two properties without an address: even one address is a question.
    expect(readingsFor(p, [p, { id: 3, street: null }], [a]).choices).toHaveLength(1);
  });

  it("follows the user's assignment", () => {
    const mine = reading({ street: "Musterweg 2" }, { assigned: 1 });
    const p = { id: 1, street: null };
    expect(readingsFor(p, [p, { id: 2, street: null }], [a, b, mine]).readings).toEqual([mine, b]);
  });
});

describe("proposalsFor", () => {
  const year = (tax_year: number, facts: Partial<PropertyFacts>) =>
    reading({ street: "Beispielstraße 1", acquired_on: "2010-04-15", afa_rate_bp: 200, ...facts }, { tax_year, title: `Steuererklärung ${tax_year}` });
  const field = (list: ReturnType<typeof proposalsFor>, f: string) => list.find((p) => p.field === f);

  it("works the building's cost out of full years of AfA", () => {
    const list = proposalsFor(EMPTY, [
      year(2010, { afa_cents: 225_000 }), // nine months: no full year
      year(2011, { afa_cents: 300_000 }),
      year(2012, { afa_cents: 300_100 }), // rounding
      year(2013, { afa_cents: 300_000 }),
    ], [], none);
    const cost = field(list, "building_cost_cents")!;
    expect(cost.options).toHaveLength(1);
    expect(cost.options[0]!.sources.map((s) => s.tax_year)).toEqual([2013, 2012, 2011]);
    expect(cost.suggested).toBe("15000000");
    expect(field(list, "acquired_on")!.suggested).toBe("2010-04-15");
    // No year of completion: the rate on the form is all there is.
    expect(field(list, "afa_rate_bp")!.suggested).toBe("200");
  });

  it("leaves the choice to the user when years disagree, and skips D-Mark and degressive AfA", () => {
    const list = proposalsFor(EMPTY, [year(2012, { afa_cents: 300_000 }), year(2013, { afa_cents: 380_000 })], [], none);
    expect(field(list, "building_cost_cents")).toMatchObject({ suggested: null });
    expect(field(list, "building_cost_cents")!.options).toHaveLength(2);
    const old = { acquired_on: "1995-01-01", afa_cents: 300_000 };
    expect(field(proposalsFor(EMPTY, [year(2000, old), year(2012, { ...old, degressive: true })], [], none), "building_cost_cents")).toBeUndefined();
  });

  it("proposes nothing for filled fields, dismissed values and a rate the law already gives", () => {
    const r = [year(2012, { afa_cents: 300_000 })];
    const list = proposalsFor({ ...EMPTY, street: "Musterweg 9", completed_year: 1990 }, r, [], new Set(["acquired_on:2010-04-15"]));
    expect(list.map((p) => p.field)).toEqual(["building_cost_cents"]);
  });

  it("takes the latest rent and only hints at a relative", () => {
    const lease = (doc_date: string, rent_cold_cents: number) =>
      reading({ rent_cold_cents, tenant: "Mia Beispiel" }, { kind: "mietvertrag", doc_date });
    const list = proposalsFor(EMPTY, [lease("2024-01-01", 82_000), lease("2015-01-01", 70_000), lease("2016-01-01", 70_000)], ["Mia Beispiel", "Max Muster"], none);
    expect(field(list, "rent_cold_cents")!.suggested).toBe("82000");
    expect(field(list, "relatives")).toMatchObject({ suggested: null });
    expect(relativeTenant("Beispiel, Mia", ["Mia Beispiel"])).toBe("Mia Beispiel");
    expect(relativeTenant("Tom Beispiel", ["Mia Beispiel"])).toBeNull();
  });
});

describe("rentTag", () => {
  const months = (n: number, tags: string[]) => Array.from({ length: n }, (_, i) => ({ id: i, month: `2025-0${i + 1}`, tags }));
  it("needs three months and one common tag", () => {
    expect(rentTag(months(2, ["Miete"]))).toEqual({ tag: null, months: 0 });
    expect(rentTag(months(4, ["Miete"]))).toEqual({ tag: "Miete", months: 4 });
    expect(rentTag(months(4, []))).toEqual({ tag: null, months: 4 });
    expect(rentTag(months(4, ["Miete", "Einnahmen"]))).toEqual({ tag: null, months: 4 });
  });
});

const USER = 991710;
const STRANGER = 991711;
const DOCS = [991712, 991713, 991714];

function auth(userID = USER) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions: ["module.documents", "documents.view", "documents.edit"] } as never);
}

async function insertDoc(id: number, user: number, year: number, text: string) {
  await db.execute(sql`
    INSERT INTO documents (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status, extracted_text, tax_year, title)
    VALUES (${id}, ${user}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`}, 'ready', ${text}, ${year}, ${`Steuererklärung ${year}`})`);
}

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  await db.execute(sql`DELETE FROM tax_property WHERE user_id IN (${USER}, ${STRANGER})`);
}

describe("proposals end to end", () => {
  beforeEach(async () => {
    for (const id of [USER, STRANGER]) {
      await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    }
    await db.insert(documentCategories)
      .values(["kaufvertrag", "mietvertrag"].map((k) => ({ slug: `kapitalanlage-immobilie-${k}`, name: k })))
      .onConflictDoNothing();
    await cleanup();
    await insertDoc(DOCS[0]!, USER, 2018, FORM("Beispielstraße 1", "3.000"));
    await insertDoc(DOCS[1]!, USER, 2019, FORM("Beispielstraße 1", "3.000"));
    await insertDoc(DOCS[2]!, STRANGER, 2019, FORM("Musterweg 2", "9.000"));
  });
  afterAll(cleanup);

  const answer = (street: string, afa: string) => ({
    read: async () => ({ street, postal_city: "12345 Musterstadt", acquired_on: "15.04.2010", completed_on: null, afa, afa_rate: "2,00 %", afa_method: "linear" }),
  });

  it("queues the user's returns, proposes, stores what is accepted and remembers what is not", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung Beispielstraße" });
    expect((await getPropertyProposals({})).pending).toBe(2);
    expect((await readPropertyDocuments()).queued).toBe(2);
    await runPropertyFacts(DOCS[0]!, answer("Beispielstraße 1", "3.000"));
    await runPropertyFacts(DOCS[1]!, answer("Beispielstraße 1", "3.000"));
    await runPropertyFacts(DOCS[2]!, answer("Musterweg 2", "9.000"));
    expect((await readPropertyDocuments()).queued).toBe(0);

    const { properties } = await getPropertyProposals({});
    expect(properties).toHaveLength(1);
    // Another user's return is neither proposed nor an address to choose.
    expect(properties[0]!.addresses).toEqual([]);
    expect(Object.fromEntries(properties[0]!.proposals.map((x) => [x.field, x.suggested]))).toEqual({
      street: "Beispielstraße 1", postal_city: "12345 Musterstadt", acquired_on: "2010-04-15", afa_rate_bp: "200", building_cost_cents: "15000000",
    });

    const after = await answerPropertyProposals({
      id: p.id,
      accept: [{ field: "street", value: "Beispielstraße 1" }, { field: "building_cost_cents", value: "15000000" }],
      dismiss: [{ field: "postal_city", value: "12345 Musterstadt" }],
    });
    expect(after.properties[0]!.proposals.map((x) => x.field)).toEqual(["acquired_on", "afa_rate_bp"]);
    expect((await getTaxProperties()).properties[0]).toMatchObject({ street: "Beispielstraße 1", building_cost_cents: 15_000_000, postal_city: null });
  });

  it("reads a document again once its category makes it another kind", async () => {
    auth();
    await createTaxProperty({ name: "Wohnung" });
    const id = DOCS[0]!;
    const queued = async () =>
      Number((await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM document_scan_queue
        WHERE document_id = ${id} AND service = 'property_facts' AND status = 'pending'`)).rows[0]!.n);
    const clearQueue = () => db.execute(sql`DELETE FROM document_scan_queue WHERE document_id = ${id}`);
    const streets = async () => (await getPropertyProposals({})).properties[0]!.proposals.map((p) => p.field);

    await batchSetAttributes(USER, [id], { category_slug: "kapitalanlage-immobilie-kaufvertrag" });
    await runPropertyFacts(id, answer("Beispielstraße 1", "3.000"));
    await clearQueue();
    expect(await streets()).toContain("street");

    // The same category again changes nothing.
    await batchSetAttributes(USER, [id], { category_slug: "kapitalanlage-immobilie-kaufvertrag" });
    expect(await queued()).toBe(0);

    await batchSetAttributes(USER, [id], { category_slug: "kapitalanlage-immobilie-mietvertrag" });
    expect(await queued()).toBe(1);
    expect(await streets()).toEqual([]);

    // A correction made before this existed is caught up by the button.
    await clearQueue();
    await readPropertyDocuments();
    expect(await queued()).toBe(1);
    await runPropertyFacts(id, answer("Beispielstraße 1", "3.000"));
    await clearQueue();
    await readPropertyDocuments();
    expect(await queued()).toBe(0);
    expect(await streets()).toContain("street");
  });

  it("refuses another user's property and unknown fields", async () => {
    auth(STRANGER);
    const foreign = await createTaxProperty({ name: "Fremdes Objekt" });
    auth();
    await expect(answerPropertyProposals({ id: foreign.id, accept: [], dismiss: [] })).rejects.toThrow("Objekt nicht gefunden");
    const own = await createTaxProperty({ name: "Wohnung A" });
    await expect(answerPropertyProposals({ id: own.id, accept: [{ field: "user_id", value: "1" }], dismiss: [] })).rejects.toThrow("Unbekanntes Feld");
  });
});
