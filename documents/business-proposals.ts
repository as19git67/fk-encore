/**
 * Assets and parcels of a farm proposed from what its documents say
 * (documentation/plans/steuer-landwirtschaft.md, "Proposals from documents"),
 * as pure functions. The same tractor stands in the register of every year
 * and on its invoice, the same field in the lease and the Grundbuch: each is
 * proposed once, with all its documents, and never when it is entered already.
 */

import type { BusinessAssetKind, ParcelUsage } from "../db/schema";
import type { AssetFact, BusinessFacts, BusinessSourceKind, LeaseFact, ParcelFact } from "./business-facts";

export interface BusinessReading {
  document_id: number;
  title: string;
  kind: BusinessSourceKind;
  doc_date: string | null;
  /** The document lies in a category of the farm. */
  farm: boolean;
  facts: BusinessFacts;
}

export interface ProposalSource {
  document_id: number;
  title: string;
}

export interface AssetProposal {
  key: string;
  name: string;
  kind: BusinessAssetKind;
  /** Null: no document prints it, the user has to add it. */
  acquisition_date: string | null;
  cost_cents: number | null;
  /** The cost is worked out from write-off and book value, not printed. */
  cost_derived: boolean;
  /** Null: not printed; the usual rate of the kind is entered. */
  rate_bp: number | null;
  disposal_date: string | null;
  /** Chosen from the start; false when the documents leave something open. */
  sure: boolean;
  notes: string[];
  sources: ProposalSource[];
}

export interface ParcelProposal {
  key: string;
  /** The parcel already entered whose empty fields this fills; null for a new one. */
  parcel_id: number | null;
  gemarkung: string | null;
  flur: string | null;
  flurstueck: string;
  area_m2: number | null;
  usage: ParcelUsage | null;
  lessee: string | null;
  lease_from: string | null;
  lease_to: string | null;
  annual_rent_cents: number | null;
  /** What the land stands at in the register; becomes a fixed asset of its own, or a note without a date. */
  value_cents: number | null;
  acquisition_date: string | null;
  sure: boolean;
  notes: string[];
  sources: ProposalSource[];
}

export interface KnownAsset { name: string; acquisition_date: string; cost_cents: number }
export interface KnownParcel {
  id: number;
  gemarkung: string;
  flur: string | null;
  flurstueck: string;
  area_m2: number | null;
  lessee: string | null;
  lease_from: string | null;
  lease_to: string | null;
  annual_rent_cents: number | null;
  /** Its value is entered, as an asset or a note. */
  valued: boolean;
}

/** Below this a movable good is written off at once (§ 6 Abs. 2 EStG, net) and needs no entry. */
const SMALL_ASSET_CENTS = 80_000;
const NEAR_DAYS = 60;

