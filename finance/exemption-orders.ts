/**
 * Exemption orders (Freistellungsaufträge) per bank and the household's
 * saver's allowance (documentation/plans/freistellungsauftraege.md,
 * stage 1, issue #1549).
 *
 * Orders are read with `finance.view` by the user who entered them and,
 * once shared with their household (`group_id`), by every member of it;
 * they count in each member's allowance (owner as that member reads it,
 * `ownerFor` in exemption-order-access.ts). Changing or deleting an order
 * stays with its creator and the household's owners; a member who may not
 * read an account sees the order without it. `finance.admin` may read
 * another user's orders through `user_id`. The allowance per year is the table `finance_saver_allowance`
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
  groups,
  userSubjectPersons,
  users,
  type ExemptionOrderOwner,
} from "../db/schema";
import { loadHouseholdGroup, loadOwnedGroupIds, mayManageShared } from "../lib/household";
import { ownerFor, visibleOrdersWhere } from "./exemption-order-access";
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
  /** The household group the order is shared with; null = only its creator sees it. */
  group_id: number | null;
  group_name: string | null;
  /** Who entered the order, when it is not the caller. */
  created_by: string | null;
  /** May the caller change, share or delete it (creator or household owner)? */
  may_manage: boolean;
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

/**
 * The orders as `subjectId` reads them: the owner relative to them, accounts
 * they may not read left out, and whether the caller may change each.
 */
async function viewsOf(rows: OrderRow[], c: Caller, subjectId: number = c.userId): Promise<ExemptionOrderView[]> {
  if (!rows.length) return [];
  const readable = await readableFinanceAccountIds(c.auth);
  const ownedGroups = await loadOwnedGroupIds(c.userId);
  const groupIds = [...new Set(rows.map((r) => r.group_id).filter((x): x is number => x !== null))];
  const creatorIds = [...new Set(rows.map((r) => r.user_id).filter((id) => id !== subjectId))];
  const [groupRows, creatorRows] = await Promise.all([
    groupIds.length ? db.select({ id: groups.id, name: groups.name }).from(groups).where(inArray(groups.id, groupIds)) : Promise.resolve([]),
    creatorIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, creatorIds)) : Promise.resolve([]),
  ]);
  const groupName = new Map(groupRows.map((g) => [g.id, g.name]));
  const creatorName = new Map(creatorRows.map((u) => [u.id, u.name]));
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
    if (readable !== null && !readable.includes(l.id)) continue;
    accountsOf.set(l.order_id, [...(accountsOf.get(l.order_id) ?? []), { id: l.id, label: l.label, iban: l.iban }]);
  }
  return rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    bank_name: r.bank_name,
    bankcontact_id: r.bankcontact_id,
    bankcontact_name: r.bankcontact_id !== null ? contactName.get(r.bankcontact_id) ?? null : null,
    owner: ownerFor(r.owner, r.user_id, subjectId),
    amount_cents: r.amount_cents,
    valid_from_tax_year: r.valid_from_tax_year,
    valid_to_tax_year: r.valid_to_tax_year,
    note: r.note,
    document_id: r.document_id,
    document_title: r.document_id !== null ? docTitle.get(r.document_id) ?? null : null,
    accounts: accountsOf.get(r.id) ?? [],
    group_id: r.group_id,
    group_name: r.group_id !== null ? groupName.get(r.group_id) ?? null : null,
    created_by: r.user_id !== subjectId ? creatorName.get(r.user_id) ?? null : null,
    may_manage: mayManageShared(c.userId, { owner_user_id: r.user_id, group_id: r.group_id }, ownedGroups),
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

async function ordersOf(c: Caller, userId: number): Promise<ExemptionOrderView[]> {
  const groupIds = await loadUserGroupIds(userId);
  const rows = await db
    .select()
    .from(financeExemptionOrder)
    .where(visibleOrdersWhere(userId, groupIds))
    .orderBy(asc(financeExemptionOrder.bank_name), asc(financeExemptionOrder.valid_from_tax_year), asc(financeExemptionOrder.id));
  return viewsOf(rows, c, userId);
}

/** An order the caller may change: its creator or an owner of its household. Others get not found or denied. */
async function loadManageable(c: Caller, id: number): Promise<OrderRow> {
  const [row] = await db.select().from(financeExemptionOrder).where(eq(financeExemptionOrder.id, id)).limit(1);
  const groupIds = await loadUserGroupIds(c.userId);
  if (!row || (row.user_id !== c.userId && (row.group_id === null || !groupIds.includes(row.group_id)))) {
    throw APIError.notFound(`exemption order ${id} not found`);
  }
  if (!mayManageShared(c.userId, { owner_user_id: row.user_id, group_id: row.group_id }, await loadOwnedGroupIds(c.userId))) {
    throw APIError.permissionDenied("only the order's creator and the household's owners may change it");
  }
  return row;
}

/**
 * The group an order is shared with: `true` = the caller's household (an
 * order is shared with nothing else), `false` = only its creator,
 * `undefined` on create = the household when there is one.
 */
