/**
 * Finding a missing Beleg (documentation/plans/steuer-ablauf.md, stage 3).
 * The worksheet says "last year this field had a value, this year none";
 * from there the user searches this year's documents with the sender, the
 * year and the kind already filled in, and takes the right one as that kind
 * (`POST /documents/:id/tax/evidence-kind`).
 *
 * A candidate is a visible document dated in the year or the year after
 * (Bescheinigungen arrive in spring), that is not already this kind for this
 * year and not a Beleg of another year. The same sender as last year counts
 * most, then a document type the kind is read from, then a tax year already
 * set to this one.
 */

import { and, desc, eq, gte, ilike, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxReading, documents } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { findEvidenceKind } from "./tax-evidence-kinds";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** How many documents are scored; the newest first. */
const SCAN_LIMIT = 400;
const RESULT_LIMIT = 20;

export interface TaxFindCandidate {
  document_id: number;
  title: string;
  sender: string | null;
  doc_date: string | null;
  tax_role: string;
  tax_year: number | null;
  /** The kind it is read as now, if any. */
  kind_name: string | null;
  /** Why it is offered, in the page's words. */
  reasons: string[];
}

export interface TaxFindResponse {
  year: number;
  kind: { key: string; name: string };
  candidates: TaxFindCandidate[];
}

export interface CandidateRow {
  id: number;
  title: string | null;
  filename: string;
  sender: string | null;
  issuer: string | null;
  docDate: string | null;
  documentType: string | null;
  taxRole: string;
  taxYear: number | null;
  readKind: string | null;
}

/** Lower case without spaces and punctuation, for "same sender". */
function norm(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Whether two sender names mean the same sender: one contains the other. */
export function sameSender(a: string | null, b: string | null): boolean {
  const x = norm(a);
  const y = norm(b);
  if (x.length < 3 || y.length < 3) return false;
  return x.includes(y) || y.includes(x);
}

/** Scores and orders the candidates; drops the ones already this kind for this year. */
export function rankCandidates(rows: readonly CandidateRow[], kindKey: string, year: number, issuer: string | null): TaxFindCandidate[] {
  const kind = findEvidenceKind(kindKey);
  if (!kind) return [];
  const types = kind.documentTypes as readonly string[];
  return rows
    .filter((r) => !(r.taxRole === "beleg" && r.taxYear === year && r.readKind === kind.key))
    .map((r) => {
      const reasons: string[] = [];
      let score = 0;
      if (issuer && (sameSender(r.issuer, issuer) || sameSender(r.sender, issuer))) {
        score += 4;
        reasons.push("gleicher Absender wie im Vorjahr");
      }
      if (r.documentType && types.includes(r.documentType)) {
        score += 1;
        reasons.push("passende Dokumentart");
      }
      if (r.taxYear === year) {
        score += 1;
        reasons.push(`Steuerjahr ${year}`);
      }
      return { r, score, reasons };
    })
    .sort((a, b) => b.score - a.score || (b.r.docDate ?? "").localeCompare(a.r.docDate ?? ""))
    .slice(0, RESULT_LIMIT)
    .map(({ r, reasons }) => ({
      document_id: r.id,
      title: r.title || r.filename,
      sender: r.issuer ?? r.sender,
      doc_date: r.docDate,
      tax_role: r.taxRole,
      tax_year: r.taxYear,
      kind_name: r.readKind ? findEvidenceKind(r.readKind)?.name ?? null : null,
      reasons,
    }));
}

export async function findTaxCandidates(
  userId: number,
  year: number,
  kindKey: string,
  issuer: string | null,
  q: string | null,
  taxReturnPerson: number | null,
): Promise<TaxFindResponse> {
  const kind = findEvidenceKind(kindKey);
  if (!kind) throw APIError.invalidArgument(`unknown evidence kind: ${kindKey}`);
  const groupIds = await loadUserGroupIds(userId);
  const conds: SQL[] = [
    visibleDocumentsWhere(userId, groupIds),
    or(
      and(gte(documents.doc_date, `${year}-01-01`), lte(documents.doc_date, `${year + 1}-12-31`)),
      eq(documents.tax_year, year),
    )!,
    // A Beleg of another year is that year's, not a find for this one.
    or(ne(documents.tax_role, "beleg"), isNull(documents.tax_year), eq(documents.tax_year, year))!,
    taxReturnPerson === null ? isNull(documents.tax_return_person_id) : eq(documents.tax_return_person_id, taxReturnPerson),
  ];
  const term = q?.trim();
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(or(
      ilike(documents.title, like),
      ilike(documents.sender, like),
      ilike(documents.correspondent_display, like),
      ilike(documents.original_filename, like),
      ilike(documents.extracted_text, like),
    )!);
  }
  const rows = await db
    .select({
      id: documents.id,
      title: documents.title,
      filename: documents.original_filename,
      sender: documents.sender,
      issuer: documents.correspondent_display,
      docDate: documents.doc_date,
      documentType: documents.document_type,
      taxRole: documents.tax_role,
      taxYear: documents.tax_year,
      readKind: documentTaxReading.evidence_kind,
    })
    .from(documents)
    .leftJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(and(...conds))
    .orderBy(sql`${documents.doc_date} DESC NULLS LAST`, desc(documents.uploaded_at))
    .limit(SCAN_LIMIT);
  return { year, kind: { key: kind.key, name: kind.name }, candidates: rankCandidates(rows, kind.key, year, issuer) };
}

interface TaxFindQuery {
  year: Query<number>;
  kind: Query<string>;
  /** Last year's sender: candidates from them come first. */
  issuer?: Query<string>;
  /** Free text over title, sender, file name and text. */
  q?: Query<string>;
  tax_return_person?: Query<number>;
}

export const findTaxBeleg = api(
  { expose: true, method: "GET", path: "/documents/tax/find", auth: true },
  async ({ year, kind, issuer, q, tax_return_person }: TaxFindQuery): Promise<TaxFindResponse> => {
    const auth = getAuthData();
    if (!auth) throw APIError.unauthenticated("Unauthorized");
    requirePermission(auth, "module.documents");
    requirePermission(auth, "documents.view");
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw APIError.invalidArgument("year must be an integer between 2000 and 2100");
    }
    return findTaxCandidates(parseInt(auth.userID, 10), year, kind, issuer ?? null, q ?? null, tax_return_person ?? null);
  },
);
