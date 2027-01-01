/**
 * The values of a year's tax return, by form field
 * (documentation/plans/steuer-ausfuellhilfe.md, stage 3).
 *
 * The values read off the evidence (`document_tax_value`, stage 2) of the
 * documents the caller may see are summed per form field and owner by
 * `mapToForm`, with the law applied there. Each form value lists what fed
 * it — document, amount, the line it was read from — so the user can check
 * it against the evidence, confirm it, or correct it. A correction is
 * stored on the evidence value and survives a re-read.
 *
 * Joint assessment is assumed while the household has a spouse without a
 * tax return of their own for the year; a household member's own
 * Steuerakte (`tax_return_person`) is always assessed alone.
 *
 * Beside each value stands last year's value of the same field and owner
 * (stage 5), and the fields that had a value last year but none this year
 * are listed: evidence that came last year and has not come yet. Only
 * values, never a judgement — a pension rises, a job changes.
 */

import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { heldChecks, refreshTaxCheckIfStale } from "./tax-check/check";
import {
  documentSubjectPersons,
  documentTaxReading,
  documentTaxValue,
  documents,
  financeAccount,
  financeAccountType,
  financeTransaction,
  financeTransactionDocument,
  userSubjectPersons,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { EVIDENCE_KINDS, findEvidenceKind } from "./tax-evidence-kinds";
import { CASH_REASON, OUTSIDE_PERIOD_REASON, mapToForm, type EvidenceValue, type EvidenceValueStatus, type PaidInYear, type ValueOwner } from "./tax-form-mapping";
import { linkedBookings } from "../finance/payment-proof";
import { describeChange, paidInYear } from "../finance/payment-proof-calc";
import { hasFinanceAdmin } from "../finance/account-acl";
import { findFormField, formCatalogue, kennzahlFor, placeLabel, type FormField } from "./tax-forms/catalogue";
import { householdOwner, type LinkedPerson } from "./tax-values";
import { TAX_SECTIONS } from "./tax-sections";
import { formAnswers, type FormAnswer } from "./tax-interview/form-answers";
import { askedIn, findQuestion } from "./tax-interview/questions";
import { householdNames, personLabel } from "./tax-person-names";
import { propertyNames, propertyOwners, propertyRecords, taggedBookings, withTags, type PropertyRecord } from "./tax-properties";
import { buildingAfa, rentFromBookings } from "./tax-property-income";
import { farmShares } from "./tax-business-profit";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** Corrections above this are typing errors, not tax values (10 Mio. €). */
const MAX_CENTS = 1_000_000_000;

/** The whole a "davon" value is contained in, as read off the same document. */
export interface TaxValuePartOf {
  label: string;
  /** Null when the whole was not read. */
  cents: number | null;
  /** The part has a line of its own, so the same amount for both is worth a second look. */
  own_line: boolean;
}

export interface TaxFormContribution {
  /** The stored evidence value: what confirm and correct act on. */
  value_id: number;
  document_id: number;
  document_title: string;
  evidence_kind: string;
  evidence_kind_name: string;
  /** The evidence field's key: the Beleg dialog opens on it. */
  field_key: string;
  /** The evidence field as the document names it. */
  field_label: string;
  /** What exactly is meant, where the document's wording can mislead. */
  field_help: string | null;
  /** The value of the same document this one is contained in ("davon"). */
  part_of: TaxValuePartOf | null;
  /** What this document adds to the form value (half of a shared value). */
  cents: number;
  /** The value as stored on the evidence. */
  value_cents: number;
  printed: string | null;
  quote: string | null;
  page: number | null;
  status: EvidenceValueStatus;
  note: string | null;
  /**
   * Where `cents` comes from when it is not the value read: "Summe von 12
   * Abbuchungen 2025; ab 01.07.2025 14,10 € statt 12,90 €". Null for a value
   * read off the Beleg.
   */
  basis: string | null;
  /**
   * The check after the guided tax return, while it still holds (the value is
   * unconfirmed and unchanged): `accepted` goes through as "von der App
   * geprüft", otherwise `findings` say why the user should look.
   */
  app_check: { accepted: boolean; findings: string[] } | null;
}

/** An answer of the guided tax return that feeds a form value without a Beleg. */
export interface TaxFormAnswer {
  question: string;
  label: string;
  /** In the unit of its value: cents, or the number of a count. */
  cents: number;
  /** A post of a list answer: the Beleg or booking it names. */
  document_id?: number | null;
  transaction_id?: number | null;
  /**
   * Where it comes from when not from the guided walk: the AfA the property's
   * details give (`property`), or the rent bookings with the property's tags
   * (`bookings`, with `tags` and `count`), or a farm's share of its profit
   * (`business`, with the business and its Wirtschaftsjahr).
   */
  origin?: "property" | "bookings" | "business";
  business_id?: number;
  business_year?: number;
  tags?: string[];
  count?: number;
}

/**
 * What a form value counts: `cents` for an amount, `count` for days,
 * kilometres or a Grad der Behinderung — those are entered as the bare
 * number. The field is still called `cents` on the wire.
 */
export type TaxFormUnit = "cents" | "count";

const unitOf = (field: FormField): TaxFormUnit => (field.kind === "count" ? "count" : "cents");

export interface TaxFormValue {
  key: string;
  anlage: string;
  anlage_name: string;
  label: string;
  /** `self`, `spouse`, `return`, `child:<id>`, `property:<id>`, `person:?`, `child:?`, `property:?`. */
  owner: string;
  owner_label: string;
  line: number | null;
  kennzahl: string | null;
  /** "Zeile 5 · Kz 110", "Zeile 13 (ohne Kennzahl)", "Kennzahl prüfen". */
  place: string;
  /** Line and Kennzahl were checked against the year's Vordruck. */
  checked: boolean;
  source: string | null;
  form_note: string | null;
  prefilled: boolean;
  unit: TaxFormUnit;
  /** Cents, or the number itself where `unit` is `count`. */
  cents: number;
  contributions: TaxFormContribution[];
  notes: string[];
  /** Contributions neither confirmed nor corrected by the user nor accepted by the check. */
  open: number;
  /** Contributions the check accepted: the value rests on them, the worksheet marks it. */
  app_checked: number;
  /** The same field and owner last year, in cents; null when there was none. */
  previous_cents: number | null;
  /** Answers of the guided tax return in `cents`, beside the Belege ("Angabe im Durchgang"). */
  answers: TaxFormAnswer[];
}

/** A field that had a value last year and has none this year. */
export interface TaxFormMissing {
  key: string;
  anlage_name: string;
  label: string;
  owner_label: string;
  place: string;
  unit: TaxFormUnit;
  previous_cents: number;
  /** The documents it came from last year, with who sent them. */
  previous_documents: { document_id: number; document_title: string; issuer: string | null }[];
  /** The kinds of evidence last year's value was read from: what to look for this year. */
  kinds: { key: string; name: string }[];
}

export interface TaxFormSkipped {
  value_id: number;
  document_id: number;
  document_title: string;
  evidence_kind_name: string;
  field_key: string;
  field_label: string;
  /** What exactly is meant, where the document's wording can mislead. */
  field_help: string | null;
  /** The value of the same document this one is contained in ("davon"). */
  part_of: TaxValuePartOf | null;
  /** The form field it would feed, if any. */
  form_label: string | null;
  value_cents: number;
  printed: string | null;
  quote: string | null;
  status: EvidenceValueStatus;
  reason: string;
  note: string | null;
  /**
   * Skipped as paid in cash (§ 35a Abs. 5 EStG): the cash flag that says so,
   * which the user corrects to 0 when the invoice was not paid in cash.
   */
  cash_flag_value_id: number | null;
}

export interface TaxFormValuesResponse {
  year: number;
  /** The catalogue the lines come from; differs from `year` when that year has none yet. */
  catalogue_year: number;
  /** The year has a catalogue of its own. */
  exact: boolean;
  joint: boolean;
  values: TaxFormValue[];
  /** Read values that feed no field: rejected ones (correctable) and those a rule left out. */
  skipped: TaxFormSkipped[];
  /** Evidence documents of the year that were read, and those still waiting to be read. */
  documents_read: number;
  documents_unread: number;
  /** Last year, when it had values: the fields missing this year. */
  previous: { year: number; missing: TaxFormMissing[] } | null;
}

interface StoredValue {
  id: number;
  document_id: number;
  owner: string;
  evidence_kind: string;
  field_key: string;
  value: number;
  printed: string | null;
  quote: string | null;
  page: number | null;
  status: EvidenceValueStatus;
  note: string | null;
  title: string | null;
  original_filename: string;
  issuer: string | null;
}

const SECTION_NAMES = new Map<string, string>(TAX_SECTIONS.map((s) => [s.slug, s.name]));

function fieldLabel(kind: string, key: string): string {
  return findEvidenceKind(kind)?.fields.find((f) => f.key === key)?.label ?? key;
}

/** What a stored value means: the field's explanation and the whole it is part of. */
function fieldMeaning(r: StoredValue, rows: readonly StoredValue[]): { field_help: string | null; part_of: TaxValuePartOf | null } {
  const field = findEvidenceKind(r.evidence_kind)?.fields.find((f) => f.key === r.field_key);
  const part = field?.partOf;
  if (!part) return { field_help: field?.help ?? null, part_of: null };
  const whole = rows.find((w) => w.document_id === r.document_id && w.field_key === part.field && w.status !== "rejected");
  return {
    field_help: field.help ?? null,
    part_of: { label: fieldLabel(r.evidence_kind, part.field), cents: whole ? Number(whole.value) : null, own_line: part.ownLine },
  };
}

function returnCondition(personId: number | null) {
  return personId === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, personId);
}

