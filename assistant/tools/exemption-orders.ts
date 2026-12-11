/**
 * Exemption orders and expected capital income (documentation/plans/
 * freistellungsauftraege.md, stage 5): two read tools over the endpoints of
 * the Freistellungsaufträge page. Every figure is the server's — the
 * household's allowance, the orders per bank, the expected income, the
 * withholding tax on the excess and the proposed distribution; the model
 * repeats them and never redistributes on its own.
 */

import { finance } from "~encore/clients";
import { int } from "../format";
import type { ToolSpec } from "../types";

const FINANCE = ["module.finance", "finance.view"];
const ROUTE = "/finanzen/freistellungsauftraege";

const eur = (c: number) => `${(c / 100).toFixed(2)} EUR`;
const POOL: Record<string, string> = { joint: "joint (both spouses)", self: "the user", spouse: "the spouse" };

function yearOf(args: Record<string, unknown>): number {
  return int(args.year, { min: 2000, max: 2100 }) ?? new Date().getFullYear();
}

const YEAR_PARAM = {
  type: "object",
  properties: { year: { type: "integer", description: "the tax year (default: the current year)" } },
} as const;

// ── shapes of the endpoints, as far as the tools read them ─────────────────

interface SummaryOrder { id: number; bank_name: string; owner: string; amount_cents: number; valid_from_tax_year: number; valid_to_tax_year: number | null; accounts: { label: string }[] }
interface Summary {
  year: number;
  household: { joint: boolean; assessment: string };
  allowance: { single_cents: number; joint_cents: number } | null;
  pools: { key: string; limit_cents: number; used_cents: number; remaining_cents: number }[];
  limit_cents: number;
  used_cents: number;
  remaining_cents: number;
  banks: { bank_name: string; amount_cents: number; orders: SummaryOrder[] }[];
  warnings: { code: string; message: string }[];
}
interface ProposalBank { bank_name: string; pool: string; has_order: boolean; order_cents: number; expected_cents: number; delta_cents: number; tax_expected_cents: number; proposed_cents: number | null; change_cents: number | null; incomplete: boolean; certificates: { document_id: number; allowance_used_cents: number | null }[]; readings_allowance_cents: number; rate?: number; uncovered_cents?: number }
interface Proposal { year: number; withholding_rate: number; church_tax?: { role: string; name: string | null; church_tax_pct: number | null }[]; banks: ProposalBank[]; tax_expected_cents: number; tax_after_proposal_cents: number; warnings: { code: string; bank_name: string | null; message: string }[]; unmatched_certificates: { document_id: number; sender: string | null }[] }
interface ForecastBank { bank_name: string; has_order: boolean; order_cents: number | null; interest_cents: number; interest_projected_cents: number; dividends_cents: number; dividends_expected_cents: number; depot_taxable_cents: number; realised_cents: number; expected_cents: number; total_cents: number; tax_withheld_cents: number; headroom_cents: number | null; incomplete: boolean; notes: string[]; accounts: { label: string; rate_bp: number | null; rate_source: string | null }[] }
interface Forecast { year: number; as_of: string; banks: ForecastBank[]; realised_cents: number; expected_cents: number; total_cents: number; order_cents: number; fx_missing: number }