async function shareGroupOf(c: Caller, shared: boolean | undefined, creatorId: number): Promise<number | null | undefined> {
  if (shared === false) return null;
  const household = await loadHouseholdGroup(c.userId);
  if (shared === undefined) return creatorId === c.userId ? household?.id ?? null : undefined;
  if (!household) throw APIError.failedPrecondition("you belong to no household to share the order with");
  return household.id;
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

/**
 * Set the order's accounts. A household member who edits the order sees only
 * the accounts they may read (`readable`); the links to the others stay.
 */
async function writeAccounts(orderId: number, accountIds: number[], readable: number[] | null = null): Promise<void> {
  await db.delete(financeExemptionOrderAccount).where(
    readable === null
      ? eq(financeExemptionOrderAccount.order_id, orderId)
      : and(eq(financeExemptionOrderAccount.order_id, orderId), inArray(financeExemptionOrderAccount.account_id, readable.length ? readable : [-1])),
  );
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
  /** Share with the household (default on create: yes, when there is one). */
  shared?: boolean;
}

export const listExemptionOrders = api(
  { expose: true, auth: true, method: "GET", path: "/finance/exemption-orders" },
  async (p: { user_id?: Query<number> }): Promise<{ items: ExemptionOrderView[] }> => {
    const c = caller();
    return { items: await ordersOf(c, subjectOf(c, p.user_id)) };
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
    const groupId = await shareGroupOf(c, p.shared, c.userId);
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
        group_id: groupId ?? null,
      })
      .returning();
    await writeAccounts(row.id, accountIds);
    return (await viewsOf([row], c))[0];
  },
);

export const updateExemptionOrder = api(
  { expose: true, auth: true, method: "PATCH", path: "/finance/exemption-orders/:id" },
  async (p: { id: number } & Partial<OrderInput>): Promise<ExemptionOrderView> => {
    const c = caller();
    const current = await loadManageable(c, p.id);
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
    // The caller writes the owner as they read it; it is stored as the creator reads it.
    if (p.owner !== undefined) patch.owner = ownerFor(p.owner, c.userId, current.user_id);
    if (p.shared !== undefined) patch.group_id = await shareGroupOf(c, p.shared, current.user_id);
    if (p.amount_cents !== undefined) patch.amount_cents = p.amount_cents;
    if (p.valid_from_tax_year !== undefined) patch.valid_from_tax_year = p.valid_from_tax_year;
    if (p.valid_to_tax_year !== undefined) patch.valid_to_tax_year = p.valid_to_tax_year;
    if (p.note !== undefined) patch.note = p.note?.trim() || null;
    if (p.document_id !== undefined) patch.document_id = p.document_id;
    const [row] = await db.update(financeExemptionOrder).set(patch).where(eq(financeExemptionOrder.id, p.id)).returning();
    if (accountIds !== undefined) await writeAccounts(row.id, accountIds, await readableFinanceAccountIds(c.auth));
    return (await viewsOf([row], c))[0];
  },
);

export const deleteExemptionOrder = api(
  { expose: true, auth: true, method: "DELETE", path: "/finance/exemption-orders/:id" },
  async (p: { id: number }): Promise<void> => {
    const c = caller();
    await loadManageable(c, p.id);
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
  /** The caller's household an order can be shared with, null without one. */
  share_group: { id: number; name: string } | null;
}

export const getExemptionSummary = api(
  { expose: true, auth: true, method: "GET", path: "/finance/exemption-orders/summary" },
  async (p: { year?: Query<number>; user_id?: Query<number> }): Promise<ExemptionSummaryResponse> => {
    const c = caller();
    const userId = subjectOf(c, p.user_id);
    const year = p.year ?? currentYear();
    checkYear("year", year);
    const [household, allowances, orders, group] = await Promise.all([
      taxHouseholdFor(userId, year),
      allowanceRows(),
      ordersOf(c, userId),
      loadHouseholdGroup(c.userId),
    ]);
    const share_group = group ? { id: group.id, name: group.name } : null;
    return { year, household, ...summarizeOrders(year, household, allowances, orders), share_group };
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

/**
 * Church tax of a person of the caller's tax household: 8 or 9 (percent),
 * null = none. Stored on the Bezugsperson (`self` or `spouse`); the
 * comparison and proposal add it to the tax withheld above an order.
 */
export const putChurchTax = api(
  { expose: true, auth: true, method: "PUT", path: "/finance/exemption-orders/church-tax" },
  async (p: { role: "self" | "spouse"; church_tax_pct: number | null }): Promise<{ role: "self" | "spouse"; church_tax_pct: number | null }> => {
    const c = caller();
    if (p.church_tax_pct !== null && p.church_tax_pct !== 8 && p.church_tax_pct !== 9) {
      throw APIError.invalidArgument("church_tax_pct must be 8, 9 or null");
    }
    const [person] = await db
      .select({ id: userSubjectPersons.id })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, c.userId), eq(userSubjectPersons.relation_kind, p.role)))
      .orderBy(asc(userSubjectPersons.id))
      .limit(1);
    if (!person) {
      throw APIError.failedPrecondition(
        p.role === "self" ? "add yourself under Bezugspersonen first" : "add the spouse under Bezugspersonen first",
      );
    }
    await db.update(userSubjectPersons).set({ church_tax_pct: p.church_tax_pct }).where(eq(userSubjectPersons.id, person.id));
    return { role: p.role, church_tax_pct: p.church_tax_pct };
  },
);
