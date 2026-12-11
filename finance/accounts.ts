/**
 * Account endpoints — CRUD plus ACL-filtered reads.
 *
 * Two permission layers apply:
 *
 *   - Module-level: `finance.view` to see anything, `finance.accounts
 *     .manage` to mutate. `finance.admin` bypasses the ACL filter.
 *   - Row-level (reads only): a non-admin user sees an account only
 *     if a row in finance_account_access ties their user_id to that
 *     account (any level ≥ 'read'). The ACL table is administered
 *     via account-access.ts.
 *
 * Architecture: documentation/finance-data-model.md §5 (permissions) and
 * documentation/finance-frontend.md §4.7 (ACL semantics).
 */

import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, count, eq, inArray } from "drizzle-orm";

import { requirePermission } from "../user/auth-handler";
import db from "../db/database";
import {
  financeAccount,
  financeAccountAccess,
  financeAccountKindEnum,
  financeAccountType,
  financeBankcontact,
  financeCurrency,
  financeTransaction,
} from "../db/schema";

import { holderFor } from "./exemption-order-access";

console.log("[boot] finance/accounts.ts: all imports resolved");

// -----------------------------------------------------------------------
// DTO shape
// -----------------------------------------------------------------------

interface AccountView {
  id: number;
  /** null for manual accounts (not linked to a bankcontact). */
  bankcontact_id: number | null;
  /** null when bankcontact_id is null; empty string when the link
   *  references a bankcontact the caller can't read (shouldn't
   *  happen in practice — list ops filter beforehand). */
  bankcontact_name: string | null;
  /** lib-fints account number on the linked bank-side account, null
   *  for manual accounts. */
  fints_account_number: string | null;
  type_kind: string;
  type_label: string;
  currency_code: string;
  currency_symbol: string;
  iban: string | null;
  account_number: string;
  label: string;
  /** Interest rate entered by hand in basis points (225 = 2.25 %); null when none. */
  interest_rate_bp: number | null;
  interest_rate_note: string | null;
  /** Who holds the account, as the caller reads it: `self`, `spouse` or
   *  `joint` (Gemeinschaftskonto); null = not said. A single exemption
   *  order covers only its holder's accounts, a joint one all of them. */
  holder: "self" | "spouse" | "joint" | null;
  /** Bank of a manual account (no bank connection); null when not given. */
  bank_name: string | null;
  /** Interest expected for a year, in cents, entered by hand. */
  expected_interest_cents: number | null;
  /** Non-null when the account was closed. Closed accounts reject new
   *  bookings (manual + sync) but stay visible for historical access. */
  closed_at: string | null;
  created_at: string | null;
  /** Number of users with an entry in finance_account_access for this
   *  account. 0 means "not yet assigned to anyone" — useful for the
   *  AccountAssignmentView selector and the post-import workflow.
   *  Always populated; admins see 0 even if they themselves bypass
   *  the ACL because they're not enrolled. */
  access_count: number;
}

interface ListResponse {
  items: AccountView[];
}

type AccountRow = typeof financeAccount.$inferSelect;
type BankcontactRow = typeof financeBankcontact.$inferSelect;
type TypeRow = typeof financeAccountType.$inferSelect;
type CurrencyRow = typeof financeCurrency.$inferSelect;

/** Join-aware row projector. The four refs are looked up once and
 * reused across rows so we don't emit N+1 queries. bankcontact is
 * null for manual accounts. */
function toView(
  row: AccountRow,
  bankcontact: BankcontactRow | null,
  type: TypeRow,
  currency: CurrencyRow,
  accessCount: number,
  viewerId: number,
): AccountView {
  return {
    id: row.id,
    bankcontact_id: row.bankcontact_id,
    bankcontact_name: bankcontact?.name ?? null,
    fints_account_number: row.fints_account_number,
    type_kind: type.kind,
    type_label: type.label,
    currency_code: currency.code,
    currency_symbol: currency.symbol,
    iban: row.iban,
    account_number: row.account_number,
    label: row.label,
    interest_rate_bp: row.interest_rate_bp,
    interest_rate_note: row.interest_rate_note,
    holder: holderFor(row.holder, row.holder_set_by, viewerId),
    bank_name: row.bank_name,
    expected_interest_cents: row.expected_interest_cents,
    closed_at: row.closed_at,
    created_at: row.created_at,
    access_count: accessCount,
  };
}

