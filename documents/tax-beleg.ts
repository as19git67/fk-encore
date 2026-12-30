/**
 * The Beleg dialog's server side (documentation/plans/steuer-ablauf.md, stage 1):
 * everything one tax document means for the return, in one read, and the two
 * corrections the check dialog could not make — which kind of evidence the
 * document is, and a value the model did not read at all.
 *
 * Year, role and sections still go through `POST /documents/:id/tax`, the
 * Bezugspersonen through the document update; the dialog calls those.
 *
 * Choosing the kind is the user's word: the sections follow from the kind,
 * the tax fields are pinned, and the next reading takes that kind instead of
 * asking the model (`chosenKind` in tax-values.ts). Values confirmed or
 * stated for another kind go with the re-read.
 */

import { and, eq } from "drizzle-orm";
import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentSubjectPersons, documentTaxReading, documentTaxSections, documentTaxValue, documents } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { replaceUserTaxSections } from "./document-ops";
import { relocateDocument } from "./relocate";
import { hasUnfinishedJob } from "./scan-queue";
import { triggerWorkers } from "./scan-worker";
import { EVIDENCE_KINDS, findEvidenceKind, type EvidenceField, type EvidenceKind } from "./tax-evidence-kinds";
import { findFormField, placeLabel } from "./tax-forms/catalogue";
import { assignedProperty, listTaxProperties } from "./tax-properties";
import { TAX_SECTIONS } from "./tax-sections";
import { linkedPersons, ownerFor, queueTaxValuesIfEvidence } from "./tax-values";
import { loadVisibleDocument } from "./visibility";

const MAX_CENTS = 1_000_000_000;
const SECTION_NAMES = new Map(TAX_SECTIONS.map((s) => [s.slug, s.name]));

export type BelegValueStatus = "read" | "rejected" | "confirmed" | "corrected";

export interface BelegKindOption {
  key: string;
  name: string;
  /** Whether the Finanzamt asks for the payment (`tax-evidence-kinds.ts`). */
  payment: "required" | "useful" | null;
  amount_from: "bookings" | "months" | null;
}

export interface BelegFieldValue {
  id: number;
  /** Cents for an amount, 0/1 for a flag, `yyyymm` for a month. */
  value: number;
  status: BelegValueStatus;
  printed: string | null;
  quote: string | null;
  page: number | null;
  note: string | null;
}

export interface BelegField {
  key: string;
  label: string;
  kind: EvidenceField["kind"];
  /** What exactly is meant, where the document's wording can mislead. */
  help: string | null;
  hint: string | null;
  /** Where the value goes: "Anlage N — … · Zeile 6 · Kz 110"; null for values that only steer a rule. */
  form: string | null;
  /** The field of the same Beleg this one is contained in ("davon"). */
  part_of: { key: string; label: string; own_line: boolean } | null;
  /** The value as stored; null when nothing was read. */
  value: BelegFieldValue | null;
}

export interface TaxBeleg {
  document_id: number;
  title: string;
  sender: string | null;
  doc_date: string | null;
  tax_role: string;
  tax_year: number | null;
  tax_reviewed: boolean;
  /** The classification's confidence; below `UNCERTAIN_BELOW` and not reviewed, the dialog asks. */
  confidence: number | null;
  sections: string[];
  subject_person_ids: number[];
  /** The kind the document is read as; null before a reading or when none fit. */
  kind: { key: string; name: string; chosen_by: "model" | "user" } | null;
  /** `pending` while a reading is queued or running; `never` when nothing was read yet. */
  reading: "pending" | "done" | "never";
  read_at: string | null;
  /** Every kind the dialog offers. */
  kinds: BelegKindOption[];
  fields: BelegField[];
  /**
   * For a kind whose values go onto the Anlage V: the rented property they
   * belong to (`tax-properties.ts`). `assigned` is the user's choice; null
   * with a single property means that one.
   */
  property: { assigned: number | null; options: { id: number; name: string }[] } | null;
}

