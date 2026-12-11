/**
 * Comparison and proposal for the caller's exemption orders
 * (documentation/plans/freistellungsauftraege.md, stage 4, issue #1549):
 * `GET /finance/exemption-orders/proposal?year=`.
 *
 * Loads the summary of the orders, the income forecast per bank, the
 * Jahressteuerbescheinigungen of the year the caller may see
 * (`document_tax_value`, kind `jahressteuerbescheinigung`) and the
 * allowance used per the year's statement readings; the comparison and
 * the proposal are computed in finance/exemption-proposal.ts.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, eq, inArray, ne, sql } from "drizzle-orm";

import db from "../db/database";
import { documents, documentTaxValue, financeInterestReading } from "../db/schema";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import { requirePermission } from "../user/auth-handler";
import { getCapitalIncomeForecast } from "./capital-income-api";
import { getExemptionSummary } from "./exemption-orders";
import {
  buildProposal,
  WITHHOLDING_RATE,
  type CertificateIn,
  type ProposalBankIn,
  type ProposalWarningCode,
  type ReadingAllowanceIn,
  type UncoveredAccounts,
} from "./exemption-proposal";
import type { PoolKey } from "./exemption-summary";
import { poolRate, type TaxHousehold } from "./tax-household";

export interface ProposalCertificate {
  document_id: number;
  sender: string | null;
  title: string | null;
  allowance_used_cents: number | null;
  withheld_cents: number | null;
}

export interface ProposalBankView {
  bank_name: string;
  /** "joint" | "self" | "spouse" */
  pool: string;
  has_order: boolean;
  order_id: number | null;
  order_count: number;
  order_cents: number;
  expected_cents: number;
  delta_cents: number;
  tax_expected_cents: number;
  proposed_cents: number | null;
  change_cents: number | null;
  certificates: ProposalCertificate[];
  readings_allowance_cents: number;
  incomplete: boolean;
  /** The bank's accounts, to fill a new order's account list. */
  account_ids: number[];
  /** Share withheld above the order, church tax included. */
  rate: number;
  /** Joint-account income no order of this bank covers. */
  uncovered_cents: number;
}

export interface ProposalWarningView {
  code: ProposalWarningCode;
  bank_name: string | null;
  message: string;
}

export interface ProposalResponse {
  year: number;
  /** 0.26375: Kapitalertragsteuer plus Solidaritätszuschlag, without church tax. */
  withholding_rate: number;
  /** Church tax per person of the household (8 or 9, null = none). */
  church_tax: { role: "self" | "spouse"; name: string | null; church_tax_pct: number | null }[];
  banks: ProposalBankView[];
  tax_expected_cents: number;
  tax_after_proposal_cents: number;
  warnings: ProposalWarningView[];
  unmatched_certificates: ProposalCertificate[];
}

const key = (name: string) => name.trim().toLocaleLowerCase("de-DE");

/** A person of the household as the warnings name them. */
function personName(household: TaxHousehold, role: "self" | "spouse", dative = false): string {
  const name = household.persons.find((p) => p.role === role)?.name;
  if (name) return name;
  if (dative) return role === "self" ? "dir" : "deinem Ehepartner";
  return role === "self" ? "dich" : "deinen Ehepartner";
}

