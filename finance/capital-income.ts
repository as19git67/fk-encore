// Expected capital income per bank (documentation/plans/freistellungsauftraege.md,
// stage 3, issue #1549).
//
// Pure functions over what the API loads: interest bookings and statement
// readings, account balances and rates, and the depot figures of the year
// (finance/portfolio-tax-calc.ts). Every figure keeps its sources so the
// page can show where it came from. Amounts are euros.
//
// Interest is attributed to the year its period ends in (a reading), or
// the year it was booked — the year the bank's certificate counts it in.
// A fixed-term deposit whose period ends next year is next year's income;
// that is deliberate, not a bug.

export interface InterestBookingIn {
  id: number;
  account_id: number;
  /** YYYY-MM-DD or a timestamp starting with it. */
  date: string;
  amount: number;
}

export interface InterestReadingIn {
  id: number;
  account_id: number | null;
  document_id: number;
  period_to: string | null;
  doc_date: string | null;
  interest: number;
  tax: number | null;
  rate_bp: number | null;
  transaction_id: number | null;
  status: "proposed" | "accepted" | "rejected";
}

export type SourceKind = "booking" | "reading" | "projection" | "dividend" | "expected_dividend" | "sale" | "tax";

export interface IncomeSource {
  kind: SourceKind;
  /** Booking, reading or depot transaction id; null for a projection. */
  id: number | null;
  account_id: number;
  date: string | null;
  amount: number;
  /** The document a reading came from. */
  document_id?: number | null;
  /** The reading a booking was matched with. */
  reading_id?: number | null;
  label?: string | null;
}

/** The date's year. */
export function yearOf(date: string): number {
  return Number(date.slice(0, 4));
}

export function readingYear(r: Pick<InterestReadingIn, "period_to" | "doc_date">): number | null {
  const d = r.period_to ?? r.doc_date;
  return d ? yearOf(d) : null;
}

/**
 * The interest realised on these accounts in the year. A booking that a
 * reading matched counts once, with the reading's amount before tax; a
 * reading without a booking counts by itself; a booking without a reading
 * counts as booked. `linkedTxIds` are all bookings any reading matched, in
 * any year, so a booking is never counted beside its reading.
 */
export function realisedInterest(
  accountIds: ReadonlySet<number>,
  year: number,
  bookings: readonly InterestBookingIn[],
  readings: readonly InterestReadingIn[],
): { total: number; tax: number; sources: IncomeSource[] } {
  const sources: IncomeSource[] = [];
  let tax = 0;
  const linked = new Set(readings.filter((r) => r.status !== "rejected" && r.transaction_id !== null).map((r) => r.transaction_id!));
  const bookingById = new Map(bookings.map((b) => [b.id, b]));
  for (const r of readings) {
    if (r.status === "rejected" || r.account_id === null || !accountIds.has(r.account_id)) continue;
    if (readingYear(r) !== year) continue;
    const b = r.transaction_id !== null ? bookingById.get(r.transaction_id) : undefined;
    sources.push({
      kind: b ? "booking" : "reading",
      id: b ? b.id : r.id,
      account_id: r.account_id,
      date: b ? b.date.slice(0, 10) : r.period_to ?? r.doc_date,
      amount: r.interest,
      document_id: r.document_id,
      reading_id: r.id,
    });
    tax += r.tax ?? 0;
  }
  for (const b of bookings) {
    if (!accountIds.has(b.account_id) || linked.has(b.id) || yearOf(b.date) !== year) continue;
    sources.push({ kind: "booking", id: b.id, account_id: b.account_id, date: b.date.slice(0, 10), amount: b.amount });
  }
  sources.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  return { total: round2(sources.reduce((s, x) => s + x.amount, 0)), tax: round2(tax), sources };
}

export interface RateOf {
  bp: number | null;
  source: "reading" | "manual" | null;
  /** The reading the rate came from. */
  reading_id: number | null;
}

/** The account's rate: from its newest reading with a rate, else the rate entered on the account. */
export function rateOf(accountId: number, readings: readonly InterestReadingIn[], manualBp: number | null): RateOf {
  const withRate = readings
    .filter((r) => r.account_id === accountId && r.status !== "rejected" && r.rate_bp !== null)
    .sort((a, b) => (b.period_to ?? b.doc_date ?? "").localeCompare(a.period_to ?? a.doc_date ?? ""));
  if (withRate.length > 0) return { bp: withRate[0].rate_bp, source: "reading", reading_id: withRate[0].id };
  if (manualBp !== null) return { bp: manualBp, source: "manual", reading_id: null };
  return { bp: null, source: null, reading_id: null };
}