/** The subject person must be the caller's, else the Steuerakte is not theirs to read. */
async function checkOwnPerson(userId: number, personId: number | null): Promise<void> {
  if (personId === null) return;
  const [row] = await db
    .select({ id: userSubjectPersons.id })
    .from(userSubjectPersons)
    .where(and(eq(userSubjectPersons.id, personId), eq(userSubjectPersons.user_id, userId)));
  if (!row) throw APIError.notFound("subject person not found");
}

/** A spouse without a tax return of their own for the year means a joint return. */
export async function isJointReturn(userId: number, year: number, personId: number | null): Promise<boolean> {
  if (personId !== null) return false;
  const rows = await db
    .select({ id: userSubjectPersons.id })
    .from(userSubjectPersons)
    .where(and(
      eq(userSubjectPersons.user_id, userId),
      eq(userSubjectPersons.relation_kind, "spouse"),
      or(isNull(userSubjectPersons.own_tax_return_from_tax_year), gt(userSubjectPersons.own_tax_return_from_tax_year, year)),
    ));
  return rows.length > 0;
}

async function ownerNames(userId: number): Promise<Map<string, string>> {
  const [people, properties] = await Promise.all([householdNames(userId), propertyNames(userId)]);
  return new Map([...people, ...properties]);
}

export function ownerLabel(owner: string, joint: boolean, names: ReadonlyMap<string, string> = new Map()): string {
  if (owner === "self" || owner === "spouse") return personLabel(owner, joint, names);
  if (owner === "return") return joint ? "Gemeinsam" : "Erklärung";
  if (owner === "person:?") return "Person nicht zugeordnet";
  if (owner === "child:?") return "Kind nicht zugeordnet";
  if (owner === "property:?") return "Objekt nicht zugeordnet";
  if (owner.startsWith("child:")) return names.get(owner) ?? `Kind ${owner.slice(6)}`;
  if (owner.startsWith("property:")) return names.get(owner) ?? `Objekt ${owner.slice(9)}`;
  return owner;
}

