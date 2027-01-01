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
import {
  documentCategories,
  documents,
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeTag,
  financeTagTransaction,
  financeTransaction,
} from "../db/schema";
import { checkFacts, namesStreet, parsePrintedDate, propertySourceKind, propertyWindows, streetNeedle, type PropertyFacts } from "./property-facts";
import { runPropertyFacts } from "./property-facts-job";
import { addressKey, gapsFor, proposalsFor, readingsFor, readSummary, relativeTenant, rentAmounts, rentTags, tagsValue, type Reading } from "./property-proposals";
import { batchSetAttributes } from "./batch-ops";
import { answerPropertyProposals, getPropertyProposals, pickPropertyAddress, readPropertyDocuments } from "./property-proposals-api";
import { createTaxProperty, getTaxProperties, updateTaxProperty } from "./tax-properties";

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
  booking_tags: [], rent_cold_cents: null, rent_utilities_cents: null, relatives: false,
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

  it("takes any paper that names the property's street and a Baujahr", () => {
    const text = "Energieausweis\nBeispielstr. 1\nBaujahr Gebäude 1990";
    expect(propertySourceKind("wohnen-haus", text, ["Beispielstraße"])).toBe("unterlage");
    expect(propertySourceKind("wohnen-haus", text, ["Musterweg 2"])).toBeNull();
    expect(propertySourceKind("wohnen-haus", text.replace("Baujahr", "Jahr"), ["Beispielstraße"])).toBeNull();
    expect(propertySourceKind("kapitalanlage-immobilie-grundsteuer", "Baujahr 1990")).toBe("unterlage");
    expect(checkFacts("unterlage", { completed_year: "1990", street: "Beispielstr. 1" }, text)).toMatchObject({ completed_year: 1990, street: "Beispielstr. 1" });
    expect(namesStreet("Strandhotel Beispielstrand", "Beispielstr.")).toBe(false);
    expect(namesStreet("An der Muster-Straße 4", "Musterstr. 4")).toBe(true);
    expect(namesStreet("Im Alten-Musterweg 2", "Musterweg 2")).toBe(true);
    expect(streetNeedle("Am Beispielplatz 3")).toBe("Beispielplatz");
  });

  it("reads the passages with a clue deep in a long contract", () => {
    const text = `Kaufvertrag ${"x ".repeat(10_000)}Das Gebäude hat das Baujahr 1990. ${"y ".repeat(10_000)}`;
    const [part] = propertyWindows("kaufvertrag", text);
    expect(part).toContain("Baujahr 1990");
    expect(part!.length).toBeLessThan(13_000);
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
  const at = (id: number, street: string | null, document_street: string | null = null) => ({ id, street, document_street });

  it("matches by address, however it is written", () => {
    expect(addressKey("Beispielstr. 1, WE 3")).toBe(addressKey("Beispielstraße 1"));
    expect(addressKey("Beispielstraße 1")).not.toBe(addressKey("Beispielstraße 11"));
    expect(readingsFor(at(1, "Beispielstraße 1"), [at(1, "Beispielstraße 1")], [a, b]).readings).toEqual([a]);
  });

  it("asks when several addresses could be it, and never takes another property's", () => {
    const p = at(1, null);
    const open = readingsFor(p, [p], [a, b]);
    expect(open.readings).toEqual([]);
    expect(open.choices.map((c) => c.street)).toEqual(["Beispielstr. 1", "Musterweg 2"]);
    expect(readingsFor(at(1, null, open.choices[1]!.street), [p], [a, b]).readings).toEqual([b]);
    const other = at(2, "Musterweg 2");
    expect(readingsFor(p, [p, other], [a, b])).toEqual({ readings: [a], choices: [], loose: [] });
    // Two properties without an address: even one address is a question.
    expect(readingsFor(p, [p, at(3, null)], [a]).choices).toHaveLength(1);
  });

  it("follows the user's assignment", () => {
    const mine = reading({ street: "Musterweg 2" }, { assigned: 1 });
    const p = at(1, null);
    expect(readingsFor(p, [p, at(2, null)], [a, b, mine]).readings).toEqual([mine, b]);
  });

  it("takes the one house on a street without number, and remembers a picked address or none", () => {
    const p = at(1, "Beispielstr.");
    expect(readingsFor(p, [p], [a, b])).toMatchObject({ readings: [a], choices: [] });
    const c = reading({ street: "Beispielstraße 5" });
    expect(readingsFor(p, [p], [b, c, a]).choices.map((x) => x.street)).toEqual(["Beispielstr. 1", "Beispielstraße 5", "Musterweg 2"]);
    // The user's street is another one than the documents': asked once, then known.
    const q = at(1, "Am Beispielplatz");
    expect(readingsFor(q, [q], [a]).choices).toHaveLength(1);
    expect(readingsFor(at(1, "Am Beispielplatz", "Beispielstraße 1"), [q], [a, b])).toMatchObject({ readings: [a], choices: [] });
    expect(readingsFor(at(1, null, ""), [q], [a, b])).toMatchObject({ readings: [], choices: [] });
    // Once a number is entered it counts, whatever was picked.
    expect(readingsFor(at(1, "Musterweg 2", "Beispielstraße 1"), [q], [a, b]).readings).toEqual([b]);
  });

  it("names readings without an address instead of dropping them", () => {
    const bare = reading({ afa_cents: 300_000 });
    const p = at(1, "Beispielstraße 1");
    expect(readingsFor(p, [p], [a, bare])).toMatchObject({ readings: [a, bare], loose: [] });
    expect(readingsFor(p, [p], [a, b, bare])).toMatchObject({ readings: [a], loose: [bare] });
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

  it("completes a street without its number, and never replaces another", () => {
    const r = [year(2012, {})];
    expect(field(proposalsFor({ ...EMPTY, street: "Beispielstr." }, r, [], none), "street")!.suggested).toBe("Beispielstraße 1");
    expect(field(proposalsFor({ ...EMPTY, street: "Musterweg" }, r, [], none), "street")).toBeUndefined();
  });

  it("says why the year and the building's value are missing", () => {
    const gaps = (list: Reading[], dismissed = none, p = EMPTY) =>
      Object.fromEntries(gapsFor(p, list, proposalsFor(p, list, [], dismissed), dismissed).map((g) => [g.field, g.reason]));
    const noRate = [year(2012, { afa_cents: 300_000, afa_rate_bp: null })];
    expect(gaps(noRate).completed_year).toContain("Baujahr");
    expect(gaps(noRate).building_cost_cents).toContain("3.000,00 € (2012) gefunden, aber kein lesbarer Prozentsatz");
    // With the year the value follows.
    expect(gaps(noRate, none, { ...EMPTY, completed_year: 1990 } as never)).toEqual({});
    expect(gaps([year(2010, { afa_cents: 225_000 })]).building_cost_cents).toContain("vollen Jahr");
    expect(gaps([]).building_cost_cents).toContain("Keine Anlage V");
    expect(gaps([reading({ completed_year: 1990 })], new Set(["completed_year:1990"])).completed_year).toContain("abgelehnt");
    expect(readSummary([...noRate, ...noRate, reading({}, { kind: "kaufvertrag" })])).toBe("1 Steuererklärung mit Anlage V, 1 Kaufvertrag");
    expect(readSummary([])).toBeNull();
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

describe("rentTags", () => {
  const clues = { amounts: new Set([100_000]), tenants: ["Mia Beispiel"], street: "Beispielstraße 1", name: "Wohnung A", only: false };
  const months = (n: number, tags: string[], b: { cents?: number; text?: string } = {}) =>
    Array.from({ length: n }, (_, i) => ({ id: i, month: `2025-0${i + 1}`, cents: 100_000, text: "Dauerauftrag", tags, ...b }));

  it("finds the rent by amount, tenant or street and needs three months", () => {
    expect(rentTags(months(2, ["Einnahme A"]), clues)).toEqual({ options: [], suggested: null, months: 0 });
    expect(rentTags(months(4, ["Einnahme A"]), clues)).toMatchObject({ suggested: tagsValue(["Einnahme A"]), months: 4 });
    expect(rentTags(months(4, ["Einnahme A"], { cents: 1, text: "BEISPIEL, MIA Dauerauftrag" }), clues).suggested).toBe(tagsValue(["Einnahme A"]));
    expect(rentTags(months(4, ["Einnahme A"], { cents: 1, text: "Beispielstr. 1 Januar" }), clues).suggested).toBe(tagsValue(["Einnahme A"]));
    expect(rentTags(months(4, ["Einnahme A"], { cents: 1, text: "Gehalt" }), clues).options).toEqual([]);
    expect(rentTags(months(4, []), clues)).toEqual({ options: [], suggested: null, months: 4 });
  });

  it("prefers the tag only the rent carries, and both where they fit equally", () => {
    const rent = months(4, ["Einnahmen", "Objekt A"]);
    expect(rentTags(rent, clues).suggested).toBe(tagsValue(["Einnahmen", "Objekt A"]));
    expect(rentTags(rent, clues).options.map((o) => o.value)).toEqual([
      tagsValue(["Einnahmen", "Objekt A"]), tagsValue(["Einnahmen"]), tagsValue(["Objekt A"]),
    ]);
    const salary = months(6, ["Einnahmen"], { cents: 1, text: "Gehalt" });
    expect(rentTags([...rent, ...salary], clues).suggested).toBe(tagsValue(["Objekt A"]));
    // Three equal tags: which two is not ours to say.
    expect(rentTags(months(4, ["X", "Y", "Z"]), clues).suggested).toBeNull();
  });

  it("combines two tags when each alone lets in other income", () => {
    const list = [
      ...months(6, ["Miete", "Objekt A"]),
      ...months(6, ["Miete", "Objekt B"], { cents: 55_000 }),
      ...months(3, ["Hausgeld", "Objekt A"], { cents: 1_200, text: "Erstattung" }),
    ];
    expect(rentTags(list, clues).suggested).toBe(tagsValue(["Miete", "Objekt A"]));
    // Without a lease the tag naming the property and "Miete" are enough.
    const byName = { ...clues, amounts: new Set<number>(), tenants: [], street: null, name: "Wohnung Musterweg" };
    const named = list.map((b) => ({ ...b, tags: b.tags.map((t) => t.replace("Objekt A", "Musterweg")) }));
    expect(rentTags(named, byName).suggested).toBe(tagsValue(["Miete", "Musterweg"]));
    // A set in use elsewhere, or turned down, is not proposed.
    const free = (tags: readonly string[]) => tags.length === 1;
    expect(rentTags(list, { ...clues, free }).options.every((o) => (JSON.parse(o.value) as string[]).length === 1)).toBe(true);
  });

  it("takes a tag named after the property, and a plain rent tag only for the only property", () => {
    const other = { ...clues, amounts: new Set<number>(), tenants: [] };
    const by = (tag: string, c = other) => rentTags(months(4, [tag], { text: "Dauerauftrag" }), c).suggested;
    expect(by("Miete Beispielstr.")).toBe(tagsValue(["Miete Beispielstr."]));
    expect(by("Miete")).toBeNull();
    expect(by("Miete", { ...other, only: true })).toBe(tagsValue(["Miete"]));
    expect(by("Urlaub", { ...other, only: true })).toBeNull();
  });

  it("knows every rent the leases name, with and without Nebenkosten", () => {
    const list = [reading({ rent_cold_cents: 80_000, rent_utilities_cents: 20_000 }), reading({ rent_cold_cents: 90_000 })];
    expect([...rentAmounts({ rent_cold_cents: null, rent_utilities_cents: null }, list)]).toEqual([80_000, 100_000, 90_000]);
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
  await db.execute(sql`DELETE FROM finance_transaction WHERE account_id IN (SELECT id FROM finance_account WHERE label LIKE 'Testkonto Mietertag%')`);
  await db.delete(financeAccount).where(sql`${financeAccount.label} LIKE 'Testkonto Mietertag%'`);
  await db.delete(financeTag).where(inArray(financeTag.name, ["Mieteinnahme Eins", "Mieteinnahme Zwei"]));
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
    expect((await getPropertyProposals()).pending).toBe(2);
    expect((await readPropertyDocuments()).queued).toBe(2);
    await runPropertyFacts(DOCS[0]!, answer("Beispielstraße 1", "3.000"));
    await runPropertyFacts(DOCS[1]!, answer("Beispielstraße 1", "3.000"));
    await runPropertyFacts(DOCS[2]!, answer("Musterweg 2", "9.000"));
    expect((await readPropertyDocuments()).queued).toBe(0);

    const { properties } = await getPropertyProposals();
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
    const streets = async () => (await getPropertyProposals()).properties[0]!.proposals.map((p) => p.field);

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

  it("asks for the address once, then reads the papers that name its street", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung A" });
    await updateTaxProperty({ id: p.id, street: "Am Beispielplatz" });
    await runPropertyFacts(DOCS[0]!, answer("Beispielstraße 1", "3.000"));
    await db.execute(sql`UPDATE documents SET extracted_text = 'Energieausweis Beispielstr. 1 Baujahr 1990' WHERE id = ${DOCS[1]!}`);
    await readPropertyDocuments();
    const one = (await getPropertyProposals()).properties[0]!;
    expect(one).toMatchObject({ addresses: [{ street: "Beispielstraße 1" }], proposals: [], gaps: [], picked_address: null });

    await db.execute(sql`DELETE FROM document_scan_queue WHERE document_id IN (${DOCS[0]!}, ${DOCS[1]!})`);
    const picked = await pickPropertyAddress({ id: p.id, address: "Beispielstraße 1" });
    expect(picked.pending).toBe(1);
    expect(picked.properties[0]).toMatchObject({ addresses: [], picked_address: "Beispielstraße 1", read: "1 Steuererklärung mit Anlage V" });
    expect(picked.properties[0]!.gaps.map((g) => g.field)).toEqual(["completed_year"]);
    await runPropertyFacts(DOCS[1]!, { read: async () => ({ street: "Beispielstr. 1", completed_year: "1990" }) });
    await answerPropertyProposals({ id: p.id, accept: [{ field: "postal_city", value: "12345 Musterstadt" }], dismiss: [] });
    const again = (await getPropertyProposals()).properties[0]!;
    expect(again.addresses).toEqual([]);
    expect(again.proposals.find((x) => x.field === "completed_year")!.suggested).toBe("1990");

    expect((await pickPropertyAddress({ id: p.id, address: "" })).properties[0]).toMatchObject({ addresses: [], proposals: [], picked_address: "" });
    expect((await pickPropertyAddress({ id: p.id, address: null })).properties[0]!.addresses).toHaveLength(1);
    await expect(pickPropertyAddress({ id: p.id, address: "Beispielstraße" })).rejects.toThrow("Hausnummer");
  });

  it("stores an accepted Baujahr, also one of several", async () => {
    auth();
    const p = await createTaxProperty({ name: "Wohnung" });
    const contract = (completed_year: string) => ({ read: async () => ({ completed_year }) });
    await batchSetAttributes(USER, DOCS.slice(0, 2), { category_slug: "kapitalanlage-immobilie-kaufvertrag" });
    await db.execute(sql`UPDATE documents SET extracted_text = 'Baujahr 1990, erweitert 1995' WHERE id IN (${DOCS[0]!}, ${DOCS[1]!})`);
    await runPropertyFacts(DOCS[0]!, contract("1990"));
    await runPropertyFacts(DOCS[1]!, contract("1995"));
    const [built] = (await getPropertyProposals()).properties[0]!.proposals;
    expect(built).toMatchObject({ field: "completed_year", suggested: null });
    await answerPropertyProposals({ id: p.id, accept: [{ field: "completed_year", value: "1990" }], dismiss: [] });
    expect((await getTaxProperties()).properties[0]!.completed_year).toBe(1990);
  });

  it("finds the tag of the rent in the bookings of readable accounts only", async () => {
    auth();
    vi.mocked(getAuthData).mockReturnValue({ userID: String(USER), permissions: ["module.documents", "documents.view", "documents.edit", "finance.view"] } as never);
    await createTaxProperty({ name: "Wohnung Musterweg" });
    await createTaxProperty({ name: "Wohnung Beispielstraße" });
    const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).limit(1);
    for (const [reader, tag] of [[USER, "Mieteinnahme Eins"], [STRANGER, "Mieteinnahme Zwei"]] as const) {
      const [account] = await db.insert(financeAccount)
        .values({ type_id: type!.id, currency_code: "EUR", account_number: `AN-${tag}`, label: `Testkonto Mietertag ${tag}` })
        .returning({ id: financeAccount.id });
      await db.insert(financeAccountAccess).values({ account_id: account!.id, user_id: reader, level: "read" });
      const [t] = await db.insert(financeTag).values({ name: tag }).returning({ id: financeTag.id });
      for (let m = 1; m <= 4; m++) {
        const [b] = await db.insert(financeTransaction).values({
          account_id: account!.id, booking_date: sql`now() - make_interval(months => ${m})` as never, amount: "700.00", currency_code: "EUR",
          counterparty: "Mia Beispiel", purpose: "Musterweg 2", dedupe_hash: `mietertag-${account!.id}-${m}`,
        }).returning({ id: financeTransaction.id });
        await db.insert(financeTagTransaction).values({ tag_id: t!.id, transaction_id: b!.id });
      }
    }
    const tags = (await getPropertyProposals()).properties.map((p) => [p.name, p.proposals.find((x) => x.field === "booking_tags")]);
    expect(tags).toEqual([
      ["Wohnung Beispielstraße", undefined],
      ["Wohnung Musterweg", { field: "booking_tags", suggested: tagsValue(["Mieteinnahme Eins"]), options: [expect.objectContaining({ value: tagsValue(["Mieteinnahme Eins"]) })] }],
    ]);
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
