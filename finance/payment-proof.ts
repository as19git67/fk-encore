/**
 * Loading the Umsatznachweis of tax evidence (documentation/plans/
 * zahlungsnachweis.md): the bookings linked to Belege the viewer may see,
 * on accounts the viewer may read, with what the Belege say should have
 * been paid. Free of endpoints so the collection export can use it too;
 * the computation is `payment-proof-calc.ts`.
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import db from "../db/database";
import {
  documentSubjectPersons,
  documentTaxReading,
  documentTaxValue,
  documents,
  financeDocumentMatchSuggestion,
  userSubjectPersons,
} from "../db/schema";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import { findEvidenceKind } from "../documents/tax-evidence-kinds";
import { holderFor } from "./exemption-order-access";
import { taxHouseholdFor } from "./tax-household";
import {
  buildPaymentProof,
  expectedOf,
  type PaymentProof,
  type ProofBooking,
  type ProofDocument,
  type ProofHint,
  type ProofHintKind,
  type ProofSource,
} from "./payment-proof-calc";

export interface ProofViewer {
  userId: number;
  /** `finance.admin`: reads every account. */
  financeAdmin: boolean;
}

/** Names on the proof's head: who holds the accounts. */
export interface ProofHolders {
  self: string | null;
  spouse: string | null;
}

const cents = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined || v === "" ? null : Math.round(Number(v) * 100);

