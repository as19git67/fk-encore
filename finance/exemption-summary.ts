/**
 * The orders of a tax year against the household's saver's allowance
 * (documentation/plans/freistellungsauftraege.md, stage 1). Pure: the
 * endpoint in exemption-orders.ts loads, this file decides.
 *
 * Joint assessment: one pool of the joint allowance, every order counts
 * against it (single orders of either spouse and joint ones — the banks
 * see it the same way). Separate assessment: one pool per person of the
 * single allowance; a joint order has no pool there and is flagged.
 */

import type { ExemptionOrderOwner } from "../db/schema";
import type { TaxHousehold } from "./tax-household";

export interface AllowanceRow {
  valid_from_tax_year: number;
  single_cents: number;
  joint_cents: number;
}

export interface SummaryOrder {
  id: number;
  bank_name: string;
  owner: ExemptionOrderOwner;
  amount_cents: number;
  valid_from_tax_year: number;
  valid_to_tax_year: number | null;
}

export type PoolKey = "joint" | "self" | "spouse";

export interface AllowancePool {
  key: PoolKey;
  limit_cents: number;
  used_cents: number;
  /** Negative when the orders exceed the allowance. */
  remaining_cents: number;
  order_ids: number[];
}

export interface BankGroup<O extends SummaryOrder> {
  bank_name: string;
  amount_cents: number;
  orders: O[];
}

export type SummaryWarningCode =
  | "no_allowance"
  | "over_allowance"
  | "joint_without_joint_assessment"
  | "spouse_without_spouse"
  | "duplicate_order";

export interface SummaryWarning {
  code: SummaryWarningCode;
  message: string;
  pool?: PoolKey;
  order_ids?: number[];
}

export interface ExemptionSummaryCore<O extends SummaryOrder> {
  allowance: AllowanceRow | null;
  pools: AllowancePool[];
  limit_cents: number;
  used_cents: number;
  remaining_cents: number;
  banks: BankGroup<O>[];
  warnings: SummaryWarning[];
}

/** The newest allowance row in force for the year. */
export function allowanceFor(rows: AllowanceRow[], year: number): AllowanceRow | null {
  let best: AllowanceRow | null = null;
  for (const r of rows) {
    if (r.valid_from_tax_year <= year && (!best || r.valid_from_tax_year > best.valid_from_tax_year)) best = r;
  }
  return best;
}

export function validIn(order: Pick<SummaryOrder, "valid_from_tax_year" | "valid_to_tax_year">, year: number): boolean {
  return order.valid_from_tax_year <= year && (order.valid_to_tax_year === null || order.valid_to_tax_year >= year);
}

const POOL_PHRASE: Record<PoolKey, string> = {
  joint: "Die Aufträge des Haushalts",
  self: "Die eigenen Aufträge",
  spouse: "Die Aufträge des Ehegatten",
};

export function euro(cents: number): string {
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function bankKey(name: string): string {
  return name.trim().toLocaleLowerCase("de-DE");
}

export function summarizeOrders<O extends SummaryOrder>(
  year: number,
  household: TaxHousehold,
  allowances: AllowanceRow[],
  allOrders: O[],
): ExemptionSummaryCore<O> {
  const allowance = allowanceFor(allowances, year);
  const orders = allOrders.filter((o) => validIn(o, year));
  const warnings: SummaryWarning[] = [];
  if (!allowance) warnings.push({ code: "no_allowance", message: `Für ${year} ist kein Sparer-Pauschbetrag hinterlegt.` });

  const hasSpouse = household.persons.some((p) => p.role === "spouse");
  const pools: AllowancePool[] = household.joint
    ? [{ key: "joint", limit_cents: allowance?.joint_cents ?? 0, used_cents: 0, remaining_cents: 0, order_ids: [] }]
    : [
        { key: "self", limit_cents: allowance?.single_cents ?? 0, used_cents: 0, remaining_cents: 0, order_ids: [] },
        ...(hasSpouse
          ? [{ key: "spouse" as const, limit_cents: allowance?.single_cents ?? 0, used_cents: 0, remaining_cents: 0, order_ids: [] }]
          : []),
      ];
  const poolOf = (o: O): AllowancePool | undefined =>
    household.joint ? pools[0] : pools.find((p) => p.key === o.owner);

  const orphanJoint: number[] = [];
  const orphanSpouse: number[] = [];
  for (const o of orders) {
    const pool = poolOf(o);
    if (!pool) {
      (o.owner === "joint" ? orphanJoint : orphanSpouse).push(o.id);
      continue;
    }
    pool.used_cents += o.amount_cents;
    pool.order_ids.push(o.id);
  }
  for (const p of pools) {
    p.remaining_cents = p.limit_cents - p.used_cents;
    if (allowance && p.remaining_cents < 0) {
      warnings.push({
        code: "over_allowance",
        pool: p.key,
        order_ids: p.order_ids,
        message: `${POOL_PHRASE[p.key]} übersteigen den Sparer-Pauschbetrag um ${euro(-p.remaining_cents)}.`,
      });
    }
  }
  if (orphanJoint.length) {
    warnings.push({
      code: "joint_without_joint_assessment",
      order_ids: orphanJoint,
      message: `Ein gemeinsamer Auftrag setzt die Zusammenveranlagung voraus; für ${year} ist Einzelveranlagung eingestellt.`,
    });
  }
  if (orphanSpouse.length) {
    warnings.push({
      code: "spouse_without_spouse",
      order_ids: orphanSpouse,
      message: "Ein Auftrag ist dem Ehegatten zugeordnet, unter den Bezugspersonen steht aber keiner.",
    });
  }

  const byBank = new Map<string, BankGroup<O>>();
  for (const o of orders) {
    const key = bankKey(o.bank_name);
    const g = byBank.get(key) ?? { bank_name: o.bank_name.trim(), amount_cents: 0, orders: [] };
    g.amount_cents += o.amount_cents;
    g.orders.push(o);
    byBank.set(key, g);
  }
  const banks = [...byBank.values()].sort((a, b) => b.amount_cents - a.amount_cents || a.bank_name.localeCompare(b.bank_name, "de"));
  for (const g of banks) {
    const seen = new Map<ExemptionOrderOwner, number[]>();
    for (const o of g.orders) seen.set(o.owner, [...(seen.get(o.owner) ?? []), o.id]);
    for (const ids of seen.values()) {
      if (ids.length > 1) {
        warnings.push({
          code: "duplicate_order",
          order_ids: ids,
          message: `Bei ${g.bank_name} gelten für ${year} mehrere Aufträge derselben Person; eine Bank führt je Person nur einen.`,
        });
      }
    }
  }

  const limit = pools.reduce((s, p) => s + p.limit_cents, 0);
  const used = orders.reduce((s, o) => s + o.amount_cents, 0);
  return { allowance, pools, limit_cents: limit, used_cents: used, remaining_cents: limit - used, banks, warnings };
}
