/**
 * The guided tax return (documentation/plans/steuer-durchgang.md, stage 1):
 * the walk's questions with the answers so far, what the app proposes for
 * each, and storing an answer.
 *
 * Proposals come from what the app already knows, each with its reason:
 * last year's answer, a Beleg of the block's kinds in the year (the gate is
 * "ja"), the household (married when a spouse is entered, of age from the
 * birth date). They are never stored as answers: the user says "Stimmt".
 *
 * Beside them, `worth` says where a block pays and where it does not, from
 * the year's form values (stage 4, `tax-interview/worth.ts`); for the Anlage
 * KAP gate and the Tarifermäßigung of § 32c EStG that is also the proposal.
 */

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxValue, documents, financeSaverAllowance, financeTransaction, taxReturnAnswer, userSubjectPersons } from "../db/schema";
import { hasFinanceAdmin, readableFinanceAccountIds } from "../finance/account-acl";
import { allowanceFor } from "../finance/exemption-summary";
import { requirePermission } from "../user/auth-handler";
import { buildTaxFormValues, isJointReturn, type FinanceReader, type TaxFormValuesResponse } from "./tax-form-values";
import { AVERAGING_YEARS, INTERVIEW_BLOCKS, findQuestion, itemsOf, itemsSum, scopeOf, type AnswerItem, type InterviewBlock } from "./tax-interview/questions";
import { answerKey, nextStep, walkSteps, type AnswerValue, type WalkStep } from "./tax-interview/walk";
import { worthHints, type InterviewWorth } from "./tax-interview/worth";
import { farmShares, ownFarms } from "./tax-business-profit";
import { householdNames, personLabel } from "./tax-person-names";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** Amounts above this are typing errors (10 Mio. €), as for corrected Beleg values. */
const MAX_CENTS = 1_000_000_000;
const MAX_COUNT = 100_000;
/** Kontoführungspauschale: accepted by the Finanzämter without proof (administrative practice, not law). */
export const ACCOUNT_FEE_CENTS = 1600;

export interface InterviewScopeLabel {
  scope: string;
  label: string;
}

export interface InterviewKey {
  question: string;
  scope: string;
}

export interface InterviewAnswer {
  question: string;
  scope: string;
  /** For a question with posts (`items`): their sum in cents. */
  value: AnswerValue;
  /** The posts of a question of kind `items`. */
  items?: AnswerItem[];
}

export interface InterviewProposal extends InterviewAnswer {
  /** Where the proposal comes from: "Antwort 2024", "Lohnsteuerbescheinigung 2025". */
  reason: string;
}

export interface TaxInterviewResponse {
  year: number;
  persons: InterviewScopeLabel[];
  children: InterviewScopeLabel[];
  blocks: InterviewBlock[];
  answers: InterviewAnswer[];
  /** Put off with "Weiß ich noch nicht"; they wait in "Noch offen". */
  later: InterviewKey[];
  proposals: InterviewProposal[];
  /** Where a block pays and where it does not, with the numbers it rests on. */
  worth: InterviewWorth[];
  steps: InterviewStep[];
  /** The first question still without an answer; null when the walk is through. */
  next: InterviewStep | null;
}

/** A step of the walk, with the posts of its answer for a question of kind `items`. */
export interface InterviewStep extends WalkStep {
  items?: AnswerItem[];
  /** For a question with `shows`: the year's Belege of that field for this person; with `showsAveraging`, documents that mention § 32c EStG. */
  documents?: InterviewDocument[];
  /** For a question with `showsBusinesses`: what each farm adds to this year's return. */
  businesses?: InterviewBusiness[];
}

/** One share of a farm's profit: "Musterhof: 6/12 von 1.200,00 € Gewinn 2024/2025". */
export interface InterviewBusiness {
  business_id: number;
  /** The Wirtschaftsjahr by its first year. */
  year: number;
  label: string;
  cents: number;
}