function hasAdmin(auth: { permissions: string[] }): boolean {
  return auth.permissions.includes("finance.admin");
}

// -----------------------------------------------------------------------
// List (ACL-filtered)
// -----------------------------------------------------------------------

export const listAccounts = api(
  {
    expose: true,
    method: "GET",
    path: "/finance/accounts",
    auth: true,
  },
  async (): Promise<ListResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    const userId = Number(auth.userID);

    // Fetch either all rows (admin) or only rows visible via ACL.
    let rows: AccountRow[];
    if (hasAdmin(auth)) {
      rows = await db.select().from(financeAccount);
    } else {
      rows = await db
        .select({
          id: financeAccount.id,
          bankcontact_id: financeAccount.bankcontact_id,
          fints_account_number: financeAccount.fints_account_number,
          type_id: financeAccount.type_id,
          currency_code: financeAccount.currency_code,
          iban: financeAccount.iban,
          account_number: financeAccount.account_number,
          label: financeAccount.label,
          interest_rate_bp: financeAccount.interest_rate_bp,
          interest_rate_note: financeAccount.interest_rate_note,
          holder: financeAccount.holder,
          holder_set_by: financeAccount.holder_set_by,
          bank_name: financeAccount.bank_name,
          expected_interest_cents: financeAccount.expected_interest_cents,
          closed_at: financeAccount.closed_at,
          watch_from: financeAccount.watch_from,
          created_at: financeAccount.created_at,
        })
        .from(financeAccount)
        .innerJoin(
          financeAccountAccess,
          and(
            eq(financeAccountAccess.account_id, financeAccount.id),
            eq(financeAccountAccess.user_id, userId),
          ),
        );
    }
    if (rows.length === 0) return { items: [] };

    // Batch-load the three lookup dimensions.
    const bcIds = rows
      .map((r) => r.bankcontact_id)
      .filter((id): id is number => id !== null);
    const typeIds = [...new Set(rows.map((r) => r.type_id))];
    const currencyCodes = [...new Set(rows.map((r) => r.currency_code))];

    const accountIds = rows.map((r) => r.id);
    const [bankcontacts, types, currencies, accessCounts] = await Promise.all([
      bcIds.length > 0
        ? db
            .select()
            .from(financeBankcontact)
            .where(inArray(financeBankcontact.id, [...new Set(bcIds)]))
        : Promise.resolve([] as BankcontactRow[]),
      db.select().from(financeAccountType).where(inArray(financeAccountType.id, typeIds)),
      db.select().from(financeCurrency).where(inArray(financeCurrency.code, currencyCodes)),
      db
        .select({
          account_id: financeAccountAccess.account_id,
          n: count(),
        })
        .from(financeAccountAccess)
        .where(inArray(financeAccountAccess.account_id, accountIds))
        .groupBy(financeAccountAccess.account_id),
    ]);

    const bcById = new Map(bankcontacts.map((b) => [b.id, b]));
    const typeById = new Map(types.map((t) => [t.id, t]));
    const currByCode = new Map(currencies.map((c) => [c.code, c]));
    const countByAccount = new Map(accessCounts.map((r) => [r.account_id, r.n]));

    return {
      items: rows.map((r) =>
        toView(
          r,
          r.bankcontact_id !== null ? bcById.get(r.bankcontact_id) ?? null : null,
          typeById.get(r.type_id)!,
          currByCode.get(r.currency_code)!,
          countByAccount.get(r.id) ?? 0,
          userId,
        ),
      ),
    };
  },
);

// -----------------------------------------------------------------------
// Get by id (ACL-enforced)
// -----------------------------------------------------------------------

interface IdParams {
  id: number;
}

