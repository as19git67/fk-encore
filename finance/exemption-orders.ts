/**
 * Exemption orders (Freistellungsaufträge) per bank and the household's
 * saver's allowance (documentation/plans/freistellungsauftraege.md,
 * stage 1, issue #1549).
 *
 * Orders are the caller's own: read and changed with `finance.view` by the
 * user who entered them; `finance.admin` may read another user's through
 * `user_id`. The allowance per year is the table `finance_saver_allowance`
 * (only `finance.admin` adds a row). The household — one joint allowance
 * or one per person — comes from finance/tax-household.ts.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, asc, eq, inArray } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeBankcontact,
  financeExemptionOrder,
  financeExemptionOrderAccount,
  financeSaverAllowance,
  type ExemptionOrderOwner,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import { readableFinanceAccountIds } from "./account-acl";
import { summarizeOrders, type AllowancePool, type AllowanceRow, type BankGroup, type SummaryWarning } from "./exemption-summary";
import { taxHouseholdFor, type TaxHousehold } from "./tax-household";

const OWNERS: readonly ExemptionOrderOwner[] = ["self", "spouse", "joint"];
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

export interface ExemptionOrderAccount {
  id: number;
  label: string;
  iban: string | null;
}

export interface ExemptionOrderView {
  id: number;
  user_id: number;
  bank_name: string;
  bankcontact_id: number | null;
  bankcontact_name: string | null;
  owner: ExemptionOrderOwner;
  amount_cents: number;
  valid_from_tax_year: number;
  valid_to_tax_year: number | null;
  note: string | null;
  document_id: number | null;
  document_title: string | null;
  accounts: ExemptionOrderAccount[];
  created_at: string;
  updated_at: string;
}

interface Caller {
  userId: number;
  admin: boolean;
  auth: { userID: string; permissions: string[] };
}

function caller(): Caller {
  const auth = getAuthData()!;
  requirePermission(auth, "finance.view");
  return { userId: Number(auth.userID), admin: auth.permissions.includes("finance.admin"), auth };
}

function subjectOf(c: Caller, userId?: number): number {
  if (userId === undefined || userId === c.userId) return c.userId;
  if (!c.admin) throw APIError.permissionDenied("only finance.admin may read another user's orders");
  return userId;
}

function checkYear(name: string, y: number | null | undefined): void {
  if (y === null || y === undefined) return;
  if (!Number.isInteger(y) || y < MIN_YEAR || y > MAX_YEAR) {
    throw APIError.invalidArgument(`${name} must be a year between ${MIN_YEAR} and ${MAX_YEAR}`);
  }
}

function currentYear(): number {
  return new Date().getFullYear();
}

// ─── Loading ──────────────────────────────────────────────────────────────

type OrderRow = typeof financeExemptionOrder.$inferSelect;

async function viewsOf(rows: OrderRow[]): Promise<ExemptionOrderView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const contactIds = [...new Set(rows.map((r) => r.bankcontact_id).filter((x): x is number => x !== null))];
  const docIds = [...new Set(rows.map((r) => r.document_id).filter((x): x is number => x !== null))];
  const [links, contacts, docs] = await Promise.all([
    db
      .select({
        order_id: financeExemptionOrderAccount.order_id,
        id: financeAccount.id,
        label: financeAccount.label,
        iban: financeAccount.iban,
      })
      .from(financeExemptionOrderAccount)
      .innerJoin(financeAccount, eq(financeAccount.id, financeExemptionOrderAccount.account_id))
      .where(inArray(financeExemptionOrderAccount.order_id, ids))
      .orderBy(asc(financeAccount.label)),
    contactIds.length
      ? db.select({ id: financeBankcontact.id, name: financeBankcontact.name }).from(financeBankcontact).where(inArray(financeBankcontact.id, contactIds))
      : Promise.resolve([]),
    docIds.length
      ? db.select({ id: documents.id, title: documents.title, file: documents.original_filename }).from(documents).where(inArray(documents.id, docIds))
      : Promise.resolve([]),
  ]);
  const contactName = new Map(contacts.map((c) => [c.id, c.name]));
  const docTitle = new Map(docs.map((d) => [d.id, d.title ?? d.file]));
  const accountsOf = new Map<number, ExemptionOrderAccount[]>();
  for (const l of links) {
    accountsOf.set(l.order_id, [...(accountsOf.get(l.order_id) ?? []), { id: l.id, label: l.label, iban: l.iban }]);
  }
  return rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    bank_name: r.bank_name,
    bankcontact_id: r.bankcontact_id,
    bankcontact_name: r.bankcontact_id !== null ? contactName.get(r.bankcontact_id) ?? null : null,
    owner: r.owner,
    amount_cents: r.amount_cents,
    valid_from_tax_year: r.valid_from_tax_year,
    valid_to_tax_year: r.valid_to_tax_year,
    note: r.note,
    document_id: r.document_id,
    document_title: r.document_id !== null ? docTitle.get(r.document_id) ?? null : null,
    accounts: accountsOf.get(r.id) ?? [],
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

async function ordersOf(userId: number): Promise<ExemptionOrderView[]> {
  const rows = await db
    .select()
    .from(financeExemptionOrder)
    .where(eq(financeExemptionOrder.user_id, userId))
    .orderBy(asc(financeExemptionOrder.bank_name), asc(financeExemptionOrder.valid_from_tax_year), asc(financeExemptionOrder.id));
  return viewsOf(rows);
}

async function loadOwn(c: Caller, id: number): Promise<OrderRow> {
  const [row] = await db.select().from(financeExemptionOrder).where(eq(financeExemptionOrder.id, id)).limit(1);
  if (!row || row.user_id !== c.userId) throw APIError.notFound(`exemption order ${id} not found`);
  return row;
}

async function allowanceRows(): Promise<AllowanceRow[]> {
  return db
    .select({
      valid_from_tax_year: financeSaverAllowance.valid_from_tax_year,
      single_cents: financeSaverAllowance.single_cents,
      joint_cents: financeSaverAllowance.joint_cents,
    })
    .from(financeSaverAllowance)
    .orderBy(asc(financeSaverAllowance.valid_from_tax_year));
}

// ─── Checks on input ──────────────────────────────────────────────────────

async function checkAccounts(c: Caller, accountIds: number[]): Promise<number[]> {
  const ids = [...new Set(accountIds)];
  if (!ids.length) return ids;
  const readable = await readableFinanceAccountIds(c.auth);
  const existing = await db.select({ id: financeAccount.id }).from(financeAccount).where(inArray(financeAccount.id, ids));
  const known = new Set(existing.map((r) => r.id));
  for (const id of ids) {
    if (!known.has(id) || (readable !== null && !readable.includes(id))) {
      throw APIError.notFound(`account ${id} not found`);
    }
  }
  return ids;
}

async function checkBankcontact(id: number | null | undefined): Promise<void> {
  if (id === null || id === undefined) return;
  const [row] = await db.select({ id: financeBankcontact.id }).from(financeBankcontact).where(eq(financeBankcontact.id, id)).limit(1);
  if (!row) throw APIError.notFound(`bank contact ${id} not found`);
}

async function checkDocument(c: Caller, id: number | null | undefined): Promise<void> {
  if (id === null || id === undefined) return;
  const groupIds = await loadUserGroupIds(c.userId);
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, id), visibleDocumentsWhere(c.userId, groupIds)))
    .limit(1);
  if (!row) throw APIError.notFound(`document ${id} not found`);
}

function checkFields(p: Partial<OrderInput>): void {
  if (p.bank_name !== undefined && !p.bank_name.trim()) throw APIError.invalidArgument("bank_name must not be empty");
  if (p.owner !== undefined && !OWNERS.includes(p.owner)) {
    throw APIError.invalidArgument(`owner must be one of: ${OWNERS.join(", ")}`);
  }
  if (p.amount_cents !== undefined && (!Number.isInteger(p.amount_cents) || p.amount_cents < 0)) {
    throw APIError.invalidArgument("amount_cents must be a whole number of cents, not negative");
  }
  checkYear("valid_from_tax_year", p.valid_from_tax_year);
  checkYear("valid_to_tax_year", p.valid_to_tax_year);
}

function checkSpan(from: number, to: number | null): void {
  if (to !== null && to < from) throw APIError.invalidArgument("valid_to_tax_year must not be before valid_from_tax_year");
}

async function writeAccounts(orderId: number, accountIds: number[]): Promise<void> {
  await db.delete(financeExemptionOrderAccount).where(eq(financeExemptionOrderAccount.order_id, orderId));
  if (accountIds.length) {
    await db.insert(financeExemptionOrderAccount).values(accountIds.map((account_id) => ({ order_id: orderId, account_id })));
  }
}

// ─── Endpoints ────────────────────────────────────────────────────────────

interface OrderInput {
  bank_name: string;
  bankcontact_id?: number | null;
  owner: ExemptionOrderOwner;
  amount_cents: number;
  valid_from_tax_year: number;
  valid_to_tax_year?: number | null;
  note?: string | null;
  document_id?: number | null;
  account_ids?: number[];
}

export const listExemptionOrders = api(
  { expose: true, auth: true, method: "GET", path: "/finance/exemption-orders" },
  async (p: { user_id?: Query<number> }): Promise<{ items: ExemptionOrderView[] }> => {
    const c = caller();
    return { items: await ordersOf(subjectOf(c, p.user_id)) };
  },
);

export const createExemptionOrder = api(
  { expose: true, auth: true, method: "POST", path: "/finance/exemption-orders" },
  async (p: OrderInput): Promise<ExemptionOrderView> => {
    const c = caller();
    checkFields(p);
    const to = p.valid_to_tax_year ?? null;
    checkSpan(p.valid_from_tax_year, to);
    await checkBankcontact(p.bankcontact_id);
    await checkDocument(c, p.document_id);
    const accountIds = await checkAccounts(c, p.account_ids ?? []);
    const [row] = await db
      .insert(financeExemptionOrder)
      .values({
        user_id: c.userId,
        bank_name: p.bank_name.trim(),
        bankcontact_id: p.bankcontact_id ?? null,
        owner: p.owner,
        amount_cents: p.amount_cents,
        valid_from_tax_year: p.valid_from_tax_year,
        valid_to_tax_year: to,
        note: p.note?.trim() || null,
        document_id: p.document_id ?? null,
      })
      .returning();
    await writeAccounts(row.id, accountIds);
    return (await viewsOf([row]))[0];
  },
);

export const updateExemptionOrder = api(
  { expose: true, auth: true, method: "PATCH", path: "/finance/exemption-orders/:id" },
  async (p: { id: number } & Partial<OrderInput>): Promise<ExemptionOrderView> => {
    const c = caller();
    const current = await loadOwn(c, p.id);
    checkFields(p);
    const from = p.valid_from_tax_year ?? current.valid_from_tax_year;
    const to = p.valid_to_tax_year !== undefined ? p.valid_to_tax_year : current.valid_to_tax_year;
    checkSpan(from, to);
    if (p.bankcontact_id !== undefined) await checkBankcontact(p.bankcontact_id);
    if (p.document_id !== undefined && p.document_id !== current.document_id) await checkDocument(c, p.document_id);
    const accountIds = p.account_ids !== undefined ? await checkAccounts(c, p.account_ids) : undefined;

    const patch: Partial<typeof financeExemptionOrder.$inferInsert> = { updated_at: new Date().toISOString() };
    if (p.bank_name !== undefined) patch.bank_name = p.bank_name.trim();
    if (p.bankcontact_id !== undefined) patch.bankcontact_id = p.bankcontact_id;
    if (p.owner !== undefined) patch.owner = p.owner;
    if (p.amount_cents !== undefined) patch.amount_cents = p.amount_cents;
    if (p.valid_from_tax_year !== undefined) patch.valid_from_tax_year = p.valid_from_tax_year;
    if (p.valid_to_tax_year !== undefined) patch.valid_to_tax_year = p.valid_to_tax_year;
    if (p.note !== undefined) patch.note = p.note?.trim() || null;
    if (p.document_id !== undefined) patch.document_id = p.document_id;
    const [row] = await db.update(financeExemptionOrder).set(patch).where(eq(financeExemptionOrder.id, p.id)).returning();
    if (accountIds !== undefined) await writeAccounts(row.id, accountIds);
    return (await viewsOf([row]))[0];
  },
);

export const deleteExemptionOrder = api(
  { expose: true, auth: true, method: "DELETE", path: "/finance/exemption-orders/:id" },
  async (p: { id: number }): Promise<void> => {
    const c = caller();
    await loadOwn(c, p.id);
    await db.delete(financeExemptionOrder).where(eq(financeExemptionOrder.id, p.id));
  },
);

export interface ExemptionSummaryResponse {
  year: number;
  household: TaxHousehold;
  allowance: AllowanceRow | null;
  pools: AllowancePool[];
  limit_cents: number;
  used_cents: number;
  remaining_cents: number;
  banks: BankGroup<ExemptionOrderView>[];
  warnings: SummaryWarning[];
}

export const getExemptionSummary = api(
  { expose: true, auth: true, method: "GET", path: "/finance/exemption-orders/summary" },
  async (p: { year?: Query<number>; user_id?: Query<number> }): Promise<ExemptionSummaryResponse> => {
    const c = caller();
    const userId = subjectOf(c, p.user_id);
    const year = p.year ?? currentYear();
    checkYear("year", year);
    const [household, allowances, orders] = await Promise.all([
      taxHouseholdFor(userId, year),
      allowanceRows(),
      ordersOf(userId),
    ]);
    return { year, household, ...summarizeOrders(year, household, allowances, orders) };
  },
);

export const listSaverAllowances = api(
  { expose: true, auth: true, method: "GET", path: "/finance/saver-allowances" },
  async (): Promise<{ items: AllowanceRow[] }> => {
    caller();
    return { items: await allowanceRows() };
  },
);

export const putSaverAllowance = api(
  { expose: true, auth: true, method: "PUT", path: "/finance/saver-allowances/:valid_from_tax_year" },
  async (p: { valid_from_tax_year: number; single_cents: number; joint_cents: number }): Promise<AllowanceRow> => {
    const c = caller();
    if (!c.admin) throw APIError.permissionDenied("finance.admin is required to change the saver's allowance");
    checkYear("valid_from_tax_year", p.valid_from_tax_year);
    for (const [k, v] of [["single_cents", p.single_cents], ["joint_cents", p.joint_cents]] as const) {
      if (!Number.isInteger(v) || v < 0) throw APIError.invalidArgument(`${k} must be a whole number of cents, not negative`);
    }
    const row = { valid_from_tax_year: p.valid_from_tax_year, single_cents: p.single_cents, joint_cents: p.joint_cents };
    await db
      .insert(financeSaverAllowance)
      .values(row)
      .onConflictDoUpdate({ target: financeSaverAllowance.valid_from_tax_year, set: { single_cents: p.single_cents, joint_cents: p.joint_cents } });
    return row;
  },
);
