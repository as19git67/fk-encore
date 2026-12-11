/**
 * Expected capital income per bank against its exemption order
 * (documentation/plans/freistellungsauftraege.md, stage 3, issue #1549):
 * `GET /finance/exemption-orders/forecast?year=`.
 *
 * The banks are those of the caller's orders valid in the year, with the
 * accounts listed on each order, plus the caller's own accounts that no
 * order lists, grouped by their bank. Per bank: interest realised (bookings
 * first, statement readings without a booking second) and projected
 * (balance × rate × the rest of the year), the depots' dividends, realised
 * gains and taxable income from the FIFO tax figures, dividends still
 * expected, and the taxes withheld so far — each with its sources. The
 * figures are computed in finance/capital-income.ts.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { loadUserGroupIds } from "../lib/household";
import { holderFor, visibleOrdersWhere } from "./exemption-order-access";

import db from "../db/database";
import {
  documents,
  financeAccount,
  financeAccountBalance,
  financeAccountType,
  financeBankcontact,
  financeExemptionOrder,
  financeExemptionOrderAccount,
  financeInterestReading,
  financeQuoteSymbol,
  financeTransaction,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { ownFinanceAccountIds, readableFinanceAccountIds } from "./account-acl";
import {
  bankForecast,
  expectedDividends,
  projectAccounts,
  realisedInterest,
  type CashAccountIn,
  type DividendEvent,
  type IncomeSource,
  type InterestBookingIn,
  type InterestReadingIn,
} from "./capital-income";
import { validIn } from "./exemption-summary";
import { openLotTotals, walkFifo } from "./fifo";
import { INTEREST_BOOKING_PATTERN } from "./interest-statement-extract";
import { loadTransactions, positionKey } from "./portfolio";
import { euroInputs } from "./portfolio-fx";
import { buildTaxYears, incomeBeforeTax, type TaxTx } from "./portfolio-tax-calc";
import { loadTaxParts } from "./portfolio-tax";
import { securityIdentity } from "./security-identity";

export interface ForecastSource {
  kind: string;
  id: number | null;
  account_id: number;
  account_label: string;
  date: string | null;
  amount_cents: number;
  document_id: number | null;
  reading_id: number | null;
  label: string | null;
}

export interface ForecastAccount {
  account_id: number;
  label: string;
  kind: "cash" | "depot";
  balance_cents: number | null;
  balance_as_of: string | null;
  rate_bp: number | null;
  /** "reading" | "manual" | null */
  rate_source: string | null;
  rate_reading_id: number | null;
  interest_rate_note: string | null;
  projected_cents: number;
  /** Interest expected for the year by hand, when the projection comes from it. */
  expected_interest_cents: number | null;
  /** Who holds the account, as the caller reads it; null = not said. */
  holder: "self" | "spouse" | "joint" | null;
  incomplete: boolean;
}

export interface BankForecastView {
  bank_name: string;
  has_order: boolean;
  order_cents: number | null;
  accounts: ForecastAccount[];
  interest_cents: number;
  interest_projected_cents: number;
  dividends_cents: number;
  dividends_expected_cents: number;
  gains_net_cents: number;
  depot_taxable_cents: number;
  accumulation_tax_cents: number;
  realised_cents: number;
  expected_cents: number;
  total_cents: number;
  tax_withheld_cents: number;
  /** Order minus expected total; negative = tax will be withheld. Null without an order. */
  headroom_cents: number | null;
  incomplete: boolean;
  notes: string[];
  sources: ForecastSource[];
}

export interface ForecastResponse {
  year: number;
  as_of: string;
  banks: BankForecastView[];
  realised_cents: number;
  expected_cents: number;
  total_cents: number;
  order_cents: number;
  /** Depot amounts in another currency without an ECB rate. */
  fx_missing: number;
}

const cents = (n: number) => Math.round(n * 100);
const today = () => new Date().toISOString().slice(0, 10);

interface Bank {
  bank_name: string;
  has_order: boolean;
  order: number;
  accountIds: Set<number>;
}