/** One Beleg a step lists: "Lohnsteuerbescheinigung 2025 Beispiel GmbH · Bruttoarbeitslohn 42.000 €". */
export interface InterviewDocument {
  document_id: number;
  title: string;
  /** The field as the form names it. */
  label: string;
  cents: number | null;
}

/** Posts of one answer at most; more is a typing loop, not a tax return. */
const MAX_ITEMS = 100;

/** A stored answer as the API gives it: posts become their sum plus the list. */
function answerOf(question: string, scope: string, stored: unknown): InterviewAnswer {
  const q = findQuestion(question)?.question;
  if (q?.kind === "items") {
    const items = itemsOf(stored, q.label);
    return { question, scope, value: itemsSum(items), items };
  }
  return { question, scope, value: stored as AnswerValue };
}

function returnCondition(personId: number | null) {
  return personId === null ? isNull(taxReturnAnswer.tax_return_person_id) : eq(taxReturnAnswer.tax_return_person_id, personId);
}

async function checkOwnPerson(userId: number, personId: number | null): Promise<void> {
  if (personId === null) return;
  const [row] = await db
    .select({ id: userSubjectPersons.id })
    .from(userSubjectPersons)
    .where(and(eq(userSubjectPersons.id, personId), eq(userSubjectPersons.user_id, userId)));
  if (!row) throw APIError.notFound("subject person not found");
}

interface StoredAnswers {
  answers: InterviewAnswer[];
  later: InterviewKey[];
}

async function loadAnswers(userId: number, year: number, personId: number | null): Promise<StoredAnswers> {
  const rows = await db
    .select({ question: taxReturnAnswer.question_key, scope: taxReturnAnswer.scope, value: taxReturnAnswer.value })
    .from(taxReturnAnswer)
    .where(and(eq(taxReturnAnswer.user_id, userId), eq(taxReturnAnswer.tax_year, year), returnCondition(personId)))
    .orderBy(taxReturnAnswer.id);
  return {
    answers: rows.flatMap((r) => (r.value === null ? [] : [answerOf(r.question, r.scope, r.value)])),
    later: rows.flatMap((r) => (r.value === null ? [{ question: r.question, scope: r.scope }] : [])),
  };
}

interface Household {
  persons: InterviewScopeLabel[];
  children: (InterviewScopeLabel & { birth_date: string | null })[];
  churchTax: Map<string, number | null>;
}

async function household(userId: number, year: number, personId: number | null): Promise<Household> {
  const joint = await isJointReturn(userId, year, personId);
  const names = await householdNames(userId);
  const persons: InterviewScopeLabel[] = joint
    ? [{ scope: "self", label: personLabel("self", true, names) }, { scope: "spouse", label: personLabel("spouse", true, names) }]
    : [{ scope: "self", label: personLabel("self", false, names) }];
  if (personId !== null) return { persons, children: [], churchTax: new Map() };
  const rows = await db
    .select({ id: userSubjectPersons.id, name: userSubjectPersons.full_name, kind: userSubjectPersons.relation_kind, birth: userSubjectPersons.birth_date, church: userSubjectPersons.church_tax_pct })
    .from(userSubjectPersons)
    .where(and(eq(userSubjectPersons.user_id, userId), inArray(userSubjectPersons.relation_kind, ["self", "spouse", "child"])))
    .orderBy(userSubjectPersons.birth_date, userSubjectPersons.id);
  const children = rows.filter((r) => r.kind === "child").map((r) => ({ scope: `child:${r.id}`, label: names.get(`child:${r.id}`) ?? r.name, birth_date: r.birth }));
  const churchTax = new Map(rows.filter((r) => r.kind !== "child").map((r) => [r.kind as string, r.church]));
  return { persons, children, churchTax };
}

