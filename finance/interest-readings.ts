/**
 * Interest readings from bank statements: list, accept, reject, correct
 * and rescan (documentation/plans/freistellungsauftraege.md, stage 2,
 * issue #1549). Reading happens in finance/interest-reading.ts.
 *
 * A reading belongs to its document: whoever sees the document sees and
 * decides on the reading (`finance.view`). An account is named only when
 * the caller can read it; a correction may only point at such an account.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeInterestReading,
  financeTransaction,
  type InterestReadingMethod,
  type InterestReadingStatus,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import { readableFinanceAccountIds } from "./account-acl";
import { bookingFor, readPendingInterestStatements, type RescanResult } from "./interest-reading";

const STATUSES: readonly InterestReadingStatus[] = ["proposed", "accepted", "rejected"];
/** A rescan request stays under the proxy's patience; `next_before` continues. */
const RESCAN_BUDGET_MS = 40_000;

export interface InterestReadingView {
  id: number;
  document_id: number;
  document_title: string;
  doc_date: string | null;
  account_id: number | null;
  account_label: string | null;
  iban: string | null;
  bank_name: string | null;
  period_from: string | null;
  period_to: string | null;
  interest_cents: number;
  rate_bp: number | null;
  tax_withheld_cents: number | null;
  allowance_used_cents: number | null;
  year_total_cents: number | null;
  method: InterestReadingMethod;
  status: InterestReadingStatus;
  transaction_id: number | null;
  transaction_date: string | null;
  quote: string | null;
  page: number | null;
}

interface Caller {
  userId: number;
  auth: { userID: string; permissions: string[] };
}

function caller(): Caller {
  const auth = getAuthData()!;
  requirePermission(auth, "finance.view");
  return { userId: Number(auth.userID), auth };
}

async function visibleScope(c: Caller): Promise<SQL> {
  return visibleDocumentsWhere(c.userId, await loadUserGroupIds(c.userId));
}

async function views(c: Caller, where: SQL[]): Promise<InterestReadingView[]> {
  const rows = await db
    .select({
      r: financeInterestReading,
      title: documents.title,
      file: documents.original_filename,
      doc_date: documents.doc_date,
      account_label: financeAccount.label,
      transaction_date: financeTransaction.booking_date,
    })
    .from(financeInterestReading)
    .innerJoin(documents, eq(documents.id, financeInterestReading.document_id))
    .leftJoin(financeAccount, eq(financeAccount.id, financeInterestReading.account_id))
    .leftJoin(financeTransaction, eq(financeTransaction.id, financeInterestReading.transaction_id))
    .where(and(await visibleScope(c), ...where))
    .orderBy(desc(sql`coalesce(${financeInterestReading.period_to}::text, ${documents.doc_date})`), desc(financeInterestReading.id));
  const readable = await readableFinanceAccountIds(c.auth);
  const mayRead = (id: number | null) => id !== null && (readable === null || readable.includes(id));
  return rows.map(({ r, title, file, doc_date, account_label, transaction_date }) => {
    const shown = mayRead(r.account_id);
    return {
      id: r.id,
      document_id: r.document_id,
      document_title: title ?? file,
      doc_date,
      account_id: shown ? r.account_id : null,
      account_label: shown ? account_label : null,
      iban: r.iban,
      bank_name: r.bank_name,
      period_from: r.period_from,
      period_to: r.period_to,
      interest_cents: r.interest_cents,
      rate_bp: r.rate_bp,
      tax_withheld_cents: r.tax_withheld_cents,
      allowance_used_cents: r.allowance_used_cents,
      year_total_cents: r.year_total_cents,
      method: r.method,
      status: r.status,
      transaction_id: shown ? r.transaction_id : null,
      transaction_date: shown && transaction_date ? transaction_date.slice(0, 10) : null,
      quote: r.quote,
      page: r.page,
    };
  });
}

async function one(c: Caller, id: number): Promise<InterestReadingView> {
  const [v] = await views(c, [eq(financeInterestReading.id, id)]);
  if (!v) throw APIError.notFound(`interest reading ${id} not found`);
  return v;
}

// ─── List ─────────────────────────────────────────────────────────────────

interface ListParams {
  /** Readings whose period ends in this year (the statement's date when there is no period). */
  year?: Query<number>;
  status?: Query<string>;
}

export const listInterestReadings = api(
  { expose: true, method: "GET", path: "/finance/interest-readings", auth: true },
  async (p: ListParams): Promise<{ readings: InterestReadingView[] }> => {
    const c = caller();
    const where: SQL[] = [];
    if (p.year !== undefined) {
      if (!Number.isInteger(p.year)) throw APIError.invalidArgument("year must be a whole number");
      where.push(
        sql`coalesce(extract(year from ${financeInterestReading.period_to})::int, substring(${documents.doc_date} from 1 for 4)::int) = ${p.year}`,
      );
    }
    if (p.status !== undefined) {
      if (!STATUSES.includes(p.status as InterestReadingStatus)) {
        throw APIError.invalidArgument(`status must be one of ${STATUSES.join(", ")}`);
      }
      where.push(eq(financeInterestReading.status, p.status as InterestReadingStatus));
    }
    return { readings: await views(c, where) };
  },
);

// ─── Decide ───────────────────────────────────────────────────────────────