const euro = (cents: number) => `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const day = (iso: string) => iso.split("-").reverse().join(".");
const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
/** Newest first; a document without a date counts as the oldest. */
const newestFirst = (a: BusinessReading, b: BusinessReading) => (b.doc_date ?? "").localeCompare(a.doc_date ?? "") || b.document_id - a.document_id;

function sourcesOf(readings: readonly BusinessReading[]): ProposalSource[] {
  return [...new Map(readings.map((r) => [r.document_id, { document_id: r.document_id, title: r.title }])).values()];
}

// -----------------------------------------------------------------------
// Assets
// -----------------------------------------------------------------------

const words = (name: string) => name.toLowerCase().split(/[^a-zäöüß0-9]+/).filter((w) => w.length >= 4 || /^\d{3,}$/.test(w));
const similar = (a: string, b: string): boolean => {
  const w = words(b);
  return words(a).some((x) => w.some((y) => x === y || (x.length >= 5 && y.length >= 5 && (x.includes(y) || y.includes(x)))));
};
const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= NEAR_DAYS * 86_400_000;
const prices = (a: Pick<AssetFact, "cost_cents" | "net_cents">) => [a.cost_cents, a.net_cents].filter((c): c is number => c !== null);

function sameAsset(a: AssetFact, b: AssetFact): boolean {
  const samePrice = prices(a).some((c) => prices(b).some((d) => Math.abs(c - d) <= 100));
  const alike = similar(a.name, b.name);
  if (a.acquired_on && b.acquired_on) return near(a.acquired_on, b.acquired_on) && (alike || samePrice);
  // Registers that print no cost: the same write-off every year.
  const sameAfa = a.afa_cents != null && a.afa_cents === b.afa_cents && a.rate_bp === b.rate_bp;
  return alike && (samePrice || sameAfa);
}

/** Months from the acquisition to the end of the register's year, both counted. */
const monthsUntil = (from: string, end: string) => (Number(end.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(from.slice(5, 7)) + 1;

export interface DerivedCost {
  cents: number;
  rate_bp: number;
  /** Two ways of working it out gave the same. */
  confirmed: boolean;
  note: string;
}

/**
 * The cost of an asset whose register prints only the write-off and the book
 * value, as linear AfA: a full year's write-off over the rate, or the book
 * value plus all write-offs since the acquisition. Null when neither works;
 * a fully written-off asset says nothing about its cost.
 */
export function derivedCost(rows: readonly { fact: AssetFact; end: string | null }[], date: string | null): DerivedCost | null {
  const months = (end: string | null) => (date && end ? monthsUntil(date, end) : null);
  // The year of the acquisition has only its months; the other years are full ones and the highest is not a last rest.
  const full = rows.filter((x) => x.fact.afa_cents && (months(x.end) ?? 12) >= 12).sort((a, b) => b.fact.afa_cents! - a.fact.afa_cents!);
  const rate = rows.find((x) => x.fact.rate_bp)?.fact.rate_bp ?? null;
  const byRate = rate && full.length ? Math.round((full[0]!.fact.afa_cents! * 100) / rate) * 100 : null;
  const last = full.find((x) => x.fact.book_cents && months(x.end) !== null);
  const byBook = last ? last.fact.book_cents! + Math.round((last.fact.afa_cents! * months(last.end)!) / 12) : null;
  if (byRate !== null) {
    const agree = byBook !== null && Math.abs(byBook - byRate) <= byRate / 50;
    return {
      // Registers round the write-off up to whole euros: where both fit, the book value leads back to the exact cost.
      cents: agree ? byBook! : byRate, rate_bp: rate!, confirmed: agree,
      note: `Anschaffungskosten berechnet: AfA ${euro(full[0]!.fact.afa_cents!)} im Jahr bei ${(rate! / 100).toLocaleString("de-DE")} %.`
        + (byBook !== null && !agree ? ` Aus Buchwert und Anschaffungsdatum ergeben sich ${euro(byBook)}. Vielleicht gab es eine Sonderabschreibung, bitte prüfe den Betrag.` : agree ? " Der Buchwert passt dazu." : " Bitte prüfe den Betrag."),
    };
  }
  if (byBook === null) return null;
  return {
    cents: byBook, rate_bp: Math.round((last!.fact.afa_cents! * 10_000) / byBook), confirmed: false,
    note: `Anschaffungskosten berechnet: Buchwert ${euro(last!.fact.book_cents!)} plus die AfA von ${euro(last!.fact.afa_cents!)} im Jahr seit der Anschaffung. Bitte prüfe den Betrag.`,
  };
}

/** The value most documents print; `split` when two are printed equally often. */
function majority(values: readonly (number | null)[]): { value: number | null; all: number[]; split: boolean } {
  const count = new Map<number, number>();
  for (const v of values) if (v !== null) count.set(v, (count.get(v) ?? 0) + 1);
  const ranked = [...count].sort((a, b) => b[1] - a[1]);
  return { value: ranked[0]?.[0] ?? null, all: ranked.map(([v]) => v), split: ranked.length > 1 && ranked[0]![1] === ranked[1]![1] };
}

/** `small` is the business's answer to "Kleinunternehmer": one that deducts VAT enters the net price. */
export function assetProposals(readings: readonly BusinessReading[], known: readonly KnownAsset[], dismissed: ReadonlySet<string>, small: boolean | null): AssetProposal[] {
  const groups: { fact: AssetFact; reading: BusinessReading }[][] = [];
  // The register first: it says what the tax return uses.
  const ordered = [...readings].sort((a, b) => Number(b.kind === "anlagenverzeichnis") - Number(a.kind === "anlagenverzeichnis") || newestFirst(a, b));
  for (const reading of ordered) {
    const before = groups.length;
    const taken = new Set<number>();
    for (const fact of reading.facts.assets) {
      // Two rows of one document are two assets, also when they look alike.
      const at = groups.findIndex((g, i) => i < before && !taken.has(i) && sameAsset(g[0]!.fact, fact));
      if (at >= 0) {
        taken.add(at);
        groups[at]!.push({ fact, reading });
      } else groups.push([{ fact, reading }]);
    }
  }
  const out: AssetProposal[] = [];
  const keys = new Map<string, number>();
  const free = [...known];
  for (const g of groups) {
    const registered = g.filter((x) => x.reading.kind === "anlagenverzeichnis");
    const best = registered.length ? registered : g;
    const date = best.find((x) => x.fact.acquired_on)?.fact.acquired_on ?? g.find((x) => x.fact.acquired_on)?.fact.acquired_on ?? null;
    const cost = majority(best.map((x) => (!registered.length && small === false ? x.fact.net_cents : null) ?? x.fact.cost_cents));
    const printed = cost.value ?? majority(g.map((x) => x.fact.cost_cents)).value;
    const derived = printed === null && best[0]!.fact.kind !== "flaeche" ? derivedCost(registered.map((x) => ({ fact: x.fact, end: x.reading.facts.period_end ?? null })), date) : null;
    const value = printed ?? derived?.cents ?? null;
    const name = best[0]!.fact.name;
    const fact: AssetFact = { ...best[0]!.fact, acquired_on: date, cost_cents: value, net_cents: null };
    if (!registered.length && value !== null && (g[0]!.fact.net_cents ?? value) <= SMALL_ASSET_CENTS) continue;
    const hit = free.findIndex((k) => sameAsset({ ...fact, name: k.name, acquired_on: k.acquisition_date, cost_cents: k.cost_cents }, { ...fact, net_cents: g[0]!.fact.net_cents })
      // A worked-out cost is off by the rounding of its write-off.
      || (derived !== null && date === null && similar(k.name, name) && Math.abs(k.cost_cents - derived.cents) <= derived.cents / 50));
    if (hit >= 0) {
      free.splice(hit, 1);
      continue;
    }
    const base = `${date ?? "-"}|${value ?? "-"}|${words(name).slice(0, 2).join(" ")}`;
    const nth = (keys.get(base) ?? 0) + 1;
    keys.set(base, nth);
    const key = nth === 1 ? base : `${base}|${nth}`;
    if (dismissed.has(`asset:${key}`)) continue;
    const notes: string[] = [];
    if (cost.all.length > 1) notes.push(`Die Dokumente nennen verschiedene Beträge: ${cost.all.map(euro).join(", ")}. Bitte prüfe ihn.`);
    if (!registered.length && g[0]!.fact.net_cents !== null && value !== null) {
      notes.push(value === g[0]!.fact.net_cents ? "Preis ohne Umsatzsteuer." : `Preis mit Umsatzsteuer, ohne sind es ${euro(g[0]!.fact.net_cents)}. Mit Vorsteuerabzug zählt der Preis ohne.`);
    }
    if (derived) notes.push(derived.note);
    const rate = g.find((x) => x.fact.rate_bp !== null)?.fact.rate_bp ?? derived?.rate_bp ?? null;
    if (rate === null && fact.kind !== "flaeche") notes.push("Kein AfA-Satz im Dokument: eingetragen wird der übliche Satz der Art, bitte prüfe ihn.");
    out.push({
      key, name, kind: fact.kind, acquisition_date: date, cost_cents: value, cost_derived: derived !== null, rate_bp: fact.kind === "flaeche" ? null : rate,
      disposal_date: g.find((x) => x.fact.disposed_on && (!date || x.fact.disposed_on >= date))?.fact.disposed_on ?? null,
      sure: date !== null && value !== null && cost.all.length <= 1 && (!derived || derived.confirmed), notes, sources: sourcesOf(g.map((x) => x.reading)),
    });
  }
  return out.sort((a, b) => (a.acquisition_date ?? "9999").localeCompare(b.acquisition_date ?? "9999") || a.name.localeCompare(b.name, "de"));
}

// -----------------------------------------------------------------------
// Parcels
// -----------------------------------------------------------------------

const place = (s: string) => s.toLowerCase().replace(/^gemarkung\s+/, "").replace(/[^a-zäöüß]/g, "");
/** "007" and "7" are one Flur. */
const plain = (s: string | null) => s?.replace(/^0+(?=\d)/, "") ?? null;

interface Place { gemarkung: string | null; flur: string | null; flurstueck: string }

/** A missing Gemarkung or Flur fits any: many papers leave them out. */
function sameParcel(a: Place, b: Place): boolean {
  if (plain(a.flurstueck) !== plain(b.flurstueck)) return false;
  if (a.gemarkung && b.gemarkung && place(a.gemarkung) !== place(b.gemarkung)) return false;
  return !a.flur || !b.flur || plain(a.flur) === plain(b.flur);
}

const nameKey = (s: string) => unique(s.toLowerCase().split(/[^a-zäöüß]+/).filter((w) => w.length > 2)).sort().join(" ");
/** Whether a printed name carries all of a person's names. */
const names = (printed: string | null, people: readonly string[]): boolean => {
  const w = new Set(nameKey(printed ?? "").split(" "));
  return people.some((p) => {
    const k = nameKey(p).split(" ").filter(Boolean);
    return k.length > 1 && k.every((x) => w.has(x));
  });
};

/** The household rents this land itself: it is not the farm's own. */
export const isRentedIn = (lease: LeaseFact | null, household: readonly string[]): boolean =>
  !!lease && names(lease.lessee, household) && !names(lease.lessor, household);

export interface ParcelResult {
  proposals: ParcelProposal[];
  /** Leases left out because the household is the lessee. */
  rentedIn: ProposalSource[];
}

export function parcelProposals(readings: readonly BusinessReading[], known: readonly KnownParcel[], household: readonly string[], dismissed: ReadonlySet<string>, today: string): ParcelResult {
  const rentedIn = readings.filter((r) => isRentedIn(r.facts.lease, household));
  const rows = readings.filter((r) => !rentedIn.includes(r)).sort(newestFirst).flatMap((reading) => reading.facts.parcels.map((fact) => ({ fact, reading })));
  // Full addresses first, so a bare number only joins a parcel it can mean alone.
  rows.sort((a, b) => missingParts(a.fact) - missingParts(b.fact));
  const groups: { fact: ParcelFact; reading: BusinessReading }[][] = [];
  for (const row of rows) {
    const fits = groups.filter((g) => sameParcel(whole(g), row.fact));
    if (fits.length === 1) fits[0]!.push(row);
    // Which of several it means is not ours to say; they are proposed without it.
    else if (!fits.length) groups.push([row]);
  }
  const proposals: ParcelProposal[] = [];
  for (const g of groups) {
    const at = whole(g);
    g.sort((a, b) => newestFirst(a.reading, b.reading));
    const areas = unique(g.flatMap((x) => (x.fact.area_m2 !== null ? [x.fact.area_m2] : [])));
    const lease = g.find((x) => x.reading.facts.lease?.lessee)?.reading ?? null;
    const terms = lease?.facts.lease ?? null;
    const leased = unique((lease?.facts.parcels ?? []).map((p) => plain(p.flurstueck))).length;
    const notes: string[] = [];
    if (areas.length > 1) notes.push(`Die Dokumente nennen verschiedene Flächen: ${areas.map((a) => `${a.toLocaleString("de-DE")} m²`).join(", ")}. Vorgeschlagen ist die aus dem neuesten.`);
    if (terms?.to && terms.to < today) notes.push(`Laut Vertrag endete die Pacht am ${day(terms.to)}. Prüfe, ob sie weiterläuft.`);
    if (terms?.rent_cents && leased > 1) notes.push(`Die Pacht von ${euro(terms.rent_cents)} im Jahr gilt für ${leased} Flurstücke zusammen und wird nicht aufgeteilt.`);
    const valued = g.filter((x) => x.fact.value_cents != null);
    const values = unique(valued.map((x) => x.fact.value_cents!));
    if (values.length > 1) notes.push(`Die Dokumente nennen verschiedene Werte: ${values.map(euro).join(", ")}. Vorgeschlagen ist der aus dem neuesten.`);
    const acquired = valued.find((x) => x.fact.acquired_on)?.fact.acquired_on ?? null;
    if (values.length && !acquired) notes.push("Kein Anschaffungsdatum im Dokument: Der Wert wird als Notiz an der Fläche eingetragen.");
    const usage = g.find((x) => x.fact.usage)?.fact.usage ?? null;
    const farm = g.some((x) => x.reading.farm) || (usage !== null && usage !== "hof");
    if (!farm) notes.push("Das Dokument liegt nicht bei der Landwirtschaft: Prüfe, ob das Grundstück zum Betrieb gehört.");
    const full: ParcelProposal = {
      key: "", parcel_id: null, ...at, area_m2: areas[0] ?? null, usage,
      lessee: terms?.lessee ?? null, lease_from: terms?.from ?? null, lease_to: terms?.to ?? null,
      annual_rent_cents: leased === 1 ? terms?.rent_cents ?? null : null,
      value_cents: values[0] ?? null, acquisition_date: values.length ? acquired : null,
      sure: farm && at.gemarkung !== null, notes, sources: sourcesOf(g.map((x) => x.reading)),
    };
    const entered = known.filter((k) => sameParcel(k, at));
    const p = entered.length ? completing(entered, full) : full;
    if (!p) continue;
    p.key ||= [at.gemarkung ? place(at.gemarkung) : "-", plain(at.flur) ?? "-", plain(at.flurstueck)].join("|");
    if (!dismissed.has(`parcel:${p.key}`)) proposals.push(p);
  }
  proposals.sort((a, b) => (a.gemarkung ?? "").localeCompare(b.gemarkung ?? "", "de") || a.flurstueck.localeCompare(b.flurstueck, "de", { numeric: true }));
  return { proposals, rentedIn: sourcesOf(rentedIn) };
}

const missingParts = (p: ParcelFact) => Number(!p.gemarkung) + Number(!p.flur);
const whole = (g: readonly { fact: ParcelFact }[]): Place => ({
  gemarkung: g.find((x) => x.fact.gemarkung)?.fact.gemarkung ?? null,
  flur: g.find((x) => x.fact.flur)?.fact.flur ?? null,
  flurstueck: g[0]!.fact.flurstueck,
});

/** What a parcel already entered still lacks; null when nothing, or when several could be meant. */
function completing(entered: readonly KnownParcel[], full: ParcelProposal): ParcelProposal | null {
  if (entered.length > 1) return null;
  const k = entered[0]!;
  // The terms belong to the lessee: another lessee's are not filled in.
  const sameLessee = !k.lessee || (full.lessee !== null && nameKey(k.lessee) === nameKey(full.lessee));
  const lease = <T>(have: T | null, found: T | null) => (have === null && sameLessee ? found : null);
  const add = {
    flur: k.flur ? null : full.flur,
    area_m2: k.area_m2 === null ? full.area_m2 : null,
    lessee: k.lessee ? null : full.lessee,
    lease_from: lease(k.lease_from, full.lease_from),
    lease_to: lease(k.lease_to, full.lease_to),
    annual_rent_cents: lease(k.annual_rent_cents, full.annual_rent_cents),
    value_cents: k.valued ? null : full.value_cents,
  };
  const fields = Object.entries(add).filter(([, v]) => v !== null).map(([f]) => f);
  if (!fields.length) return null;
  return { ...full, ...add, acquisition_date: add.value_cents === null ? null : full.acquisition_date, key: `${k.id}:${fields.join("+")}`, parcel_id: k.id, gemarkung: k.gemarkung, flurstueck: k.flurstueck, usage: null, sure: true };
}

/** What the readings say about the year: the newest document that prints its dates. */
export function yearStartOf(readings: readonly BusinessReading[]): { start: number; source: ProposalSource } | null {
  const r = [...readings].sort(newestFirst).find((x) => x.facts.fiscal_year_start !== null);
  return r ? { start: r.facts.fiscal_year_start!, source: { document_id: r.document_id, title: r.title } } : null;
}

/**
 * Which land already entered as a fixed asset a parcel stands for: the one
 * named after its number, else the only one with its value. "unclear" when
 * several have that value: then none is linked, and none is entered twice.
 */
export function matchLand(
  parcels: readonly { key: string; flurstueck: string; value_cents: number | null }[],
  land: readonly { id: number; name: string; cost_cents: number }[],
): Map<string, number | "unclear"> {
  const out = new Map<string, number | "unclear">();
  const free = new Map(land.map((l) => [l.id, l]));
  for (const p of parcels) {
    const named = [...free.values()].filter((l) => new RegExp(`(?<![\\d/.,])${p.flurstueck}(?![\\d/]|[.,]\\d)`).test(l.name));
    const hit = named.length > 1 ? named.filter((l) => l.cost_cents === p.value_cents) : named;
    if (hit.length === 1) {
      out.set(p.key, hit[0]!.id);
      free.delete(hit[0]!.id);
    }
  }
  const open = parcels.filter((p) => !out.has(p.key) && p.value_cents !== null);
  for (const p of open) {
    const same = [...free.values()].filter((l) => Math.abs(l.cost_cents - p.value_cents!) < 100);
    const rivals = open.filter((o) => Math.abs(o.value_cents! - p.value_cents!) < 100);
    if (same.length) out.set(p.key, same.length === 1 && rivals.length === 1 ? same[0]!.id : "unclear");
  }
  return out;
}
