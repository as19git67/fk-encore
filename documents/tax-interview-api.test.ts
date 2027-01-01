/**
 * The guided tax return: answers stored per year, question and scope,
 * proposals from the household and last year, amounts feeding the
 * worksheet. Synthetic users and persons only.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { documentTaxValue, documents, financeBusiness, taxReturnAnswer, userSubjectPersons } from "../db/schema";
import { buildTaxFormValues } from "./tax-form-values";
import { documentsOf, loadTaxInterview, proposalsFor, saveTaxAnswer } from "./tax-interview-api";

const SINGLE = 991770;
const FAMILY = 991771;
const USERS = [SINGLE, FAMILY];
const YEAR = 2034;
const BESCHEINIGUNG = 991772;
const AVERAGING_DOCS = [991773, 991774, 991775];

async function reset() {
  for (const id of USERS) {
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
  }
  await db.delete(taxReturnAnswer).where(inArray(taxReturnAnswer.user_id, USERS));
  await db.delete(userSubjectPersons).where(inArray(userSubjectPersons.user_id, USERS));
  await db.delete(documents).where(inArray(documents.id, [BESCHEINIGUNG, ...AVERAGING_DOCS]));
  await db.delete(financeBusiness).where(inArray(financeBusiness.owner_user_id, USERS));
}

/** A synthetic Jahressteuerbescheinigung of the single user, values in cents. */
async function bescheinigung(fields: Record<string, number>): Promise<void> {
  await db.execute(sql`
    INSERT INTO documents
      (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path,
       status, extracted_text, tax_role, tax_relevant, tax_year, document_type, title)
    VALUES
      (${BESCHEINIGUNG}, ${SINGLE}, ${`sha-${BESCHEINIGUNG}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${BESCHEINIGUNG}.pdf`},
       'ready', 'Beispieltext', 'beleg', true, ${YEAR}, 'bescheinigung', 'Steuerbescheinigung')`);
  await db.execute(sql`INSERT INTO document_tax_reading (document_id, evidence_kind) VALUES (${BESCHEINIGUNG}, 'jahressteuerbescheinigung')`);
  await db.insert(documentTaxValue).values(Object.entries(fields).map(([field, value]) => ({
    document_id: BESCHEINIGUNG, tax_year: YEAR, owner: "self", evidence_kind: "jahressteuerbescheinigung",
    field_key: field, value, printed: null, quote: null, page: 1, status: "read" as const, note: null,
  })));
}