/** Kinds whose year's value comes from the bookings: their Beleg serves every year it is paid in. */
const BOOKING_KINDS = EVIDENCE_KINDS.filter((k) => k.amountFrom === "bookings").map((k) => k.key);

/** Kinds whose year's value comes from their period: a Kindergeldbescheid of any year may reach this one. */
const PERIOD_KINDS = EVIDENCE_KINDS.filter((k) => k.amountFrom === "months").map((k) => k.key);

/**
 * A Beleg of an earlier year whose value comes from the bookings and that
 * has linked bookings in `year`: a Versicherungsschein from 2023 still
 * states the premium paid in 2025.
 */
function carriedInto(year: number) {
  return and(
    inArray(documentTaxValue.evidence_kind, BOOKING_KINDS),
    sql`${documentTaxValue.tax_year} < ${year}`,
    sql`EXISTS (SELECT 1 FROM finance_transaction_document l JOIN finance_transaction t ON t.id = l.transaction_id
                 WHERE l.document_id = ${documentTaxValue.document_id}
                   AND t.booking_date >= ${`${year}-01-01`} AND t.booking_date < ${`${year + 1}-01-01`})`,
  );
}

async function storedValues(userId: number, year: number, personId: number | null): Promise<StoredValue[]> {
  const groupIds = await loadUserGroupIds(userId);
  return db
    .select({
      id: documentTaxValue.id,
      document_id: documentTaxValue.document_id,
      owner: documentTaxValue.owner,
      evidence_kind: documentTaxValue.evidence_kind,
      field_key: documentTaxValue.field_key,
      value: documentTaxValue.value,
      printed: documentTaxValue.printed,
      quote: documentTaxValue.quote,
      page: documentTaxValue.page,
      status: documentTaxValue.status,
      note: documentTaxValue.note,
      title: documents.title,
      original_filename: documents.original_filename,
      issuer: documents.correspondent_display,
    })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .where(and(
      // Which of the period kinds reach the year, the mapping decides from their months.
      or(
        eq(documentTaxValue.tax_year, year),
        ...(BOOKING_KINDS.length ? [carriedInto(year)] : []),
        ...(PERIOD_KINDS.length ? [inArray(documentTaxValue.evidence_kind, PERIOD_KINDS)] : []),
      ),
      visibleDocumentsWhere(userId, groupIds),
      returnCondition(personId),
    ))
    .orderBy(documentTaxValue.document_id, documentTaxValue.id) as Promise<StoredValue[]>;
}

