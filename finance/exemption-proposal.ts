// Comparison and proposal for the exemption orders of a tax year
// (documentation/plans/freistellungsauftraege.md, stage 4, issue #1549).
//
// Pure: the endpoint in exemption-proposal-api.ts loads the summary of the
// orders (exemption-summary.ts), the income forecast per bank
// (capital-income-api.ts), the Jahressteuerbescheinigungen and the
// year-end statement readings; this file compares and proposes.
//
// Per bank: order against expected income — what stays unused, what runs
// over, and the tax the bank will withhold on the overshoot (25 %
// Kapitalertragsteuer plus 5.5 % Solidaritätszuschlag on it, and church
// tax at the household's rate for the order's owner — `rate` per bank,
// from `poolRate` in tax-household.ts).
//
// A single order covers only the accounts of the spouse it is for, a joint
// order every account of both, and a joint account of spouses only a joint
// order. Income of accounts the bank's orders do not cover
// (`uncovered_cents`) is taxed in full and left out of the proposal's
// weights; the bank gets the warning `joint_account_single_order` (joint
// account) or `holder_not_covered` (the other spouse's account).
//
// The proposal hands out each pool's allowance in proportion to the
// expected income of the banks in that pool, in steps of 10 €, the steps
// left by rounding going to the largest remainders. A bank without an
// order gets one only when it expects more than 10 €. Without any
// expected income the pool keeps its orders. The proposal is shown,
// never applied by itself.

import type { PoolKey } from "./exemption-summary";

/** 25 % Kapitalertragsteuer plus 5.5 % Solidaritätszuschlag on it, without church tax. */
export const WITHHOLDING_RATE = 0.25 * 1.055;
/** Proposals move in steps of 10 €. */
export const PROPOSAL_STEP_CENTS = 1000;
/** A bank without an order gets one proposed only above this expected income. */
export const MIN_NEW_ORDER_INCOME_CENTS = 1000;

export interface ProposalBankIn {
  bank_name: string;
  /** The pool the bank's order counts against; banks without an order go to the caller's pool. */
  pool: PoolKey;
  /** Sum of the bank's orders valid in the year; 0 without an order. */
  order_cents: number;
  has_order: boolean;
  /** The single order that a proposal would change; null without one or with several. */
  order_id: number | null;
  order_count: number;
  /** Expected income of the year (realised plus still expected), may be negative after losses. */
  expected_cents: number;
  incomplete: boolean;
  /** Share withheld above the order (with church tax); WITHHOLDING_RATE when absent. */
  rate?: number;
  /** Income of accounts no order of this bank covers (see `uncovered`). */
  uncovered_cents?: number;
  /** The accounts behind `uncovered_cents`, one entry per holder, for the warnings. */
  uncovered?: UncoveredAccounts[];
}

/**
 * Accounts at a bank whose orders do not cover their holder: a single
 * order covers only its holder's accounts, a joint account only a joint
 * order. `order_owner` names whom the bank's orders are for.
 */
export interface UncoveredAccounts {
  holder: "self" | "spouse" | "joint";
  holder_name: string;
  labels: string[];
  cents: number;
  order_owner: string;
}

export interface PoolIn {
  key: PoolKey;
  limit_cents: number;
}

export interface CertificateIn {
  document_id: number;
  sender: string | null;
  title: string | null;
  allowance_used_cents: number | null;
  withheld_cents: number | null;
}

export interface ReadingAllowanceIn {
  bank_name: string;
  document_id: number;
  allowance_used_cents: number;
}

export interface ProposalBank {
  bank_name: string;
  pool: PoolKey;
  has_order: boolean;
  order_id: number | null;
  order_count: number;
  order_cents: number;
  expected_cents: number;
  /** order − expected; positive = allowance that stays unused, negative = overshoot. */
  delta_cents: number;
  /** Tax the bank will withhold on the overshoot. */
  tax_expected_cents: number;
  /** null when the pool keeps its orders (nothing expected anywhere in it). */
  proposed_cents: number | null;
  /** proposed − order; null like `proposed_cents`. */
  change_cents: number | null;
  certificates: CertificateIn[];
  /** Allowance used per the year-end statements of the bank's accounts. */
  readings_allowance_cents: number;
  incomplete: boolean;
  /** Share withheld above the order, church tax included. */
  rate: number;
  /** Joint-account income no order of this bank covers. */
  uncovered_cents: number;
}

