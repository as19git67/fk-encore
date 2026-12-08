/**
 * The German tax view of the portfolio per year (#1701) — informational,
 * not tax advice. The figures come from finance/portfolio-tax-calc.ts over
 * the caller's own depots, closed ones included (a past year's sales may
 * have happened in a depot closed since), every amount in euros
 * (finance/portfolio-fx.ts).
 *
 * The taxes withheld are split by kind from the single tax lines of each
 * transaction's paper (`taxPartsOf`), when they add up to the transaction's
 * tax; the rest stays "nicht aufgeteilt". Next to the figures stand the
 * banks' Jahressteuerbescheinigungen of the year that the documents module
 * read (`document_tax_value`), for a cross-check — only with
 * `documents.view`, and only documents the caller may see.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, eq, inArray, ne } from "drizzle-orm";

import db from "../db/database";
import {
  documents,
  documentTaxValue,
  financeDepotTransactionDocument,
  financeQuoteSymbol,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import { taxPartsOf, type TaxPartKind } from "./depot-settlement-parser";
import { BASE_CURRENCY, type MissingRate } from "./fx";
import {
  loadTransactions,
  parseAccountIds,
  positionKey,
  scopeDepots,
  visibleDepots,
  withData,
  type DepotAccount,
} from "./portfolio";
import { euroInputs } from "./portfolio-fx";
import { buildTaxYears, TAX_PART_KINDS, type TaxPot, type TaxTx, type TaxYearFigures } from "./portfolio-tax-calc";
import { securityIdentity } from "./security-identity";

console.log("[boot] finance/portfolio-tax.ts: all imports resolved");

const money = (n: number) => n.toFixed(2);
const moneyOrNull = (n: number | null) => (n === null ? null : n.toFixed(2));

/** Encore's schema parser takes no Record over a named union: the keys are spelled out. */
interface PotAmounts {
  stock: string;
  other: string;
}

/** Taxes withheld by kind (`TaxPartKind` plus what did not split). */
interface TaxesOut {
  kapitalertragsteuer: string;
  solidaritaetszuschlag: string;
  kirchensteuer: string;
  quellensteuer: string;
  sonstige: string;
  unsplit: string;
}

interface PotOut {
  gains: string;
  losses: string;
  /** gains − losses of the year, before anything carried in. */
  net: string;
  sale_count: number;
  unknown_count: number;
}

interface TaxSaleOut {
  transaction_id: number;
  account_id: number;
  account_label: string;
  key: string;
  name: string | null;
  executed_at: string;
  pot: TaxPot;
  pot_guessed: boolean;
  quantity: string;
  /** After fees, before taxes. */
  proceeds: string | null;
  /** The FIFO lots consumed. */
  cost: string | null;
  gain: string | null;
}

/** A Jahressteuerbescheinigung of the year, with the values read off it (cents as euros). */
interface CertificateOut {
  document_id: number;
  title: string | null;
  owner: string;
  values: Record<string, string>;
}

/** One line of the cross-check: what the certificates say and what the depots say. */
interface CrossCheckLine {
  field: string;
  label: string;
  certificates: string | null;
  depots: string | null;
}

interface TaxViewParams {
  year?: Query<number>;
  /** Comma-separated depot account ids; omitted = every own depot, closed ones included. */
  accounts?: Query<string>;
}

interface TaxViewResponse {
  currency: string;
  /** Years with a sale, income or tax, newest first. */
  years: number[];
  year: number;
  accounts: DepotAccount[];
  /** The depots the figures cover. */
  account_ids: number[];
  pots: { stock: PotOut; other: PotOut };
  income: string;
  income_count: number;
  income_unknown_count: number;
  accumulation_tax: string;
  accumulation_count: number;
  carry_in: PotAmounts;
  carry_out: PotAmounts;
  /** Capital income after the offset, before the saver's allowance. */
  taxable: string;
  taxes: TaxesOut;
  taxes_total: string;
  sales: TaxSaleOut[];
  /** False when a sale or a dividend lacked what the figures need. */
  complete: boolean;
  /** Amounts in another currency without an exchange rate for their day. */
  fx_missing: MissingRate[];
  /** Null without `documents.view`. */
  certificates: CertificateOut[] | null;
  cross_check: CrossCheckLine[];
}