/** The orders and the proposal as the model reads them: every figure printed, nothing to add up. */
export function exemptionOrdersText(s: Summary, p: Proposal | null): string {
  const out: string[] = [];
  const assessment = s.household.joint ? "joint assessment (Zusammenveranlagung)" : "single assessment";
  out.push(`Freistellungsaufträge ${s.year}, ${assessment}. Sparer-Pauschbetrag ${s.allowance ? eur(s.household.joint ? s.allowance.joint_cents : s.allowance.single_cents) : "unknown"}; orders ${eur(s.used_cents)}; ${s.remaining_cents >= 0 ? `not yet allocated ${eur(s.remaining_cents)}` : `over-allocated by ${eur(-s.remaining_cents)}`}.`);
  for (const pool of s.pools) out.push(`  pool ${POOL[pool.key] ?? pool.key}: allowance ${eur(pool.limit_cents)}, orders ${eur(pool.used_cents)}, remaining ${eur(pool.remaining_cents)}`);
  out.push("\n== Orders by bank ==");
  if (!s.banks.length) out.push("  none yet; the user enters them under Finanzen › Freistellungsaufträge.");
  for (const b of s.banks) {
    for (const o of b.orders) {
      out.push(`  ${b.bank_name}: ${eur(o.amount_cents)} for ${POOL[o.owner] ?? o.owner}, from ${o.valid_from_tax_year}${o.valid_to_tax_year ? ` to ${o.valid_to_tax_year}` : " (until revoked)"}${o.accounts.length ? `, accounts ${o.accounts.map((a) => a.label).join(", ")}` : ""}`);
    }
  }
  if (p) {
    const church = (p.church_tax ?? []).filter((c) => c.church_tax_pct !== null);
    const churchText = church.length
      ? `plus church tax ${church.map((c) => `${c.church_tax_pct} % for ${POOL[c.role] ?? c.role}`).join(", ")}`
      : "no church tax";
    out.push(`\n== Comparison with the expected income and proposal (withholding ${(p.withholding_rate * 100).toFixed(3)} % ${churchText}) ==`);
    for (const b of p.banks) {
      const parts = [
        `order ${eur(b.order_cents)}`,
        `expected ${eur(b.expected_cents)}${b.incomplete ? " (forecast incomplete)" : ""}`,
        b.tax_expected_cents ? `tax withheld without a change ${eur(b.tax_expected_cents)}` : "no tax expected",
        b.proposed_cents !== null ? `proposed order ${eur(b.proposed_cents)}${b.change_cents ? ` (${b.change_cents > 0 ? "+" : "−"}${eur(Math.abs(b.change_cents))})` : " (no change)"}` : "no proposal",
        b.certificates.length ? `annual tax certificate(s): ${b.certificates.map((c) => `document ${c.document_id}${c.allowance_used_cents !== null ? ` allowance used ${eur(c.allowance_used_cents)}` : ""}`).join(", ")}` : "",
        b.readings_allowance_cents ? `exempted per bank statements ${eur(b.readings_allowance_cents)}` : "",
        b.rate && Math.abs(b.rate - p.withholding_rate) > 1e-6 ? `rate with church tax ${(b.rate * 100).toFixed(2)} %` : "",
        b.uncovered_cents ? `income of accounts the orders here do not cover (joint account or the other spouse) ${eur(b.uncovered_cents)}` : "",
      ].filter(Boolean);
      out.push(`  ${b.bank_name} (${POOL[b.pool] ?? b.pool}): ${parts.join("; ")}`);
    }
    out.push(`  tax withheld in all: ${eur(p.tax_expected_cents)} as the orders stand, ${eur(p.tax_after_proposal_cents)} with the proposal.`);
    if (p.unmatched_certificates.length) out.push(`  annual tax certificates of no known bank: ${p.unmatched_certificates.map((c) => `document ${c.document_id}${c.sender ? ` (${c.sender})` : ""}`).join(", ")}`);
  }
  const warnings = [...s.warnings.map((w) => w.message), ...(p?.warnings ?? []).map((w) => w.message)];
  if (warnings.length) out.push("\nHints:\n" + warnings.map((w) => `  - ${w}`).join("\n"));
  out.push("\nThe proposal is a suggestion: the user changes an order at the bank and then on the page (\"Übernehmen\" fills the dialog). Repeat the figures above; never redistribute or compute a tax yourself.");
  return out.join("\n");
}

/** The forecast as the model reads it. */
export function capitalIncomeText(f: Forecast): string {
  const out = [`Capital income ${f.year} by bank, as of ${f.as_of}: realised so far ${eur(f.realised_cents)}, still expected ${eur(f.expected_cents)}, total ${eur(f.total_cents)} against orders of ${eur(f.order_cents)}.`];
  if (!f.banks.length) out.push("No bank has an order or capital income this year.");
  for (const b of f.banks) {
    const parts = [
      `interest ${eur(b.interest_cents)} so far + ${eur(b.interest_projected_cents)} projected`,
      `dividends ${eur(b.dividends_cents)} so far + ${eur(b.dividends_expected_cents)} expected`,
      b.depot_taxable_cents ? `depot gains after loss offset ${eur(b.depot_taxable_cents)}` : "",
      `total ${eur(b.total_cents)}${b.incomplete ? " (incomplete)" : ""}`,
      b.has_order ? `order ${eur(b.order_cents ?? 0)}, ${b.headroom_cents !== null && b.headroom_cents >= 0 ? `headroom ${eur(b.headroom_cents)}` : `exceeded by ${eur(-(b.headroom_cents ?? 0))}`}` : "no order",
      b.tax_withheld_cents ? `tax withheld so far ${eur(b.tax_withheld_cents)}` : "",
      b.accounts.some((a) => a.rate_bp !== null) ? `rates ${b.accounts.filter((a) => a.rate_bp !== null).map((a) => `${a.label} ${(a.rate_bp! / 100).toFixed(2)} %${a.rate_source === "reading" ? " (from a statement)" : ""}`).join(", ")}` : "",
    ].filter(Boolean);
    out.push(`  ${b.bank_name}: ${parts.join("; ")}`);
    for (const n of b.notes) out.push(`    - ${n}`);
  }
  if (f.fx_missing) out.push(`  ${f.fx_missing} depot amount(s) in another currency had no ECB rate and are left out.`);
  out.push("\nThe projection assumes today's balances and rates for the rest of the year and last year's distributions for securities still held; the Vorabpauschale is not included. Repeat these figures; for a proposal of new orders, exemption_orders.");
  return out.join("\n");
}