function caller(permission: "documents.view" | "documents.edit"): { userId: number; admin: boolean } {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  return { userId: parseInt(auth.userID, 10), admin: auth.permissions.includes("data.manage") };
}

export function kindOption(k: EvidenceKind): BelegKindOption {
  return { key: k.key, name: k.name, payment: k.payment ?? null, amount_from: k.amountFrom ?? null };
}

/** Where a field's value goes on the year's form, in the words of the worksheet. */
export function formPlace(field: EvidenceField, year: number | null, owner: string): string | null {
  if (!field.formKey || year === null) return null;
  const form = findFormField(year, field.formKey);
  if (!form) return null;
  return `${SECTION_NAMES.get(form.anlage) ?? form.anlage} · ${form.label} · ${placeLabel(form, owner)}`;
}

/** The kind's fields with what is stored for them, in the kind's order. */
export function belegFields(
  kind: EvidenceKind,
  year: number | null,
  rows: readonly (BelegFieldValue & { field_key: string; owner: string })[],
): BelegField[] {
  return kind.fields.map((f) => {
    const row = rows.find((r) => r.field_key === f.key) ?? null;
    const whole = f.partOf ? kind.fields.find((x) => x.key === f.partOf!.field) : undefined;
    return {
      key: f.key,
      label: f.label,
      kind: f.kind,
      help: f.help ?? null,
      hint: f.hint ?? null,
      form: formPlace(f, year, row?.owner ?? "self"),
      part_of: whole ? { key: whole.key, label: whole.label, own_line: f.partOf!.ownLine } : null,
      value: row
        ? { id: row.id, value: row.value, status: row.status, printed: row.printed, quote: row.quote, page: row.page, note: row.note }
        : null,
    };
  });
}

/** Whether a kind's values go onto the Anlage V, i.e. to a rented property. */
export function aboutProperty(kind: EvidenceKind, year: number | null): boolean {
  return kind.fields.some((f) => f.formKey && findFormField(year ?? new Date().getFullYear(), f.formKey)?.scope === "property");
}

export async function loadTaxBeleg(userId: number, documentId: number, admin: boolean): Promise<TaxBeleg> {
  const doc = await loadVisibleDocument(userId, documentId, admin);
  const [sections, persons, [reading], values, pending] = await Promise.all([
    db.select({ slug: documentTaxSections.tax_section }).from(documentTaxSections).where(eq(documentTaxSections.document_id, doc.id)),
    db.select({ id: documentSubjectPersons.subject_person_id }).from(documentSubjectPersons).where(eq(documentSubjectPersons.document_id, doc.id)),
    db.select().from(documentTaxReading).where(eq(documentTaxReading.document_id, doc.id)),
    db.select().from(documentTaxValue).where(eq(documentTaxValue.document_id, doc.id)),
    hasUnfinishedJob(doc.id, "tax_values"),
  ]);
  const kind = reading?.evidence_kind ? findEvidenceKind(reading.evidence_kind) ?? null : null;
  const rows = values
    .filter((v) => v.evidence_kind === kind?.key)
    .map((v) => ({
      id: v.id,
      field_key: v.field_key,
      owner: v.owner,
      value: Number(v.value),
      status: v.status,
      printed: v.printed,
      quote: v.quote,
      page: v.page,
      note: v.note,
    }));
  return {
    document_id: doc.id,
    title: doc.title || doc.original_filename,
    sender: doc.sender ?? null,
    doc_date: doc.doc_date ?? null,
    tax_role: doc.tax_role,
    tax_year: doc.tax_year ?? null,
    tax_reviewed: doc.tax_reviewed,
    confidence: doc.classification_confidence ?? null,
    sections: sections.map((s) => s.slug),
    subject_person_ids: persons.map((p) => p.id),
    kind: kind ? { key: kind.key, name: kind.name, chosen_by: reading!.kind_source === "user" ? "user" : "model" } : null,
    reading: pending ? "pending" : reading ? "done" : "never",
    read_at: reading?.read_at ?? null,
    kinds: EVIDENCE_KINDS.map(kindOption),
    fields: kind ? belegFields(kind, doc.tax_year ?? null, rows) : [],
    property: kind && aboutProperty(kind, doc.tax_year ?? null)
      ? { assigned: await assignedProperty(doc.id), options: (await listTaxProperties(userId)).map((p) => ({ id: p.id, name: p.name })) }
      : null,
  };
}

