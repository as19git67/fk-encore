/**
 * The portfolio's inputs in euros (#1701).
 *
 * Every money field of a transaction is converted at the rate of its own
 * day, every field of a holding snapshot at the snapshot's day, a quote at
 * the day it was priced (finance/fx.ts). A row whose currency has no rate
 * for its day keeps its quantity and loses its amounts: the FIFO walk and
 * the valuation then report it as incomplete instead of adding dollars to
 * euros. Rows already in euros are returned unchanged.
 */

import { BASE_CURRENCY, FxRates, loadFxRates, normalizeCurrency, type MissingRate } from "./fx";
import { quoteDay, type StoredQuote } from "./quote-store";
import type { DepotAccount, DepotTxRow, HoldingRow } from "./portfolio";

const TX_MONEY = ["price", "gross_amount", "fees", "tax", "net_amount"] as const;
const HOLDING_MONEY = ["price", "value", "acquisition_price"] as const;

export interface EuroInputs {
  holdings: HoldingRow[];
  txs: DepotTxRow[];
  quotes: Map<string, StoredQuote>;
  /** Currency and day of every amount that had no rate. */
  missing: MissingRate[];
  /** Whether any amount was in another currency. */
  converted: boolean;
}

function convertFields<T extends object>(
  row: T,
  fields: readonly (keyof T & string)[],
  rate: number | null,
  scale: Partial<Record<keyof T & string, number>>,
): T {
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const f of fields) {
    const raw = (row as Record<string, unknown>)[f];
    if (raw === null || raw === undefined) continue;
    const n = Number(raw);
    out[f] = rate === null || !Number.isFinite(n) ? null : (n / rate).toFixed(scale[f] ?? 2);
  }
  return out as T;
}

export function toEuroInputs(
  depots: readonly Pick<DepotAccount, "id" | "currency_code">[],
  holdings: HoldingRow[],
  txs: DepotTxRow[],
  quotes: ReadonlyMap<string, StoredQuote>,
  rates: FxRates,
): EuroInputs {
  const depotCurrency = new Map(depots.map((d) => [d.id, normalizeCurrency(d.currency_code) ?? BASE_CURRENCY]));
  const currencyOf = (raw: string | null, accountId: number) =>
    normalizeCurrency(raw) ?? depotCurrency.get(accountId) ?? BASE_CURRENCY;
  let converted = false;

  const outTxs = txs.map((tx): DepotTxRow => {
    const c = currencyOf(tx.currency, tx.account_id);
    if (c === BASE_CURRENCY) return tx;
    converted = true;
    const rate = rates.perEur(c, tx.executed_at.slice(0, 10));
    return { ...convertFields(tx, TX_MONEY, rate, { price: 6 }), currency: BASE_CURRENCY };
  });

  const outHoldings = holdings.map((h): HoldingRow => {
    const c = currencyOf(h.currency, h.account_id);
    if (c === BASE_CURRENCY) return h;
    converted = true;
    const rate = rates.perEur(c, h.as_of.slice(0, 10));
    return { ...convertFields(h, HOLDING_MONEY, rate, { price: 6, acquisition_price: 6 }), currency: BASE_CURRENCY, fx_converted: true };
  });

  const outQuotes = new Map<string, StoredQuote>();
  for (const [key, q] of quotes) {
    const c = normalizeCurrency(q.currency);
    if (!c || c === BASE_CURRENCY) {
      outQuotes.set(key, q);
      continue;
    }
    const rate = rates.perEur(c, quoteDay(q.at));
    // A quote without a rate is dropped: the bank's price values the position.
    if (rate !== null) outQuotes.set(key, { ...q, price: q.price / rate, currency: BASE_CURRENCY });
  }

  return { holdings: outHoldings, txs: outTxs, quotes: outQuotes, missing: rates.missing, converted };
}

/** The currencies of the rows and the earliest day an amount needs a rate. */
export function currenciesNeeded(
  depots: readonly Pick<DepotAccount, "currency_code">[],
  holdings: readonly HoldingRow[],
  txs: readonly DepotTxRow[],
  quotes: ReadonlyMap<string, StoredQuote>,
): { currencies: Set<string>; from: string | null } {
  const currencies = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const c = normalizeCurrency(raw);
    if (c && c !== BASE_CURRENCY) currencies.add(c);
  };
  for (const d of depots) add(d.currency_code);
  for (const h of holdings) add(h.currency);
  for (const t of txs) add(t.currency);
  for (const q of quotes.values()) add(q.currency);
  let from: string | null = null;
  for (const t of txs) {
    const d = t.executed_at.slice(0, 10);
    if (!from || d < from) from = d;
  }
  for (const h of holdings) {
    const d = h.as_of.slice(0, 10);
    if (!from || d < from) from = d;
  }
  return { currencies, from };
}

/** Loads the rates the rows need and converts them. */
export async function euroInputs(
  depots: readonly Pick<DepotAccount, "id" | "currency_code">[],
  holdings: HoldingRow[],
  txs: DepotTxRow[],
  quotes: ReadonlyMap<string, StoredQuote> = new Map(),
): Promise<EuroInputs> {
  const { currencies, from } = currenciesNeeded(depots, holdings, txs, quotes);
  const rates = currencies.size === 0 ? new FxRates([]) : await loadFxRates(currencies, from);
  return toEuroInputs(depots, holdings, txs, quotes, rates);
}