describe("tax interview", () => {
  beforeEach(reset);
  afterAll(async () => {
    await reset();
    await db.execute(sql`DELETE FROM users WHERE id IN (${SINGLE}, ${FAMILY})`);
  });

  it("starts with the household and asks unknown gates at the end", async () => {
    const r = await loadTaxInterview(SINGLE, YEAR, null);
    expect(r.persons.map((p) => p.scope)).toEqual(["self"]);
    expect(r.next).toMatchObject({ question: "haushalt.familienstand", scope: "return" });
    expect(r.steps.filter((s) => s.deferred).length).toBe(9);
    // Only the Kontoführungspauschale, which needs no proof.
    expect(r.proposals).toEqual([{
      question: "n.weitere_werbungskosten", scope: "self", value: 1600, reason: "ohne Nachweis anerkannt",
      items: [{ text: "Kontoführungspauschale", cents: 1600, date: null, document_id: null, transaction_id: null }],
    }]);
  });

  it("stores, changes and removes an answer, and moves on", async () => {
    let r = await saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", "ledig");
    expect(r.next).toMatchObject({ question: "haushalt.religion", scope: "self" });
    r = await saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", "geschieden");
    expect(r.answers).toEqual([{ question: "haushalt.familienstand", scope: "return", value: "geschieden" }]);
    r = await saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", null);
    expect(r.answers).toEqual([]);
  });

  it("asks a farm for the Tarifermäßigung § 32c, lists the papers about it and enters the application", async () => {
    const question = "b.tarifermaessigung_32c";
    const key = "l.tarifermaessigung_32c";
    await db.insert(financeBusiness).values({ owner_user_id: SINGLE, name: "Musterhof", kind: "landwirtschaft", tax_section: "anlage-l", fiscal_year_start: 7 });
    for (const [i, [owner, text]] of ([
      [SINGLE, "Die Tarifermäßigung nach § 32 c EStG beträgt 100,00 €."],
      [SINGLE, "Tarifermäßigung nach § 34 EStG, Seite 32 c1"],
      [FAMILY, "Anlage 32c"],
    ] as const).entries()) {
      const id = AVERAGING_DOCS[i]!;
      await db.execute(sql`INSERT INTO documents (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status, extracted_text, title)
        VALUES (${id}, ${owner}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`}, 'ready', ${text}, ${`Unterlage ${i}`})`);
    }
    const finance = { financeAdmin: false };
    await saveTaxAnswer(SINGLE, 2025, null, "betrieb.gate", "return", true);
    const r = await loadTaxInterview(SINGLE, 2025, null, finance);
    expect(r.steps.find((s) => s.question === question)?.documents).toEqual([{ document_id: AVERAGING_DOCS[0], title: "Unterlage 0", label: "", cents: null }]);
    await saveTaxAnswer(SINGLE, 2024, null, "betrieb.gate", "return", true);
    expect((await loadTaxInterview(SINGLE, 2024, null, finance)).steps.some((s) => s.question === question)).toBe(false);

    await saveTaxAnswer(SINGLE, 2025, null, question, "return", false);
    expect((await buildTaxFormValues(SINGLE, 2025)).values.some((v) => v.key === key)).toBe(false);
    await saveTaxAnswer(SINGLE, 2025, null, question, "return", true);
    const value = (await buildTaxFormValues(SINGLE, 2025)).values.find((v) => v.key === key);
    expect(value).toMatchObject({ cents: 1, unit: "count", place: "siehe Hinweis zum Vordruck", anlage: "anlage-l" });
    // The year after does not miss it: the application is not due again before 2028.
    const after = await buildTaxFormValues(SINGLE, 2026);
    expect(after.previous?.missing.some((m) => m.key === key) ?? false).toBe(false);
  });

  it("puts a question off for later: the walk goes on, an answer takes it back", async () => {
    let r = await saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", null, true);
    expect(r.later).toEqual([{ question: "haushalt.familienstand", scope: "return" }]);
    expect(r.answers).toEqual([]);
    expect(r.steps[0]).toMatchObject({ question: "haushalt.familienstand", value: null, later: true });
    expect(r.next?.question).not.toBe("haushalt.familienstand");
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", "ledig", true)).rejects.toThrow(/no value/);
    r = await saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", "ledig");
    expect(r.later).toEqual([]);
    expect(r.steps[0]).toMatchObject({ value: "ledig", later: false });
  });

  it("refuses a value of the wrong kind and a scope the question does not have", async () => {
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "haushalt.familienstand", "return", "kompliziert")).rejects.toThrow(/one of/);
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "arbeit.gate", "self", 1)).rejects.toThrow(/true or false/);
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "arbeit.gate", "spouse", true)).rejects.toThrow(/not spouse/);
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "so.immobilie_gewinn", "self", 12.5)).rejects.toThrow(/cents/);
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "gibt.es.nicht", "return", true)).rejects.toThrow(/unknown question/);
  });

  it("proposes from the household and from last year", async () => {
    await db.insert(userSubjectPersons).values([
      { user_id: FAMILY, full_name: "Partner Beispiel", relation_tag: "ehepartner", relation_kind: "spouse" },
      { user_id: FAMILY, full_name: "Kind Beispiel", relation_tag: "kind", relation_kind: "child", birth_date: "2014-05-01" },
      { user_id: FAMILY, full_name: "Dezember Beispiel", relation_tag: "kind", relation_kind: "child", birth_date: `${YEAR - 18}-12-31` },
      { user_id: FAMILY, full_name: "Jung Beispiel", relation_tag: "kind", relation_kind: "child", birth_date: `${YEAR - 17}-01-01` },
    ]);
    await saveTaxAnswer(FAMILY, YEAR - 1, null, "vorsorge.kv_art", "spouse", "gesetzlich");
    const r = await loadTaxInterview(FAMILY, YEAR, null);
    const [child] = await db.select({ id: userSubjectPersons.id }).from(userSubjectPersons)
      .where(eq(userSubjectPersons.full_name, "Kind Beispiel"));
    expect(r.persons.map((p) => p.scope)).toEqual(["self", "spouse"]);
    expect(r.children).toContainEqual({ scope: `child:${child!.id}`, label: "Kind" });
    const proposal = (q: string, scope: string) => r.proposals.find((p) => p.question === q && p.scope === scope);
    expect(proposal("haushalt.familienstand", "return")?.value).toBe("verheiratet");
    expect(proposal("kinder.gate", "return")?.value).toBe(true);
    expect(proposal("kind.volljaehrig", `child:${child!.id}`)?.value).toBe(true);
    // The year of the 18th birthday counts as of age, even on 31 December.
    const scopeOf = (name: string) => r.children.find((c) => c.label === name)!.scope;
    expect(proposal("kind.volljaehrig", scopeOf("Dezember"))?.value).toBe(true);
    expect(proposal("kind.volljaehrig", scopeOf("Jung"))?.value).toBe(false);
    expect(proposal("vorsorge.kv_art", "spouse")).toMatchObject({ value: "gesetzlich", reason: `Antwort ${YEAR - 1}` });
    // The gate the app proposes "ja" for is asked in its place.
    expect(r.steps.find((s) => s.question === "kinder.gate")!.deferred).toBe(false);
  });

  it("feeds the posts of a list into the worksheet, each under its text, and next year's missing list", async () => {
    await saveTaxAnswer(SINGLE, YEAR, null, "arbeit.gate", "self", true);
    const r = await saveTaxAnswer(SINGLE, YEAR, null, "n.weitere_werbungskosten", "self", null, false, [
      { text: " Kontoführungspauschale ", cents: 1600, date: null, document_id: null, transaction_id: null },
      { text: "Fachbuch", cents: 3990, date: `${YEAR}-03-14`, document_id: null, transaction_id: null },
    ]);
    const step = r.steps.find((s) => s.question === "n.weitere_werbungskosten");
    expect(step).toMatchObject({ value: 5590 });
    expect(step!.items!.map((i) => i.text)).toEqual(["Kontoführungspauschale", "Fachbuch"]);
    expect(r.proposals.find((p) => p.question === "n.weitere_werbungskosten")).toBeUndefined();

    const form = await buildTaxFormValues(SINGLE, YEAR, null);
    const v = form.values.find((x) => x.key === "werbungskosten.sonstige");
    expect(v).toMatchObject({ owner: "self", cents: 5590, contributions: [], open: 0 });
    expect(v!.answers).toEqual([
      { question: "n.weitere_werbungskosten", label: "Kontoführungspauschale", cents: 1600 },
      { question: "n.weitere_werbungskosten", label: "Fachbuch", cents: 3990 },
    ]);

    const next = await buildTaxFormValues(SINGLE, YEAR + 1, null);
    expect(next.previous?.missing).toEqual([expect.objectContaining({ key: "werbungskosten.sonstige", previous_cents: 5590, kinds: [] })]);
    // Last year's posts are no proposal: only the Pauschale is.
    const later = await loadTaxInterview(SINGLE, YEAR + 1, null);
    expect(later.proposals.find((p) => p.question === "n.weitere_werbungskosten")?.items).toHaveLength(1);
  });

  it("keeps an amount stored before the question took posts as one post, and refuses bad posts", async () => {
    await db.insert(taxReturnAnswer).values({ user_id: SINGLE, tax_return_person_id: null, tax_year: YEAR, question_key: "n.weitere_werbungskosten", scope: "self", value: 1600 });
    const r = await loadTaxInterview(SINGLE, YEAR, null);
    expect(r.answers.find((a) => a.question === "n.weitere_werbungskosten")).toMatchObject({
      value: 1600, items: [{ text: "Weitere Werbungskosten", cents: 1600 }],
    });
    const form = await buildTaxFormValues(SINGLE, YEAR, null);
    expect(form.values.find((x) => x.key === "werbungskosten.sonstige")?.cents).toBe(1600);

    const post = (p: Partial<{ text: string; cents: number; date: string | null }>) =>
      saveTaxAnswer(SINGLE, YEAR, null, "n.weitere_werbungskosten", "self", null, false, [
        { text: "Fachbuch", cents: 100, date: null, document_id: null, transaction_id: null, ...p },
      ]);
    await expect(post({ text: "  " })).rejects.toThrow(/text/);
    await expect(post({ cents: 0 })).rejects.toThrow(/cents/);
    await expect(post({ date: "14.03." })).rejects.toThrow(/date/);
    await expect(saveTaxAnswer(SINGLE, YEAR, null, "n.weitere_werbungskosten", "self", 1600)).rejects.toThrow(/items/);
    // An empty list is an answer: no further costs.
    const none = await saveTaxAnswer(SINGLE, YEAR, null, "n.weitere_werbungskosten", "self", null, false, []);
    expect(none.answers.find((a) => a.question === "n.weitere_werbungskosten")).toMatchObject({ value: 0, items: [] });
  });

  it("feeds days, kilometres and the Grad der Behinderung as numbers, and gains into the Anlage SO", async () => {
    await saveTaxAnswer(SINGLE, YEAR, null, "arbeit.gate", "self", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "n.pendeln", "self", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "n.entfernung_km", "self", 23);
    await saveTaxAnswer(SINGLE, YEAR, null, "n.arbeitstage", "self", 140);
    await saveTaxAnswer(SINGLE, YEAR, null, "n.homeoffice_tage", "self", 80);
    await saveTaxAnswer(SINGLE, YEAR, null, "belastungen.gate", "return", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "agb.behinderung", "return", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "agb.gdb", "self", 50);
    await saveTaxAnswer(SINGLE, YEAR, null, "sonstige.gate", "return", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "so.krypto", "return", true);
    await saveTaxAnswer(SINGLE, YEAR, null, "so.krypto_gewinn", "self", 125000);
    const form = await buildTaxFormValues(SINGLE, YEAR, null);
    const of = (key: string) => form.values.find((x) => x.key === key);
    expect(of("werbungskosten.entfernung_km")).toMatchObject({ owner: "self", unit: "count", cents: 23 });
    expect(of("werbungskosten.arbeitstage")).toMatchObject({ unit: "count", cents: 140 });
    expect(of("werbungskosten.homeoffice_tage")).toMatchObject({ unit: "count", cents: 80 });
    expect(of("agb.grad_der_behinderung")).toMatchObject({ owner: "self", unit: "count", cents: 50 });
    expect(of("so.wirtschaftsgut_gewinn")).toMatchObject({ owner: "self", unit: "cents", cents: 125000, anlage: "anlage-so" });

    const next = await buildTaxFormValues(SINGLE, YEAR + 1, null);
    expect(next.previous?.missing).toEqual(expect.arrayContaining([expect.objectContaining({ key: "werbungskosten.homeoffice_tage", unit: "count", previous_cents: 80 })]));
  });

  it("says whether the Anlage KAP pays, and proposes the gate from it", async () => {
    await bescheinigung({ ertraege: 150000, sparer_pauschbetrag: 40000, kapitalertragsteuer: 27000 });
    let r = await loadTaxInterview(SINGLE, YEAR, null);
    expect(r.worth.find((w) => w.question === "kapital.gate")).toMatchObject({ scope: "self", pays: true });
    expect(r.proposals.find((p) => p.question === "kapital.gate")).toMatchObject({ value: true, reason: `Belege ${YEAR}` });
    expect(r.steps.find((s) => s.question === "kapital.gate")!.deferred).toBe(false);

    // An answer of the user stands; the hint stays beside it.
    await saveTaxAnswer(SINGLE, YEAR, null, "kapital.gate", "self", false);
    r = await loadTaxInterview(SINGLE, YEAR, null);
    expect(r.proposals.find((p) => p.question === "kapital.gate")).toBeUndefined();
    expect(r.worth.find((w) => w.question === "kapital.gate")?.pays).toBe(true);
  });
});

describe("employers in the walk", () => {
  const home = {
    persons: [{ scope: "self", label: "Person A (du)" }, { scope: "spouse", label: "Person B (Ehegatte)" }],
    children: [],
    churchTax: new Map<string, number | null>(),
  };
  const gates = (kinds: Map<string, Set<string>>) =>
    proposalsFor(2034, [], kinds, home).filter((p) => p.question === "arbeit.gate").map((p) => p.scope);

  it("answers the Arbeitslohn gate only for the person whose Lohnsteuerbescheinigung it is", () => {
    expect(gates(new Map([["lohnsteuerbescheinigung", new Set(["self"])]]))).toEqual(["self"]);
    expect(gates(new Map([["lohnsteuerbescheinigung", new Set(["self", "spouse"])]]))).toEqual(["self", "spouse"]);
    // Not yet assigned to a person: it may be either.
    expect(gates(new Map([["lohnsteuerbescheinigung", new Set(["none"])]]))).toEqual(["self", "spouse"]);
  });

  it("lists every employer's Bescheinigung of the person, one line per document", () => {
    const value = (owner: string, contributions: { document_id: number; document_title: string; cents: number }[]) =>
      ({ key: "n.bruttoarbeitslohn", owner, label: "Bruttoarbeitslohn", contributions }) as never;
    const form = {
      values: [
        value("self", [
          { document_id: 1, document_title: "Lohnsteuerbescheinigung Beispiel GmbH", cents: 3000000 },
          { document_id: 2, document_title: "Lohnsteuerbescheinigung Muster AG", cents: 450000 },
        ]),
        value("spouse", [{ document_id: 3, document_title: "Lohnsteuerbescheinigung Test KG", cents: 2500000 }]),
      ],
    };
    expect(documentsOf(form, "n.bruttoarbeitslohn", "self")).toEqual([
      { document_id: 1, title: "Lohnsteuerbescheinigung Beispiel GmbH", label: "Bruttoarbeitslohn", cents: 3000000 },
      { document_id: 2, title: "Lohnsteuerbescheinigung Muster AG", label: "Bruttoarbeitslohn", cents: 450000 },
    ]);
    expect(documentsOf(form, "n.bruttoarbeitslohn", "spouse").map((d) => d.document_id)).toEqual([3]);
  });

  it("does not carry last year's \"all employers\" over", () => {
    const last = [{ question: "n.alle_arbeitgeber", scope: "self", value: true }];
    expect(proposalsFor(2034, last, new Map(), home).find((p) => p.question === "n.alle_arbeitgeber")).toBeUndefined();
  });
});
