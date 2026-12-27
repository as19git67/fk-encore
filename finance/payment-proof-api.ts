/**
 * Endpoints of the Umsatznachweis (documentation/plans/zahlungsnachweis.md):
 * per Beleg, per form value, the gaps of a year, and the share of a
 * booking that belongs to one Beleg. Reading needs `finance.view` (the
 * bookings) and `documents.view` (the Belege); only bookings on accounts
 * the caller may read and Belege the caller may see go in.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { documents } from "~encore/clients";
import { sql } from "drizzle-orm";
import db from "../db/database";
import { requirePermission } from "../user/auth-handler";
import { loadVisibleDocument } from "../documents/visibility";
import { hasFinanceAdmin } from "./account-acl";
import {
  documentProof,
  fieldProof,
  fieldProofSummaries,
  type FieldProofSummary,
  paymentProofGaps,
  type PaymentProofGaps,
  type ProofFormValue,
  type ProofViewer,
  type ProofWithHolders,
} from "./payment-proof";
import { createPaymentProofPdf, paymentProofFileName } from "./payment-proof-pdf";

function viewer(): ProofViewer {
  const auth = getAuthData()!;
  requirePermission(auth, "finance.view");
  requirePermission(auth, "documents.view");
  return { userId: Number(auth.userID), financeAdmin: hasFinanceAdmin(auth) };
}

function checkYear(year: number | undefined | null): number {
  if (year === undefined || year === null || !Number.isInteger(year) || year < 1990 || year > 2100) {
    throw APIError.invalidArgument("year must be between 1990 and 2100");
  }
  return year;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function loadDocumentProof(v: ProofViewer, documentId: number, year?: number): Promise<ProofWithHolders> {
  const proof = await documentProof(v, documentId, year === undefined ? undefined : checkYear(year));
  if (!proof) throw APIError.notFound("document not found");
  return proof;
}

interface FormValuesResponse {
  values: (ProofFormValue & { owner: string })[];
}

async function loadFieldProof(v: ProofViewer, year: number, key: string, owner: string, personId?: number): Promise<ProofWithHolders> {
  const form = (await documents.getTaxFormValues({ year, tax_return_person: personId })) as unknown as FormValuesResponse;
  const value = form.values.find((x) => x.key === key && x.owner === owner);
  if (!value) throw APIError.notFound("no such form value in this year");
  return fieldProof(v, year, value);
}

// ─── Per Beleg ──────────────────────────────────────────────────────────────

export interface DocumentProofParams {
  documentId: number;
  /** Another tax year than the document's own. */
  year?: Query<number>;
}

export const getDocumentPaymentProof = api(
  { expose: true, method: "GET", path: "/finance/payment-proof/documents/:documentId", auth: true },
  async ({ documentId, year }: DocumentProofParams): Promise<ProofWithHolders> => loadDocumentProof(viewer(), documentId, year),
);

function errorStatus(err: unknown): number {
  return err instanceof APIError
    ? ({ not_found: 404, unauthenticated: 401, permission_denied: 403, invalid_argument: 400 } as Record<string, number>)[err.code] ?? 500
    : 500;
}

function sendPdf(res: import("http").ServerResponse, proof: ProofWithHolders, name: string): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  const pdf = createPaymentProofPdf(proof, today());
  pdf.pipe(res);
  pdf.end();
}

function optionalNumber(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw APIError.invalidArgument("not a number");
  return n;
}

export const documentPaymentProofPdf = api.raw(
  { expose: true, method: "GET", path: "/finance/payment-proof/documents/:documentId/pdf", auth: true },
  async (req, res) => {
    let proof: ProofWithHolders;
    try {
      const v = viewer();
      const url = new URL(req.url ?? "", "http://localhost");
      const id = Number(url.pathname.split("/").at(-2));
      if (!Number.isInteger(id)) throw APIError.invalidArgument("bad document id");
      proof = await loadDocumentProof(v, id, optionalNumber(url.searchParams.get("year")));
    } catch (err) {
      res.statusCode = errorStatus(err);
      res.end(err instanceof Error ? err.message : "error");
      return;
    }
    sendPdf(res, proof, paymentProofFileName(proof.year, proof.documents[0]?.title ?? "Beleg"));
  },
);

// ─── Per form value ─────────────────────────────────────────────────────────

export interface FieldProofParams {
  year: Query<number>;
  /** The form field's catalogue key, e.g. "haushaltsnahe.handwerker". */
  key: Query<string>;
  /** Whose value: `self`, `spouse`, `return`, … as the form values name it. */
  owner: Query<string>;
  person_id?: Query<number>;
}

