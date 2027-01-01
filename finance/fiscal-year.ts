/**
 * The Wirtschaftsjahr of a business (§ 4a EStG, documentation/plans/
 * steuer-landwirtschaft.md): named by the calendar year it begins in, as the
 * Anlage EÜR of that year covers it. A farm's year usually runs from July to
 * June; its profit belongs to the two calendar years it touches, in
 * proportion to the months (§ 4a Abs. 2 Nr. 1 EStG).
 */

import { depreciationOfYear, depreciationSchedule, type DepreciableAsset, type DepreciationYear } from "./depreciation";

/** The first months § 4a EStG and § 8c EStDV allow a farm: calendar year, May (Futterbau), July, September (Weinbau), October (Forst). */
export const FARM_YEAR_STARTS: readonly number[] = [1, 5, 7, 9, 10];

export interface FiscalPeriod {
  /** The calendar year the Wirtschaftsjahr begins in. */
  year: number;
  /** YYYY-MM-DD, both inclusive. */
  from: string;
  to: string;
  /** "2025" or "2025/2026". */
  label: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function fiscalPeriod(year: number, start: number): FiscalPeriod {
  if (start === 1) return { year, from: `${year}-01-01`, to: `${year}-12-31`, label: String(year) };
  const lastDay = new Date(Date.UTC(year + 1, start - 1, 0)).getUTCDate();
  return { year, from: `${year}-${pad(start)}-01`, to: `${year + 1}-${pad(start - 1)}-${pad(lastDay)}`, label: `${year}/${year + 1}` };
}

/** The year a Wirtschaftsjahr began in, for a date in it. */
export function fiscalYearOf(iso: string, start: number): number {
  const year = Number(iso.slice(0, 4));
  return Number(iso.slice(5, 7)) >= start ? year : year - 1;
}

/** A date moved back so that the Wirtschaftsjahr falls on its calendar year; only year and month count for the AfA. */
function shifted(iso: string, start: number): string {
  const month = Number(iso.slice(5, 7)) - (start - 1);
  const year = Number(iso.slice(0, 4));
  return month >= 1 ? `${year}-${pad(month)}-01` : `${year - 1}-${pad(month + 12)}-01`;
}

function shiftedAsset(asset: DepreciableAsset, start: number): DepreciableAsset {
  if (start === 1) return asset;
  return {
    ...asset,
    acquisition_date: shifted(asset.acquisition_date, start),
    afa_start_date: asset.afa_start_date ? shifted(asset.afa_start_date, start) : null,
    disposal_date: asset.disposal_date ? shifted(asset.disposal_date, start) : null,
  };
}

/** The asset's AfA of one Wirtschaftsjahr. */
export function depreciationOfFiscalYear(asset: DepreciableAsset, year: number, start: number): DepreciationYear {
  return depreciationOfYear(shiftedAsset(asset, start), year);
}

/** The whole schedule, one row per Wirtschaftsjahr. */
export function fiscalSchedule(asset: DepreciableAsset, untilYear: number, start: number): DepreciationYear[] {
  return depreciationSchedule(shiftedAsset(asset, start), untilYear);
}

/** A profit's shares of the calendar years the Wirtschaftsjahr begins and ends in; together they are the profit, to the cent. */
export function calendarShares(profit: number, start: number): { beginning: number; ending: number; months: { beginning: number; ending: number } } {
  const months = { beginning: 13 - start, ending: start - 1 };
  const beginning = Math.round((profit * months.beginning) / 12);
  return { beginning, ending: profit - beginning, months };
}