/** Evidence of the year the caller may see: how many were read, how many still wait. */
async function readingCounts(userId: number, year: number, personId: number | null): Promise<{ read: number; unread: number }> {
  const groupIds = await loadUserGroupIds(userId);
  const [row] = await db
    .select({
      read: sql<number>`COUNT(*) FILTER (WHERE ${documentTaxReading.document_id} IS NOT NULL)::int`,
      unread: sql<number>`COUNT(*) FILTER (WHERE ${documentTaxReading.document_id} IS NULL)::int`,
    })
    .from(documents)
    .leftJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(and(
      eq(documents.tax_role, "beleg"),
      eq(documents.tax_year, year),
      eq(documents.status, "ready"),
      visibleDocumentsWhere(userId, groupIds),
      returnCondition(personId),
    ));
  return { read: Number(row?.read ?? 0), unread: Number(row?.unread ?? 0) };
}

/**
 * Whose each value is, from the Bezugspersonen linked to its document now:
 * linking a person after the reading moves the value without a re-read.
 * A document without links keeps the owner stored at reading, except an
 * open `none`, which follows the household as it stands.
 */
async function currentOwners(userId: number, year: number, rows: readonly StoredValue[]): Promise<Map<number, ValueOwner>> {
  const docIds = [...new Set(rows.map((r) => r.document_id))];
  if (!docIds.length) return new Map();
  const [links, selfRows, properties] = await Promise.all([
    db
      .select({ document_id: documentSubjectPersons.document_id, id: userSubjectPersons.id, relationKind: userSubjectPersons.relation_kind })
      .from(documentSubjectPersons)
      .innerJoin(userSubjectPersons, eq(userSubjectPersons.id, documentSubjectPersons.subject_person_id))
      .where(inArray(documentSubjectPersons.document_id, docIds)),
    db
      .select({ id: userSubjectPersons.id })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, userId), eq(userSubjectPersons.relation_kind, "self"))),
    propertyOwners(userId, docIds),
  ]);
  const byDoc = new Map<number, LinkedPerson[]>();
  for (const l of links) byDoc.set(l.document_id, [...(byDoc.get(l.document_id) ?? []), { id: l.id, relationKind: l.relationKind ?? "other" }]);
  const out = new Map<number, ValueOwner>();
  for (const r of rows) {
    const formKey = findEvidenceKind(r.evidence_kind)?.fields.find((f) => f.key === r.field_key)?.formKey ?? null;
    const scope = formKey ? findFormField(year, formKey)?.scope : undefined;
    // A rented property: the one the Beleg is assigned to, or the only one.
    if (scope === "property") {
      const property = properties.get(r.document_id);
      if (property) out.set(r.id, property);
      continue;
    }
    const persons = byDoc.get(r.document_id) ?? [];
    if (!persons.length && r.owner !== "none") continue;
    out.set(r.id, householdOwner(scope, persons, selfRows.length > 0));
  }
  return out;
}

/**
 * Documents linked to a booking on an account that is not a cash account:
 * paid by transfer or direct debit, which is what § 35a Abs. 5 EStG asks for.
 */
async function documentsPaidByBank(rows: readonly StoredValue[]): Promise<Set<number>> {
  const docIds = [...new Set(rows.filter((r) => r.field_key === "bargeld").map((r) => r.document_id))];
  if (!docIds.length) return new Set();
  const linked = await db
    .selectDistinct({ document_id: financeTransactionDocument.document_id })
    .from(financeTransactionDocument)
    .innerJoin(financeTransaction, eq(financeTransaction.id, financeTransactionDocument.transaction_id))
    .innerJoin(financeAccount, eq(financeAccount.id, financeTransaction.account_id))
    .innerJoin(financeAccountType, eq(financeAccountType.id, financeAccount.type_id))
    .where(and(inArray(financeTransactionDocument.document_id, docIds), ne(financeAccountType.kind, "bargeld")));
  return new Set(linked.map((l) => l.document_id));
}

/** Who reads the bookings behind a value; null when the caller may not read bookings at all. */
export interface FinanceReader {
  financeAdmin: boolean;
}

/**
 * What the bookings of the year paid per Beleg, for the kinds whose value
 * comes from the bookings (premiums paid in instalments). Only bookings on
 * accounts the caller may read count.
 */
async function documentsPaidInYear(userId: number, year: number, rows: readonly StoredValue[], finance: FinanceReader): Promise<Map<number, PaidInYear>> {
  const docIds = [...new Set(rows.filter((r) => findEvidenceKind(r.evidence_kind)?.amountFrom === "bookings").map((r) => r.document_id))];
  const out = new Map<number, PaidInYear>();
  if (!docIds.length) return out;
  const bookings = await linkedBookings({ userId, financeAdmin: finance.financeAdmin }, docIds);
  for (const id of docIds) {
    const paid = paidInYear(year, id, bookings);
    out.set(id, { cents: paid.cents, count: paid.count, changes: paid.changes.map(describeChange) });
  }
  return out;
}

/** The value feeds a field of the form (not only a rule, like material or the invoice total). */
function feedsForm(v: EvidenceValue): boolean {
  return !!findEvidenceKind(v.evidenceKind)?.fields.find((f) => f.key === v.field)?.formKey;
}