interface AccountRow {
  id: number;
  label: string;
  kind: string;
  currency_code: string;
  bank: string | null;
  interest_rate_bp: number | null;
  interest_rate_note: string | null;
  bank_name: string | null;
  expected_interest_cents: number | null;
  holder: string | null;
  holder_set_by: number | null;
}

export const getCapitalIncomeForecast = api(
  { expose: true, method: "GET", path: "/finance/exemption-orders/forecast", auth: true },
  async ({ year: y }: { year?: Query<number> }): Promise<ForecastResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    const userId = Number(auth.userID);
    const asOf = today();
    const year = y ?? Number(asOf.slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw APIError.invalidArgument("year must be between 2000 and 2100");

    // ── banks and their accounts ────────────────────────────────────────
    const readable = await readableFinanceAccountIds(auth);
    const mayRead = (id: number) => readable === null || readable.includes(id);
    const orders = (
      await db.select().from(financeExemptionOrder).where(visibleOrdersWhere(userId, await loadUserGroupIds(userId)))
    ).filter((o) => validIn(o, year));
    const links = orders.length
      ? await db
          .select()
          .from(financeExemptionOrderAccount)
          .where(inArray(financeExemptionOrderAccount.order_id, orders.map((o) => o.id)))
      : [];
    const banks = new Map<string, Bank>();
    const bankOf = (name: string, hasOrder: boolean): Bank => {
      const key = name.trim().toLowerCase();
      let b = banks.get(key);
      if (!b) {
        b = { bank_name: name.trim(), has_order: hasOrder, order: 0, accountIds: new Set() };
        banks.set(key, b);
      }
      return b;
    };
    for (const o of orders) {
      const b = bankOf(o.bank_name, true);
      b.order += o.amount_cents / 100;
      for (const l of links) if (l.order_id === o.id && mayRead(l.account_id)) b.accountIds.add(l.account_id);
    }
    const ordered = new Set([...banks.values()].flatMap((b) => [...b.accountIds]));
    const own = await ownFinanceAccountIds(auth);
    const allIds = [...new Set([...ordered, ...own])];
    const accountRows: AccountRow[] = allIds.length
      ? await db
          .select({
            id: financeAccount.id,
            label: financeAccount.label,
            kind: financeAccountType.kind,
            currency_code: financeAccount.currency_code,
            bank: financeBankcontact.name,
            interest_rate_bp: financeAccount.interest_rate_bp,
            interest_rate_note: financeAccount.interest_rate_note,
            bank_name: financeAccount.bank_name,
            expected_interest_cents: financeAccount.expected_interest_cents,
            holder: financeAccount.holder,
            holder_set_by: financeAccount.holder_set_by,
          })
          .from(financeAccount)
          .innerJoin(financeAccountType, eq(financeAccountType.id, financeAccount.type_id))
          .leftJoin(financeBankcontact, eq(financeBankcontact.id, financeAccount.bankcontact_id))
          .where(inArray(financeAccount.id, allIds))
      : [];
    const accountById = new Map(accountRows.map((a) => [a.id, a]));
    // Own accounts no order lists: grouped by their bank, kept only when they show income.
    const loose = new Map<string, Bank>();
    for (const a of accountRows) {
      if (ordered.has(a.id) || a.kind === "kredit" || a.kind === "kreditkarte" || a.kind === "bargeld") continue;
      const name = a.bank ?? a.bank_name ?? a.label;
      const key = `loose:${name.toLowerCase()}`;
      const b = loose.get(key) ?? { bank_name: name, has_order: false, order: 0, accountIds: new Set<number>() };
      b.accountIds.add(a.id);
      loose.set(key, b);
    }

    const allBanks = [...banks.values(), ...loose.values()];
    const accountIds = [...new Set(allBanks.flatMap((b) => [...b.accountIds]))];
    const cashIds = accountIds.filter((id) => accountById.get(id)?.kind !== "depot");
    const depotIds = accountIds.filter((id) => accountById.get(id)?.kind === "depot");

    // ── interest: bookings, readings, balances ─────────────────────────
    const bookings: InterestBookingIn[] = cashIds.length
      ? (
          await db
            .select({
              id: financeTransaction.id,
              account_id: financeTransaction.account_id,
              date: financeTransaction.booking_date,
              amount: financeTransaction.amount,
            })
            .from(financeTransaction)
            .where(
              and(
                inArray(financeTransaction.account_id, cashIds),
                gte(financeTransaction.booking_date, `${year}-01-01`),
                lt(financeTransaction.booking_date, `${year + 1}-01-01`),
                sql`${financeTransaction.amount} > 0`,
                or(
                  sql`upper(${financeTransaction.transaction_code}) = 'INTR'`,
                  sql`${financeTransaction.purpose} ~* ${INTEREST_BOOKING_PATTERN}`,
                  sql`${financeTransaction.entry_text} ~* ${INTEREST_BOOKING_PATTERN}`,
                ),
              ),
            )
        ).map((b) => ({ ...b, amount: Number(b.amount) }))
      : [];
    const readings: InterestReadingIn[] = cashIds.length
      ? (
          await db
            .select({
              id: financeInterestReading.id,
              account_id: financeInterestReading.account_id,
              document_id: financeInterestReading.document_id,
              period_to: financeInterestReading.period_to,
              doc_date: documents.doc_date,
              interest_cents: financeInterestReading.interest_cents,
              tax_cents: financeInterestReading.tax_withheld_cents,
              rate_bp: financeInterestReading.rate_bp,
              transaction_id: financeInterestReading.transaction_id,
              status: financeInterestReading.status,
            })
            .from(financeInterestReading)
            .innerJoin(documents, eq(documents.id, financeInterestReading.document_id))
            .where(and(inArray(financeInterestReading.account_id, cashIds), ne(financeInterestReading.status, "rejected")))
        ).map((r) => ({
          ...r,
          interest: r.interest_cents / 100,
          tax: r.tax_cents === null ? null : r.tax_cents / 100,
        }))
      : [];
    // A booking a reading matched in another year is not this year's bare booking either.
    const linkedElsewhere = new Set(readings.map((r) => r.transaction_id).filter((x): x is number => x !== null));
    const bareBookings = bookings.filter(
      (b) => !linkedElsewhere.has(b.id) || readings.some((r) => r.transaction_id === b.id),
    );
    const balances = cashIds.length
      ? await db
          .selectDistinctOn([financeAccountBalance.account_id], {
            account_id: financeAccountBalance.account_id,
            as_of: financeAccountBalance.as_of,
            balance: financeAccountBalance.balance,
          })
          .from(financeAccountBalance)
          .where(inArray(financeAccountBalance.account_id, cashIds))
          .orderBy(financeAccountBalance.account_id, sql`${financeAccountBalance.as_of} desc`)
      : [];
    const balanceOf = new Map(balances.map((b) => [b.account_id, b]));

    // ── depots: FIFO tax figures per bank, dividends, holdings ─────────
    const identity = await securityIdentity();
    const depotRows = depotIds.map((id) => ({ id, currency_code: accountById.get(id)!.currency_code }));
    const { txs, missing } = await euroInputs(depotRows, [], await loadTransactions(depotIds, identity));
    const taxTxs: TaxTx[] = [];
    for (const t of txs) {
      const key = positionKey(t);
      if (key) taxTxs.push({ ...t, key });
    }
    const keys = [...new Set(taxTxs.map((t) => t.key))];
    const kinds = keys.length
      ? await db
          .select({ key: financeQuoteSymbol.position_key, kind: financeQuoteSymbol.security_type })
          .from(financeQuoteSymbol)
          .where(inArray(financeQuoteSymbol.position_key, keys))
      : [];
    const kindByKey = new Map(kinds.map((k) => [k.key, k.kind]));
    const taxParts = await loadTaxParts(
      taxTxs.filter((t) => (t.tax !== null && Number(t.tax) !== 0) || t.kind === "tax").map((t) => t.id),
    );
    const dividends: DividendEvent[] = [];
    for (const t of taxTxs) {
      if (t.kind !== "dividend") continue;
      const amount = incomeBeforeTax(t);
      if (amount === null) continue;
      dividends.push({ id: t.id, account_id: t.account_id, key: t.key, name: t.name, date: t.executed_at.slice(0, 10), amount });
    }
    const held = new Set<string>();
    const byAccountKey = new Map<string, TaxTx[]>();
    for (const t of taxTxs) {
      const k = `${t.account_id}|${t.key}`;
      byAccountKey.set(k, [...(byAccountKey.get(k) ?? []), t]);
    }
    for (const [k, list] of byAccountKey) {
      const depot = walkFifo(list).depots.get(list[0].account_id);
      if (depot && (depot.unknownQuantity || openLotTotals(depot).quantity > 1e-9)) held.add(k);
    }

    // ── per bank ───────────────────────────────────────────────────────
    const labelOf = (id: number) => accountById.get(id)?.label ?? "";
    const holderOf = (id: number) => {
      const a = accountById.get(id);
      return a ? holderFor(a.holder, a.holder_set_by, userId) : null;
    };
    const out: BankForecastView[] = [];
    for (const b of allBanks) {
      const ids = b.accountIds;
      const notes: string[] = [];
      const cash: CashAccountIn[] = [...ids]
        .map((id) => accountById.get(id))
        .filter((a): a is AccountRow => !!a && a.kind !== "depot")
        .map((a) => {
          const bal = balanceOf.get(a.id);
          return {
            id: a.id,
            label: a.label,
            balance: bal ? Number(bal.balance) : null,
            balance_as_of: bal ? bal.as_of.slice(0, 10) : null,
            manual_rate_bp: a.interest_rate_bp,
            estimate: a.expected_interest_cents === null ? null : a.expected_interest_cents / 100,
          };
        });
      const interest = realisedInterest(ids, year, bareBookings, readings);
      const projections = projectAccounts(cash, readings, interest.sources, asOf, year);

      const bankDepots = [...ids].filter((id) => accountById.get(id)?.kind === "depot");
      let depot = null;
      const depotSources: IncomeSource[] = [];
      let expected: IncomeSource[] = [];
      if (bankDepots.length > 0) {
        const set = new Set(bankDepots);
        const f = buildTaxYears(taxTxs.filter((t) => set.has(t.account_id)), kindByKey, taxParts).find((x) => x.year === year);
        depot = f
          ? {
              dividends: f.income,
              gains_net: f.pots.stock.gains - f.pots.stock.losses + f.pots.other.gains - f.pots.other.losses,
              taxable: f.taxable,
              taxes: f.taxes_total,
              accumulation_tax: f.accumulation_tax,
              complete: f.complete,
            }
          : { dividends: 0, gains_net: 0, taxable: 0, taxes: 0, accumulation_tax: 0, complete: true };
        for (const d of dividends) {
          if (set.has(d.account_id) && Number(d.date.slice(0, 4)) === year) {
            depotSources.push({ kind: "dividend", id: d.id, account_id: d.account_id, date: d.date, amount: d.amount, label: d.name ?? d.key });
          }
        }
        for (const s of f?.sales ?? []) {
          if (s.gain !== null) {
            depotSources.push({ kind: "sale", id: s.transaction_id, account_id: s.account_id, date: s.executed_at, amount: s.gain, label: s.name ?? s.key });
          }
        }
        const mine = dividends.filter((d) => set.has(d.account_id));
        expected = expectedDividends(
          mine.filter((d) => Number(d.date.slice(0, 4)) === year - 1),
          mine.filter((d) => Number(d.date.slice(0, 4)) === year),
          held,
          asOf,
          year,
        );
        if (depot.accumulation_tax > 0) {
          notes.push("Auf thesaurierende Fonds wurde Steuer einbehalten; die Vorabpauschale selbst steht nicht in den Belegen und fehlt in der Summe.");
        }
      }
      const fc = bankForecast({
        interest: interest.total,
        interest_tax: interest.tax,
        projected: projections,
        expected_dividends: expected,
        depot,
        order: b.has_order ? b.order : null,
      });
      if (projections.some((p) => p.incomplete)) {
        notes.push("Für ein verzinstes Konto fehlt der Zinssatz oder der Kontostand (oder die erwarteten Zinsen von Hand); die Prognose ist unvollständig.");
      }
      if (depot && !depot.complete) notes.push("Nicht jeder Verkauf oder jede Ausschüttung hat einen bekannten Betrag.");
      if (!b.has_order && fc.total <= 0) continue;

      const projectionSources: IncomeSource[] = projections
        .filter((p) => p.projected > 0)
        .map((p) => ({
          kind: "projection",
          id: null,
          account_id: p.account_id,
          date: `${year}-12-31`,
          amount: p.projected,
          label: p.estimate !== null ? "nach deiner Schätzung" : null,
        }));
      const sources = [...interest.sources, ...projectionSources, ...depotSources, ...expected].map((s) => ({
        kind: s.kind,
        id: s.id,
        account_id: s.account_id,
        account_label: labelOf(s.account_id),
        date: s.date,
        amount_cents: cents(s.amount),
        document_id: s.document_id ?? null,
        reading_id: s.reading_id ?? null,
        label: s.label ?? null,
      }));
      const accounts: ForecastAccount[] = [
        ...projections.map((p) => ({
          account_id: p.account_id,
          label: p.label,
          kind: "cash" as const,
          balance_cents: p.balance === null ? null : cents(p.balance),
          balance_as_of: p.balance_as_of,
          rate_bp: p.rate_bp,
          rate_source: p.rate_source,
          rate_reading_id: p.rate_reading_id,
          interest_rate_note: accountById.get(p.account_id)?.interest_rate_note ?? null,
          projected_cents: cents(p.projected),
          expected_interest_cents: p.estimate === null ? null : cents(p.estimate),
          holder: holderOf(p.account_id),
          incomplete: p.incomplete,
        })),
        ...bankDepots.map((id) => ({
          account_id: id,
          label: labelOf(id),
          kind: "depot" as const,
          balance_cents: null,
          balance_as_of: null,
          rate_bp: null,
          rate_source: null,
          rate_reading_id: null,
          interest_rate_note: null,
          projected_cents: 0,
          expected_interest_cents: null,
          holder: holderOf(id),
          incomplete: false,
        })),
      ];
      out.push({
        bank_name: b.bank_name,
        has_order: b.has_order,
        order_cents: b.has_order ? cents(b.order) : null,
        accounts,
        interest_cents: cents(interest.total),
        interest_projected_cents: cents(projections.reduce((s, p) => s + p.projected, 0)),
        dividends_cents: cents(depot?.dividends ?? 0),
        dividends_expected_cents: cents(expected.reduce((s, e) => s + e.amount, 0)),
        gains_net_cents: cents(depot?.gains_net ?? 0),
        depot_taxable_cents: cents(depot?.taxable ?? 0),
        accumulation_tax_cents: cents(depot?.accumulation_tax ?? 0),
        realised_cents: cents(fc.realised),
        expected_cents: cents(fc.expected),
        total_cents: cents(fc.total),
        tax_withheld_cents: cents(fc.tax_withheld),
        headroom_cents: fc.headroom === null ? null : cents(fc.headroom),
        incomplete: fc.incomplete,
        notes,
        sources,
      });
    }
    out.sort((a, b) => Number(b.has_order) - Number(a.has_order) || a.bank_name.localeCompare(b.bank_name, "de"));
    return {
      year,
      as_of: asOf,
      banks: out,
      realised_cents: out.reduce((s, b) => s + b.realised_cents, 0),
      expected_cents: out.reduce((s, b) => s + b.expected_cents, 0),
      total_cents: out.reduce((s, b) => s + b.total_cents, 0),
      order_cents: out.reduce((s, b) => s + (b.order_cents ?? 0), 0),
      fx_missing: missing.length,
    };
  },
);