export const getAccount = api(
  {
    expose: true,
    method: "GET",
    path: "/finance/accounts/:id",
    auth: true,
  },
  async ({ id }: IdParams): Promise<AccountView> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");

    const row = await loadAccount(id);
    if (!hasAdmin(auth)) {
      await assertAclRead(id, Number(auth.userID));
    }
    const [bc, type, curr, accessCount] = await Promise.all([
      row.bankcontact_id !== null
        ? loadBankcontact(row.bankcontact_id)
        : Promise.resolve(null),
      loadType(row.type_id),
      loadCurrency(row.currency_code),
      countAccessForAccount(row.id),
    ]);
    return toView(row, bc, type, curr, accessCount, Number(auth.userID));
  },
);

async function countAccessForAccount(accountId: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(financeAccountAccess)
    .where(eq(financeAccountAccess.account_id, accountId));
  return row?.n ?? 0;
}

// -----------------------------------------------------------------------
// Create (finance.accounts.manage)
// -----------------------------------------------------------------------

interface CreateParams {
  /** Optional. Omit for a manual account; set to link to a bankcontact
   *  right on creation (rare — the usual path is create manual, then
   *  POST /finance/accounts/:id/link). */
  bankcontact_id?: number;
  /** Required iff bankcontact_id is set — picks the bank-side account
   *  this fk-encore account mirrors. */
  fints_account_number?: string;
  type_kind: string;
  currency_code: string;
  iban?: string;
  account_number: string;
  label: string;
}

export const createAccount = api(
  {
    expose: true,
    method: "POST",
    path: "/finance/accounts",
    auth: true,
  },
  async (p: CreateParams): Promise<AccountView> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.accounts.manage");

    if (p.bankcontact_id !== undefined) {
      await loadBankcontact(p.bankcontact_id); // 404 if missing
      if (!p.fints_account_number?.trim()) {
        throw APIError.invalidArgument(
          "fints_account_number required when bankcontact_id is set",
        );
      }
    }
    if (!(financeAccountKindEnum.enumValues as readonly string[]).includes(p.type_kind)) {
      throw APIError.invalidArgument(`unknown account type '${p.type_kind}'`);
    }
    const [type] = await db
      .select()
      .from(financeAccountType)
      .where(eq(financeAccountType.kind, p.type_kind as any))
      .limit(1);
    if (!type) {
      throw APIError.invalidArgument(`unknown account type '${p.type_kind}'`);
    }
    const [currency] = await db
      .select()
      .from(financeCurrency)
      .where(eq(financeCurrency.code, p.currency_code))
      .limit(1);
    if (!currency) {
      throw APIError.invalidArgument(
        `unknown currency '${p.currency_code}'`,
      );
    }
    if (!p.account_number?.trim()) {
      throw APIError.invalidArgument("account_number required");
    }
    if (!p.label?.trim()) {
      throw APIError.invalidArgument("label required");
    }

    const [row] = await db
      .insert(financeAccount)
      .values({
        bankcontact_id: p.bankcontact_id ?? null,
        fints_account_number: p.fints_account_number?.trim() || null,
        type_id: type.id,
        currency_code: currency.code,
        iban: p.iban?.trim() || null,
        account_number: p.account_number.trim(),
        label: p.label.trim(),
      })
      .returning();

    // Give the creator write access so their own manual accounts are
    // visible immediately (non-admin callers need an ACL row). Admins
    // bypass ACL anyway but an extra row doesn't hurt.
    await db
      .insert(financeAccountAccess)
      .values({
        account_id: row.id,
        user_id: Number(auth.userID),
        level: "write",
      })
      .onConflictDoNothing({
        target: [
          financeAccountAccess.account_id,
          financeAccountAccess.user_id,
        ],
      });

    const bc = row.bankcontact_id !== null
      ? await loadBankcontact(row.bankcontact_id)
      : null;
    // Newly created — no ACL entries yet by definition.
    return toView(row, bc, type, currency, 0, Number(auth.userID));
  },
);

// -----------------------------------------------------------------------
// Patch (finance.accounts.manage — Stammdaten + close/reopen via closed_at)
// -----------------------------------------------------------------------