/**
 * The user says which kind of evidence the document is. It becomes a Beleg of
 * the kind's sections for `year` (the document's own year when none is
 * given), pinned, and is read again as that kind.
 */
export async function chooseEvidenceKind(
  userId: number,
  documentId: number,
  admin: boolean,
  kindKey: string,
  year: number | null,
): Promise<void> {
  const kind = findEvidenceKind(kindKey);
  if (!kind) throw APIError.invalidArgument(`unknown evidence kind: ${kindKey}`);
  const doc = await loadVisibleDocument(userId, documentId, admin);
  const taxYear = year ?? doc.tax_year ?? null;
  if (taxYear === null) throw APIError.invalidArgument("tax_year is required: the document has none yet");
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) {
    throw APIError.invalidArgument("tax_year must be an integer between 2000 and 2100");
  }
  await db
    .update(documents)
    .set({
      tax_relevant: true,
      tax_role: "beleg",
      tax_year: taxYear,
      tax_year_confidence: 1,
      tax_reviewed: true,
      tax_review_needed: false,
    })
    .where(eq(documents.id, doc.id));
  // A Lohnsteuerbescheinigung stays in Anlage N and Vorsorgeaufwand both: the
  // kind's sections, plus what else the document was already filed under.
  const current = await db
    .select({ slug: documentTaxSections.tax_section })
    .from(documentTaxSections)
    .where(eq(documentTaxSections.document_id, doc.id));
  await replaceUserTaxSections(doc.id, sectionsForKind(kind, doc.tax_role === "beleg" ? current.map((s) => s.slug) : []));
  await db
    .insert(documentTaxReading)
    .values({ document_id: doc.id, evidence_kind: kind.key, kind_source: "user" })
    .onConflictDoUpdate({ target: documentTaxReading.document_id, set: { evidence_kind: kind.key, kind_source: "user" } });
  if (await queueTaxValuesIfEvidence(doc.id)) triggerWorkers();
  try {
    await relocateDocument(doc.id);
  } catch (err) {
    console.warn(`[documents] relocate after evidence kind(${doc.id}) failed: ${(err as Error).message}`);
  }
}

/**
 * The sections a document gets when the user names its kind: the kind's own,
 * plus what it was filed under that no kind of evidence claims (a
 * Lohnsteuerbescheinigung filed under a section without values stays there).
 * Sections of another kind go — that was the wrong reading.
 */
export function sectionsForKind(kind: EvidenceKind, current: readonly string[]): string[] {
  const claimed = new Set<string>(EVIDENCE_KINDS.flatMap((k) => k.sections as readonly string[]));
  const kept = current.filter((s) => !claimed.has(s));
  return [...new Set<string>([...(kind.sections as readonly string[]), ...kept])];
}

/** A value as the user types it into the field: checked against the field's kind. */
export function checkStatedValue(field: EvidenceField, value: number): number {
  if (!Number.isInteger(value)) throw APIError.invalidArgument("value must be a whole number");
  if (field.kind === "flag" && value !== 0 && value !== 1) throw APIError.invalidArgument("a flag is 0 or 1");
  if (field.kind === "month") {
    const year = Math.floor(value / 100);
    const month = value % 100;
    if (year < 2000 || year > 2100 || month < 1 || month > 12) throw APIError.invalidArgument("a month is yyyymm");
  }
  if (field.kind === "amount" && (value < 0 || value > MAX_CENTS)) {
    throw APIError.invalidArgument("an amount is a whole number of cents between 0 and 1,000,000,000");
  }
  return value;
}

