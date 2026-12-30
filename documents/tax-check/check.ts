/**
 * The check after the guided tax return (documentation/plans/
 * steuer-durchgang.md, stage 5): asked for once per return and year, it
 * judges every read value of that year's form and stores the outcome in
 * `document_tax_value_check`. A value it accepts goes through without a
 * question ("von der App geprüft"); the worksheet marks every form value
 * that rests on one.
 *
 * The model's verdicts arrive later through the queue (`tax_check`); each
 * one marks the stored checks as stale, and the next look evaluates again.
 */

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import db from "../../db/database";
import {
  documentScanQueue,
  documentTaxCheck,
  documentTaxValue,
  documentTaxValueCheck,
  documents,
  financeAccount,
  financeAccountType,
  financeTransaction,
  financeTransactionDocument,
  taxReturnCheck,
  userSubjectPersons,
} from "../../db/schema";
import { APIError } from "encore.dev/api";
import { enqueueDocumentScan } from "../scan-queue";
import { findEvidenceKind } from "../tax-evidence-kinds";
import { buildTaxFormValues, type FinanceReader, type TaxFormMissing } from "../tax-form-values";
import {
  fieldTrust,
  judgeValues,
  type CheckedDocument,
  type CheckedFormValue,
  type FieldDecision,
  type ModelVerdict,
} from "./rules";

/** After the walk's own values and uploads: the check waits behind them. */
export const TAX_CHECK_PRIORITY = 6;

export interface TaxCheckValue {
  value_id: number;
  document_id: number;
  accepted: boolean;
  findings: string[];
}

export interface TaxCheckDocument {
  document_id: number;
  verdict: string | null;
  reason: string | null;
}

export interface TaxCheckResponse {
  year: number;
  /** When the check was asked for; null while it never was for this return and year. */
  requested_at: string | null;
  values: TaxCheckValue[];
  documents: TaxCheckDocument[];
  /** Read values the check accepted, and those it left for the user. */
  accepted: number;
  flagged: number;
  /** Belege still waiting for the model. */
  pending: number;
  /** Fields that had a value last year and have none now: a question each. */
  missing: TaxFormMissing[];
}

const personKey = (personId: number | null) =>
  personId === null ? sql`${taxReturnCheck.tax_return_person_id} IS NULL` : eq(taxReturnCheck.tax_return_person_id, personId);

async function loadRequest(userId: number, year: number, personId: number | null) {
  const [row] = await db
    .select()
    .from(taxReturnCheck)
    .where(and(eq(taxReturnCheck.user_id, userId), eq(taxReturnCheck.tax_year, year), personKey(personId)));
  return row ?? null;
}

/** The user's own decisions on read values: what the trust in a field is measured on. */
async function decisionsOf(userId: number): Promise<FieldDecision[]> {
  const rows = await db
    .select({
      kind: documentTaxValue.evidence_kind,
      field: documentTaxValue.field_key,
      status: documentTaxValue.status,
      at: documentTaxValue.updated_at,
    })
    .from(documentTaxValue)
    .where(and(eq(documentTaxValue.corrected_by, userId), inArray(documentTaxValue.status, ["confirmed", "corrected"])));
  return rows.map((r) => ({ kind: r.kind, field: r.field, status: r.status as "confirmed" | "corrected", at: String(r.at) }));
}

/** Belege whose kind asks for payment to an account and that have such a booking linked. */
async function paidByBank(docIds: readonly number[]): Promise<Set<number>> {
  if (!docIds.length) return new Set();
  const linked = await db
    .selectDistinct({ document_id: financeTransactionDocument.document_id })
    .from(financeTransactionDocument)
    .innerJoin(financeTransaction, eq(financeTransaction.id, financeTransactionDocument.transaction_id))
    .innerJoin(financeAccount, eq(financeAccount.id, financeTransaction.account_id))
    .innerJoin(financeAccountType, eq(financeAccountType.id, financeAccount.type_id))
    .where(and(inArray(financeTransactionDocument.document_id, [...docIds]), ne(financeAccountType.kind, "bargeld")));
  return new Set(linked.map((l) => l.document_id));
}

/**
 * Judges the year's read values for the caller and stores the outcome. Asks
 * the model for every Beleg without a verdict for its kind; those values wait.
 */