/** One year's stored values summed by field and owner. */
async function yearMapping(userId: number, year: number, personId: number | null, finance: FinanceReader | null) {
  const [rows, joint] = await Promise.all([storedValues(userId, year, personId), isJointReturn(userId, year, personId)]);
  const [owners, paidByBank, paidInYear] = await Promise.all([
    currentOwners(userId, year, rows),
    documentsPaidByBank(rows),
    finance ? documentsPaidInYear(userId, year, rows, finance) : Promise.resolve(undefined),
  ]);
  const evidence: EvidenceValue[] = rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    evidenceKind: r.evidence_kind,
    field: r.field_key,
    value: Number(r.value),
    owner: owners.get(r.id) ?? (r.owner as ValueOwner),
    status: r.status,
    quote: r.quote,
  }));
  const issuers = new Map(rows.filter((r) => r.issuer && PERIOD_KINDS.includes(r.evidence_kind)).map((r) => [r.document_id, r.issuer!]));
  return { rows, joint, mapping: mapToForm(year, evidence, { joint, paidByBank, issuers, ...(paidInYear ? { paidInYear } : {}) }) };
}

/** The year's values by form field, for the caller (or one of their Steuerakten). */
export async function buildTaxFormValues(
  userId: number,
  year: number,
  personId: number | null = null,
  finance: FinanceReader | null = null,
): Promise<TaxFormValuesResponse> {
  await checkOwnPerson(userId, personId);
  const [current, last, counts, answers, lastAll] = await Promise.all([
    yearMapping(userId, year, personId, finance),
    yearMapping(userId, year - 1, personId, finance),
    readingCounts(userId, year, personId),
    formAnswers(userId, year, personId),
    formAnswers(userId, year - 1, personId),
  ]);
  // An answer this year does not ask for (§ 32c EStG every third year) is not missing.
  const lastAnswers = lastAll.filter((a) => askedIn(findQuestion(a.question)!.question, year));
  const { rows, joint, mapping } = current;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const checks = await heldChecks(rows.filter((r) => r.status === "read").map((r) => r.id));
  const catalogue = formCatalogue(year);
  const names = await ownerNames(userId);
  const title = (r: StoredValue) => r.title ?? r.original_filename;
  // Last year by field and owner. A joint value of last year that is single
  // now (or the other way round) does not match: the owners differ.
  const lastByKey = new Map(last.mapping.values.map((v) => [`${v.field.key}|${v.owner}`, v]));
  const lastAnswered = answerSums(lastAnswers);
  const previousCents = (key: string, owner: string): number | null => {
    const k = `${key}|${owner}`;
    const fromBelege = lastByKey.get(k)?.cents ?? null;
    const fromAnswers = lastAnswered.get(k)?.cents ?? null;
    return fromBelege === null && fromAnswers === null ? null : (fromBelege ?? 0) + (fromAnswers ?? 0);
  };

  const values: TaxFormValue[] = mapping.values.map((v) => {
    const contributions = v.contributions.map((c): TaxFormContribution => {
      const r = byId.get(c.valueId!)!;
      return {
        value_id: r.id,
        document_id: r.document_id,
        document_title: title(r),
        evidence_kind: r.evidence_kind,
        evidence_kind_name: findEvidenceKind(r.evidence_kind)?.name ?? r.evidence_kind,
        field_key: r.field_key,
        field_label: fieldLabel(r.evidence_kind, r.field_key),
        ...fieldMeaning(r, rows),
        cents: c.cents,
        value_cents: Number(r.value),
        printed: r.printed,
        quote: r.quote,
        page: r.page,
        status: r.status,
        note: r.note,
        basis: c.basis ?? null,
        app_check: checks.get(r.id) ?? null,
      };
    });
    return {
      key: v.field.key,
      anlage: v.field.anlage,
      anlage_name: SECTION_NAMES.get(v.field.anlage) ?? v.field.anlage,
      label: v.field.label,
      owner: v.owner,
      owner_label: ownerLabel(v.owner, joint, names),
      line: v.field.line,
      kennzahl: v.kennzahl,
      place: placeLabel(v.field, v.owner),
      checked: v.field.source !== null,
      source: v.field.source,
      form_note: v.field.formNote,
      prefilled: v.field.prefilled,
      unit: unitOf(v.field),
      cents: v.cents,
      contributions,
      notes: v.notes,
      open: contributions.filter((c) => c.status === "read" && !c.app_check?.accepted).length,
      app_checked: contributions.filter((c) => c.status === "read" && c.app_check?.accepted).length,
      previous_cents: previousCents(v.field.key, v.owner),
      answers: [],
    };
  });

  // Answers of the guided tax return: beside the Belege of their field, or a
  // value of their own where no Beleg feeds the field.
  for (const [k, sum] of answerSums(answers)) {
    const [key, owner] = k.split("|") as [string, string];
    const items = sum.items.map((a) => ({
      question: a.question, label: a.label, cents: a.cents,
      ...(a.document_id ? { document_id: a.document_id } : {}),
      ...(a.transaction_id ? { transaction_id: a.transaction_id } : {}),
    }));
    const value = values.find((v) => v.key === key && v.owner === owner);
    if (value) {
      value.cents += sum.cents;
      value.answers.push(...items);
      continue;
    }
    const field = catalogue.fields.find((f) => f.key === key);
    if (!field) continue;
    values.push({
      key,
      anlage: field.anlage,
      anlage_name: SECTION_NAMES.get(field.anlage) ?? field.anlage,
      label: field.label,
      owner,
      owner_label: ownerLabel(owner, joint, names),
      line: field.line,
      kennzahl: kennzahlFor(field, owner),
      place: placeLabel(field, owner),
      checked: field.source !== null,
      source: field.source,
      form_note: field.formNote,
      prefilled: field.prefilled,
      unit: unitOf(field),
      cents: sum.cents,
      contributions: [],
      notes: [],
      open: 0,
      app_checked: 0,
      previous_cents: previousCents(key, owner),
      answers: items,
    });
  }

  // The rented properties' own sources (stages 2 and 3): the AfA from the
  // property's details, the rent from its tagged bookings where no Beleg
  // gives it, and Zeilen 19/22 for a property let to relatives.
  if (personId === null) {
    const valueFor = (key: string, owner: string): TaxFormValue | null => {
      const found = values.find((v) => v.key === key && v.owner === owner);
      if (found) return found;
      const field = catalogue.fields.find((f) => f.key === key);
      if (!field) return null;
      const made: TaxFormValue = {
        key,
        anlage: field.anlage,
        anlage_name: SECTION_NAMES.get(field.anlage) ?? field.anlage,
        label: field.label,
        owner,
        owner_label: ownerLabel(owner, joint, names),
        line: field.line,
        kennzahl: kennzahlFor(field, owner),
        place: placeLabel(field, owner),
        checked: field.source !== null,
        source: field.source,
        form_note: field.formNote,
        prefilled: field.prefilled,
        unit: unitOf(field),
        cents: 0,
        contributions: [],
        notes: [],
        open: 0,
        app_checked: 0,
        previous_cents: previousCents(key, owner),
        answers: [],
      };
      values.push(made);
      return made;
    };
    for (const p of await propertyRecords(userId)) {
      await addPropertySources(p, year, finance, userId, values, valueFor);
    }
    // The farms' profit on the Anlage L, from their EÜR.
    if (finance) {
      for (const s of await farmShares({ userId, financeAdmin: finance.financeAdmin }, year, joint, new Date().toISOString().slice(0, 10))) {
        const v = valueFor(s.formKey, s.owner);
        if (!v) continue;
        v.cents += s.cents;
        v.answers.push({ question: "business.profit", label: s.label, cents: s.cents, origin: "business", business_id: s.business_id, business_year: s.year });
        v.notes.push(...s.notes.filter((n) => !v.notes.includes(n)));
      }
    }
  }

  const now = new Set(values.map((v) => `${v.key}|${v.owner}`));
  const lastById = new Map(last.rows.map((r) => [r.id, r]));
  const missing: TaxFormMissing[] = last.mapping.values
    .filter((v) => v.cents !== 0 && !now.has(`${v.field.key}|${v.owner}`))
    .map((v) => {
      // This year's catalogue says where the field goes now.
      const field = catalogue.fields.find((f) => f.key === v.field.key) ?? v.field;
      const docs = new Map<number, { document_title: string; issuer: string | null }>();
      const kinds = new Map<string, string>();
      for (const c of v.contributions) {
        const r = lastById.get(c.valueId!);
        if (!r) continue;
        docs.set(r.document_id, { document_title: title(r), issuer: r.issuer });
        kinds.set(r.evidence_kind, findEvidenceKind(r.evidence_kind)?.name ?? r.evidence_kind);
      }
      return {
        key: field.key,
        anlage_name: SECTION_NAMES.get(field.anlage) ?? field.anlage,
        label: field.label,
        owner_label: ownerLabel(v.owner, joint, names),
        place: placeLabel(field, v.owner),
        unit: unitOf(field),
        previous_cents: v.cents,
        previous_documents: [...docs].map(([document_id, d]) => ({ document_id, ...d })),
        kinds: [...kinds].map(([key, name]) => ({ key, name })),
      };
    });

  for (const [k, sum] of lastAnswered) {
    const [key, owner] = k.split("|") as [string, string];
    if (now.has(k) || lastByKey.has(k)) continue;
    const field = catalogue.fields.find((f) => f.key === key);
    if (!field) continue;
    missing.push({
      key,
      anlage_name: SECTION_NAMES.get(field.anlage) ?? field.anlage,
      label: field.label,
      owner_label: ownerLabel(owner, joint, names),
      place: placeLabel(field, owner),
      unit: unitOf(field),
      previous_cents: sum.cents,
      previous_documents: [],
      kinds: [],
    });
  }

  // The cash flag of each document, to say where "bar bezahlt" was read.
  const cashFlags = new Map(rows.filter((r) => r.field_key === "bargeld" && r.status !== "rejected").map((r) => [r.document_id, r]));
  const skipped: TaxFormSkipped[] = mapping.skipped
    // Values that only steer a rule (material, invoice total) are no loss,
    // read or not: nothing on the form waits for them.
    .filter((s) => s.reason !== "feeds no form field" && s.reason !== OUTSIDE_PERIOD_REASON && !(s.reason === "rejected" && !feedsForm(s.value)))
    .map((s) => {
      const r = byId.get(s.value.id!)!;
      const cash = s.reason === CASH_REASON ? cashFlags.get(r.document_id) ?? null : null;
      const formKey = findEvidenceKind(r.evidence_kind)?.fields.find((f) => f.key === r.field_key)?.formKey ?? null;
      return {
        value_id: r.id,
        document_id: r.document_id,
        document_title: title(r),
        evidence_kind_name: findEvidenceKind(r.evidence_kind)?.name ?? r.evidence_kind,
        field_key: r.field_key,
        field_label: fieldLabel(r.evidence_kind, r.field_key),
        ...fieldMeaning(r, rows),
        form_label: formKey ? catalogue.fields.find((f) => f.key === formKey)?.label ?? null : null,
        value_cents: Number(r.value),
        printed: r.printed,
        quote: r.quote,
        status: r.status,
        reason: s.reason === "rejected"
          ? (r.note ?? "nicht aus dem Text belegt")
          : cash?.quote ? `${s.reason} (gelesen aus „${cash.quote}“)` : s.reason,
        note: r.note,
        cash_flag_value_id: cash?.id ?? null,
      };
    });

  return {
    year,
    catalogue_year: mapping.catalogueYear,
    exact: catalogue.exact,
    joint,
    values,
    skipped,
    documents_read: counts.read,
    documents_unread: counts.unread,
    previous: last.mapping.values.length || lastAnswers.length ? { year: year - 1, missing } : null,
  };
}