/** The evidence kinds of the year's read Belege the caller sees, each with the owners its values are read for. */
async function evidenceKindsOfYear(userId: number, year: number, personId: number | null): Promise<Map<string, Set<string>>> {
  const groupIds = await loadUserGroupIds(userId);
  const rows = await db
    .selectDistinct({ kind: documentTaxValue.evidence_kind, owner: documentTaxValue.owner })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .where(and(
      eq(documentTaxValue.tax_year, year),
      visibleDocumentsWhere(userId, groupIds),
      personId === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, personId),
    ));
  const out = new Map<string, Set<string>>();
  for (const r of rows) out.set(r.kind, (out.get(r.kind) ?? new Set()).add(r.owner));
  return out;
}

/** Turned 18 in the year or earlier, from a birth date "YYYY-MM-DD": the year of the 18th birthday counts as yes. */
function ofAge(birth: string | null, year: number): boolean | null {
  const born = birth ? Number(birth.slice(0, 4)) : NaN;
  return Number.isInteger(born) ? year - born >= 18 : null;
}

/** Answers about this year's facts alone: last year's answer proposes nothing (a new employer is no less likely for it). */
const NOT_CARRIED = new Set(["abschluss.vollstaendig", "n.alle_arbeitgeber"]);

/** What the app proposes for each question, without a stored answer of this year. */
export function proposalsFor(
  year: number,
  lastYear: readonly InterviewAnswer[],
  kinds: ReadonlyMap<string, ReadonlySet<string>>,
  home: Household,
): InterviewProposal[] {
  const out = new Map<string, InterviewProposal>();
  const put = (p: InterviewProposal) => out.set(answerKey(p.question, p.scope), p);
  for (const a of lastYear) {
    // A date or an amount of last year is no proposal for this one.
    const q = findQuestion(a.question)?.question;
    if (!q || q.kind === "date" || q.kind === "amount" || q.kind === "items" || NOT_CARRIED.has(a.question)) continue;
    put({ ...a, reason: `Antwort ${year - 1}` });
  }
  if (home.persons.some((p) => p.scope === "spouse")) {
    put({ question: "haushalt.familienstand", scope: "return", value: "verheiratet", reason: "Ehegatte bei den Bezugspersonen" });
    put({ question: "haushalt.veranlagung", scope: "return", value: "zusammen", reason: "Ehegatte ohne eigene Erklärung" });
  }
  for (const p of home.persons) {
    if (home.churchTax.has(p.scope) && home.churchTax.get(p.scope) === null) {
      put({ question: "haushalt.religion", scope: p.scope, value: "keine", reason: "keine Kirchensteuer bei den Bezugspersonen" });
    }
  }
  for (const c of home.children) {
    const adult = ofAge(c.birth_date, year);
    if (adult !== null) put({ question: "kind.volljaehrig", scope: c.scope, value: adult, reason: "Geburtsdatum bei den Bezugspersonen" });
  }
  if (home.children.length) put({ question: "kinder.gate", scope: "return", value: true, reason: "Kinder bei den Bezugspersonen" });
  // The Kontoführungspauschale needs no proof: it starts the list of each person with Arbeitslohn.
  for (const p of home.persons) {
    const items = [{ text: "Kontoführungspauschale", cents: ACCOUNT_FEE_CENTS, date: null, document_id: null, transaction_id: null }];
    put({ question: "n.weitere_werbungskosten", scope: p.scope, value: itemsSum(items), items, reason: "ohne Nachweis anerkannt" });
  }
  for (const block of INTERVIEW_BLOCKS) {
    if (!block.gate) continue;
    for (const scope of block.scope === "person" ? home.persons.map((p) => p.scope) : ["return"]) {
      // A person block's Beleg answers the gate of its own person only; one of
      // the household ("joint") or of nobody yet answers it for everyone.
      const kind = block.evidenceKinds.find((k) => {
        const owners = kinds.get(k);
        if (!owners) return false;
        if (block.scope !== "person") return true;
        return owners.has(scope) || [...owners].some((o) => o !== "self" && o !== "spouse");
      });
      if (kind) put({ question: block.gate.key, scope, value: true, reason: `Beleg ${year}: ${kind}` });
    }
  }
  return [...out.values()];
}