export type ProposalWarningCode =
  | "tax_expected"
  | "unused_allowance"
  | "certificate_over_order"
  | "reading_over_order"
  | "projection_incomplete"
  | "several_orders"
  | "joint_account_single_order"
  | "holder_not_covered";

export interface ProposalWarning {
  code: ProposalWarningCode;
  bank_name?: string;
  message: string;
}

export interface Proposal {
  banks: ProposalBank[];
  tax_expected_cents: number;
  /** Tax the proposal would leave (only where income exceeds the whole pool). */
  tax_after_proposal_cents: number;
  warnings: ProposalWarning[];
  /** Certificates of the year no bank could be matched to. */
  unmatched_certificates: CertificateIn[];
}

export function euro(cents: number): string {
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

/**
 * Tax withheld on income above the order; `uncoveredCents` (income of
 * accounts the bank's orders do not cover) is taxed whatever the order.
 */
export function taxOn(expectedCents: number, orderCents: number, rate = WITHHOLDING_RATE, uncoveredCents = 0): number {
  const uncovered = Math.max(0, Math.min(uncoveredCents, expectedCents));
  return Math.round((Math.max(0, expectedCents - uncovered - orderCents) + uncovered) * rate);
}

function letters(s: string): string {
  return s.toLocaleLowerCase("de-DE").replace(/[^a-zäöüß0-9]/g, "");
}

/** Whether a certificate's sender names the bank (either contains the other, letters only). */
export function senderMatchesBank(sender: string | null, bankName: string): boolean {
  if (!sender) return false;
  const a = letters(sender);
  const b = letters(bankName);
  if (a.length < 3 || b.length < 3) return false;
  return a.includes(b) || b.includes(a);
}

/**
 * The pool's allowance in proportion to `weights`, in whole steps. Floors
 * every share to a step, then gives the steps the floor left over to the
 * largest remainders (ties: the larger weight, then the order given).
 */
export function distribute(limitCents: number, weights: readonly number[], step = PROPOSAL_STEP_CENTS): number[] {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (total <= 0 || limitCents <= 0) return weights.map(() => 0);
  const steps = Math.floor(limitCents / step);
  const exact = weights.map((w) => (Math.max(0, w) / total) * steps);
  const out = exact.map((x) => Math.floor(x));
  let left = steps - out.reduce((s, x) => s + x, 0);
  const order = exact
    .map((x, i) => ({ i, rest: x - Math.floor(x), w: weights[i] }))
    .filter((x) => x.w > 0)
    .sort((a, b) => b.rest - a.rest || b.w - a.w || a.i - b.i);
  for (let k = 0; left > 0 && order.length > 0; k = (k + 1) % order.length, left--) out[order[k].i] += 1;
  return out.map((n) => n * step);
}

export function buildProposal(input: {
  pools: readonly PoolIn[];
  banks: readonly ProposalBankIn[];
  certificates: readonly CertificateIn[];
  readings: readonly ReadingAllowanceIn[];
}): Proposal {
  const warnings: ProposalWarning[] = [];
  const matched = new Set<number>();
  const banks: ProposalBank[] = input.banks.map((b) => {
    const certificates = input.certificates.filter((c) => senderMatchesBank(c.sender, b.bank_name));
    for (const c of certificates) matched.add(c.document_id);
    const rate = b.rate ?? WITHHOLDING_RATE;
    const uncovered = Math.max(0, Math.min(b.uncovered_cents ?? 0, Math.max(0, b.expected_cents)));
    const readingsAllowance = input.readings
      .filter((r) => r.bank_name === b.bank_name)
      .reduce((s, r) => s + r.allowance_used_cents, 0);
    return {
      bank_name: b.bank_name,
      pool: b.pool,
      has_order: b.has_order,
      order_id: b.order_id,
      order_count: b.order_count,
      order_cents: b.order_cents,
      expected_cents: b.expected_cents,
      delta_cents: b.order_cents - Math.max(0, b.expected_cents - uncovered),
      tax_expected_cents: taxOn(b.expected_cents, b.order_cents, rate, uncovered),
      proposed_cents: null,
      change_cents: null,
      certificates,
      readings_allowance_cents: readingsAllowance,
      incomplete: b.incomplete,
      rate,
      uncovered_cents: uncovered,
    };
  });

  for (const pool of input.pools) {
    const members = banks.filter((b) => b.pool === pool.key);
    const eligible = members.map((b) => {
      const coverable = b.expected_cents - b.uncovered_cents;
      return coverable > 0 && (b.has_order || coverable > MIN_NEW_ORDER_INCOME_CENTS) ? coverable : 0;
    });
    if (eligible.every((w) => w <= 0)) continue;
    const shares = distribute(pool.limit_cents, eligible);
    members.forEach((b, i) => {
      b.proposed_cents = shares[i];
      b.change_cents = shares[i] - b.order_cents;
    });
  }
  const taxAfter = banks.reduce(
    (s, b) => s + taxOn(b.expected_cents, b.proposed_cents ?? b.order_cents, b.rate, b.uncovered_cents),
    0,
  );

  input.banks.forEach((inB, i) => {
    const b = banks[i];
    for (const u of inB.uncovered ?? []) {
      if (u.cents <= 0) continue;
      const names = u.labels.join(", ");
      const several = u.labels.length > 1;
      const rest = `${euro(u.cents)} Erträge bleiben voraussichtlich ohne Freistellung, darauf gehen etwa ${euro(Math.round(u.cents * b.rate))} Steuern ab.`;
      warnings.push(
        u.holder === "joint"
          ? {
              code: "joint_account_single_order",
              bank_name: b.bank_name,
              message:
                `${b.bank_name}: ${names} ${several ? "sind Gemeinschaftskonten" : "ist ein Gemeinschaftskonto"}, der Auftrag hier gilt nur für ${u.order_owner}. ` +
                `Gemeinschaftskonten von Ehegatten deckt nur ein gemeinsamer Auftrag: ${rest}`,
            }
          : {
              code: "holder_not_covered",
              bank_name: b.bank_name,
              message:
                `${b.bank_name}: ${names} ${several ? "gehören" : "gehört"} ${u.holder_name}, der Auftrag hier gilt nur für ${u.order_owner}. ` +
                `Ein Auftrag deckt nur die Konten dessen, für den er erteilt ist (oder ein gemeinsamer beide): ${rest}`,
            },
      );
    }
  });

  for (const b of banks) {
    if (b.tax_expected_cents > 0) {
      warnings.push({
        code: "tax_expected",
        bank_name: b.bank_name,
        message: `${b.bank_name}: erwartet ${euro(Math.max(0, b.expected_cents))}, der Auftrag deckt ${euro(b.order_cents)}; auf den Rest gehen voraussichtlich ${euro(b.tax_expected_cents)} Steuern ab.`,
      });
    } else if (b.has_order && b.delta_cents >= 10_000 && !b.incomplete) {
      warnings.push({
        code: "unused_allowance",
        bank_name: b.bank_name,
        message: `${b.bank_name}: ${euro(b.delta_cents)} des Auftrags werden voraussichtlich nicht gebraucht.`,
      });
    }
    for (const c of b.certificates) {
      if (c.allowance_used_cents !== null && b.has_order && c.allowance_used_cents > b.order_cents) {
        warnings.push({
          code: "certificate_over_order",
          bank_name: b.bank_name,
          message: `${b.bank_name}: die Jahressteuerbescheinigung nennt ${euro(c.allowance_used_cents)} verbrauchten Pauschbetrag, der Auftrag hier nur ${euro(b.order_cents)}.`,
        });
      }
    }
    if (b.has_order && b.readings_allowance_cents > b.order_cents) {
      warnings.push({
        code: "reading_over_order",
        bank_name: b.bank_name,
        message: `${b.bank_name}: laut Kontoauszügen wurden ${euro(b.readings_allowance_cents)} freigestellt, der Auftrag hier nennt ${euro(b.order_cents)}.`,
      });
    }
    if (b.incomplete) {
      warnings.push({
        code: "projection_incomplete",
        bank_name: b.bank_name,
        message: `${b.bank_name}: die Prognose ist unvollständig, der Vorschlag kann daneben liegen.`,
      });
    }
    if (b.order_count > 1) {
      warnings.push({
        code: "several_orders",
        bank_name: b.bank_name,
        message: `${b.bank_name}: mehrere Aufträge im Jahr; den Vorschlag bitte von Hand aufteilen.`,
      });
    }
  }

  return {
    banks,
    tax_expected_cents: banks.reduce((s, b) => s + b.tax_expected_cents, 0),
    tax_after_proposal_cents: taxAfter,
    warnings,
    unmatched_certificates: input.certificates.filter((c) => !matched.has(c.document_id)),
  };
}