/** The fields of a certificate compared with the depots' figures, and how. */
const CROSS_CHECK: Array<{ field: string; label: string; depots: (f: TaxYearFigures) => number }> = [
  { field: "ertraege", label: "Kapitalerträge", depots: (f) => f.taxable },
  { field: "gewinne_aktien", label: "davon Gewinne aus Aktienveräußerungen", depots: (f) => Math.max(0, f.pots.stock.gains - f.pots.stock.losses - f.carry_in.stock) },
  { field: "verluste_aktien", label: "Verlust aus Aktienveräußerungen, nicht ausgeglichen", depots: (f) => f.carry_out.stock },
  { field: "verluste_sonstige", label: "Verlust ohne Aktienveräußerungen, nicht ausgeglichen", depots: (f) => f.carry_out.other },
  { field: "kapitalertragsteuer", label: "Kapitalertragsteuer", depots: (f) => f.taxes.kapitalertragsteuer },
  { field: "solidaritaetszuschlag", label: "Solidaritätszuschlag", depots: (f) => f.taxes.solidaritaetszuschlag },
  { field: "kirchensteuer", label: "Kirchensteuer", depots: (f) => f.taxes.kirchensteuer },
];

function emptyYear(year: number): TaxYearFigures {
  const pot = () => ({ gains: 0, losses: 0, sale_count: 0, unknown_count: 0 });
  return {
    year,
    pots: { stock: pot(), other: pot() },
    income: 0,
    income_count: 0,
    income_unknown_count: 0,
    accumulation_tax: 0,
    accumulation_count: 0,
    carry_in: { stock: 0, other: 0 },
    carry_out: { stock: 0, other: 0 },
    taxable: 0,
    taxes: { kapitalertragsteuer: 0, solidaritaetszuschlag: 0, kirchensteuer: 0, quellensteuer: 0, sonstige: 0, unsplit: 0 },
    taxes_total: 0,
    sales: [],
    complete: true,
  };
}

/** The single taxes of the transactions with a tax, read from their papers. */
export async function loadTaxParts(txIds: number[]): Promise<Map<number, Partial<Record<TaxPartKind, number>> | null>> {
  const out = new Map<number, Partial<Record<TaxPartKind, number>> | null>();
  if (txIds.length === 0) return out;
  const rows = await db
    .select({ tx: financeDepotTransactionDocument.depot_transaction_id, text: documents.extracted_text })
    .from(financeDepotTransactionDocument)
    .innerJoin(documents, eq(documents.id, financeDepotTransactionDocument.document_id))
    .where(inArray(financeDepotTransactionDocument.depot_transaction_id, txIds));
  for (const r of rows) {
    // A transaction with several papers (settlement and tax statement)
    // takes the first one that lists single taxes.
    if (out.get(r.tx)) continue;
    out.set(r.tx, taxPartsOf(r.text));
  }
  return out;
}

async function loadCertificates(userId: number, year: number): Promise<CertificateOut[]> {
  const groupIds = await loadUserGroupIds(userId);
  const rows = await db
    .select({
      document_id: documentTaxValue.document_id,
      owner: documentTaxValue.owner,
      field_key: documentTaxValue.field_key,
      value: documentTaxValue.value,
      title: documents.title,
    })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .where(
      and(
        eq(documentTaxValue.tax_year, year),
        eq(documentTaxValue.evidence_kind, "jahressteuerbescheinigung"),
        ne(documentTaxValue.status, "rejected"),
        visibleDocumentsWhere(userId, groupIds),
      ),
    )
    .orderBy(documentTaxValue.document_id, documentTaxValue.id);
  const byDoc = new Map<number, CertificateOut>();
  for (const r of rows) {
    let c = byDoc.get(r.document_id);
    if (!c) {
      c = { document_id: r.document_id, title: r.title, owner: r.owner, values: {} };
      byDoc.set(r.document_id, c);
    }
    c.values[r.field_key] = (Number(r.value) / 100).toFixed(2);
  }
  return [...byDoc.values()];
}