/**
 * The year's Belege of one form field for one person, one line per document:
 * each employer's Lohnsteuerbescheinigung with its Bruttoarbeitslohn.
 */
export function documentsOf(form: Pick<TaxFormValuesResponse, "values">, key: string, scope: string): InterviewDocument[] {
  const out = new Map<number, InterviewDocument>();
  for (const v of form.values) {
    if (v.key !== key || v.owner !== scope) continue;
    for (const c of v.contributions) {
      const seen = out.get(c.document_id);
      if (seen) seen.cents = (seen.cents ?? 0) + c.cents;
      else out.set(c.document_id, { document_id: c.document_id, title: c.document_title, label: v.label, cents: c.cents });
    }
  }
  return [...out.values()];
}

/** The farms' shares in the year's form values, one line per share. */
export function businessesOf(form: Pick<TaxFormValuesResponse, "values">): InterviewBusiness[] {
  return form.values.flatMap((v) => v.answers).flatMap((a) =>
    a.origin === "business" ? [{ business_id: a.business_id!, year: a.business_year!, label: a.label, cents: a.cents }] : []);
}

/** Documents listed for § 32c EStG at most, newest first. */
const MAX_AVERAGING_DOCUMENTS = 8;

/** The visible documents whose text mentions § 32c EStG or its Vordruck: earlier applications, computations, Bescheide. */
async function averagingDocuments(userId: number, personId: number | null): Promise<InterviewDocument[]> {
  const groupIds = await loadUserGroupIds(userId);
  const rows = await db
    .select({ id: documents.id, title: documents.title, filename: documents.original_filename })
    .from(documents)
    .where(and(
      visibleDocumentsWhere(userId, groupIds),
      personId === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, personId),
      // "§ 32c EStG", "Anlage 32c", also with the space a scan puts in between.
      sql`${documents.extracted_text} ~* ${"(§|Anlage)\\s*32\\s?c\\M"}`,
    ))
    .orderBy(sql`${documents.doc_date} DESC NULLS LAST`, desc(documents.id))
    .limit(MAX_AVERAGING_DOCUMENTS);
  return rows.map((r) => ({ document_id: r.id, title: r.title ?? r.filename, label: "", cents: null }));
}

const farmIncome = (shares: readonly { cents: number }[]): number | null => (shares.length ? shares.reduce((s, x) => s + x.cents, 0) : null);

/** The farm's income of the three years that end with `year`, over both spouses (§ 32c EStG counts them together). */
async function averagingYears(userId: number, year: number, form: TaxFormValuesResponse, finance: FinanceReader): Promise<{ year: number; cents: number | null }[]> {
  const today = new Date().toISOString().slice(0, 10);
  const earlier = await Promise.all([year - 2, year - 1].map(async (y) => ({
    year: y, cents: farmIncome(await farmShares({ userId, financeAdmin: finance.financeAdmin }, y, form.joint, today)),
  })));
  return [...earlier, { year, cents: farmIncome(businessesOf(form)) }];
}

/** What pays, from the year's form values and the Sparer-Pauschbetrag of the year. */
async function worthOf(year: number, form: TaxFormValuesResponse, home: Household, farmYears: { year: number; cents: number | null }[]): Promise<InterviewWorth[]> {
  const allowances = await db.select().from(financeSaverAllowance);
  const allowance = allowanceFor(allowances, year);
  return worthHints({
    joint: form.joint,
    persons: home.persons.map((p) => p.scope),
    children: home.children.length,
    values: form.values.filter((v) => v.unit === "cents").map((v) => ({ key: v.key, owner: v.owner, cents: v.cents })),
    allowance: allowance ? { single: allowance.single_cents, joint: allowance.joint_cents } : null,
    farmYears,
  });
}

