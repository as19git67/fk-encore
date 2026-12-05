/**
 * FIFO lots per depot and position (#1701).
 *
 * German tax law matches a sale against the shares bought first, per depot
 * (§ 20 Abs. 4 Satz 7 EStG for securities in collective custody). Every
 * endpoint that reports realized G/L or a cost basis computed from trades
 * walks the transactions here, so they all use the same method:
 *
 *   - buy:    a new lot with what was paid (fees included — the tax office
 *             counts them as Anschaffungsnebenkosten), else amount × price,
 *   - in:     the lots of a matching `out` of another depot (a transfer
 *             keeps the acquisition dates and costs), else a lot at the
 *             row's price, else a lot of unknown cost,
 *   - sell:   consumes the oldest lots; the gain is the proceeds minus their
 *             cost, both after fees — once with the proceeds after taxes
 *             (what the portfolio counts) and once before (the tax base),
 *   - out:    removes the oldest lots without a gain,
 *   - split:  the row's amount is the change in the share count; every
 *             open lot is scaled by the same factor, its cost unchanged,
 *   - corp_action: the effect is unknown — the position is incomplete.
 *
 * Pure: amounts come in already converted to the currency the result is
 * wanted in (see finance/fx.ts); nothing here reads the database.
 */

/** The fields of a depot transaction the walk reads. */
export interface FifoTx {
  id: number;
  account_id: number;
  kind: string;
  executed_at: string;
  amount: string | null;
  price: string | null;
  gross_amount?: string | null;
  fees?: string | null;
  tax?: string | null;
  net_amount: string | null;
}

/** Shares bought together, still held. */
export interface FifoLot {
  /** The transaction that brought the shares in (the buy, or the `in`). */
  transactionId: number;
  /** When the shares were acquired: the buy's day, kept across a transfer. */
  acquiredAt: string;
  quantity: number;
  /** What the shares cost in total; null when the buy or transfer had no price. */
  cost: number | null;
}

/** One lot (or part of one) a sale consumed. */
export interface FifoMatch {
  acquiredAt: string;
  quantity: number;
  cost: number | null;
}

export interface FifoSale {
  transactionId: number;
  accountId: number;
  executedAt: string;
  /** Quantity sold. */
  quantity: number;
  /** Proceeds after fees and taxes. Null when the row has neither net nor price. */
  proceeds: number | null;
  /** Proceeds after fees, before taxes — the tax base. */
  proceedsBeforeTax: number | null;
  /** Cost of the lots consumed; null when any of them is unknown or the depot held too few. */
  cost: number | null;
  gain: number | null;
  gainBeforeTax: number | null;
  /** cost / quantity. */
  costPerUnit: number | null;
  lots: FifoMatch[];
}

export interface FifoDepot {
  accountId: number;
  /** Open lots, oldest first. */
  lots: FifoLot[];
  /**
   * False when a row lacked what the walk needs (no quantity, no price, a
   * corporate action, a sale of more than was held): its figures are partial.
   */
  complete: boolean;
  /** A row without a quantity came in: the share count is unknown from then on. */
  unknownQuantity: boolean;
}

export interface FifoResult {
  sales: FifoSale[];
  depots: Map<number, FifoDepot>;
}

/** How far apart a transfer's `out` and `in` may be booked. */
export const TRANSFER_WINDOW_DAYS = 14;
const QTY_EPSILON = 1e-8;