/**
 * A value of the Beleg's kind the model did not read (or read and the user
 * now states): stored as corrected, so a re-read keeps it.
 */
export async function stateTaxValue(
  userId: number,
  documentId: number,
  admin: boolean,
  fieldKey: string,
  value: number,
): Promise<BelegFieldValue> {
  const doc = await loadVisibleDocument(userId, documentId, admin);
  if (doc.tax_role !== "beleg" || doc.tax_year == null) throw APIError.failedPrecondition("the document is no Beleg of a tax year");
  const [reading] = await db.select().from(documentTaxReading).where(eq(documentTaxReading.document_id, doc.id));
  const kind = reading?.evidence_kind ? findEvidenceKind(reading.evidence_kind) : undefined;
  if (!kind) throw APIError.failedPrecondition("choose the kind of evidence first");
  const field = kind.fields.find((f) => f.key === fieldKey);
  if (!field) throw APIError.invalidArgument(`${kind.name} has no field ${fieldKey}`);
  const stated = checkStatedValue(field, value);

  const persons = await linkedPersons(doc.id);
  const scope = field.formKey ? findFormField(doc.tax_year, field.formKey)?.scope : undefined;

  const [existing] = await db
    .select({ id: documentTaxValue.id })
    .from(documentTaxValue)
    .where(and(eq(documentTaxValue.document_id, doc.id), eq(documentTaxValue.field_key, field.key), eq(documentTaxValue.evidence_kind, kind.key)));
  const set = { value: stated, status: "corrected" as const, corrected_by: userId, updated_at: new Date().toISOString() };
  const [row] = existing
    ? await db.update(documentTaxValue).set(set).where(eq(documentTaxValue.id, existing.id)).returning()
    : await db
      .insert(documentTaxValue)
      .values({
        document_id: doc.id,
        tax_year: doc.tax_year,
        owner: ownerFor(scope, persons),
        evidence_kind: kind.key,
        field_key: field.key,
        value: stated,
        status: "corrected",
        corrected_by: userId,
      })
      .returning();
  return { id: row!.id, value: Number(row!.value), status: row!.status, printed: row!.printed, quote: row!.quote, page: row!.page, note: row!.note };
}

// -----------------------------------------------------------------------
// Endpoints
// -----------------------------------------------------------------------

export const getTaxBeleg = api(
  { expose: true, method: "GET", path: "/documents/:id/tax/beleg", auth: true },
  async ({ id }: { id: number }): Promise<TaxBeleg> => {
    const { userId, admin } = caller("documents.view");
    return loadTaxBeleg(userId, id, admin);
  },
);

export interface ChooseEvidenceKindRequest {
  id: number;
  kind: string;
  /** For a document that has no tax year yet. */
  tax_year?: number;
}

export const setTaxEvidenceKind = api(
  { expose: true, method: "POST", path: "/documents/:id/tax/evidence-kind", auth: true },
  async ({ id, kind, tax_year }: ChooseEvidenceKindRequest): Promise<TaxBeleg> => {
    const { userId, admin } = caller("documents.edit");
    await chooseEvidenceKind(userId, id, admin, kind, tax_year ?? null);
    return loadTaxBeleg(userId, id, admin);
  },
);

export interface StateTaxValueRequest {
  id: number;
  field_key: string;
  value: number;
}

export const stateDocumentTaxValue = api(
  { expose: true, method: "POST", path: "/documents/:id/tax/values", auth: true },
  async ({ id, field_key, value }: StateTaxValueRequest): Promise<BelegFieldValue> => {
    const { userId, admin } = caller("documents.edit");
    return stateTaxValue(userId, id, admin, field_key, value);
  },
);
