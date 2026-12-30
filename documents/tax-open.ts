/**
 * What is still open in one tax year (documentation/plans/steuer-ablauf.md,
 * stage 2): the Belege the "Noch offen" bar walks through, each with why.
 *
 * Open means one of:
 *   - uncertain: the classification is below `UNCERTAIN_BELOW` and the user
 *     has not looked at the tax fields yet (`tax_reviewed`);
 *   - no kind: the document was read as a Beleg, kinds were on offer, and
 *     none fit — nothing of it reaches the form;
 *   - unchecked: values read by the model, not yet confirmed and not
 *     accepted by the check after the guided tax return (`tax-check/`);
 *   - missing: values the model looked for and did not find or could not
 *     verify (`rejected`).
 *
 * A missing payment is the finance side's word (`GET /finance/payment-proofs/gaps`);
 * the page adds those Belege to the walk itself.
 */

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxReading, documentTaxSections, documentTaxValue, documents, userSubjectPersons } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { acceptedByCheck } from "./tax-check/check";
import { evidenceKindsFor, findEvidenceKind } from "./tax-evidence-kinds";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** Decision of 28.12.2026: below this classification confidence a Beleg counts as uncertain. */
export const UNCERTAIN_BELOW = 0.75;

export interface TaxOpenDocument {
  document_id: number;
  title: string;
  confidence: number | null;
  uncertain: boolean;
  no_kind: boolean;
  /** Values read and not yet confirmed. */
  unchecked: number;
  /** Values looked for and not found. */
  missing: number;
}

export interface TaxOpenCounts {
  uncertain: number;
  no_kind: number;
  unchecked: number;
  missing: number;
}

export interface TaxOpenResponse {
  year: number;
  documents: TaxOpenDocument[];
  counts: TaxOpenCounts;
}

export interface OpenInput {
  id: number;
  title: string;
  confidence: number | null;
  reviewed: boolean;
  documentType: string | null;
  sections: readonly string[];
  /** Undefined before any reading; `null` kind when none fit. */
  reading: { kind: string | null } | undefined;
  /** `accepted`: the check after the guided tax return let the value through. */
  values: readonly { kind: string; status: string; accepted?: boolean }[];
}

/** One Beleg's open items; null when nothing is open. */
export function openOf(d: OpenInput): TaxOpenDocument | null {
  const kind = d.reading?.kind ? findEvidenceKind(d.reading.kind) : undefined;
  const ofKind = kind ? d.values.filter((v) => v.kind === kind.key) : [];
  const out: TaxOpenDocument = {
    document_id: d.id,
    title: d.title,
    confidence: d.confidence,
    uncertain: !d.reviewed && d.confidence !== null && d.confidence < UNCERTAIN_BELOW,
    no_kind: !d.reviewed
      && d.reading !== undefined
      && d.reading.kind === null
      && evidenceKindsFor(d.sections, d.documentType).length > 0,
    unchecked: ofKind.filter((v) => v.status === "read" && !v.accepted).length,
    missing: ofKind.filter((v) => v.status === "rejected").length,
  };
  return out.uncertain || out.no_kind || out.unchecked || out.missing ? out : null;
}

export function countOpen(list: readonly TaxOpenDocument[]): TaxOpenCounts {
  return {
    uncertain: list.filter((d) => d.uncertain).length,
    no_kind: list.filter((d) => d.no_kind).length,
    unchecked: list.reduce((s, d) => s + d.unchecked, 0),
    missing: list.reduce((s, d) => s + d.missing, 0),
  };
}

/**
 * The open Belege of a year in the order of the tax list (newest first), for
 * the caller's own return or one Bezugsperson's.
 */
export async function loadTaxOpen(userId: number, year: number, taxReturnPerson: number | null): Promise<TaxOpenResponse> {
  if (taxReturnPerson !== null) {
    const [owned] = await db
      .select({ id: userSubjectPersons.id })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.id, taxReturnPerson), eq(userSubjectPersons.user_id, userId)));
    if (!owned) throw APIError.notFound("subject person not found");
  }
  const groupIds = await loadUserGroupIds(userId);
  const docs = await db
    .select({
      id: documents.id,
      title: documents.title,
      filename: documents.original_filename,
      confidence: documents.classification_confidence,
      reviewed: documents.tax_reviewed,
      documentType: documents.document_type,
    })
    .from(documents)
    .where(and(
      visibleDocumentsWhere(userId, groupIds),
      eq(documents.tax_role, "beleg"),
      eq(documents.tax_year, year),
      taxReturnPerson === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, taxReturnPerson),
    ))
    .orderBy(desc(documents.doc_date), desc(documents.uploaded_at));
  if (!docs.length) return { year, documents: [], counts: countOpen([]) };

  const ids = docs.map((d) => d.id);
  const [sections, readings, values] = await Promise.all([
    db.select({ id: documentTaxSections.document_id, slug: documentTaxSections.tax_section })
      .from(documentTaxSections).where(inArray(documentTaxSections.document_id, ids)),
    db.select({ id: documentTaxReading.document_id, kind: documentTaxReading.evidence_kind })
      .from(documentTaxReading).where(inArray(documentTaxReading.document_id, ids)),
    db.select({ id: documentTaxValue.document_id, kind: documentTaxValue.evidence_kind, status: documentTaxValue.status, accepted: acceptedByCheck })
      .from(documentTaxValue).where(inArray(documentTaxValue.document_id, ids)),
  ]);
  const open = docs
    .map((d) => openOf({
      id: d.id,
      title: d.title || d.filename,
      confidence: d.confidence,
      reviewed: d.reviewed,
      documentType: d.documentType,
      sections: sections.filter((s) => s.id === d.id).map((s) => s.slug),
      reading: readings.find((r) => r.id === d.id),
      values: values.filter((v) => v.id === d.id),
    }))
    .filter((d): d is TaxOpenDocument => d !== null);
  return { year, documents: open, counts: countOpen(open) };
}

interface TaxOpenQuery {
  year: Query<number>;
  /** Omitted = the caller's own return; a subject-person id = that person's Steuerakte. */
  tax_return_person?: Query<number>;
}

export const listTaxOpen = api(
  { expose: true, method: "GET", path: "/documents/tax/open", auth: true },
  async ({ year, tax_return_person }: TaxOpenQuery): Promise<TaxOpenResponse> => {
    const auth = getAuthData();
    if (!auth) throw APIError.unauthenticated("Unauthorized");
    requirePermission(auth, "module.documents");
    requirePermission(auth, "documents.view");
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw APIError.invalidArgument("year must be an integer between 2000 and 2100");
    }
    return loadTaxOpen(parseInt(auth.userID, 10), year, tax_return_person ?? null);
  },
);
