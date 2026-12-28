/**
 * The Kindergeld a child had a claim to in a tax year, for Zeile 6 of the
 * Anlage Kind (documentation/plans/steuer-ausfuellhilfe.md).
 *
 * The form asks for the claim of the whole year, not what was paid out and
 * not to whom. A Kindergeldbescheid rarely says that number: it sets a
 * monthly amount from a month on, often years before, and sometimes until a
 * month. So the year's claim is the months of the year the Bescheid covers
 * times the monthly rate of that year (§ 66 Abs. 1 EStG), never the amount
 * printed on an old Bescheid.
 *
 * Months are kept as `yyyymm` numbers (202503 = März 2025), so they can be
 * stored as a value of `document_tax_value` and compared as numbers.
 *
 * Pure: no database, no model.
 */

/**
 * § 66 Abs. 1 EStG, per month and child. Since 2023 the rate no longer
 * depends on the child's position among its siblings; before, it did, and
 * the year's claim then comes from the amount on the Bescheid.
 */
export const KINDERGELD_MONTHLY_CENTS: Readonly<Record<number, number>> = {
  2023: 25000,
  2024: 25000,
  2025: 25500,
  2026: 25900,
};

const FIRST_UNIFORM_YEAR = 2023;
const LAST_KNOWN_YEAR = Math.max(...Object.keys(KINDERGELD_MONTHLY_CENTS).map(Number));

export interface KindergeldRate {
  cents: number;
  /** Where the rate comes from: "Satz 2025" or "Betrag laut Bescheid". */
  source: string;
  /** The rate is the amount read off the Bescheid (years before 2023). */
  fromBescheid: boolean;
  /** Why the rate may not be right, for a note beside the value. */
  caveat: string | null;
}

/**
 * The monthly rate of `year`. Before 2023 the rate depended on how many
 * older siblings the child had, so the amount read off the Bescheid is
 * taken; after the last year in the table, the newest known rate.
 */
export function kindergeldRate(year: number, printedCents: number): KindergeldRate {
  const own = KINDERGELD_MONTHLY_CENTS[year];
  if (own !== undefined) return { cents: own, source: `Satz ${year}`, fromBescheid: false, caveat: null };
  if (year < FIRST_UNIFORM_YEAR) {
    return {
      cents: printedCents,
      source: "Betrag laut Bescheid",
      fromBescheid: true,
      caveat: `Bis ${FIRST_UNIFORM_YEAR - 1} hing der Satz davon ab, das wievielte Kind es ist; gerechnet mit dem Betrag laut Bescheid.`,
    };
  }
  return {
    cents: KINDERGELD_MONTHLY_CENTS[LAST_KNOWN_YEAR]!,
    source: `Satz ${LAST_KNOWN_YEAR}`,
    fromBescheid: false,
    caveat: `Der Satz für ${year} ist noch nicht hinterlegt; gerechnet mit dem Satz ${LAST_KNOWN_YEAR}.`,
  };
}

const MONTH_NAMES: readonly string[] = [
  "januar", "februar", "märz", "april", "mai", "juni",
  "juli", "august", "september", "oktober", "november", "dezember",
];

const monthKey = (year: number, month: number): number | null =>
  year >= 1990 && year <= 2100 && month >= 1 && month <= 12 ? year * 100 + month : null;

/**
 * A month as printed on a Bescheid: "03/2025", "03.2025", "3-2025",
 * "März 2025", "Mär. 2025", "01.03.2025" (a day counts as its month).
 * Null for anything else, and for a year with two digits: "03/25" could be
 * read either way round.
 */
export function parseMonth(printed: string): number | null {
  const s = printed.trim().toLowerCase().replace(/\s+/g, " ");
  const date = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (date) return Number(date[1]) >= 1 && Number(date[1]) <= 31 ? monthKey(Number(date[3]), Number(date[2])) : null;
  const numeric = /^(\d{1,2}) ?[./-] ?(\d{4})$/.exec(s);
  if (numeric) return monthKey(Number(numeric[2]), Number(numeric[1]));
  const named = /^([a-zäöü]+)\.? (\d{4})$/.exec(s);
  if (named) {
    const word = named[1]!.replace("maerz", "märz");
    const index = MONTH_NAMES.findIndex((m) => m === word || (word.length >= 3 && m.startsWith(word)));
    return index >= 0 ? monthKey(Number(named[2]), index + 1) : null;
  }
  return null;
}

/** "03/2025". */
export function formatMonth(key: number): string {
  return `${String(key % 100).padStart(2, "0")}/${Math.floor(key / 100)}`;
}

/** The month before: 202501 → 202412. */
export function previousMonth(key: number): number {
  return key % 100 === 1 ? key - 100 + 11 : key - 1;
}

/**
 * The months of `year` from `from` to `to` (both included); `to` null means
 * the Bescheid names no end. Empty when the period lies outside the year.
 */
export function monthsInYear(year: number, from: number, to: number | null): number[] {
  const out: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const key = year * 100 + m;
    if (key >= from && (to === null || key <= to)) out.push(key);
  }
  return out;
}

/** "03/2025–09/2025", or a single month. */
export function describeMonths(months: readonly number[]): string {
  if (!months.length) return "";
  const first = formatMonth(months[0]!);
  const last = formatMonth(months[months.length - 1]!);
  return first === last ? first : `${first}–${last}`;
}