const RELATIVES: Record<string, string> = {
  "v.mieteinnahmen": "v.mieteinnahmen_angehoerige",
  "v.umlagen": "v.umlagen_angehoerige",
};

async function addPropertySources(
  p: PropertyRecord,
  year: number,
  finance: FinanceReader | null,
  userId: number,
  values: TaxFormValue[],
  valueFor: (key: string, owner: string) => TaxFormValue | null,
): Promise<void> {
  const owner = `property:${p.id}`;
  const rentKey = (k: string) => (p.relatives ? RELATIVES[k] ?? k : k);

  // A property let to relatives: what the Belege gave goes to Zeilen 19/22.
  if (p.relatives) {
    for (const v of values.filter((x) => x.owner === owner && RELATIVES[x.key])) {
      const target = valueFor(RELATIVES[v.key]!, owner);
      if (!target) continue;
      target.cents += v.cents;
      target.contributions.push(...v.contributions);
      target.answers.push(...v.answers);
      target.notes.push(...v.notes);
      target.open += v.open;
      target.app_checked += v.app_checked;
      values.splice(values.indexOf(v), 1);
    }
  }

  const afa = buildingAfa(p, year);
  if ("label" in afa && afa.cents > 0) {
    const v = valueFor("werbungskosten_v.afa", owner);
    if (v) {
      v.cents += afa.cents;
      v.answers.push({ question: "property.afa", label: afa.label, cents: afa.cents, origin: "property" });
    }
  }

  if (!p.booking_tags.length || !finance) return;
  const bookings = await taggedBookings({ userId, financeAdmin: finance.financeAdmin }, p.booking_tags, year);
  if (!bookings.length) return;
  const rent = valueFor(rentKey("v.mieteinnahmen"), owner);
  if (!rent) return;
  // A statement of the Mietverwaltung gives the rent; the bookings would count it twice.
  if (rent.contributions.length) {
    rent.notes.push(`Buchungen mit ${withTags(p.booking_tags)} nicht gezählt: die Mietabrechnung gibt die Miete.`);
    return;
  }
  const split = rentFromBookings(bookings, p);
  const label = (n: number) => `${n === 1 ? "1 Buchung" : `${n} Buchungen`} mit ${withTags(p.booking_tags)}`;
  if (split.cold > 0) {
    rent.cents += split.cold;
    rent.answers.push({ question: "property.rent", label: label(split.count), cents: split.cold, origin: "bookings", tags: p.booking_tags, count: split.count });
  }
  rent.notes.push(...split.notes);
  if (split.utilities > 0) {
    const umlagen = valueFor(rentKey("v.umlagen"), owner);
    if (umlagen && !umlagen.contributions.length) {
      umlagen.cents += split.utilities;
      umlagen.answers.push({ question: "property.utilities", label: `Anteil der Nebenkosten an ${label(split.count)}`, cents: split.utilities, origin: "bookings", tags: p.booking_tags, count: split.count });
    }
  }
  if (!rent.cents && !rent.contributions.length && !rent.answers.length && !rent.notes.length) values.splice(values.indexOf(rent), 1);
}

