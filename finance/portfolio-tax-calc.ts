/**
 * The German tax view of the portfolio (#1701) — informational, not tax
 * advice. Pure: the caller loads and converts the rows (finance/portfolio-tax.ts).
 *
 *   - Sales are matched FIFO per depot (finance/fifo.ts); the gain is the
 *     proceeds after fees, before taxes, minus the cost of the lots.
 *   - Each sale goes to a pot: shares (Aktien) to the stock pot, everything
 *     else (funds, ETFs, bonds, certificates) to the other pot. A loss from
 *     shares offsets only gains from shares (§ 20 Abs. 6 Satz 4 EStG); a
 *     loss in the other pot offsets any capital income. A security whose
 *     kind is unknown counts in the other pot and is flagged.
 *   - Income is what dividends and distributions paid before taxes. The
 *     Teilfreistellung of investment funds (§ 20 InvStG) is not applied: the
 *     app does not know a fund's equity ratio.
 *   - Losses left over carry into the next year, per pot, starting with the
 *     first year in the data. A bank keeps its own pots per depot and only a
 *     Verlustbescheinigung moves them to the return; this view is the
 *     household's return across the depots in scope.
 */

import { walkFifo, type FifoTx } from "./fifo";
import type { TaxPartKind } from "./depot-settlement-parser";

export type TaxPot = "stock" | "other";
/** The kind of a security as the quote provider says ("equity", "etf", "fund", "other"). */
export type SecurityKind = string | null;

export interface TaxTx extends FifoTx {
  key: string;
  name: string | null;
}

export const TAX_PART_KINDS: readonly TaxPartKind[] = [
  "kapitalertragsteuer",
  "solidaritaetszuschlag",
  "kirchensteuer",
  "quellensteuer",
  "sonstige",
];

export interface TaxSale {
  transaction_id: number;
  account_id: number;
  key: string;
  name: string | null;
  executed_at: string;
  pot: TaxPot;
  /** The security's kind is unknown: it counts in the other pot. */
  pot_guessed: boolean;
  quantity: number;
  proceeds: number | null;
  cost: number | null;
  gain: number | null;
}

export interface PotFigures {
  gains: number;
  losses: number;
  sale_count: number;
  /** Sales whose gain is unknown (missing cost or proceeds): left out of gains and losses. */
  unknown_count: number;
}

export interface TaxYearFigures {
  year: number;
  pots: Record<TaxPot, PotFigures>;
  /** Dividends and distributions before taxes. */
  income: number;
  income_count: number;
  /** Rows with income whose amount before taxes is unknown. */
  income_unknown_count: number;
  /** Tax charged on income a fund kept (Vorabpauschale, Thesaurierung); the income itself is not known. */
  accumulation_tax: number;
  accumulation_count: number;
  /** Losses brought in from the year before, per pot. */
  carry_in: Record<TaxPot, number>;
  /** Losses left after the offset, per pot, carried into the next year. */
  carry_out: Record<TaxPot, number>;
  /** Capital income after the offset, before the saver's allowance. */
  taxable: number;
  taxes: Record<TaxPartKind | "unsplit", number>;
  taxes_total: number;
  sales: TaxSale[];
  complete: boolean;
}