function daysInYear(year: number): number {
  return (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
}

/**
 * Interest still to come in the year: balance × rate × the part of the year
 * after `asOf`. Nothing for a year that is over, the whole year for one
 * still ahead, nothing on a balance at or below zero.
 */
export function projectedInterest(balance: number, rateBp: number, asOf: string, year: number): number {
  if (balance <= 0 || rateBp <= 0) return 0;
  const asOfYear = yearOf(asOf);
  if (year < asOfYear) return 0;
  const total = daysInYear(year);
  let remaining = total;
  if (year === asOfYear) {
    const end = Date.UTC(year + 1, 0, 1);
    const from = Date.parse(`${asOf.slice(0, 10)}T00:00:00Z`) + 86_400_000;
    remaining = Math.max(0, (end - from) / 86_400_000);
  }
  return round2(balance * (rateBp / 10_000) * (remaining / total));
}

export interface DividendEvent {
  id: number;
  account_id: number;
  key: string;
  name: string | null;
  date: string;
  /** Before taxes. */
  amount: number;
}

/** How close this year's payout must be to last year's to count as the same one. */
const SAME_PAYOUT_DAYS = 45;

function shiftToYear(date: string, year: number): string {
  const md = date.slice(5, 10) === "02-29" ? "02-28" : date.slice(5, 10);
  return `${year}-${md}`;
}

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/**
 * Dividends still expected in the year: each payout of the year before, of
 * a position still held, on its day moved into this year, when that day is
 * after `asOf` and no payout of the same position came within 45 days of
 * it already. Nothing for a year that is over.
 */
export function expectedDividends(
  lastYear: readonly DividendEvent[],
  thisYear: readonly DividendEvent[],
  held: ReadonlySet<string>,
  asOf: string,
  year: number,
): IncomeSource[] {
  if (year < yearOf(asOf)) return [];
  const out: IncomeSource[] = [];
  for (const e of lastYear) {
    if (yearOf(e.date) !== year - 1 || !held.has(`${e.account_id}|${e.key}`)) continue;
    const day = shiftToYear(e.date.slice(0, 10), year);
    if (day <= asOf.slice(0, 10)) continue;
    const paid = thisYear.some(
      (t) => t.account_id === e.account_id && t.key === e.key && daysApart(t.date.slice(0, 10), day) <= SAME_PAYOUT_DAYS,
    );
    if (paid) continue;
    out.push({ kind: "expected_dividend", id: e.id, account_id: e.account_id, date: day, amount: e.amount, label: e.name ?? e.key });
  }
  return out.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
}

export interface CashAccountIn {
  id: number;
  label: string;
  balance: number | null;
  balance_as_of: string | null;
  manual_rate_bp: number | null;
  /** Interest expected for the year, entered by hand (euros); null when none. */
  estimate?: number | null;
}

export interface AccountProjection {
  account_id: number;
  label: string;
  balance: number | null;
  balance_as_of: string | null;
  rate_bp: number | null;
  rate_source: RateOf["source"];
  rate_reading_id: number | null;
  projected: number;
  /** The interest expected for the year by hand, when the projection comes from it. */
  estimate: number | null;
  /** Interest was seen on the account, but the rate or the balance is missing. */
  incomplete: boolean;
}

/**
 * Projection per cash account. Only accounts that earn interest count: one
 * with a rate or an estimate, or one interest was seen on (realised this
 * year or a reading ever). An account with interest but no rate or balance
 * makes the projection incomplete instead of guessing.
 *
 * An estimate by hand (accounts without FinTS) wins over balance × rate:
 * what is still expected is the estimate minus the interest already found
 * on the account this year (statements, bookings), never below zero.
 */
export function projectAccounts(
  accounts: readonly CashAccountIn[],
  readings: readonly InterestReadingIn[],
  realised: readonly IncomeSource[],
  asOf: string,
  year: number,
): AccountProjection[] {
  const out: AccountProjection[] = [];
  for (const a of accounts) {
    const rate = rateOf(a.id, readings, a.manual_rate_bp);
    const estimate = a.estimate ?? null;
    const earns =
      estimate !== null ||
      rate.bp !== null ||
      realised.some((s) => s.account_id === a.id) ||
      readings.some((r) => r.account_id === a.id && r.status !== "rejected");
    if (!earns) continue;
    const needsProjection = year >= yearOf(asOf);
    const found = realised.filter((s) => s.account_id === a.id).reduce((t, s) => t + s.amount, 0);
    const projected =
      estimate !== null
        ? needsProjection ? round2(Math.max(0, estimate - found)) : 0
        : rate.bp !== null && a.balance !== null ? projectedInterest(a.balance, rate.bp, asOf, year) : 0;
    out.push({
      account_id: a.id,
      label: a.label,
      balance: a.balance,
      balance_as_of: a.balance_as_of,
      rate_bp: rate.bp,
      rate_source: rate.source,
      rate_reading_id: rate.reading_id,
      projected,
      estimate,
      incomplete: estimate === null && needsProjection && (rate.bp === null || a.balance === null),
    });
  }
  return out;
}

export interface DepotFiguresIn {
  /** Dividends of the year before taxes. */
  dividends: number;
  /** Realised gains minus losses of the year (both pots). */
  gains_net: number;
  /** Capital income after the loss offset, before the allowance — what the bank's order is charged with. */
  taxable: number;
  /** Taxes withheld in the depots this year. */
  taxes: number;
  /** Tax on accumulating funds (Vorabpauschale): the income itself is not known. */
  accumulation_tax: number;
  complete: boolean;
}

export interface BankForecast {
  /** Realised so far: interest plus the depots' taxable income. */
  realised: number;
  /** Still expected: projected interest plus expected dividends. */
  expected: number;
  total: number;
  /** Taxes withheld so far. */
  tax_withheld: number;
  /** order − total; negative = the bank will withhold tax on the rest. */
  headroom: number | null;
  incomplete: boolean;
}

/** One bank's figures from its parts. `order` is null when the bank has no order. */
export function bankForecast(p: {
  interest: number;
  interest_tax: number;
  projected: AccountProjection[];
  expected_dividends: IncomeSource[];
  depot: DepotFiguresIn | null;
  order: number | null;
}): BankForecast {
  const projected = p.projected.reduce((s, a) => s + a.projected, 0);
  const expDiv = p.expected_dividends.reduce((s, e) => s + e.amount, 0);
  const realised = p.interest + (p.depot ? p.depot.taxable : 0);
  const expected = projected + expDiv;
  const total = realised + expected;
  return {
    realised: round2(realised),
    expected: round2(expected),
    total: round2(total),
    tax_withheld: round2(p.interest_tax + (p.depot ? p.depot.taxes : 0)),
    headroom: p.order === null ? null : round2(p.order - Math.max(0, total)),
    incomplete: p.projected.some((a) => a.incomplete) || (p.depot !== null && !p.depot.complete),
  };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