export const getFieldPaymentProof = api(
  { expose: true, method: "GET", path: "/finance/payment-proof/field", auth: true },
  async ({ year, key, owner, person_id }: FieldProofParams): Promise<ProofWithHolders> =>
    loadFieldProof(viewer(), checkYear(year), key, owner, person_id),
);

export const fieldPaymentProofPdf = api.raw(
  { expose: true, method: "GET", path: "/finance/payment-proof/field/pdf", auth: true },
  async (req, res) => {
    let proof: ProofWithHolders;
    try {
      const v = viewer();
      const url = new URL(req.url ?? "", "http://localhost");
      const year = checkYear(optionalNumber(url.searchParams.get("year")));
      const key = url.searchParams.get("key");
      const owner = url.searchParams.get("owner");
      if (!key || !owner) throw APIError.invalidArgument("key and owner are required");
      proof = await loadFieldProof(v, year, key, owner, optionalNumber(url.searchParams.get("person_id")));
    } catch (err) {
      res.statusCode = errorStatus(err);
      res.end(err instanceof Error ? err.message : "error");
      return;
    }
    sendPdf(res, proof, paymentProofFileName(proof.year, proof.title.replace(/^Umsatznachweis: /, "")));
  },
);

export interface FieldProofsParams {
  year: Query<number>;
  person_id?: Query<number>;
}

export interface FieldProofsResponse {
  year: number;
  fields: FieldProofSummary[];
}

/** For the worksheet: which form values have linked bookings of the year (and so an Umsatznachweis). */
export const getFieldPaymentProofs = api(
  { expose: true, method: "GET", path: "/finance/payment-proof/fields", auth: true },
  async ({ year, person_id }: FieldProofsParams): Promise<FieldProofsResponse> => {
    const v = viewer();
    const y = checkYear(year);
    const form = (await documents.getTaxFormValues({ year: y, tax_return_person: person_id })) as unknown as FormValuesResponse;
    return { year: y, fields: await fieldProofSummaries(v, y, form.values) };
  },
);

// ─── Gaps of a year ─────────────────────────────────────────────────────────

export interface GapsParams {
  year: Query<number>;
  person_id?: Query<number>;
}

export const getPaymentProofGaps = api(
  { expose: true, method: "GET", path: "/finance/payment-proof/gaps", auth: true },
  async ({ year, person_id }: GapsParams): Promise<PaymentProofGaps> =>
    paymentProofGaps(viewer(), checkYear(year), person_id ?? null),
);

// ─── Share of a booking ─────────────────────────────────────────────────────

export interface LinkShareRequest {
  transaction_id: number;
  document_id: number;
  /** Euro, the part of the booking that pays this Beleg; null = all of it. */
  share: number | null;
}

export interface LinkShareResponse {
  transaction_id: number;
  document_id: number;
  share: string | null;
}

export const setDocumentLinkShare = api(
  { expose: true, method: "POST", path: "/finance/document-matches/share", auth: true },
  async ({ transaction_id, document_id, share }: LinkShareRequest): Promise<LinkShareResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    const userId = Number(auth.userID);
    await loadVisibleDocument(userId, document_id);
    const access = hasFinanceAdmin(auth)
      ? sql`TRUE`
      : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${userId})`;
    const rows = await db.execute<{ amount: string; others: string | null }>(sql`
      SELECT t.amount::text AS amount,
             (SELECT SUM(x.share) FROM finance_transaction_document x WHERE x.transaction_id = t.id AND x.document_id <> ${document_id})::text AS others
        FROM finance_transaction t
        JOIN finance_transaction_document l ON l.transaction_id = t.id AND l.document_id = ${document_id}
       WHERE t.id = ${transaction_id} AND ${access}`);
    const row = rows.rows[0];
    if (!row) throw APIError.notFound("link not found");
    let value: string | null = null;
    if (share !== null) {
      if (!Number.isFinite(share) || share <= 0) throw APIError.invalidArgument("share must be a positive amount");
      const amount = Math.abs(Number(row.amount));
      const others = Math.abs(Number(row.others ?? 0));
      if (share > amount + 0.004) throw APIError.invalidArgument(`share is more than the booking (${amount.toFixed(2)})`);
      if (share + others > amount + 0.004) {
        throw APIError.invalidArgument(`the shares of this booking would add up to more than ${amount.toFixed(2)}`);
      }
      value = share.toFixed(2);
    }
    await db.execute(sql`
      UPDATE finance_transaction_document SET share = ${value}
       WHERE transaction_id = ${transaction_id} AND document_id = ${document_id}`);
    return { transaction_id, document_id, share: value };
  },
);