/** Answers summed by form field and owner. */
function answerSums(answers: readonly FormAnswer[]): Map<string, { cents: number; items: FormAnswer[] }> {
  const out = new Map<string, { cents: number; items: FormAnswer[] }>();
  for (const a of answers) {
    const k = `${a.formKey}|${a.owner}`;
    const sum = out.get(k) ?? { cents: 0, items: [] };
    sum.cents += a.cents;
    sum.items.push(a);
    out.set(k, sum);
  }
  return out;
}

/** The stored value, if the document it was read from is visible to the caller. */
async function loadOwnValue(userId: number, valueId: number) {
  const groupIds = await loadUserGroupIds(userId);
  const [row] = await db
    .select({ id: documentTaxValue.id, status: documentTaxValue.status, value: documentTaxValue.value })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .where(and(eq(documentTaxValue.id, valueId), visibleDocumentsWhere(userId, groupIds)));
  if (!row) throw APIError.notFound("tax value not found");
  return row;
}

export interface TaxValueChange {
  id: number;
  status: EvidenceValueStatus;
  value_cents: number;
}

/** The user confirms the value as read: it stays as it is through a re-read. */
export async function confirmTaxValue(userId: number, valueId: number): Promise<TaxValueChange> {
  const row = await loadOwnValue(userId, valueId);
  // A correction already says what the value is; confirming it again keeps the correction.
  const status: EvidenceValueStatus = row.status === "corrected" ? "corrected" : "confirmed";
  await db
    .update(documentTaxValue)
    .set({ status, corrected_by: userId, updated_at: sql`now()` })
    .where(eq(documentTaxValue.id, valueId));
  return { id: valueId, status, value_cents: Number(row.value) };
}