export async function loadTaxInterview(userId: number, year: number, personId: number | null, finance: FinanceReader | null = null): Promise<TaxInterviewResponse> {
  await checkOwnPerson(userId, personId);
  const [{ answers, later }, { answers: lastYear }, kinds, home] = await Promise.all([
    loadAnswers(userId, year, personId),
    loadAnswers(userId, year - 1, personId),
    evidenceKindsOfYear(userId, year, personId),
    household(userId, year, personId),
  ]);
  const form = await buildTaxFormValues(userId, year, personId, finance);
  const answered = new Set(answers.map((a) => answerKey(a.question, a.scope)));
  const farms = personId === null && finance ? await ownFarms(userId) : [];
  const farm = farms.length > 0 || findQuestion("betrieb.gate")!.block.evidenceKinds.some((k) => kinds.has(k));
  const averaging = farm && AVERAGING_YEARS.includes(year);
  const [farmYears, averagingDocs] = averaging
    ? await Promise.all([farms.length && finance ? averagingYears(userId, year, form, finance) : [], averagingDocuments(userId, personId)])
    : [[], []];
  const worth = await worthOf(year, form, home, farmYears);
  // This year's numbers say more than last year's answer.
  const byKey = new Map(proposalsFor(year, lastYear, kinds, home).map((p) => [answerKey(p.question, p.scope), p]));
  for (const w of worth) {
    if (w.propose !== undefined) byKey.set(answerKey(w.question, w.scope), { question: w.question, scope: w.scope, value: w.propose, reason: w.question === "b.tarifermaessigung_32c" ? "kann die Steuer nur senken" : `Belege ${year}` });
  }
  if (farms.length) byKey.set(answerKey("betrieb.gate", "return"), { question: "betrieb.gate", scope: "return", value: true, reason: `Betrieb „${farms[0]!.name}“ in der App` });
  const proposals = [...byKey.values()].filter((p) => !answered.has(answerKey(p.question, p.scope)));
  // A gate the app proposes "ja" for is asked in its place, not in the closing list.
  const known = new Set(proposals.filter((p) => p.value === true).flatMap((p) => {
    const found = findQuestion(p.question);
    return found?.isGate ? [found.block.key] : [];
  }));
  const steps = walkSteps({
    year,
    farm,
    answers: new Map(answers.map((a) => [answerKey(a.question, a.scope), a.value])),
    persons: home.persons.map((p) => p.scope),
    children: home.children.map((c) => c.scope),
    known,
    later: new Set(later.map((l) => answerKey(l.question, l.scope))),
  });
  const itemsByKey = new Map(answers.flatMap((a) => (a.items ? [[answerKey(a.question, a.scope), a.items] as const] : [])));
  const withItems = (s: WalkStep): InterviewStep => {
    const items = itemsByKey.get(answerKey(s.question, s.scope));
    const question = findQuestion(s.question)?.question;
    const shows = question?.shows;
    const businesses = question?.showsBusinesses ? businessesOf(form) : [];
    return {
      ...s,
      ...(items ? { items } : {}),
      ...(shows ? { documents: documentsOf(form, shows, s.scope) } : {}),
      ...(question?.showsAveraging && averagingDocs.length ? { documents: averagingDocs } : {}),
      ...(businesses.length ? { businesses } : {}),
    };
  };
  const next = nextStep(steps);
  return {
    year,
    persons: home.persons,
    children: home.children.map(({ scope, label }) => ({ scope, label })),
    blocks: [...INTERVIEW_BLOCKS],
    answers,
    later,
    proposals,
    worth,
    steps: steps.map(withItems),
    next: next ? withItems(next) : null,
  };
}