interface PatchParams {
  id: number;
  label?: string;
  iban?: string | null;
  /** Toggle close-state by patching this field:
   *  - ISO-8601 timestamp → close as of that moment (sync + manual
   *    bookings refused from then on)
   *  - null → reopen
   *  - undefined / omitted → leave the close-state untouched */
  closed_at?: string | null;
  type_kind?: string;
  currency_code?: string;
  account_number?: string;
  /** Interest rate in basis points (1–2000); null removes it. */
  interest_rate_bp?: number | null;
  interest_rate_note?: string | null;
  /** Who holds the account (as the caller sees it); null clears it. */
  holder?: "self" | "spouse" | "joint" | null;
  /** Bank of a manual account; null or empty clears it. */
  bank_name?: string | null;
  /** Interest expected for a year in cents (0–10 000 000); null removes it. */
  expected_interest_cents?: number | null;
}

export const updateAccount = api(
  {
    expose: true,
    method: "PATCH",
    path: "/finance/accounts/:id",
    auth: true,
  },
  async (p: PatchParams): Promise<AccountView> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.accounts.manage");

    const existing = await loadAccount(p.id);
    const patch: Partial<typeof financeAccount.$inferInsert> = {};

    if (p.label !== undefined) {
      if (!p.label.trim()) {
        throw APIError.invalidArgument("label cannot be empty");
      }
      patch.label = p.label.trim();
    }

    if (p.iban !== undefined) {
      patch.iban = p.iban === null ? null : p.iban.trim() || null;
    }

    if (p.closed_at !== undefined) {
      if (p.closed_at === null) {
        patch.closed_at = null;
      } else {
        const ts = new Date(p.closed_at);
        if (Number.isNaN(ts.getTime())) {
          throw APIError.invalidArgument(
            `closed_at must be an ISO-8601 timestamp, got '${p.closed_at}'`,
          );
        }
        patch.closed_at = ts.toISOString();
      }
    }

    if (p.account_number !== undefined) {
      if (!p.account_number.trim()) {
        throw APIError.invalidArgument("account_number cannot be empty");
      }
      patch.account_number = p.account_number.trim();
    }

    if (p.type_kind !== undefined) {
      if (
        !(financeAccountKindEnum.enumValues as readonly string[]).includes(p.type_kind)
      ) {
        throw APIError.invalidArgument(`unknown account type '${p.type_kind}'`);
      }
      const [type] = await db
        .select()
        .from(financeAccountType)
        .where(eq(financeAccountType.kind, p.type_kind as any))
        .limit(1);
      if (!type) {
        throw APIError.invalidArgument(`unknown account type '${p.type_kind}'`);
      }
      patch.type_id = type.id;
    }

    if (p.currency_code !== undefined) {
      const [currency] = await db
        .select()
        .from(financeCurrency)
        .where(eq(financeCurrency.code, p.currency_code))
        .limit(1);
      if (!currency) {
        throw APIError.invalidArgument(`unknown currency '${p.currency_code}'`);
      }
      patch.currency_code = currency.code;
    }

    if (p.interest_rate_bp !== undefined) {
      if (p.interest_rate_bp !== null && (!Number.isInteger(p.interest_rate_bp) || p.interest_rate_bp <= 0 || p.interest_rate_bp > 2000)) {
        throw APIError.invalidArgument("interest_rate_bp must be a whole number between 1 and 2000");
      }
      patch.interest_rate_bp = p.interest_rate_bp;
    }
    if (p.interest_rate_note !== undefined) {
      patch.interest_rate_note = p.interest_rate_note === null ? null : p.interest_rate_note.trim() || null;
    }
    if (p.holder !== undefined) {
      if (p.holder !== null && !["self", "spouse", "joint"].includes(p.holder)) {
        throw APIError.invalidArgument("holder must be self, spouse, joint or null");
      }
      patch.holder = p.holder;
      patch.holder_set_by = p.holder === null ? null : Number(auth.userID);
    }
    if (p.bank_name !== undefined) {
      patch.bank_name = p.bank_name === null ? null : p.bank_name.trim() || null;
    }
    if (p.expected_interest_cents !== undefined) {
      const v = p.expected_interest_cents;
      if (v !== null && (!Number.isInteger(v) || v < 0 || v > 10_000_000)) {
        throw APIError.invalidArgument("expected_interest_cents must be a whole number between 0 and 10000000");
      }
      patch.expected_interest_cents = v;
    }

    if (Object.keys(patch).length === 0) {
      throw APIError.invalidArgument("no fields to update");
    }

    const [row] = await db
      .update(financeAccount)
      .set(patch)
      .where(eq(financeAccount.id, p.id))
      .returning();

    const [bc, type, curr, accessCount] = await Promise.all([
      row.bankcontact_id !== null
        ? loadBankcontact(row.bankcontact_id)
        : Promise.resolve(null),
      loadType(row.type_id),
      loadCurrency(row.currency_code),
      countAccessForAccount(row.id),
    ]);
    void existing;
    return toView(row, bc, type, curr, accessCount, Number(auth.userID));
  },
);