/** Bookings linked to the documents, on accounts the viewer may read. */
export async function linkedBookings(viewer: ProofViewer, documentIds: readonly number[]): Promise<ProofBooking[]> {
  if (!documentIds.length) return [];
  const ids = sql.join(documentIds.map((id) => sql`${id}`), sql`, `);
  const access = viewer.financeAdmin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = a.id AND aa.user_id = ${viewer.userId})`;
  const res = await db.execute<{
    transaction_id: string; document_id: number; share: string | null;
    account_id: number; account_label: string; iban: string | null; bank_name: string | null;
    holder: string | null; holder_set_by: number | null; bankcontact_id: number | null; kind: string;
    has_raw: boolean; booking_date: string; value_date: string | null; counterparty: string | null;
    counterparty_iban: string | null; purpose: string | null; amount: string; currency_code: string;
    original_amount: string | null; original_currency_code: string | null;
    link_count: string; shares_total: string | null;
  }>(sql`
    SELECT l.transaction_id, l.document_id, l.share,
           a.id AS account_id, a.label AS account_label, a.iban, COALESCE(a.bank_name, bc.name) AS bank_name,
           a.holder, a.holder_set_by, a.bankcontact_id, at.kind::text AS kind,
           (t.raw IS NOT NULL) AS has_raw, t.booking_date::text AS booking_date, t.value_date::text AS value_date,
           t.counterparty, t.counterparty_iban, t.purpose, t.amount::text AS amount, t.currency_code,
           t.original_amount::text AS original_amount, t.original_currency_code,
           (SELECT COUNT(*) FROM finance_transaction_document x WHERE x.transaction_id = l.transaction_id) AS link_count,
           (SELECT SUM(x.share) FROM finance_transaction_document x WHERE x.transaction_id = l.transaction_id)::text AS shares_total
      FROM finance_transaction_document l
      JOIN finance_transaction t ON t.id = l.transaction_id
      JOIN finance_account a ON a.id = t.account_id
      JOIN finance_account_type at ON at.id = a.type_id
      LEFT JOIN finance_bankcontact bc ON bc.id = a.bankcontact_id
     WHERE l.document_id IN (${ids}) AND ${access}
     ORDER BY t.booking_date, t.id`);
  return res.rows.map((r): ProofBooking => {
    const source: ProofSource = r.kind === "bargeld" ? "cash" : r.has_raw || r.bankcontact_id !== null ? "bank" : "manual";
    return {
      transaction_id: Number(r.transaction_id),
      document_id: Number(r.document_id),
      account_id: Number(r.account_id),
      account_label: r.account_label,
      account_iban: r.iban,
      account_kind: r.kind,
      bank_name: r.bank_name,
      holder: holderFor(r.holder, r.holder_set_by === null ? null : Number(r.holder_set_by), viewer.userId),
      source,
      booking_date: r.booking_date.slice(0, 10),
      value_date: r.value_date?.slice(0, 10) ?? null,
      counterparty: r.counterparty,
      counterparty_iban: r.counterparty_iban,
      purpose: r.purpose,
      amount_cents: cents(r.amount)!,
      currency: r.currency_code,
      original_amount_cents: cents(r.original_amount),
      original_currency: r.original_currency_code,
      share_cents: cents(r.share),
      link_count: Number(r.link_count),
      shares_total_cents: cents(r.shares_total) ?? 0,
    };
  });
}

/** The Belege as the proof needs them; only documents the viewer may see. */
export async function proofDocuments(viewer: ProofViewer, documentIds: readonly number[]): Promise<ProofDocument[]> {
  if (!documentIds.length) return [];
  const groupIds = await loadUserGroupIds(viewer.userId);
  const docs = await db
    .select({
      id: documents.id,
      title: documents.title,
      original_filename: documents.original_filename,
      tax_year: documents.tax_year,
      kind: documentTaxReading.evidence_kind,
    })
    .from(documents)
    .leftJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(and(inArray(documents.id, [...documentIds]), visibleDocumentsWhere(viewer.userId, groupIds)));
  if (!docs.length) return [];
  const ids = docs.map((d) => d.id);
  const [values, persons] = await Promise.all([
    db
      .select({ document_id: documentTaxValue.document_id, tax_year: documentTaxValue.tax_year, field: documentTaxValue.field_key, value: documentTaxValue.value, status: documentTaxValue.status })
      .from(documentTaxValue)
      .where(inArray(documentTaxValue.document_id, ids)),
    db
      .select({ document_id: documentSubjectPersons.document_id, relation: userSubjectPersons.relation_kind })
      .from(documentSubjectPersons)
      .innerJoin(userSubjectPersons, eq(userSubjectPersons.id, documentSubjectPersons.subject_person_id))
      .where(inArray(documentSubjectPersons.document_id, ids)),
  ]);
  return docs.map((d): ProofDocument => {
    const kind = d.kind ? findEvidenceKind(d.kind) ?? null : null;
    const mine = values.filter((v) => v.document_id === d.id && v.status !== "rejected" && (d.tax_year === null || v.tax_year === d.tax_year));
    const fields = mine.map((v) => {
      const f = kind?.fields.find((x) => x.key === v.field);
      return { field: v.field, cents: Number(v.value), isAmount: f?.kind === "amount", formKey: f?.formKey ?? null, label: f?.label ?? v.field };
    });
    // An instalment Beleg (a monthly premium) states one payment, not what
    // the year should have paid: its bookings are the value, nothing to compare.
    const instalment = kind?.amountFrom === "bookings";
    const form = instalment ? [] : fields.filter((f) => f.isAmount && f.formKey);
    const own = persons.filter((p) => p.document_id === d.id).map((p) => p.relation);
    return {
      id: d.id,
      title: d.title?.trim() || d.original_filename,
      tax_year: d.tax_year,
      evidence_kind: kind?.key ?? null,
      evidence_kind_name: kind?.name ?? null,
      payment: kind?.payment ?? null,
      expected_cents: kind && !instalment ? expectedOf(fields) : null,
      form_cents: form.length ? form.reduce((s, f) => s + f.cents, 0) : null,
      form_label: form.length === 1 ? form[0]!.label : null,
      persons: [...new Set(own.filter((r): r is "self" | "spouse" => r === "self" || r === "spouse"))],
      recurring: instalment,
    };
  });
}

async function holdersAndJoint(userId: number, year: number): Promise<{ joint: boolean; holders: ProofHolders }> {
  const household = await taxHouseholdFor(userId, year);
  const name = (role: "self" | "spouse") => household.persons.find((p) => p.role === role)?.name ?? null;
  // Without a spouse in the household nobody else could have paid.
  const alone = !household.persons.some((p) => p.role === "spouse");
  return { joint: household.joint || alone, holders: { self: name("self"), spouse: name("spouse") } };
}

export interface ProofWithHolders extends PaymentProof {
  holders: ProofHolders;
  /** A Beleg paid in instalments (a premium): the server links its debits itself. */
  recurring?: boolean;
}

/** The Umsatznachweis of one Beleg; the year is its tax year, else that of its latest payment. */
export async function documentProof(viewer: ProofViewer, documentId: number, year?: number): Promise<ProofWithHolders | null> {
  const [doc] = await proofDocuments(viewer, [documentId]);
  if (!doc) return null;
  const bookings = await linkedBookings(viewer, [documentId]);
  const latest = bookings.length ? Number(bookings.at(-1)!.booking_date.slice(0, 4)) : null;
  // A Versicherungsschein serves every year it is paid in: show the latest.
  const proofYear = year ?? (doc.recurring && latest !== null ? latest : doc.tax_year ?? latest ?? new Date().getFullYear());
  const { joint, holders } = await holdersAndJoint(viewer.userId, proofYear);
  const proof = buildPaymentProof({
    year: proofYear,
    title: `Umsatznachweis zu „${doc.title}“`,
    subject: doc.evidence_kind_name,
    documents: [doc],
    bookings,
    joint,
  });
  return { ...proof, holders, recurring: !!doc.recurring };
}

/** A form value as `documents.getTaxFormValues` gives it, as much as the proof reads. */
export interface ProofFormValue {
  key: string;
  label: string;
  anlage_name: string;
  owner_label: string;
  place: string;
  cents: number;
  contributions: { document_id: number }[];
}

/** The Umsatznachweis behind one form value: every Beleg that feeds it, one table, its sum. */
export async function fieldProof(viewer: ProofViewer, year: number, value: ProofFormValue): Promise<ProofWithHolders> {
  const ids = [...new Set(value.contributions.map((c) => c.document_id))];
  const [docs, bookings, { joint, holders }] = await Promise.all([
    proofDocuments(viewer, ids),
    linkedBookings(viewer, ids),
    holdersAndJoint(viewer.userId, year),
  ]);
  const proof = buildPaymentProof({
    year,
    title: `Umsatznachweis: ${value.label}`,
    subject: `${value.anlage_name} · ${value.place} · ${value.owner_label}`,
    documents: docs,
    bookings,
    form: { cents: value.cents, label: value.label },
    joint,
  });
  return { ...proof, holders };
}

/** Whether a form value has an Umsatznachweis: linked bookings of the year, as the worksheet shows it. */
export interface FieldProofSummary {
  key: string;
  owner: string;
  /** Bookings of the tax year linked to the value's Belege, on readable accounts. */
  bookings: number;
  /** What they paid in the year, positive. */
  paid_cents: number;
  /** Hints that would weaken the proof (no payment for a Beleg, cash where an account is required, …). */
  serious: number;
  /**
   * Whether the Finanzamt asks for the payment of this value's Belege:
   * `required` by law (§ 35a, Kinderbetreuung), `useful` where it often asks
   * (donations, medical costs, …). Values whose Belege need no payment
   * (Lohnsteuerbescheinigung, Bescheide) are left out.
   */
  payment: "required" | "useful";
}

/**
 * The proof of every form value at once, reduced to what the worksheet
 * needs to offer the PDF only where linked bookings exist. Reads the
 * bookings and Belege once for all values.
 */
export async function fieldProofSummaries(
  viewer: ProofViewer,
  year: number,
  values: readonly (ProofFormValue & { owner: string })[],
): Promise<FieldProofSummary[]> {
  const ids = [...new Set(values.flatMap((v) => v.contributions.map((c) => c.document_id)))];
  if (!ids.length) return [];
  const [docs, bookings, { joint }] = await Promise.all([
    proofDocuments(viewer, ids),
    linkedBookings(viewer, ids),
    holdersAndJoint(viewer.userId, year),
  ]);
  const out: FieldProofSummary[] = [];
  for (const value of values) {
    const mine = new Set(value.contributions.map((c) => c.document_id));
    if (!mine.size) continue;
    const proof = buildPaymentProof({
      year,
      title: value.label,
      subject: null,
      documents: docs.filter((d) => mine.has(d.id)),
      bookings: bookings.filter((b) => mine.has(b.document_id)),
      form: { cents: value.cents, label: value.label },
      joint,
    });
    const kinds = docs.filter((d) => mine.has(d.id)).map((d) => d.payment);
    const payment = kinds.includes("required") ? "required" : kinds.includes("useful") ? "useful" : null;
    if (!payment) continue;
    const rows = proof.accounts.reduce((n, a) => n + a.rows.length, 0);
    out.push({
      payment,
      key: value.key,
      owner: value.owner,
      bookings: rows,
      paid_cents: Math.abs(proof.sum_cents),
      serious: proof.hints.filter((h) => h.serious).length,
    });
  }
  return out;
}

// ─── Gaps of a year ─────────────────────────────────────────────────────────

/** Hints that mean "something to do before the proof holds". */
const GAP_KINDS: ReadonlySet<ProofHintKind> = new Set([
  "no_payment", "cash_required", "other_year", "turn_of_year", "shared_unsplit", "shares_exceed", "paid_differs", "spouse_account",
]);

export interface GapSuggestion {
  suggestion_id: number;
  transaction_id: number;
  booking_date: string;
  amount: string;
  counterparty: string | null;
  score: number;
}

export interface GapDocument {
  document_id: number;
  title: string;
  evidence_kind_name: string | null;
  payment: "required" | "useful";
  paid_cents: number;
  expected_cents: number | null;
  hints: ProofHint[];
  /** Open match suggestions, best first, for a Beleg without payment. */
  suggestions: GapSuggestion[];
}

export interface GapBooking {
  transaction_id: number;
  booking_date: string;
  amount: string;
  counterparty: string | null;
  purpose: string | null;
  account_label: string;
}

/** A Beleg whose payment is in order: shown as "bezahlt" beside it on the tax page. */
export interface CoveredDocument {
  document_id: number;
  paid_cents: number;
  bookings: number;
}

export interface PaymentProofGaps {
  year: number;
  /**
   * Belege the Finanzamt asks a payment to an account for (§ 35a,
   * Kinderbetreuung: `payment = required`), and how many of them are in
   * order. Kinds where a booking only helps (donations, medical costs) are
   * left out: the Finanzamt does not ask for it, and they crowded the list.
   */
  documents_total: number;
  documents_ok: number;
  documents: GapDocument[];
  /** The Belege of `documents_total` that are in order. */
  covered: CoveredDocument[];
  /** Bookings marked tax-relevant in the year without any Beleg. */
  bookings: GapBooking[];
  /** Belege nobody read yet: their kind (and whether they need a payment) is unknown. */
  unread: number;
}

const MAX_SUGGESTIONS = 3;
const MAX_BOOKINGS = 200;

export async function paymentProofGaps(viewer: ProofViewer, year: number, personId: number | null = null): Promise<PaymentProofGaps> {
  const groupIds = await loadUserGroupIds(viewer.userId);
  const evidence = await db
    .select({ id: documents.id, kind: documentTaxReading.evidence_kind })
    .from(documents)
    .leftJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(and(
      eq(documents.tax_role, "beleg"),
      eq(documents.tax_year, year),
      eq(documents.status, "ready"),
      visibleDocumentsWhere(viewer.userId, groupIds),
      personId === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, personId),
    ));
  const unread = evidence.filter((e) => e.kind === null).length;
  const paying = evidence.filter((e) => e.kind && findEvidenceKind(e.kind)?.payment === "required").map((e) => e.id);

  const [docs, bookings, { joint }] = await Promise.all([
    proofDocuments(viewer, paying),
    linkedBookings(viewer, paying),
    holdersAndJoint(viewer.userId, year),
  ]);

  const gaps: GapDocument[] = [];
  const covered: CoveredDocument[] = [];
  for (const d of docs) {
    const proof = buildPaymentProof({ year, title: d.title, documents: [d], bookings: bookings.filter((b) => b.document_id === d.id), joint });
    const hints = proof.hints.filter((h) => GAP_KINDS.has(h.kind));
    if (!hints.length) {
      covered.push({
        document_id: d.id,
        paid_cents: Math.abs(proof.documents[0]?.paid_cents ?? 0),
        bookings: proof.accounts.reduce((n, a) => n + a.rows.length, 0),
      });
      continue;
    }
    gaps.push({
      document_id: d.id,
      title: d.title,
      evidence_kind_name: d.evidence_kind_name,
      payment: d.payment!,
      paid_cents: proof.documents[0]?.paid_cents ?? 0,
      expected_cents: d.expected_cents,
      hints,
      suggestions: [],
    });
  }

  // Open suggestions of the matcher for the Belege without any payment.
  const unpaid = gaps.filter((g) => g.hints.some((h) => h.kind === "no_payment")).map((g) => g.document_id);
  if (unpaid.length) {
    const access = viewer.financeAdmin
      ? sql`TRUE`
      : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${viewer.userId})`;
    const rows = await db.execute<{ id: string; document_id: number; transaction_id: string; booking_date: string; amount: string; counterparty: string | null; score: number }>(sql`
      SELECT s.id, s.document_id, s.transaction_id, t.booking_date::text AS booking_date, t.amount::text AS amount, t.counterparty, s.score
        FROM ${financeDocumentMatchSuggestion} s
        JOIN finance_transaction t ON t.id = s.transaction_id
       WHERE s.outcome = 'pending' AND s.document_id IN (${sql.join(unpaid.map((id) => sql`${id}`), sql`, `)}) AND ${access}
       ORDER BY s.score DESC`);
    for (const r of rows.rows) {
      const gap = gaps.find((g) => g.document_id === Number(r.document_id));
      if (!gap || gap.suggestions.length >= MAX_SUGGESTIONS) continue;
      gap.suggestions.push({
        suggestion_id: Number(r.id),
        transaction_id: Number(r.transaction_id),
        booking_date: r.booking_date.slice(0, 10),
        amount: r.amount,
        counterparty: r.counterparty,
        score: Number(r.score),
      });
    }
  }

  // Tax-relevant bookings of the year without a Beleg.
  const access = viewer.financeAdmin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = a.id AND aa.user_id = ${viewer.userId})`;
  const loose = await db.execute<{ id: string; booking_date: string; amount: string; counterparty: string | null; purpose: string | null; label: string }>(sql`
    SELECT t.id, t.booking_date::text AS booking_date, t.amount::text AS amount, t.counterparty, t.purpose, a.label
      FROM finance_transaction t
      JOIN finance_account a ON a.id = t.account_id
     WHERE t.is_tax_relevant AND t.booking_date >= ${`${year}-01-01`} AND t.booking_date < ${`${year + 1}-01-01`}
       AND t.receipt_document_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM finance_transaction_document l WHERE l.transaction_id = t.id)
       AND ${access}
     ORDER BY t.booking_date, t.id
     LIMIT ${MAX_BOOKINGS}`);

  gaps.sort((a, b) => Number(b.hints.some((h) => h.serious)) - Number(a.hints.some((h) => h.serious)) || a.title.localeCompare(b.title, "de"));
  return {
    year,
    documents_total: docs.length,
    documents_ok: docs.length - gaps.length,
    documents: gaps,
    covered,
    bookings: loose.rows.map((r) => ({
      transaction_id: Number(r.id),
      booking_date: r.booking_date.slice(0, 10),
      amount: r.amount,
      counterparty: r.counterparty,
      purpose: r.purpose,
      account_label: r.label,
    })),
    unread,
  };
}