/** The value as the question takes it, or an error naming what it takes. */
export function checkAnswerValue(questionKey: string, value: AnswerValue): void {
  const q = findQuestion(questionKey)?.question;
  if (!q) throw APIError.invalidArgument(`unknown question ${questionKey}`);
  const bad = (what: string) => APIError.invalidArgument(`${questionKey} takes ${what}`);
  switch (q.kind) {
    case "flag":
      if (typeof value !== "boolean") throw bad("true or false");
      return;
    case "choice":
      if (typeof value !== "string" || !q.options!.some((o) => o.value === value)) throw bad(`one of ${q.options!.map((o) => o.value).join(", ")}`);
      return;
    case "amount":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_CENTS) throw bad("cents between 0 and 1000000000");
      return;
    case "count":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_COUNT) throw bad(`a whole number between 0 and ${MAX_COUNT}`);
      return;
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad("a date YYYY-MM-DD");
      return;
    case "items":
      throw bad("items, not a value");
  }
}

/** The posts as a question of kind `items` takes them, trimmed; an error names what is wrong. */
export function checkItems(questionKey: string, items: readonly AnswerItem[]): AnswerItem[] {
  const q = findQuestion(questionKey)?.question;
  if (!q) throw APIError.invalidArgument(`unknown question ${questionKey}`);
  if (q.kind !== "items") throw APIError.invalidArgument(`${questionKey} takes a value, not items`);
  if (items.length > MAX_ITEMS) throw APIError.invalidArgument(`${questionKey} takes at most ${MAX_ITEMS} items`);
  return items.map((i, n) => {
    const bad = (what: string) => APIError.invalidArgument(`item ${n + 1} of ${questionKey}: ${what}`);
    const text = (i.text ?? "").trim();
    if (!text || text.length > 200) throw bad("text of 1 to 200 characters");
    if (!Number.isInteger(i.cents) || i.cents <= 0 || i.cents > MAX_CENTS) throw bad("cents between 1 and 1000000000");
    if (i.date !== null && i.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(i.date)) throw bad("a date YYYY-MM-DD");
    const id = (x: number | null | undefined, what: string) => {
      if (x === null || x === undefined) return null;
      if (!Number.isInteger(x) || x <= 0) throw bad(`${what} as a positive integer`);
      return x;
    };
    return { text, cents: i.cents, date: i.date ?? null, document_id: id(i.document_id, "document_id"), transaction_id: id(i.transaction_id, "transaction_id") };
  });
}

export async function saveTaxAnswer(
  userId: number,
  year: number,
  personId: number | null,
  questionKey: string,
  scope: string,
  value: AnswerValue | null,
  later = false,
  items?: readonly AnswerItem[],
  finance: FinanceReader | null = null,
): Promise<TaxInterviewResponse> {
  await checkOwnPerson(userId, personId);
  const found = findQuestion(questionKey);
  if (!found) throw APIError.invalidArgument(`unknown question ${questionKey}`);
  const home = await household(userId, year, personId);
  const kind = scopeOf(found.block, found.question, found.isGate);
  const allowed = kind === "return" ? ["return"] : kind === "person" ? home.persons.map((p) => p.scope) : home.children.map((c) => c.scope);
  if (!allowed.includes(scope)) throw APIError.invalidArgument(`${questionKey} is asked for ${allowed.join(", ") || "no one"}, not ${scope}`);
  const where = and(
    eq(taxReturnAnswer.user_id, userId),
    returnCondition(personId),
    eq(taxReturnAnswer.tax_year, year),
    eq(taxReturnAnswer.question_key, questionKey),
    eq(taxReturnAnswer.scope, scope),
  );
  // Posts are stored as the list itself; the value of the answer is their sum.
  const stored: AnswerValue | AnswerItem[] | null = items !== undefined && items !== null ? checkItems(questionKey, items) : value;
  if (stored === null && !later) {
    await db.delete(taxReturnAnswer).where(where);
  } else {
    if (later && stored !== null) throw APIError.invalidArgument("later takes no value");
    if (value !== null && items == null) checkAnswerValue(questionKey, value);
    const source = later ? "later" as const : "walk" as const;
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ id: taxReturnAnswer.id }).from(taxReturnAnswer).where(where);
      if (row) {
        await tx.update(taxReturnAnswer).set({ value: stored as typeof taxReturnAnswer.$inferInsert["value"], source, updated_at: new Date().toISOString() }).where(eq(taxReturnAnswer.id, row.id));
      } else {
        await tx.insert(taxReturnAnswer).values({ user_id: userId, tax_return_person_id: personId, tax_year: year, question_key: questionKey, scope, value: stored as typeof taxReturnAnswer.$inferInsert["value"], source });
      }
    });
  }
  return loadTaxInterview(userId, year, personId, finance);
}