// -----------------------------------------------------------------------
// Link / Unlink with a bankcontact
// -----------------------------------------------------------------------
//
// The new primary flow is: create a manual finance_account (no
// bankcontact), then link it to a bank-side account the user picked
// from a probe / sync. Unlink flips it back to manual — transactions
// and balances stay, only bankcontact_id + fints_account_number are
// cleared.

interface LinkParams {
  id: number;
  bankcontact_id: number;
  fints_account_number: string;
}

export const linkAccount = api(
  {
    expose: true,
    method: "POST",
    path: "/finance/accounts/:id/link",
    auth: true,
  },
  async (p: LinkParams): Promise<AccountView> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.accounts.manage");

    if (!p.fints_account_number?.trim()) {
      throw APIError.invalidArgument("fints_account_number required");
    }
    const account = await loadAccount(p.id);
    await loadBankcontact(p.bankcontact_id);

    // Ensure the unique (bankcontact_id, fints_account_number, type_id)
    // slot is free. A conflict means another fk-encore account of the
    // same type is already linked to this bank-side account.
    const fn = p.fints_account_number.trim();
    const existing = await db
      .select({ id: financeAccount.id })
      .from(financeAccount)
      .where(
        and(
          eq(financeAccount.bankcontact_id, p.bankcontact_id),
          eq(financeAccount.fints_account_number, fn),
          eq(financeAccount.type_id, account.type_id),
        ),
      )
      .limit(1);
    if (existing.length > 0 && existing[0].id !== p.id) {
      throw APIError.alreadyExists(
        `bank account already linked to finance_account ${existing[0].id}`,
      );
    }

    const [row] = await db
      .update(financeAccount)
      .set({
        bankcontact_id: p.bankcontact_id,
        fints_account_number: fn,
      })
      .where(eq(financeAccount.id, p.id))
      .returning();
    void account;

    const [bc, type, curr, accessCount] = await Promise.all([
      loadBankcontact(row.bankcontact_id!),
      loadType(row.type_id),
      loadCurrency(row.currency_code),
      countAccessForAccount(row.id),
    ]);
    return toView(row, bc, type, curr, accessCount, Number(auth.userID));
  },
);

interface UnlinkParams {
  id: number;
}

export const unlinkAccount = api(
  {
    expose: true,
    method: "POST",
    path: "/finance/accounts/:id/unlink",
    auth: true,
  },
  async ({ id }: UnlinkParams): Promise<AccountView> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.accounts.manage");
    await loadAccount(id);

    const [row] = await db
      .update(financeAccount)
      .set({ bankcontact_id: null, fints_account_number: null })
      .where(eq(financeAccount.id, id))
      .returning();

    const [type, curr, accessCount] = await Promise.all([
      loadType(row.type_id),
      loadCurrency(row.currency_code),
      countAccessForAccount(row.id),
    ]);
    return toView(row, null, type, curr, accessCount, Number(auth.userID));
  },
);