function num(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function yearOf(day: string): number {
  return Number(day.slice(0, 4));
}

export function potOf(kind: SecurityKind): { pot: TaxPot; guessed: boolean } {
  if (kind === "equity") return { pot: "stock", guessed: false };
  if (kind === null || kind === undefined || kind === "") return { pot: "other", guessed: true };
  return { pot: "other", guessed: false };
}

/** What a dividend paid before taxes: gross, else net plus the tax withheld. */
export function incomeBeforeTax(tx: Pick<FifoTx, "gross_amount" | "net_amount" | "tax">): number | null {
  const gross = num(tx.gross_amount);
  if (gross !== null) return gross;
  const net = num(tx.net_amount);
  if (net === null) return null;
  return net + (num(tx.tax) ?? 0);
}

function emptyPot(): PotFigures {
  return { gains: 0, losses: 0, sale_count: 0, unknown_count: 0 };
}

function emptyTaxes(): Record<TaxPartKind | "unsplit", number> {
  return { kapitalertragsteuer: 0, solidaritaetszuschlag: 0, kirchensteuer: 0, quellensteuer: 0, sonstige: 0, unsplit: 0 };
}

/** How far the single taxes may be from the transaction's tax and still split it. */
const SPLIT_TOLERANCE = 0.02;

/**
 * The transaction's tax by kind: the single taxes read from its paper when
 * they add up to it (signed like the tax: a refund is negative), else all
 * of it as `unsplit`.
 */
export function splitTax(
  tax: number,
  parts: Partial<Record<TaxPartKind, number>> | null | undefined,
): Partial<Record<TaxPartKind | "unsplit", number>> {
  if (!parts) return { unsplit: tax };
  const kinds = TAX_PART_KINDS.filter((k) => parts[k] !== undefined);
  const sum = kinds.reduce((s, k) => s + Math.abs(parts[k]!), 0);
  if (kinds.length === 0 || Math.abs(sum - Math.abs(tax)) > SPLIT_TOLERANCE * kinds.length) return { unsplit: tax };
  const sign = tax < 0 ? -1 : 1;
  return Object.fromEntries(kinds.map((k) => [k, sign * Math.abs(parts[k]!)]));
}

/**
 * The tax figures of every year in the data, oldest first, with the losses
 * carried from year to year.
 */
export function buildTaxYears(
  txs: readonly TaxTx[],
  kindByKey: ReadonlyMap<string, SecurityKind>,
  taxParts: ReadonlyMap<number, Partial<Record<TaxPartKind, number>> | null> = new Map(),
): TaxYearFigures[] {
  const years = new Map<number, TaxYearFigures>();
  const yearFig = (y: number) => {
    let f = years.get(y);
    if (!f) {
      f = {
        year: y,
        pots: { stock: emptyPot(), other: emptyPot() },
        income: 0,
        income_count: 0,
        income_unknown_count: 0,
        accumulation_tax: 0,
        accumulation_count: 0,
        carry_in: { stock: 0, other: 0 },
        carry_out: { stock: 0, other: 0 },
        taxable: 0,
        taxes: emptyTaxes(),
        taxes_total: 0,
        sales: [],
        complete: true,
      };
      years.set(y, f);
    }
    return f;
  };

  // Sales, FIFO per position across the depots in scope.
  const byKey = new Map<string, TaxTx[]>();
  for (const tx of txs) {
    const list = byKey.get(tx.key) ?? [];
    list.push(tx);
    byKey.set(tx.key, list);
  }
  const byId = new Map(txs.map((t) => [t.id, t]));
  for (const [key, list] of byKey) {
    const { pot, guessed } = potOf(kindByKey.get(key) ?? null);
    walkFifo(list, (sale) => {
      const f = yearFig(yearOf(sale.executedAt));
      const p = f.pots[pot];
      p.sale_count += 1;
      const gain = sale.gainBeforeTax;
      if (gain === null) {
        p.unknown_count += 1;
        f.complete = false;
      } else if (gain >= 0) {
        p.gains += gain;
      } else {
        p.losses += -gain;
      }
      f.sales.push({
        transaction_id: sale.transactionId,
        account_id: sale.accountId,
        key,
        name: byId.get(sale.transactionId)?.name ?? null,
        executed_at: sale.executedAt.slice(0, 10),
        pot,
        pot_guessed: guessed,
        quantity: sale.quantity,
        proceeds: sale.proceedsBeforeTax,
        cost: sale.cost,
        gain,
      });
    });
  }

  // Income and taxes.
  for (const tx of txs) {
    const day = tx.executed_at.slice(0, 10);
    const f = yearFig(yearOf(day));
    if (tx.kind === "dividend") {
      const income = incomeBeforeTax(tx);
      if (income === null) {
        f.income_unknown_count += 1;
        f.complete = false;
      } else {
        f.income += income;
        f.income_count += 1;
      }
    } else if (tx.kind === "tax") {
      f.accumulation_count += 1;
    }
    const tax = num(tx.tax) ?? (tx.kind === "tax" ? (() => {
      const net = num(tx.net_amount);
      return net === null ? null : Math.abs(net);
    })() : null);
    if (tax !== null && tax !== 0) {
      if (tx.kind === "tax") f.accumulation_tax += tax;
      for (const [kind, amount] of Object.entries(splitTax(tax, taxParts.get(tx.id)))) {
        f.taxes[kind as TaxPartKind | "unsplit"] += amount!;
      }
      f.taxes_total += tax;
    }
  }

  // The offset, year by year, with the losses carried forward.
  const out = [...years.values()].sort((a, b) => a.year - b.year);
  let carryStock = 0;
  let carryOther = 0;
  for (const f of out) {
    f.carry_in = { stock: carryStock, other: carryOther };
    let stock = f.pots.stock.gains - f.pots.stock.losses - carryStock;
    let other = f.pots.other.gains - f.pots.other.losses + f.income - carryOther;
    let stockLeft = 0;
    if (stock < 0) {
      stockLeft = -stock;
      stock = 0;
    }
    if (other < 0 && stock > 0) {
      const use = Math.min(stock, -other);
      stock -= use;
      other += use;
    }
    const otherLeft = other < 0 ? -other : 0;
    f.carry_out = { stock: stockLeft, other: otherLeft };
    f.taxable = stock + Math.max(other, 0);
    carryStock = stockLeft;
    carryOther = otherLeft;
    f.sales.sort((a, b) => a.executed_at.localeCompare(b.executed_at) || a.transaction_id - b.transaction_id);
  }
  return out;
}