/** A post may name only a Beleg and a booking its author sees. */
async function checkItemSources(userId: number, items: readonly AnswerItem[]): Promise<void> {
  const docIds = [...new Set(items.flatMap((i) => (i.document_id ? [i.document_id] : [])))];
  if (docIds.length) {
    const groupIds = await loadUserGroupIds(userId);
    const seen = await db.select({ id: documents.id }).from(documents)
      .where(and(inArray(documents.id, docIds), visibleDocumentsWhere(userId, groupIds)));
    if (seen.length !== docIds.length) throw APIError.notFound("document not found");
  }
  const txIds = [...new Set(items.flatMap((i) => (i.transaction_id ? [i.transaction_id] : [])))];
  if (txIds.length) {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    const accounts = await readableFinanceAccountIds(auth);
    const seen = await db.select({ id: financeTransaction.id }).from(financeTransaction)
      .where(and(inArray(financeTransaction.id, txIds), accounts === null ? undefined : inArray(financeTransaction.account_id, accounts.length ? accounts : [-1])));
    if (seen.length !== txIds.length) throw APIError.notFound("booking not found");
  }
}

function caller(permission: "documents.view" | "documents.edit"): number {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  return parseInt(auth.userID, 10);
}

/** Whether the caller reads bookings: without it the walk shows what the Belege say alone. */
function financeReader(): FinanceReader | null {
  const auth = getAuthData()!;
  return auth.permissions.includes("finance.view") ? { financeAdmin: hasFinanceAdmin(auth) } : null;
}

function checkYear(year: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw APIError.invalidArgument("year must be an integer between 2000 and 2100");
  return year;
}

interface TaxInterviewQuery {
  year: Query<number>;
  tax_return_person?: Query<number>;
}

export const getTaxInterview = api(
  { expose: true, method: "GET", path: "/documents/tax/interview", auth: true },
  async ({ year, tax_return_person }: TaxInterviewQuery): Promise<TaxInterviewResponse> =>
    loadTaxInterview(caller("documents.view"), checkYear(year), tax_return_person ?? null, financeReader()),
);

export interface SaveTaxAnswerRequest {
  year: number;
  tax_return_person?: number | null;
  question: string;
  scope: string;
  /** Null removes the answer. Amounts in cents. Ignored when `items` is given. */
  value: boolean | number | string | null;
  /** For a question of kind `items`: the posts, which replace the stored ones. An empty list is "keine". */
  items?: AnswerItem[] | null;
  /** "Weiß ich noch nicht": no value, the question waits in "Noch offen". */
  later?: boolean;
}

export const saveTaxInterviewAnswer = api(
  { expose: true, method: "POST", path: "/documents/tax/interview/answer", auth: true },
  async (req: SaveTaxAnswerRequest): Promise<TaxInterviewResponse> => {
    const userId = caller("documents.edit");
    if (req.items) await checkItemSources(userId, req.items);
    return saveTaxAnswer(userId, checkYear(req.year), req.tax_return_person ?? null, req.question, req.scope, req.items ? null : req.value, req.later ?? false, req.items ?? undefined, financeReader());
  },
);
