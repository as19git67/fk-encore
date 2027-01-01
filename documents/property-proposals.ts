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
  | "afa_rate_bp" | "rent_cold_cents" | "rent_utilities_cents" | "booking_tags" | "relatives";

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

/** The street alone: "Beispielstr." of "Beispielstraße 1" as a key. */
function streetKey(street: string | null): string | null {
  return (street && addressKey(`${street.split(/[\d,;(]/)[0]!.trim()} 0`)?.slice(0, -1)) || null;
}

// -----------------------------------------------------------------------
// Which property a reading is about
// -----------------------------------------------------------------------

interface PropertyRef {
  id: number;
  street: string | null;
  /** The address picked before; "" for none of those the documents name. */
  document_street: string | null;
}

/** The house a property is: its own address, else the one picked. */
const houseOf = (p: PropertyRef): string | null => addressKey(p.street) ?? addressKey(p.document_street);

/**
 * The readings about one property: those the user assigned to it and those
 * with its address. Without a house number yet, the only address on its
 * street is taken, or the only address nobody else claims; several are
 * returned as a choice, never guessed. `loose` are the readings without an
 * address that are not taken: the user can say they belong here.
 */
export function readingsFor(
  property: PropertyRef,
  all: readonly PropertyRef[],
  readings: readonly Reading[],
): { readings: Reading[]; choices: AddressChoice[]; loose: Reading[] } {
  const others = new Set(all.filter((p) => p.id !== property.id).map(houseOf).filter((k): k is string => k !== null));
  const assigned = readings.filter((r) => r.assigned === property.id);
  const free = readings.filter((r) => r.assigned === null);
  const groups = new Map<string, Reading[]>();
  for (const r of free) {
    const key = addressKey(r.facts.street);
    if (key && !others.has(key)) groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const unaddressed = free.filter((r) => !addressKey(r.facts.street));
  const nameless = all.length === 1 ? unaddressed : [];
  const street = streetKey(property.street);
  const onStreet = (key: string) => street !== null && streetKey(groups.get(key)![0]!.facts.street) === street;
  const sameStreet = [...groups.keys()].filter(onStreet);
  const own = houseOf(property) ?? (sameStreet.length === 1 ? sameStreet[0]! : null);
  const taken = (list: Reading[], choices: AddressChoice[] = []) =>
    ({ readings: list, choices, loose: unaddressed.filter((r) => !list.includes(r)) });
  if (own) {
    // A reading without an address is about the only property only when no other address is around.
    const alone = [...groups.keys()].every((k) => k === own);
    return taken([...assigned, ...(groups.get(own) ?? []), ...(alone ? nameless : [])]);
  }
  const known = new Set(assigned.map((r) => addressKey(r.facts.street)).filter((k): k is string => k !== null));
  if (known.size === 1) return taken([...assigned, ...(groups.get([...known][0]!) ?? [])]);
  if (property.document_street === "") return taken(assigned);
  const undecided = all.filter((p) => !houseOf(p)).length;
  if (groups.size === 0) return taken([...assigned, ...nameless]);
  // The only address around, unless the property's own street is another one.
  if (groups.size === 1 && undecided === 1 && street === null) return taken([...assigned, ...[...groups.values()][0]!, ...nameless]);
  return taken(
    assigned,
    [...groups.entries()]
      .map(([key, list]) => ({
        near: onStreet(key),
        street: list[0]!.facts.street!,
        postal_city: list.find((r) => r.facts.postal_city)?.facts.postal_city ?? null,
        documents: new Set(list.map((r) => r.document_id)).size,
      }))
      .sort((a, b) => Number(b.near) - Number(a.near) || b.documents - a.documents || a.street.localeCompare(b.street, "de"))
      .map(({ near: _near, ...c }) => c),
  );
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

  // A street without its house number is completed, never replaced by another one.
  const street = streetKey(property.street);
  if (!addressKey(property.street)) {
    add("street", simple(readings, (f) => (street === null || streetKey(f.street) === street ? f.street : null), (v) => addressKey(v) ?? v));
  }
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
// What was read, and why a field stays empty
// -----------------------------------------------------------------------

const KIND_NAME: Record<PropertySourceKind, [string, string]> = {
  anlage_v: ["Steuererklärung mit Anlage V", "Steuererklärungen mit Anlage V"],
  kaufvertrag: ["Kaufvertrag", "Kaufverträge"],
  mietvertrag: ["Mietvertrag", "Mietverträge"],
  versicherung: ["Gebäudeversicherung", "Gebäudeversicherungen"],
  unterlage: ["weitere Unterlage", "weitere Unterlagen"],
};

/** "2 Steuererklärungen mit Anlage V, 1 Kaufvertrag", or null when nothing is about the property. */
export function readSummary(readings: readonly Reading[]): string | null {
  const parts = (Object.keys(KIND_NAME) as PropertySourceKind[]).flatMap((kind) => {
    const n = new Set(readings.filter((r) => r.kind === kind).map((r) => r.document_id)).size;
    return n ? [`${n} ${KIND_NAME[kind][n === 1 ? 0 : 1]}`] : [];
  });
  return parts.length ? parts.join(", ") : null;
}

export interface Gap {
  field: ProposalField;
  reason: string;
}

/** For each detail the AfA needs that is neither filled nor proposed: what the documents lack. */
export function gapsFor(
  property: TaxPropertyDetails,
  readings: readonly Reading[],
  proposals: readonly Proposal[],
  dismissed: ReadonlySet<string>,
): Gap[] {
  const out: Gap[] = [];
  const open = (field: ProposalField) => property[field as keyof TaxPropertyDetails] === null && !proposals.some((p) => p.field === field);
  const turnedDown = (field: ProposalField) => [...dismissed].some((d) => d.startsWith(`${field}:`));
  const REFUSED = "Die gefundenen Werte hast du mit „Nicht übernehmen“ abgelehnt. Du kannst die Angabe über den Stift am Objekt eintragen.";
  if (open("acquired_on")) {
    const found = readings.some((r) => r.facts.acquired_on !== null);
    out.push({ field: "acquired_on", reason: found && turnedDown("acquired_on") ? REFUSED : "In keinem gelesenen Dokument steht ein festes Datum der Anschaffung." });
  }
  if (open("completed_year")) {
    const found = readings.some((r) => r.facts.completed_year !== null);
    out.push({
      field: "completed_year",
      reason: found && turnedDown("completed_year") ? REFUSED
        : "In keinem gelesenen Dokument steht das Baujahr lesbar. Eine Anlage V nennt bei einem Kauf oft nur das Kaufdatum.",
    });
  }
  if (open("building_cost_cents")) {
    const returns = readings.filter((r) => r.kind === "anlage_v");
    const withAfa = returns.filter((r) => r.facts.afa_cents !== null).sort((a, b) => when(b).localeCompare(when(a)));
    const linear = withAfa.filter((r) => !r.facts.degressive);
    const noRate = linear.find((r) => r.facts.afa_rate_bp === null);
    const from = (r: Reading) => `${euro(r.facts.afa_cents!)}${r.tax_year === null ? "" : ` (${r.tax_year})`}`;
    out.push({
      field: "building_cost_cents",
      reason: turnedDown("building_cost_cents") ? REFUSED
        : !returns.length ? "Keine Anlage V und keine Aufteilung des Kaufpreises gefunden."
        : !withAfa.length ? "In den gelesenen Anlagen V war kein AfA-Betrag lesbar."
        : !linear.length ? "Die AfA ist degressiv, daraus lässt sich der Gebäudewert nicht rechnen."
        : noRate && property.completed_year === null && property.afa_rate_bp === null
          ? `AfA von ${from(noRate)} gefunden, aber kein lesbarer Prozentsatz. Sobald das Baujahr eingetragen ist, rechnet die App den Gebäudewert daraus.`
          : `AfA von ${from(linear[0]!)} gefunden, aber nicht aus einem vollen Jahr in Euro nach der Anschaffung.`,
    });
  }
  return out;
}

// -----------------------------------------------------------------------
// The tags of the incoming rent
// -----------------------------------------------------------------------

export interface IncomingBooking {
  id: number;
  month: string;
  cents: number;
  /** Payer and purpose. */
  text: string;
  tags: string[];
}

/** What tells the rent of one property from other money coming in. */
export interface RentClues {
  /** Monthly sums any lease names, with and without Nebenkosten. */
  amounts: ReadonlySet<number>;
  tenants: readonly string[];
  street: string | null;
  name: string;
  /** The user's only property: "Miete" in a booking or a tag can mean no other. */
  only: boolean;
  /** Whether a set of tags may be proposed: not another property's, not turned down. */
  free?: (tags: readonly string[]) => boolean;
}

/** A set of tags as a proposal's value. */
export const tagsValue = (tags: readonly string[]): string => JSON.stringify([...tags].sort((a, b) => a.localeCompare(b, "de")));


export interface RentTags {
  options: ProposalOption[];
  suggested: string | null;
  /** Months with a booking that is this property's rent, tagged or not. */
  months: number;
}

/** From how many months of rent a tag is proposed. */
export const MIN_RENT_MONTHS = 3;
const COVERED = 0.8;
const GENERIC = /^(?:wohnung|haus|objekt|immobilie|vermietet\w*|vermietung|eigentumswohnung|apartment|etage|miete|mietwohnung)$/;
const RENT_WORD = /miete(?!r)|mietzahlung|mietzins|vermietung/i;

/** Letters only, "Straße" as "str": "Miete Beispielstr." names "Beispielstraße 1". */
const squash = (v: string) =>
  v.toLowerCase().replace(/ß/g, "ss").replace(/str(?:asse|\.)?(?![a-zäöü])/g, "str").replace(/[^a-zäöü]/g, "");

/** The words that name a property: its street, and what its name adds to "Wohnung". */
function propertyWords(clues: RentClues): string[] {
  const street = clues.street ? squash(clues.street.split(/[\d,;(]/)[0]!) : "";
  const name = clues.name.toLowerCase().split(/[^a-zäöüß]+/).filter((w) => w.length > 3 && !GENERIC.test(w)).map(squash);
  return [...new Set([street, ...name])].filter((w) => w.length > 4);
}

const monthsOf = (list: readonly IncomingBooking[]) => new Set(list.map((b) => b.month)).size;
const inMonths = (n: number) => `in ${n} Monaten`;

/** One tag, or two that say it together: what it is ("Miete") and what for (the property). */
interface TagSet {
  tags: string[];
  covered: number;
  purity: number;
  named: boolean;
  rank: number;
  note: string;
}

/** Below this two shares count as equal. */
const EVEN = 0.05;

/**
 * The tags of a property's rent, found by what the bookings say: the amount
 * of a lease, the tenant's name, the property's street — or tags that name
 * the property itself. The set that nearly all of the rent and little else
 * carries is suggested. Two tags together win where they leave out other
 * income a single one lets in, or where both fit equally; else the user
 * chooses between equals.
 */
export function rentTags(bookings: readonly IncomingBooking[], clues: RentClues): RentTags {
  const words = propertyWords(clues);
  const names = clues.tenants.map((t) => [...personKey(t)]).filter((n) => n.length >= 2);
  const namesProperty = (v: string) => words.some((w) => squash(v).includes(w));
  const isRent = (b: IncomingBooking): boolean => {
    if (clues.amounts.has(b.cents)) return true;
    // "Miete" with a tag or text that names the property; alone only where there is one property.
    const saysRent = RENT_WORD.test(b.text) || b.tags.some((t) => RENT_WORD.test(t));
    if (saysRent && (clues.only || b.tags.some(namesProperty))) return true;
    if (namesProperty(b.text)) return true;
    const said = personKey(b.text);
    return names.some((n) => n.every((w) => said.has(w)));
  };
  const found = bookings.filter(isRent);
  const rent = new Set(monthsOf(found) >= MIN_RENT_MONTHS ? found : []);
  const byTag = new Map<string, IncomingBooking[]>();
  for (const b of bookings) for (const t of new Set(b.tags)) byTag.set(t, [...(byTag.get(t) ?? []), b]);

  const measure = (tags: string[], all: readonly IncomingBooking[]): TagSet | null => {
    if (monthsOf(all) < MIN_RENT_MONTHS) return null;
    const mine = all.filter((b) => rent.has(b));
    const covered = rent.size ? mine.length / rent.size : 0;
    // A tag named after the property is its own proof; "Miete" only where there is one property.
    const named = tags.some((t) => namesProperty(t) || (clues.only && RENT_WORD.test(t)));
    if (!named && (covered < 0.5 || monthsOf(mine) < MIN_RENT_MONTHS)) return null;
    const purity = mine.length / all.length;
    const these = tags.length === 1 ? "diesen Tag" : "beide Tags";
    return {
      tags, covered, purity, named,
      rank: (named ? 1 : 0) + purity,
      note: mine.length
        ? `Mieteingänge ${inMonths(monthsOf(mine))} tragen ${these}`
        : `Eingänge ${inMonths(monthsOf(all))} tragen ${these}`,
    };
  };
  const single = (tag: string) => measure([tag], byTag.get(tag)!);

  const onRent = [...byTag.entries()]
    .map(([tag, all]) => ({ tag, n: all.filter((b) => rent.has(b)).length }))
    .filter((t) => rent.size && t.n / rent.size >= 0.5)
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .map((t) => t.tag);
  const pairs = onRent.flatMap((a, i) => onRent.slice(i + 1).flatMap((b): TagSet[] => {
    const pair = measure([a, b], byTag.get(a)!.filter((x) => x.tags.includes(b)));
    if (!pair) return [];
    const [one, two] = [single(a)?.rank ?? 0, single(b)?.rank ?? 0];
    // One of them alone says as much: the pair stays an option behind it.
    const needless = pair.rank - Math.max(one, two) <= EVEN && Math.abs(one - two) > EVEN;
    return [{ ...pair, rank: pair.rank + (needless ? -EVEN / 2 : EVEN / 2) }];
  }));
  const rows = [...[...byTag.keys()].flatMap((t) => single(t) ?? []), ...pairs]
    .filter((r) => clues.free?.(r.tags) ?? true)
    .sort((a, b) => b.rank - a.rank || tagsValue(a.tags).localeCompare(tagsValue(b.tags), "de"));

  const first = rows[0];
  // A pair and its parts say the same thing more or less narrowly; only a different set is a rival.
  const rival = first && rows.slice(1).find((r) =>
    !r.tags.every((t) => first.tags.includes(t)) && !first.tags.every((t) => r.tags.includes(t)));
  const sure = !!first && (first.named || (first.covered >= COVERED && first.purity >= 0.5))
    && (!rival || first.rank - rival.rank > EVEN);
  return {
    options: rows.slice(0, 4).map((r) => ({ value: tagsValue(r.tags), sources: [], note: r.note })),
    suggested: sure ? tagsValue(first.tags) : null,
    months: monthsOf([...rent]),
  };
}

/** The monthly sums the leases and the property itself name. */
export function rentAmounts(property: Pick<TaxPropertyDetails, "rent_cold_cents" | "rent_utilities_cents">, readings: readonly Reading[]): Set<number> {
  const out = new Set<number>();
  for (const r of [property, ...readings.map((x) => x.facts)]) {
    if (!r.rent_cold_cents) continue;
    out.add(r.rent_cold_cents);
    out.add(r.rent_cold_cents + (r.rent_utilities_cents ?? 0));
  }
  return out;
}