async function setStatus(id: number, status: InterestReadingStatus): Promise<InterestReadingView> {
  const c = caller();
  await one(c, id);
  await db
    .update(financeInterestReading)
    .set({ status, updated_at: sql`now()` })
    .where(eq(financeInterestReading.id, id));
  return one(c, id);
}

export const acceptInterestReading = api(
  { expose: true, method: "POST", path: "/finance/interest-readings/:id/accept", auth: true },
  async ({ id }: { id: number }): Promise<InterestReadingView> => setStatus(id, "accepted"),
);

export const rejectInterestReading = api(
  { expose: true, method: "POST", path: "/finance/interest-readings/:id/reject", auth: true },
  async ({ id }: { id: number }): Promise<InterestReadingView> => setStatus(id, "rejected"),
);

// ─── Correct ──────────────────────────────────────────────────────────────

interface CorrectParams {
  id: number;
  account_id?: number | null;
  period_from?: string | null;
  period_to?: string | null;
  interest_cents?: number;
  rate_bp?: number | null;
  tax_withheld_cents?: number | null;
  allowance_used_cents?: number | null;
  year_total_cents?: number | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkCents(name: string, v: number | null | undefined): void {
  if (v === null || v === undefined) return;
  if (!Number.isInteger(v) || v < 0 || v > 100_000_000) throw APIError.invalidArgument(`${name} must be a whole number of cents ≥ 0`);
}

/**
 * The user's own figures: the reading becomes `user` and `accepted`, and the
 * booking is looked for again with the corrected account, amount and period.
 */
export const correctInterestReading = api(
  { expose: true, method: "PATCH", path: "/finance/interest-readings/:id", auth: true },
  async (p: CorrectParams): Promise<InterestReadingView> => {
    const c = caller();
    await one(c, p.id);
    const [cur] = await db.select().from(financeInterestReading).where(eq(financeInterestReading.id, p.id)).limit(1);

    for (const k of ["interest_cents", "tax_withheld_cents", "allowance_used_cents", "year_total_cents"] as const) checkCents(k, p[k]);
    if (p.interest_cents === 0) throw APIError.invalidArgument("interest_cents must be above 0; reject the reading instead");
    if (p.rate_bp !== undefined && p.rate_bp !== null && (!Number.isInteger(p.rate_bp) || p.rate_bp <= 0 || p.rate_bp > 2000)) {
      throw APIError.invalidArgument("rate_bp must be between 1 and 2000");
    }
    for (const k of ["period_from", "period_to"] as const) {
      const v = p[k];
      if (v !== undefined && v !== null && !DATE_RE.test(v)) throw APIError.invalidArgument(`${k} must be YYYY-MM-DD`);
    }
    if (p.account_id !== undefined && p.account_id !== null) {
      const readable = await readableFinanceAccountIds(c.auth);
      const [acc] = await db.select({ id: financeAccount.id }).from(financeAccount).where(eq(financeAccount.id, p.account_id)).limit(1);
      if (!acc || (readable !== null && !readable.includes(p.account_id))) throw APIError.notFound(`account ${p.account_id} not found`);
    }

    const next = {
      account_id: p.account_id !== undefined ? p.account_id : cur.account_id,
      period_from: p.period_from !== undefined ? p.period_from : cur.period_from,
      period_to: p.period_to !== undefined ? p.period_to : cur.period_to,
      interest_cents: p.interest_cents ?? cur.interest_cents,
      rate_bp: p.rate_bp !== undefined ? p.rate_bp : cur.rate_bp,
      tax_withheld_cents: p.tax_withheld_cents !== undefined ? p.tax_withheld_cents : cur.tax_withheld_cents,
      allowance_used_cents: p.allowance_used_cents !== undefined ? p.allowance_used_cents : cur.allowance_used_cents,
      year_total_cents: p.year_total_cents !== undefined ? p.year_total_cents : cur.year_total_cents,
    };
    if (next.period_from && next.period_to && next.period_from > next.period_to) {
      throw APIError.invalidArgument("period_from must not be after period_to");
    }
    const [doc] = await db.select({ doc_date: documents.doc_date }).from(documents).where(eq(documents.id, cur.document_id)).limit(1);
    const transactionId = next.account_id
      ? await bookingFor(next.account_id, cur.document_id, {
          interest: next.interest_cents / 100,
          taxWithheld: next.tax_withheld_cents === null ? null : next.tax_withheld_cents / 100,
          periodTo: next.period_to,
          docDate: doc?.doc_date ?? null,
        })
      : null;
    await db
      .update(financeInterestReading)
      .set({ ...next, transaction_id: transactionId, method: "user", status: "accepted", updated_at: sql`now()` })
      .where(eq(financeInterestReading.id, p.id));
    return one(c, p.id);
  },
);

// ─── Rescan ───────────────────────────────────────────────────────────────

interface RescanParams {
  /** Continue a paged run: documents with a smaller id. */
  before?: number | null;
  /** Ask the model where the patterns miss something. Default true. */
  use_llm?: boolean;
}

/** Reads the caller's visible statements that have no reading yet. */
export const rescanInterestStatements = api(
  { expose: true, method: "POST", path: "/finance/interest-readings/rescan", auth: true },
  async (p: RescanParams): Promise<RescanResult> => {
    const c = caller();
    return readPendingInterestStatements(await visibleScope(c), {
      before: p.before ?? null,
      useLlm: p.use_llm !== false,
      budgetMs: RESCAN_BUDGET_MS,
    });
  },
);