export const getExemptionProposal = api(
  { expose: true, method: "GET", path: "/finance/exemption-orders/proposal", auth: true },
  async ({ year: y }: { year?: Query<number> }): Promise<ProposalResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    const userId = Number(auth.userID);
    const year = y ?? new Date().getFullYear();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw APIError.invalidArgument("year must be between 2000 and 2100");

    const [summary, forecast] = await Promise.all([getExemptionSummary({ year }), getCapitalIncomeForecast({ year })]);
    const ordersByBank = new Map(summary.banks.map((b) => [key(b.bank_name), b]));
    const ownPool: PoolKey = summary.household.joint ? "joint" : "self";
    const banks: (ProposalBankIn & { account_ids: number[] })[] = forecast.banks.map((f) => {
      const group = ordersByBank.get(key(f.bank_name));
      const orders = group?.orders ?? [];
      const largest = [...orders].sort((a, b) => b.amount_cents - a.amount_cents)[0];
      const pool: PoolKey = summary.household.joint ? "joint" : largest ? (largest.owner === "joint" ? "self" : largest.owner) : ownPool;
      const owner = largest?.owner ?? (summary.household.joint ? "joint" : "self");
      // A single order covers only its holder's accounts, a joint order
      // all of them, a joint account only a joint order (exemption-proposal.ts).
      const owners = new Set(orders.map((o) => o.owner));
      const covered = (h: "self" | "spouse" | "joint" | null) =>
        h === null || owners.has("joint") || (h !== "joint" && owners.has(h));
      const uncoveredList: UncoveredAccounts[] = [];
      if (orders.length > 0) {
        for (const h of ["joint", "spouse", "self"] as const) {
          if (covered(h)) continue;
          const accs = f.accounts.filter((a) => a.holder === h);
          if (accs.length === 0) continue;
          const ids = new Set(accs.map((a) => a.account_id));
          const cents = Math.max(0, f.sources.filter((s) => ids.has(s.account_id) && s.kind !== "tax").reduce((t, s) => t + s.amount_cents, 0));
          if (cents <= 0) continue;
          uncoveredList.push({
            holder: h,
            holder_name: h === "joint" ? "euch beiden" : personName(summary.household, h, true),
            labels: accs.map((a) => a.label),
            cents,
            order_owner: [...owners].map((o) => personName(summary.household, o as "self" | "spouse")).join(" und "),
          });
        }
      }
      const uncovered = uncoveredList.reduce((t, u) => t + u.cents, 0);
      return {
        bank_name: f.bank_name,
        pool,
        order_cents: group?.amount_cents ?? 0,
        has_order: orders.length > 0,
        order_id: orders.length === 1 ? orders[0].id : null,
        order_count: orders.length,
        expected_cents: f.total_cents,
        incomplete: f.incomplete,
        account_ids: f.accounts.map((a) => a.account_id),
        rate: poolRate(summary.household, owner),
        uncovered_cents: uncovered,
        uncovered: uncoveredList.length ? uncoveredList : undefined,
      };
    });

    // Allowance used per the statement readings of the year, per bank.
    const accountBank = new Map<number, string>();
    for (const b of banks) for (const id of b.account_ids) accountBank.set(id, b.bank_name);
    const readingRows = accountBank.size
      ? await db
          .select({
            account_id: financeInterestReading.account_id,
            document_id: financeInterestReading.document_id,
            allowance: financeInterestReading.allowance_used_cents,
          })
          .from(financeInterestReading)
          .innerJoin(documents, eq(documents.id, financeInterestReading.document_id))
          .where(
            and(
              inArray(financeInterestReading.account_id, [...accountBank.keys()]),
              ne(financeInterestReading.status, "rejected"),
              sql`${financeInterestReading.allowance_used_cents} IS NOT NULL`,
              sql`left(coalesce(${financeInterestReading.period_to}::text, ${documents.doc_date}::text), 4) = ${String(year)}`,
            ),
          )
      : [];
    const readings: ReadingAllowanceIn[] = readingRows
      .filter((r) => r.account_id !== null && r.allowance !== null)
      .map((r) => ({ bank_name: accountBank.get(r.account_id!)!, document_id: r.document_id, allowance_used_cents: r.allowance! }));

    // Jahressteuerbescheinigungen of the year the caller may see.
    const groupIds = await loadUserGroupIds(userId);
    const certRows = await db
      .select({
        document_id: documentTaxValue.document_id,
        field_key: documentTaxValue.field_key,
        value: documentTaxValue.value,
        sender: documents.sender,
        title: documents.title,
      })
      .from(documentTaxValue)
      .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
      .where(
        and(
          eq(documentTaxValue.tax_year, year),
          eq(documentTaxValue.evidence_kind, "jahressteuerbescheinigung"),
          inArray(documentTaxValue.field_key, ["sparer_pauschbetrag", "kapitalertragsteuer"]),
          ne(documentTaxValue.status, "rejected"),
          visibleDocumentsWhere(userId, groupIds),
        ),
      );
    const certById = new Map<number, CertificateIn>();
    for (const r of certRows) {
      const c = certById.get(r.document_id) ?? {
        document_id: r.document_id,
        sender: r.sender,
        title: r.title,
        allowance_used_cents: null,
        withheld_cents: null,
      };
      if (r.field_key === "sparer_pauschbetrag") c.allowance_used_cents = (c.allowance_used_cents ?? 0) + Number(r.value);
      else c.withheld_cents = (c.withheld_cents ?? 0) + Number(r.value);
      certById.set(r.document_id, c);
    }

    const proposal = buildProposal({
      pools: summary.pools.map((p) => ({ key: p.key, limit_cents: p.limit_cents })),
      banks,
      certificates: [...certById.values()],
      readings,
    });
    const accountsOf = new Map(banks.map((b) => [b.bank_name, b.account_ids]));
    return {
      year,
      withholding_rate: WITHHOLDING_RATE,
      church_tax: summary.household.persons.map((p) => ({ role: p.role, name: p.name, church_tax_pct: p.church_tax_pct })),
      banks: proposal.banks.map((b) => ({ ...b, account_ids: accountsOf.get(b.bank_name) ?? [] })),
      tax_expected_cents: proposal.tax_expected_cents,
      tax_after_proposal_cents: proposal.tax_after_proposal_cents,
      warnings: proposal.warnings.map((w) => ({ code: w.code, bank_name: w.bank_name ?? null, message: w.message })),
      unmatched_certificates: proposal.unmatched_certificates,
    };
  },
);