/** The user states the value: it replaces what was read and survives a re-read. */
export async function correctTaxValue(userId: number, valueId: number, cents: number): Promise<TaxValueChange> {
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_CENTS) {
    throw APIError.invalidArgument("value_cents must be a whole number of cents between 0 and 1,000,000,000");
  }
  await loadOwnValue(userId, valueId);
  await db
    .update(documentTaxValue)
    .set({ status: "corrected", value: cents, corrected_by: userId, updated_at: sql`now()` })
    .where(eq(documentTaxValue.id, valueId));
  return { id: valueId, status: "corrected", value_cents: cents };
}

// -----------------------------------------------------------------------
// Endpoints
// -----------------------------------------------------------------------

function caller(permission: "documents.view" | "documents.edit"): number {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  return parseInt(auth.userID, 10);
}

function checkYear(year: number | undefined): number {
  if (year === undefined || !Number.isInteger(year) || year < 1990 || year > 2100) {
    throw APIError.invalidArgument("year must be between 1990 and 2100");
  }
  return year;
}

export interface TaxFormValuesParams {
  year: Query<number>;
  /** A household member's own Steuerakte; the caller's own return when absent. */
  tax_return_person?: Query<number>;
}

export const getTaxFormValues = api(
  { expose: true, method: "GET", path: "/documents/tax/form-values", auth: true },
  async ({ year, tax_return_person }: TaxFormValuesParams): Promise<TaxFormValuesResponse> => {
    const userId = caller("documents.view");
    const auth = getAuthData()!;
    // Values that come from bookings need the bookings; without finance.view they stay open.
    const finance = auth.scope !== "media" && auth.permissions.includes("finance.view") ? { financeAdmin: hasFinanceAdmin(auth) } : null;
    // A verdict of the model arrived since the check last looked: look again first.
    await refreshTaxCheckIfStale(userId, checkYear(year), tax_return_person ?? null, finance);
    return buildTaxFormValues(userId, checkYear(year), tax_return_person ?? null, finance);
  },
);

export const confirmDocumentTaxValue = api(
  { expose: true, method: "POST", path: "/documents/tax/values/:id/confirm", auth: true },
  async ({ id }: { id: number }): Promise<TaxValueChange> => confirmTaxValue(caller("documents.edit"), id),
);

export interface CorrectTaxValueRequest {
  id: number;
  /** The value as it should be, in cents. */
  value_cents: number;
}

export const correctDocumentTaxValue = api(
  { expose: true, method: "POST", path: "/documents/tax/values/:id/correct", auth: true },
  async ({ id, value_cents }: CorrectTaxValueRequest): Promise<TaxValueChange> =>
    correctTaxValue(caller("documents.edit"), id, value_cents),
);