export const getPortfolioTax = api(
  { expose: true, method: "GET", path: "/finance/portfolio/tax", auth: true },
  async ({ year, accounts }: TaxViewParams): Promise<TaxViewResponse> => {
    const auth = getAuthData()!;
    requirePermission(auth, "finance.view");
    if (year !== undefined && (!Number.isInteger(year) || year < 1990 || year > 2200)) {
      throw APIError.invalidArgument("year must be a calendar year");
    }

    const all = await withData(await visibleDepots(auth, null));
    const depots = scopeDepots(all, parseAccountIds(accounts), true);
    const ids = depots.map((d) => d.id);
    const labelById = new Map(all.map((d) => [d.id, d.label]));

    const identity = await securityIdentity();
    const { txs, missing } = await euroInputs(depots, [], await loadTransactions(ids, identity));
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

    const withTax = taxTxs.filter((t) => (t.tax !== null && Number(t.tax) !== 0) || t.kind === "tax");
    const figures = buildTaxYears(taxTxs, kindByKey, await loadTaxParts(withTax.map((t) => t.id)));

    const years = figures
      .filter((f) => f.sales.length > 0 || f.income_count + f.income_unknown_count + f.accumulation_count > 0 || f.taxes_total !== 0)
      .map((f) => f.year)
      .sort((a, b) => b - a);
    const chosen = year ?? years[0] ?? new Date().getFullYear();
    const f = figures.find((y) => y.year === chosen) ?? (() => {
      // A year without activity still carries the losses of the years before.
      const before = figures.filter((y) => y.year < chosen).pop();
      const e = emptyYear(chosen);
      if (before) {
        e.carry_in = { ...before.carry_out };
        e.carry_out = { ...before.carry_out };
      }
      return e;
    })();

    const certificates = auth.permissions.includes("documents.view")
      ? await loadCertificates(Number(auth.userID), chosen)
      : null;
    const certSum = (field: string): number | null => {
      if (!certificates) return null;
      const vals = certificates.map((c) => c.values[field]).filter((v): v is string => v !== undefined);
      return vals.length === 0 ? null : vals.reduce((s, v) => s + Number(v), 0);
    };

    const pot = (p: TaxYearFigures["pots"][TaxPot]): PotOut => ({
      gains: money(p.gains),
      losses: money(p.losses),
      net: money(p.gains - p.losses),
      sale_count: p.sale_count,
      unknown_count: p.unknown_count,
    });

    return {
      currency: BASE_CURRENCY,
      years,
      year: chosen,
      accounts: all,
      account_ids: ids,
      pots: { stock: pot(f.pots.stock), other: pot(f.pots.other) },
      income: money(f.income),
      income_count: f.income_count,
      income_unknown_count: f.income_unknown_count,
      accumulation_tax: money(f.accumulation_tax),
      accumulation_count: f.accumulation_count,
      carry_in: { stock: money(f.carry_in.stock), other: money(f.carry_in.other) },
      carry_out: { stock: money(f.carry_out.stock), other: money(f.carry_out.other) },
      taxable: money(f.taxable),
      taxes: Object.fromEntries([...TAX_PART_KINDS, "unsplit" as const].map((k) => [k, money(f.taxes[k])])) as unknown as TaxesOut,
      taxes_total: money(f.taxes_total),
      sales: f.sales.map((s) => ({
        transaction_id: s.transaction_id,
        account_id: s.account_id,
        account_label: labelById.get(s.account_id) ?? "",
        key: s.key,
        name: s.name,
        executed_at: s.executed_at,
        pot: s.pot,
        pot_guessed: s.pot_guessed,
        quantity: s.quantity.toFixed(8),
        proceeds: moneyOrNull(s.proceeds),
        cost: moneyOrNull(s.cost),
        gain: moneyOrNull(s.gain),
      })),
      complete: f.complete && missing.length === 0,
      fx_missing: missing,
      certificates,
      cross_check:
        certificates && certificates.length > 0
          ? CROSS_CHECK.map((c) => ({
              field: c.field,
              label: c.label,
              certificates: moneyOrNull(certSum(c.field)),
              depots: money(c.depots(f)),
            }))
          : [],
    };
  },
);
