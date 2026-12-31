/**
 * From what the documents say to what a property is still missing
 * (documentation/plans/steuer-vermietung.md, stage 4), as pure functions.
 *
 * Only empty fields get a proposal; what the user entered is never
 * questioned. Every option names its documents. Where documents disagree
 * the options stand side by side and none is chosen for the user, unless
 * one of them clearly outnumbers the rest.
 */

import type { PropertyFacts, PropertySourceKind } from "./property-facts";
import type { TaxPropertyDetails } from "./tax-properties";
import { afaRateBp } from "./tax-property-income";

export type ProposalField = "street" | "postal_city" | "acquired_on" | "completed_year" | "building_cost_cents"
  | "afa_rate_bp" | "rent_cold_cents" | "rent_utilities_cents" | "booking_tag" | "relatives";

export interface Reading {
  document_id: number;
  title: string;
  kind: PropertySourceKind;
  /** The tax year of a return. */
  tax_year: number | null;
  doc_date: string | null;
  /** The property the user assigned the document to. */
  assigned: number | null;
  facts: PropertyFacts;
}

export interface ProposalSource {
  document_id: number;
  title: string;
  tax_year: number | null;
}

export interface ProposalOption {
  /** The value as text, as it goes back when accepted. */
  value: string;
  sources: ProposalSource[];
  /** How the value came about, where it is not simply printed. */
  note: string | null;
}

export interface Proposal {
  field: ProposalField;
  options: ProposalOption[];
  /** The option to take unless the user says otherwise; null when they must choose. */
  suggested: string | null;
}

/** An address the documents name, when it is open which one is this property. */
export interface AddressChoice {
  key: string;
  street: string;
  postal_city: string | null;
  documents: number;
}