// -----------------------------------------------------------------------
// Close-state helper
// -----------------------------------------------------------------------
//
// Closing/reopening is folded into PATCH (set `closed_at`). This helper
// is what the sync and manual-booking paths use to fast-skip a closed
// account before writing.

/**
 * True if the given account exists and has been closed. Sync and
 * insert paths call this before writing so a closed account stays
 * truly read-only.
 */
export async function isAccountClosed(id: number): Promise<boolean> {
  const [row] = await db
    .select({ closed_at: financeAccount.closed_at })
    .from(financeAccount)
    .where(eq(financeAccount.id, id))
    .limit(1);
  return row?.closed_at != null;
}

// -----------------------------------------------------------------------
// Delete
// -----------------------------------------------------------------------
//
// Hard-delete a single account and everything downstream of it:
//   finance_transaction          (explicit; FK RESTRICT blocks otherwise)
//   finance_transaction_embedding (cascades from transaction)
//   finance_tag_transaction       (cascades from transaction)
//   finance_account_balance       (cascades from account)
//   finance_account_access        (cascades from account)
//
// The RESTRICT edge on transaction → account exists so a stray UI
// click can't nuke years of bookings; this endpoint is the explicit
// opt-in. The UI must show a summary + confirm before hitting it.

interface DeleteAccountParams {
  id: number;
}

interface DeleteAccountResponse {
  deleted: true;
  transactions_deleted: number;
  balances_deleted: number;
}

export const deleteAccount = api(
  {
    expose: true,
    method: "DELETE",
    path: "/finance/accounts/:id",
    auth: true,
  },
  async ({ id }: DeleteAccountParams): Promise<DeleteAccountResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.accounts.manage");
    await loadAccount(id);

    // Count before delete so the caller gets a useful summary.
    const txRows = await db
      .select({ id: financeTransaction.id })
      .from(financeTransaction)
      .where(eq(financeTransaction.account_id, id));
    const txCount = txRows.length;

    // Delete transactions first — embedding + tag_transaction cascade.
    await db
      .delete(financeTransaction)
      .where(eq(financeTransaction.account_id, id));

    // Delete the account — balance + access cascade.
    await db.delete(financeAccount).where(eq(financeAccount.id, id));

    return {
      deleted: true,
      transactions_deleted: txCount,
      balances_deleted: 0, // cascaded; exact count not tracked
    };
  },
);

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

async function loadAccount(id: number): Promise<AccountRow> {
  const [row] = await db
    .select()
    .from(financeAccount)
    .where(eq(financeAccount.id, id))
    .limit(1);
  if (!row) throw APIError.notFound(`account ${id} not found`);
  return row;
}

async function loadBankcontact(id: number): Promise<BankcontactRow> {
  const [row] = await db
    .select()
    .from(financeBankcontact)
    .where(eq(financeBankcontact.id, id))
    .limit(1);
  if (!row) throw APIError.notFound(`bankcontact ${id} not found`);
  return row;
}

async function loadType(id: number): Promise<TypeRow> {
  const [row] = await db
    .select()
    .from(financeAccountType)
    .where(eq(financeAccountType.id, id))
    .limit(1);
  if (!row) throw APIError.internal(`finance_account_type ${id} missing`);
  return row;
}

async function loadCurrency(code: string): Promise<CurrencyRow> {
  const [row] = await db
    .select()
    .from(financeCurrency)
    .where(eq(financeCurrency.code, code))
    .limit(1);
  if (!row) throw APIError.internal(`finance_currency ${code} missing`);
  return row;
}

async function assertAclRead(accountId: number, userId: number): Promise<void> {
  const [row] = await db
    .select({ user_id: financeAccountAccess.user_id })
    .from(financeAccountAccess)
    .where(
      and(
        eq(financeAccountAccess.account_id, accountId),
        eq(financeAccountAccess.user_id, userId),
      ),
    )
    .limit(1);
  if (!row) {
    // Mirror the 404 from missing accounts so callers can't enumerate
    // existence of accounts they don't have access to.
    throw APIError.notFound(`account ${accountId} not found`);
  }
}
