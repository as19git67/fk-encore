/**
 * Rented properties for the Anlage V (steuer-vermietung): one Anlage V per
 * property, values of a Beleg go to the property it is assigned to, a single
 * property needs no assignment, several never get guessed. Synthetic
 * documents, names and amounts only.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";

vi.mock("./scan-worker", () => ({ triggerWorkers: vi.fn() }));
vi.mock("./relocate", () => ({ relocateDocument: vi.fn(async () => "") }));

import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxValue, documents } from "../db/schema";
import { loadTaxBeleg } from "./tax-beleg";
import { buildTaxFormValues } from "./tax-form-values";
import {
  assignTaxProperty,
  createTaxProperty,
  deleteTaxProperty,
  getTaxProperties,
  propertyOwner,
  renameTaxProperty,
} from "./tax-properties";

const USER = 991690;
const STRANGER = 991691;
const WEG = 991692;
const MIETE = 991693;
const ZINSEN = 991694;
const DOCS = [WEG, MIETE, ZINSEN];
const YEAR = 2025;

function auth(userID = USER) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions: ["module.documents", "documents.view", "documents.edit"] } as never);
}

async function insertDoc(id: number, kind: string, title: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO documents
      (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
       status, extracted_text, tax_role, tax_relevant, tax_year, document_type, title)
    VALUES
      (${id}, ${USER}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`},
       'ready', 'Beispieltext', 'beleg', true, ${YEAR}, 'abrechnung', ${title})`);
  await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${id}, ${kind})`);
}

async function value(documentId: number, kind: string, field: string, cents: number): Promise<void> {
  await db.insert(documentTaxValue).values({
    document_id: documentId,
    tax_year: YEAR,
    owner: "none",
    evidence_kind: kind,
    field_key: field,
    value: cents,
    page: 1,
    status: "read",
  });
}

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  await db.execute(sql`DELETE FROM tax_property WHERE user_id IN (${USER}, ${STRANGER})`);
}

describe("propertyOwner", () => {
  it("takes the assigned property, else the only one, else none", () => {
    expect(propertyOwner(7, [3, 7])).toBe("property:7");
    expect(propertyOwner(null, [3])).toBe("property:3");
    expect(propertyOwner(null, [3, 7])).toBeNull();
    expect(propertyOwner(undefined, [])).toBeNull();
  });
});

describe("rented properties on the form", () => {
  beforeEach(async () => {
    for (const id of [USER, STRANGER]) {
      await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    }
    await cleanup();
    await insertDoc(WEG, "weg_jahresabrechnung", "Hausgeldabrechnung Beispiel-WEG");
    await insertDoc(MIETE, "mietabrechnung", "Abrechnung Mietverwaltung");
    await insertDoc(ZINSEN, "darlehen_zinsbescheinigung", "Zinsbescheinigung Beispielbank");
    await value(WEG, "weg_jahresabrechnung", "umlagefaehig", 180000);
    await value(WEG, "weg_jahresabrechnung", "nicht_umlagefaehig", 60000);
    await value(WEG, "weg_jahresabrechnung", "zufuehrung_ruecklage", 50000);
    await value(MIETE, "mietabrechnung", "kaltmiete", 840000);
    await value(MIETE, "mietabrechnung", "verwaltergebuehr", 36000);
    await value(ZINSEN, "darlehen_zinsbescheinigung", "zinsen", 210000);
  });
  afterAll(cleanup);

  it("leaves the values unassigned without a property, and never counts the Erhaltungsrücklage", async () => {
    const r = await buildTaxFormValues(USER, YEAR);
    const v = r.values.filter((x) => x.anlage === "werbungskosten-v" || x.anlage === "anlage-v");
    expect(new Set(v.map((x) => x.owner))).toEqual(new Set(["property:?"]));
    expect(v.find((x) => x.key === "werbungskosten_v.verwaltung")!.cents).toBe(96000);
    expect(v.find((x) => x.key === "werbungskosten_v.umgelegte_kosten")!.cents).toBe(180000);
    // 500 € Zuführung feed no field at all.
    expect(v.reduce((s, x) => s + x.cents, 0)).toBe(180000 + 96000 + 840000 + 210000);
  });

  it("puts every Beleg on the only property, by its name", async () => {
    auth();
    const p = await createTaxProperty({ name: "  Wohnung   Musterstadt " });
    expect(p.name).toBe("Wohnung Musterstadt");
    const r = await buildTaxFormValues(USER, YEAR);
    const miete = r.values.find((x) => x.key === "v.mieteinnahmen")!;
    expect(miete).toMatchObject({ owner: `property:${p.id}`, owner_label: "Wohnung Musterstadt", cents: 840000 });
  });

  it("splits by assignment with two properties and never guesses the rest", async () => {
    auth();
    const a = await createTaxProperty({ name: "Wohnung A" });
    const b = await createTaxProperty({ name: "Wohnung B" });
    await assignTaxProperty({ id: WEG, property_id: a.id });
    await assignTaxProperty({ id: MIETE, property_id: b.id });
    const r = await buildTaxFormValues(USER, YEAR);
    expect(r.values.find((x) => x.key === "werbungskosten_v.umgelegte_kosten")!.owner).toBe(`property:${a.id}`);
    const verwaltung = r.values.filter((x) => x.key === "werbungskosten_v.verwaltung");
    expect(verwaltung.map((x) => [x.owner_label, x.cents]).sort()).toEqual([["Wohnung A", 60000], ["Wohnung B", 36000]]);
    expect(r.values.find((x) => x.key === "werbungskosten_v.schuldzinsen")!.owner).toBe("property:?");

    const list = await getTaxProperties();
    expect(list.properties.map((x) => [x.name, x.documents])).toEqual([["Wohnung A", 1], ["Wohnung B", 1]]);
    await renameTaxProperty({ id: b.id, name: "Haus B" });
    // Deleting a property frees its Beleg: the only property left takes it.
    const after = await deleteTaxProperty({ id: a.id });
    expect(after.properties.map((x) => x.name)).toEqual(["Haus B"]);
    const again = await buildTaxFormValues(USER, YEAR);
    expect(new Set(again.values.filter((x) => x.anlage === "werbungskosten-v").map((x) => x.owner_label))).toEqual(new Set(["Haus B"]));
  });

  it("offers the properties in the Beleg dialog only for kinds of the Anlage V", async () => {
    auth();
    const a = await createTaxProperty({ name: "Wohnung A" });
    await assignTaxProperty({ id: WEG, property_id: a.id });
    const beleg = await loadTaxBeleg(USER, WEG, false);
    expect(beleg.property).toEqual({ assigned: a.id, options: [{ id: a.id, name: "Wohnung A" }] });
    const zufuehrung = beleg.fields.find((f) => f.key === "zufuehrung_ruecklage")!;
    expect(zufuehrung).toMatchObject({ form: null });
    expect(zufuehrung.help).toContain("Rücklage");
    await assignTaxProperty({ id: WEG, property_id: null });
    expect((await loadTaxBeleg(USER, WEG, false)).property!.assigned).toBeNull();
  });

  it("refuses another user's property and an empty name", async () => {
    auth(STRANGER);
    const foreign = await createTaxProperty({ name: "Fremdes Objekt" });
    auth();
    await expect(assignTaxProperty({ id: WEG, property_id: foreign.id })).rejects.toThrow("Objekt nicht gefunden");
    await expect(renameTaxProperty({ id: foreign.id, name: "X" })).rejects.toThrow("Objekt nicht gefunden");
    await expect(createTaxProperty({ name: "   " })).rejects.toThrow("Name fehlt");
  });
});
