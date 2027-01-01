/**
 * What a rented property adds to its Anlage V without a Beleg
 * (documentation/plans/steuer-vermietung.md, stages 2 and 3), as pure
 * functions:
 *
 * - the AfA of the building (Zeile 33): linear, from the month of purchase
 *   (or completion), at the rate of § 7 Abs. 4 EStG by the year the building
 *   was completed, never beyond the building's cost;
 * - the rent from the bookings (Zeilen 13 and 20): the incoming bookings of
 *   the year that carry the property's tag, split into Kaltmiete and Umlagen
 *   by the monthly amounts of the lease.
 */

/** The building's cost and when its AfA starts, as the property stores them. */
export interface AfaBasis {
  acquired_on: string | null;
  completed_year: number | null;
  building_cost_cents: number | null;
  /** A rate of the user's own (an expert's shorter useful life), in basis points. */
  afa_rate_bp: number | null;
}

/**
 * The rate of § 7 Abs. 4 Satz 1 EStG for a residential building: 2.5 %
 * when completed before 1925, 3 % when completed from 2023, else 2 %.
 * Null without a year: the rate is never guessed.
 */
export function afaRateBp(completedYear: number | null): number | null {
  if (completedYear === null) return null;
  if (completedYear < 1925) return 250;
  if (completedYear >= 2023) return 300;
  return 200;
}

export type BuildingAfa =
  | { cents: number; rate_bp: number; label: string }
  | { cents: 0; missing: string };

const euro = (cents: number) =>
  (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const percent = (bp: number) => (bp / 100).toLocaleString("de-DE", { maximumFractionDigits: 2 }) + " %";

/** The AfA of one year, or what is missing to compute it. */
export function buildingAfa(p: AfaBasis, year: number): BuildingAfa {
  const rate = p.afa_rate_bp ?? afaRateBp(p.completed_year);
  if (p.building_cost_cents === null || p.building_cost_cents <= 0) return { cents: 0, missing: "Anschaffungskosten des Gebäudes fehlen" };
  if (!p.acquired_on) return { cents: 0, missing: "Anschaffungsdatum fehlt" };
  if (rate === null) return { cents: 0, missing: "Baujahr oder AfA-Satz fehlt" };
  const startYear = Number(p.acquired_on.slice(0, 4));
  const startMonth = Number(p.acquired_on.slice(5, 7));
  if (year < startYear) return { cents: 0, missing: `angeschafft erst ${String(startMonth).padStart(2, "0")}/${startYear}` };
  const full = Math.round((p.building_cost_cents * rate) / 10000);
  // In the first year only the months from the month of purchase count (§ 7 Abs. 1 Satz 4 EStG).
  const first = Math.round((full * (13 - startMonth)) / 12);
  const before = year === startYear ? 0 : first + full * (year - startYear - 1);
  const planned = year === startYear ? first : full;
  const cents = Math.max(0, Math.min(planned, p.building_cost_cents - before));
  const since = `${String(startMonth).padStart(2, "0")}/${startYear}`;
  const label = `AfA ${percent(rate)} von ${euro(p.building_cost_cents)}, seit ${since}`
    + (year === startYear && startMonth > 1 ? ` (${13 - startMonth} Monate)` : "")
    + (cents < planned ? " (Rest bis zum Gebäudewert)" : "");
  return { cents, rate_bp: rate, label };
}

/** A booking with the property's tag, in cents. */
export interface RentBooking {
  id: number;
  cents: number;
}

export interface RentSplit {
  cold: number;
  utilities: number;
  /** Incoming bookings counted. */
  count: number;
  /** Outgoing bookings with the tag: not deducted (a refund to the tenant is Zeile 21). */
  outgoing: number;
  notes: string[];
}

/**
 * The year's incoming rent split by the lease: Umlagen are the share
 * utilities / (cold + utilities) of every payment. Without both monthly
 * amounts everything is Kaltmiete, and a note says so.
 */
export function rentFromBookings(bookings: readonly RentBooking[], lease: { rent_cold_cents: number | null; rent_utilities_cents: number | null }): RentSplit {
  const incoming = bookings.filter((b) => b.cents > 0);
  const total = incoming.reduce((s, b) => s + b.cents, 0);
  const outgoing = bookings.filter((b) => b.cents < 0).length;
  const notes: string[] = [];
  const cold = lease.rent_cold_cents ?? 0;
  const util = lease.rent_utilities_cents ?? 0;
  let utilities = 0;
  if (cold > 0 && util > 0) utilities = Math.round((total * util) / (cold + util));
  else if (total > 0) notes.push("Kaltmiete und Nebenkosten-Vorauszahlung des Objekts fehlen: alles als Miete gezählt, die Umlagen (Zeile 20) nicht getrennt.");
  if (outgoing) notes.push(`${outgoing === 1 ? "Eine Auszahlung" : `${outgoing} Auszahlungen`} unter den Mieteingängen nicht abgezogen; Erstattungen an den Mieter gehören in Zeile 21.`);
  return { cold: total - utilities, utilities, count: incoming.length, outgoing, notes };
}