export async function evaluateTaxCheck(
  userId: number,
  year: number,
  personId: number | null,
  finance: FinanceReader | null,
): Promise<TaxCheckResponse> {
  const request = await loadRequest(userId, year, personId);
  const form = await buildTaxFormValues(userId, year, personId, finance);
  const missing = form.previous?.missing ?? [];
  if (!request) {
    return { year, requested_at: null, values: [], documents: [], accepted: 0, flagged: 0, pending: 0, missing };
  }

  const formValues: CheckedFormValue[] = form.values.map((v) => ({
    label: v.label,
    unit: v.unit,
    cents: v.cents,
    previousCents: v.previous_cents,
    values: v.contributions
      .filter((c) => c.status === "read")
      .map((c) => ({
        valueId: c.value_id,
        documentId: c.document_id,
        kind: c.evidence_kind,
        field: c.field_key,
        owner: v.owner,
        cents: c.value_cents,
        quote: c.quote,
        page: c.page,
        partOf: c.part_of ? { label: c.part_of.label, cents: c.part_of.cents } : null,
        basis: c.basis,
      })),
  }));
  const kindOf = new Map<number, string>();
  for (const fv of formValues) for (const v of fv.values) kindOf.set(v.documentId, v.kind);
  const docIds = [...kindOf.keys()];

  const [dates, verdicts, paid, decisions, queued] = await Promise.all([
    docIds.length
      ? db.select({ id: documents.id, date: documents.doc_date }).from(documents).where(inArray(documents.id, docIds))
      : Promise.resolve([]),
    docIds.length
      ? db.select().from(documentTaxCheck).where(inArray(documentTaxCheck.document_id, docIds))
      : Promise.resolve([]),
    paidByBank(docIds.filter((id) => findEvidenceKind(kindOf.get(id)!)?.payment === "required")),
    decisionsOf(userId),
    docIds.length
      ? db.select({ id: documentScanQueue.document_id }).from(documentScanQueue).where(and(
        inArray(documentScanQueue.document_id, docIds),
        eq(documentScanQueue.service, "tax_check"),
        inArray(documentScanQueue.status, ["pending", "processing"]),
      ))
      : Promise.resolve([]),
  ]);
  const dateOf = new Map(dates.map((d) => [d.id, d.date]));
  const verdictOf = new Map(verdicts.filter((v) => v.evidence_kind === kindOf.get(v.document_id)).map((v) => [v.document_id, v]));
  const waiting = new Set(queued.map((q) => q.id));

  const checkedDocs = new Map<number, CheckedDocument>();
  for (const id of docIds) {
    const v = verdictOf.get(id);
    checkedDocs.set(id, {
      date: /^\d{4}-\d{2}-\d{2}$/.test(dateOf.get(id) ?? "") ? dateOf.get(id)! : null,
      paymentMissing: findEvidenceKind(kindOf.get(id)!)?.payment === "required" && !paid.has(id),
      ...(v ? { verdict: { verdict: v.verdict as ModelVerdict, reason: v.reason } } : {}),
    });
  }
  const toJudge = docIds.filter((id) => !verdictOf.has(id) && !waiting.has(id));
  for (const id of toJudge) await enqueueDocumentScan(id, ["tax_check"], TAX_CHECK_PRIORITY);

  const outcomes = judgeValues({ year, formValues, documents: checkedDocs, trust: fieldTrust(decisions) });
  const centsOf = new Map(formValues.flatMap((fv) => fv.values.map((v) => [v.valueId, v.cents] as const)));
  if (outcomes.length) {
    await db
      .insert(documentTaxValueCheck)
      .values(outcomes.map((o) => ({ value_id: o.valueId, accepted: o.accepted, findings: o.findings, value: centsOf.get(o.valueId)! })))
      .onConflictDoUpdate({
        target: documentTaxValueCheck.value_id,
        set: {
          accepted: sql`excluded.accepted`,
          findings: sql`excluded.findings`,
          value: sql`excluded.value`,
          checked_at: sql`now()`,
        },
      });
  }
  await db.update(taxReturnCheck).set({ evaluated_at: sql`now()` }).where(eq(taxReturnCheck.id, request.id));

  const documentOf = new Map(formValues.flatMap((fv) => fv.values.map((v) => [v.valueId, v.documentId] as const)));
  return {
    year,
    requested_at: String(request.requested_at),
    values: outcomes.map((o) => ({ value_id: o.valueId, document_id: documentOf.get(o.valueId)!, accepted: o.accepted, findings: o.findings })),
    documents: docIds.map((id) => ({ document_id: id, verdict: verdictOf.get(id)?.verdict ?? null, reason: verdictOf.get(id)?.reason ?? null })),
    accepted: outcomes.filter((o) => o.accepted).length,
    flagged: outcomes.filter((o) => !o.accepted).length,
    pending: docIds.filter((id) => !verdictOf.has(id)).length,
    missing,
  };
}

/** Asks for the check of a return and year, then evaluates it. */
export async function requestTaxCheck(
  userId: number,
  year: number,
  personId: number | null,
  finance: FinanceReader | null,
): Promise<TaxCheckResponse> {
  if (personId !== null) {
    const [own] = await db
      .select({ id: userSubjectPersons.id })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.id, personId), eq(userSubjectPersons.user_id, userId)));
    if (!own) throw APIError.notFound("subject person not found");
  }
  if (!(await loadRequest(userId, year, personId))) {
    await db.insert(taxReturnCheck).values({ user_id: userId, tax_return_person_id: personId, tax_year: year }).onConflictDoNothing();
  }
  return evaluateTaxCheck(userId, year, personId, finance);
}

/** Evaluates again when a verdict arrived since the last look. */
export async function refreshTaxCheckIfStale(
  userId: number,
  year: number,
  personId: number | null,
  finance: FinanceReader | null,
): Promise<void> {
  const request = await loadRequest(userId, year, personId);
  if (request && request.evaluated_at === null) await evaluateTaxCheck(userId, year, personId, finance);
}

/** Stored outcomes that still hold: the value is still as read and still unconfirmed. */
export async function heldChecks(valueIds: readonly number[]): Promise<Map<number, { accepted: boolean; findings: string[] }>> {
  if (!valueIds.length) return new Map();
  const rows = await db
    .select({ id: documentTaxValueCheck.value_id, accepted: documentTaxValueCheck.accepted, findings: documentTaxValueCheck.findings })
    .from(documentTaxValueCheck)
    .innerJoin(documentTaxValue, eq(documentTaxValue.id, documentTaxValueCheck.value_id))
    .where(and(
      inArray(documentTaxValueCheck.value_id, [...valueIds]),
      eq(documentTaxValue.status, "read"),
      eq(documentTaxValue.value, documentTaxValueCheck.value),
    ));
  return new Map(rows.map((r) => [r.id, { accepted: r.accepted, findings: r.findings }]));
}

/** SQL: the value was accepted by the check and is still as it judged it. */
export const acceptedByCheck = sql<boolean>`EXISTS (SELECT 1 FROM ${documentTaxValueCheck} c
  WHERE c.value_id = ${documentTaxValue.id} AND c.accepted AND c.value = ${documentTaxValue.value}
    AND ${documentTaxValue.status} = 'read')`;