function num(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function day(raw: string): string {
  return raw.slice(0, 10);
}

function dayDiff(a: string, b: string): number {
  return Math.abs(Date.parse(`${day(a)}T00:00:00Z`) - Date.parse(`${day(b)}T00:00:00Z`)) / 86_400_000;
}

/**
 * What a buy cost: the amount paid with its fees, else quantity × price.
 * Null without a quantity or either figure.
 */
export function lotCost(tx: Pick<FifoTx, "amount" | "price" | "net_amount">): { qty: number; cost: number } | null {
  const qty = num(tx.amount);
  if (qty === null || qty <= 0) return null;
  const paid = num(tx.net_amount);
  if (paid !== null && Math.abs(paid) > 0) return { qty, cost: Math.abs(paid) };
  const price = num(tx.price);
  if (price === null || price <= 0) return null;
  return { qty, cost: qty * price };
}

/** Proceeds of a sale after fees and taxes: net first, else amount × price. */
export function saleProceeds(tx: FifoTx): number | null {
  const net = num(tx.net_amount);
  if (net !== null) return Math.abs(net);
  const a = num(tx.amount);
  const p = num(tx.price);
  if (a === null || p === null) return null;
  return Math.abs(a) * p - Math.abs(num(tx.fees) ?? 0);
}

/**
 * Proceeds of a sale after fees, before taxes: gross − fees, else net plus
 * the tax withheld (a refund is negative and so comes off), else
 * amount × price − fees.
 */
export function saleProceedsBeforeTax(tx: FifoTx): number | null {
  const fees = Math.abs(num(tx.fees) ?? 0);
  const gross = num(tx.gross_amount);
  if (gross !== null) return Math.abs(gross) - fees;
  const net = num(tx.net_amount);
  if (net !== null) return Math.abs(net) + (num(tx.tax) ?? 0);
  const a = num(tx.amount);
  const p = num(tx.price);
  if (a === null || p === null) return null;
  return Math.abs(a) * p - fees;
}

/**
 * Pairs each `in` with the `out` of another depot it continues: the same
 * quantity, booked within TRANSFER_WINDOW_DAYS. Each `out` pairs once, the
 * closest `in` first.
 */
function pairTransfers(txs: FifoTx[]): Map<number, FifoTx> {
  const outs = txs.filter((t) => t.kind === "out" && (num(t.amount) ?? 0) > 0);
  const ins = txs.filter((t) => t.kind === "in" && (num(t.amount) ?? 0) > 0);
  const candidates: Array<{ in: FifoTx; out: FifoTx; gap: number }> = [];
  for (const i of ins) {
    for (const o of outs) {
      if (o.account_id === i.account_id) continue;
      if (Math.abs(Math.abs(num(o.amount)!) - Math.abs(num(i.amount)!)) > QTY_EPSILON) continue;
      const gap = dayDiff(o.executed_at, i.executed_at);
      if (gap > TRANSFER_WINDOW_DAYS) continue;
      candidates.push({ in: i, out: o, gap });
    }
  }
  candidates.sort((a, b) => a.gap - b.gap || a.in.id - b.in.id || a.out.id - b.out.id);
  const paired = new Map<number, FifoTx>();
  const usedOut = new Set<number>();
  for (const c of candidates) {
    if (paired.has(c.in.id) || usedOut.has(c.out.id)) continue;
    paired.set(c.in.id, c.out);
    usedOut.add(c.out.id);
  }
  return paired;
}

/** Removes `qty` shares from the front of `lots`, returning what was taken. */
function takeOldest(lots: FifoLot[], qty: number): { taken: FifoMatch[]; short: number; lotsTaken: FifoLot[] } {
  const taken: FifoMatch[] = [];
  const lotsTaken: FifoLot[] = [];
  let rest = qty;
  while (rest > QTY_EPSILON && lots.length > 0) {
    const lot = lots[0]!;
    const q = Math.min(lot.quantity, rest);
    const share = lot.quantity > 0 ? q / lot.quantity : 0;
    const cost = lot.cost === null ? null : lot.cost * share;
    taken.push({ acquiredAt: lot.acquiredAt, quantity: q, cost });
    lotsTaken.push({ transactionId: lot.transactionId, acquiredAt: lot.acquiredAt, quantity: q, cost });
    if (q >= lot.quantity - QTY_EPSILON) {
      lots.shift();
    } else {
      lot.quantity -= q;
      if (lot.cost !== null && cost !== null) lot.cost -= cost;
    }
    rest -= q;
  }
  return { taken, short: Math.max(0, rest), lotsTaken };
}

/**
 * Walks one position's transactions across every depot in `txs`. Lots stay
 * in their depot; a transfer to another depot in the set takes its lots along.
 */
export function walkFifo(txs: FifoTx[], onSale?: (sale: FifoSale) => void): FifoResult {
  const paired = pairTransfers(txs);
  const outOfIn = new Map<number, number>(); // out id → in id
  for (const [inId, out] of paired) outOfIn.set(out.id, inId);

  // Within a day shares come in before they go out: a sale cannot sell
  // what was bought later that day. A paired `in` goes right after its
  // `out`, whichever was booked first.
  const effectiveDay = new Map<number, string>();
  for (const t of txs) {
    const out = paired.get(t.id);
    const d = day(t.executed_at);
    effectiveDay.set(t.id, out && day(out.executed_at) > d ? day(out.executed_at) : d);
  }
  const rank = (t: FifoTx) => (paired.has(t.id) ? 2 : t.kind === "buy" || t.kind === "in" ? 0 : 1);
  const sorted = [...txs].sort((a, b) => {
    const da = effectiveDay.get(a.id)!;
    const db = effectiveDay.get(b.id)!;
    if (da !== db) return da < db ? -1 : 1;
    return rank(a) - rank(b) || a.id - b.id;
  });

  const depots = new Map<number, FifoDepot>();
  const depotOf = (id: number) => {
    let d = depots.get(id);
    if (!d) {
      d = { accountId: id, lots: [], complete: true, unknownQuantity: false };
      depots.set(id, d);
    }
    return d;
  };
  const carried = new Map<number, { lots: FifoLot[]; complete: boolean }>(); // in id → lots
  const sales: FifoSale[] = [];

  for (const tx of sorted) {
    const d = depotOf(tx.account_id);
    const qty = num(tx.amount);
    switch (tx.kind) {
      case "buy":
      case "in": {
        const fromOut = tx.kind === "in" ? carried.get(tx.id) : undefined;
        if (fromOut) {
          d.lots.push(...fromOut.lots.map((l) => ({ ...l })));
          if (!fromOut.complete) d.complete = false;
          break;
        }
        if (qty === null || qty <= 0) {
          d.complete = false;
          d.unknownQuantity = true;
          break;
        }
        // A transfer in carries no payment of its own: its price is the cost.
        const bought = lotCost(tx.kind === "buy" ? tx : { ...tx, net_amount: null });
        if (!bought) d.complete = false;
        d.lots.push({ transactionId: tx.id, acquiredAt: day(tx.executed_at), quantity: qty, cost: bought?.cost ?? null });
        break;
      }
      case "sell": {
        if (qty === null || qty <= 0) {
          d.complete = false;
          break;
        }
        const { taken, short } = takeOldest(d.lots, qty);
        const proceeds = saleProceeds(tx);
        const proceedsBeforeTax = saleProceedsBeforeTax(tx);
        const known = !d.unknownQuantity && short <= QTY_EPSILON && taken.every((m) => m.cost !== null);
        if (!known || proceeds === null) d.complete = false;
        const cost = known ? taken.reduce((s, m) => s + m.cost!, 0) : null;
        const sale: FifoSale = {
          transactionId: tx.id,
          accountId: tx.account_id,
          executedAt: tx.executed_at,
          quantity: qty,
          proceeds,
          proceedsBeforeTax,
          cost,
          gain: cost === null || proceeds === null ? null : proceeds - cost,
          gainBeforeTax: cost === null || proceedsBeforeTax === null ? null : proceedsBeforeTax - cost,
          costPerUnit: cost === null ? null : cost / qty,
          lots: taken,
        };
        sales.push(sale);
        onSale?.(sale);
        break;
      }
      case "out": {
        if (qty === null || qty <= 0) {
          d.complete = false;
          break;
        }
        const { lotsTaken, short } = takeOldest(d.lots, qty);
        const inId = outOfIn.get(tx.id);
        if (inId !== undefined) {
          carried.set(inId, { lots: lotsTaken, complete: short <= QTY_EPSILON && !d.unknownQuantity });
        }
        break;
      }
      case "split": {
        const held = d.lots.reduce((s, l) => s + l.quantity, 0);
        if (qty === null || d.unknownQuantity || held <= QTY_EPSILON || held + qty <= QTY_EPSILON) {
          d.complete = false;
          break;
        }
        const factor = (held + qty) / held;
        for (const l of d.lots) l.quantity *= factor;
        break;
      }
      case "corp_action":
        d.complete = false;
        break;
      default:
        // dividend, tax: no effect on the lots.
        break;
    }
  }

  return { sales, depots };
}

/** Shares held and their cost per the open lots; cost null when any lot's is unknown. */
export function openLotTotals(depot: FifoDepot | undefined): { quantity: number; cost: number | null } {
  if (!depot) return { quantity: 0, cost: null };
  let quantity = 0;
  let cost: number | null = 0;
  for (const l of depot.lots) {
    quantity += l.quantity;
    cost = cost === null || l.cost === null ? null : cost + l.cost;
  }
  return { quantity, cost: depot.unknownQuantity ? null : cost };
}