export const exemptionOrders: ToolSpec = {
  name: "exemption_orders",
  kind: "read",
  summary: "The household's Freistellungsaufträge of one year: the Sparer-Pauschbetrag (single or joint), the orders per bank with owner and validity, what is left to allocate, and per bank the comparison with the expected capital income — the tax withheld on the excess and a proposed distribution of the allowance — with hints (over-allocation, unused allowance, annual tax certificate or bank statement above the order). Use it for 'Freistellungsauftrag', 'Sparerpauschbetrag', 'wie sollte ich die Freistellungsaufträge verteilen'.",
  permissions: FINANCE,
  source: "hand",
  parameters: YEAR_PARAM,
  async run(args) {
    const year = yearOf(args);
    const [summary, proposal] = await Promise.all([
      finance.getExemptionSummary({ year }) as unknown as Promise<Summary>,
      // The comparison needs the forecast; without it the orders still stand.
      (finance.getExemptionProposal({ year }) as unknown as Promise<Proposal>).catch(() => null),
    ]);
    const banks = proposal?.banks ?? summary.banks.map((b): ProposalBank => ({
      bank_name: b.bank_name, pool: b.orders[0]?.owner ?? "self", has_order: true, order_cents: b.amount_cents, expected_cents: 0, delta_cents: 0,
      tax_expected_cents: 0, proposed_cents: null, change_cents: null, incomplete: true, certificates: [], readings_allowance_cents: 0,
    }));
    return {
      text: exemptionOrdersText(summary, proposal),
      digest: `[earlier result of exemption_orders: ${year}, allowance ${eur(summary.limit_cents)}, orders ${eur(summary.used_cents)} at ${summary.banks.length} bank(s)${proposal ? `, tax ${eur(proposal.tax_expected_cents)} as is, ${eur(proposal.tax_after_proposal_cents)} with the proposal` : ""}]`,
      rowCount: banks.length,
      block: {
        kind: "capital_income",
        tool: "exemption_orders",
        subtitle: `${year} · Pauschbetrag ${(summary.limit_cents / 100).toFixed(2)} € · erteilt ${(summary.used_cents / 100).toFixed(2)} €`,
        rows: banks.map((b, i) => ({
          id: i + 1, bank_name: b.bank_name, order_cents: b.order_cents, expected_cents: proposal ? b.expected_cents : null,
          tax_cents: b.tax_expected_cents, proposed_cents: b.proposed_cents, route: `${ROUTE}?year=${year}`,
        })),
        route: `${ROUTE}?year=${year}`,
      },
    };
  },
};

export const capitalIncomeForecast: ToolSpec = {
  name: "capital_income_forecast",
  kind: "read",
  summary: "The capital income of one year by bank: interest and dividends received so far, interest projected from balance and rate for the rest of the year, distributions expected like last year, the depot's taxable gains, the total against the bank's Freistellungsauftrag (headroom or excess) and the tax withheld so far, with where each figure comes from. Use it for 'wie viele Zinsen bekomme ich dieses Jahr', 'reicht mein Freistellungsauftrag bei der Bank'.",
  permissions: FINANCE,
  source: "hand",
  parameters: YEAR_PARAM,
  async run(args) {
    const year = yearOf(args);
    const f = (await finance.getCapitalIncomeForecast({ year })) as unknown as Forecast;
    return {
      text: capitalIncomeText(f),
      digest: `[earlier result of capital_income_forecast: ${year}, ${f.banks.length} bank(s), total ${eur(f.total_cents)} against orders of ${eur(f.order_cents)}]`,
      rowCount: f.banks.length,
      block: {
        kind: "capital_income",
        tool: "capital_income_forecast",
        subtitle: `${year} · erwartet ${(f.total_cents / 100).toFixed(2)} € · Aufträge ${(f.order_cents / 100).toFixed(2)} €`,
        rows: f.banks.map((b, i) => ({
          id: i + 1, bank_name: b.bank_name, order_cents: b.order_cents, expected_cents: b.total_cents,
          headroom_cents: b.headroom_cents, route: `${ROUTE}?year=${year}`,
        })),
        route: `${ROUTE}?year=${year}`,
      },
    };
  },
};

export const EXEMPTION_TOOLS = [exemptionOrders, capitalIncomeForecast];