const euro = (cents: number) =>
  `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const percent = (bp: number) => `${(bp / 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`;

/** Street and house number for comparison: "Beispielstr. 1, WE 3" and "Beispielstraße 1" are one house. */
export function addressKey(street: string | null): string | null {
  if (!street) return null;
  const key = street
    .split(/[,;(]/)[0]!
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/str(?:asse|\.)?(?=[\s\d]|$)/g, "str")
    .replace(/[^a-zäöü0-9]/g, "");
  return /\d/.test(key) ? key : null;
}

// -----------------------------------------------------------------------
// Which property a reading is about
// -----------------------------------------------------------------------

interface PropertyRef {
  id: number;
  street: string | null;
}

/**
 * The readings about one property: those the user assigned to it and those
 * with its address. Without an address yet, the only address nobody else
 * claims is taken; several are returned as a choice, never guessed.
 */
export function readingsFor(
  property: PropertyRef,
  all: readonly PropertyRef[],
  readings: readonly Reading[],
  chosenKey: string | null = null,
): { readings: Reading[]; choices: AddressChoice[] } {
  const own = addressKey(property.street) ?? chosenKey;
  const others = new Set(all.filter((p) => p.id !== property.id).map((p) => addressKey(p.street)).filter((k): k is string => k !== null));
  const assigned = readings.filter((r) => r.assigned === property.id);
  const free = readings.filter((r) => r.assigned === null);
  const groups = new Map<string, Reading[]>();
  for (const r of free) {
    const key = addressKey(r.facts.street);
    if (key && !others.has(key)) groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const nameless = all.length === 1 ? free.filter((r) => !addressKey(r.facts.street)) : [];
  if (own) {
    // A reading without an address is about the only property only when no other address is around.
    const alone = [...groups.keys()].every((k) => k === own);
    return { readings: [...assigned, ...(groups.get(own) ?? []), ...(alone ? nameless : [])], choices: [] };
  }
  const known = new Set(assigned.map((r) => addressKey(r.facts.street)).filter((k): k is string => k !== null));
  if (known.size === 1) return { readings: [...assigned, ...(groups.get([...known][0]!) ?? [])], choices: [] };
  const undecided = all.filter((p) => !addressKey(p.street)).length;
  if (groups.size === 0) return { readings: [...assigned, ...nameless], choices: [] };
  if (groups.size === 1 && undecided === 1) {
    return { readings: [...assigned, ...[...groups.values()][0]!, ...nameless], choices: [] };
  }
  return {
    readings: assigned,
    choices: [...groups.entries()]
      .map(([key, list]) => ({
        key,
        street: list[0]!.facts.street!,
        postal_city: list.find((r) => r.facts.postal_city)?.facts.postal_city ?? null,
        documents: new Set(list.map((r) => r.document_id)).size,
      }))
      .sort((a, b) => b.documents - a.documents || a.street.localeCompare(b.street, "de")),
  };
}

// -----------------------------------------------------------------------
// Proposals
// -----------------------------------------------------------------------

interface Candidate {
  value: string;
  /** Candidates with the same key are one option. */
  key: string;
  reading: Reading;
  note?: string;
}

const when = (r: Reading) => r.doc_date ?? (r.tax_year === null ? "" : `${r.tax_year}-12-31`);

function options(list: readonly Candidate[]): ProposalOption[] {
  const byKey = new Map<string, Candidate[]>();
  for (const c of list) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  return [...byKey.values()]
    .map((group) => {
      const latest = [...group].sort((a, b) => when(b.reading).localeCompare(when(a.reading)));
      const sources = new Map(latest.map((c) => [c.reading.document_id, { document_id: c.reading.document_id, title: c.reading.title, tax_year: c.reading.tax_year }]));
      return { value: latest[0]!.value, sources: [...sources.values()], note: latest[0]!.note ?? null, latest: when(latest[0]!.reading) };
    })
    .sort((a, b) => b.sources.length - a.sources.length || b.latest.localeCompare(a.latest))
    .map(({ latest: _latest, ...o }) => o);
}

/** The only option, or one that more than twice as many documents name as the next. */
export function clearChoice(list: readonly ProposalOption[]): string | null {
  if (!list.length) return null;
  if (list.length === 1) return list[0]!.value;
  return list[0]!.sources.length > 2 * list[1]!.sources.length ? list[0]!.value : null;
}

/**
 * The building's cost as a year's AfA implies it: amount / rate. Only from
 * a full year of linear AfA in euros — the first year is a part of one, and
 * returns before 2002 are in D-Mark. The AfA is printed in whole euros, so
 * two years can differ by their rounding; those count as one value.
 */
function buildingCosts(readings: readonly Reading[], acquiredOn: string | null, rateFallback: number | null): Candidate[] {
  const out: { cents: number; reading: Reading; rate: number }[] = [];
  const startYear = acquiredOn ? Number(acquiredOn.slice(0, 4)) : null;
  for (const r of readings) {
    const rate = r.facts.afa_rate_bp ?? rateFallback;
    if (r.kind !== "anlage_v" || r.facts.degressive || r.facts.afa_cents === null || rate === null) continue;
    if (r.tax_year === null || r.tax_year < 2002 || (startYear !== null && r.tax_year <= startYear)) continue;
    out.push({ cents: Math.round((r.facts.afa_cents * 10000) / rate), reading: r, rate });
  }
  const heads: { cents: number; rate: number }[] = [];
  return out
    .sort((a, b) => when(b.reading).localeCompare(when(a.reading)))
    .map((c) => {
      let head = heads.find((h) => h.rate === c.rate && Math.abs(h.cents - c.cents) <= Math.ceil((100 * 10000) / c.rate));
      if (!head) heads.push((head = { cents: c.cents, rate: c.rate }));
      return {
        value: String(head.cents),
        key: String(head.cents),
        reading: c.reading,
        note: `gerechnet: AfA ${euro(c.reading.facts.afa_cents!)} bei ${percent(c.rate)}, auf den Euro gerundet`,
      };
    });
}

const simple = (list: readonly Reading[], pick: (f: PropertyFacts) => string | number | null, key?: (v: string) => string): Candidate[] =>
  list.flatMap((r) => {
    const v = pick(r.facts);
    return v === null ? [] : [{ value: String(v), key: key ? key(String(v)) : String(v), reading: r }];
  });

const personKey = (name: string) => new Set(name.toLowerCase().split(/[^a-zäöüß]+/).filter((t) => t.length > 1));

/** The household's person a tenant's name names in full, or null. */
export function relativeTenant(tenant: string, relatives: readonly string[]): string | null {
  const words = personKey(tenant);
  return relatives.find((r) => {
    const name = [...personKey(r)];
    return name.length >= 2 && name.every((t) => words.has(t));
  }) ?? null;
}

export function proposalsFor(
  property: TaxPropertyDetails,
  readings: readonly Reading[],
  relatives: readonly string[],
  dismissed: ReadonlySet<string>,
): Proposal[] {
  const out: Proposal[] = [];
  const add = (field: ProposalField, candidates: Candidate[], suggest: (o: ProposalOption[]) => string | null = clearChoice) => {
    const list = options(candidates).filter((o) => !dismissed.has(`${field}:${o.value}`));
    if (list.length) out.push({ field, options: list, suggested: suggest(list) });
  };

  if (!property.street) add("street", simple(readings, (f) => f.street, (v) => addressKey(v) ?? v));
  if (!property.postal_city) add("postal_city", simple(readings, (f) => f.postal_city, (v) => v.toLowerCase().replace(/[^a-zäöüß0-9]/g, "")));

  const acquired = simple(readings, (f) => f.acquired_on);
  if (!property.acquired_on) add("acquired_on", acquired);
  const acquiredOn = property.acquired_on ?? clearChoice(options(acquired));

  const built = simple(readings, (f) => f.completed_year);
  if (property.completed_year === null) add("completed_year", built);
  const builtYear = property.completed_year ?? Number(clearChoice(options(built)) ?? NaN);
  const lawRate = Number.isNaN(builtYear) ? null : afaRateBp(builtYear);

  const linear = readings.filter((r) => r.kind === "anlage_v" && !r.facts.degressive);
  const rates = simple(linear, (f) => f.afa_rate_bp);
  const returnedRate = clearChoice(options(rates));
  // Only a rate the year of completion does not already give.
  if (property.afa_rate_bp === null && (lawRate === null || options(rates).some((o) => Number(o.value) !== lawRate))) add("afa_rate_bp", rates);

  if (property.building_cost_cents === null) {
    const rate = property.afa_rate_bp ?? (returnedRate === null ? lawRate : Number(returnedRate));
    const fromAfa = buildingCosts(readings, acquiredOn, rate);
    const fromContract = simple(readings, (f) => f.building_price_cents)
      .map((c) => ({ ...c, note: "laut Vertrag, ohne die anteiligen Nebenkosten des Kaufs" }));
    // What the Finanzamt already saw is worth more than the contract's bare price.
    add("building_cost_cents", fromAfa.length ? fromAfa : fromContract);
  }

  // Rents change: the latest lease or adjustment that names one counts.
  const latest = (o: ProposalOption[], field: "rent_cold_cents" | "rent_utilities_cents") => {
    const dated = readings.filter((r) => r.facts[field] !== null).sort((a, b) => when(b).localeCompare(when(a)))[0];
    const value = dated ? String(dated.facts[field]) : null;
    return o.some((x) => x.value === value) ? value : null;
  };
  if (property.rent_cold_cents === null) add("rent_cold_cents", simple(readings, (f) => f.rent_cold_cents), (o) => latest(o, "rent_cold_cents"));
  if (property.rent_utilities_cents === null) add("rent_utilities_cents", simple(readings, (f) => f.rent_utilities_cents), (o) => latest(o, "rent_utilities_cents"));

  if (!property.relatives) {
    const named = readings.flatMap((r) => {
      const who = r.facts.tenant ? relativeTenant(r.facts.tenant, relatives) : null;
      return who ? [{ value: "true", key: "true", reading: r, note: `Mieter laut Vertrag: ${who}` }] : [];
    });
    // A shared name is a hint, not a fact: the user decides.
    add("relatives", named, () => null);
  }
  return out;
}

// -----------------------------------------------------------------------
// The tag of the incoming rent
// -----------------------------------------------------------------------

export interface IncomingBooking {
  id: number;
  month: string;
  tags: string[];
}

/** From how many months of the same rent a tag is proposed. */
export const MIN_RENT_MONTHS = 3;

/**
 * The tag most bookings of the rent's amount carry; `untagged` counts the
 * months found when they have none in common, for the hint to tag them.
 */
export function rentTag(bookings: readonly IncomingBooking[]): { tag: string | null; months: number } {
  const months = new Set(bookings.map((b) => b.month)).size;
  if (months < MIN_RENT_MONTHS) return { tag: null, months: 0 };
  const byTag = new Map<string, number>();
  for (const b of bookings) for (const t of new Set(b.tags)) byTag.set(t, (byTag.get(t) ?? 0) + 1);
  const best = [...byTag.entries()].sort((a, b) => b[1] - a[1])[0];
  const shared = [...byTag.values()].filter((n) => n === best?.[1]).length;
  // Two tags on every booking ("Einnahmen", "Miete Musterweg"): which one names the property is not ours to say.
  return { tag: best && shared === 1 && best[1] >= bookings.length * 0.8 ? best[0] : null, months };
}
