/**
 * Details of a rented property, read off documents the user already has
 * (documentation/plans/steuer-vermietung.md, stage 4), as pure functions:
 * which documents are worth reading, which part of the text, the prompt,
 * and what of the answer is kept.
 *
 * Five kinds of documents name them:
 *   - a filed Anlage V (scanned tax returns): address, purchase date, the
 *     AfA amount and its rate — the building's cost follows from both;
 *   - the purchase contract: address, transfer date, year of completion;
 *   - the lease: address, tenant, monthly rent and Nebenkosten;
 *   - the building insurance: address and year of completion;
 *   - any other paper about the property that has words like "Baujahr": a
 *     Grundsteuererklärung, an Energieausweis, an Exposé, a valuation.
 *
 * The model only reads. A value is kept only when the text prints it.
 */

import { amountAnchored, centsColumnAfter, parseGermanAmountCents } from "./tax-amounts";
import { isIncomeTaxAssessment } from "./tax-rules";

export type PropertySourceKind = "anlage_v" | "kaufvertrag" | "mietvertrag" | "versicherung" | "unterlage";

/** What one document says about one property; every field may be missing. */
export interface PropertyFacts {
  street: string | null;
  postal_city: string | null;
  /** Purchase (transfer of ownership) or completion, YYYY-MM-DD. */
  acquired_on: string | null;
  completed_year: number | null;
  /** The year's AfA of the building. */
  afa_cents: number | null;
  afa_rate_bp: number | null;
  /** The form or contract says the AfA is degressive: no cost follows from it. */
  degressive: boolean;
  /** The building's price where a contract splits it from the land. */
  building_price_cents: number | null;
  rent_cold_cents: number | null;
  rent_utilities_cents: number | null;
  tenant: string | null;
}

type FactKey = "street" | "postal_city" | "acquired_on" | "completed_on" | "completed_year" | "afa" | "afa_rate"
  | "afa_method" | "building_price" | "rent_cold" | "rent_utilities" | "tenant";

const FIELD_HINT: Record<FactKey, string> = {
  street: "Straße und Hausnummer der vermieteten Immobilie, nicht die Anschrift des Eigentümers, der Verwaltung oder des Finanzamts",
  postal_city: "Postleitzahl und Ort der vermieteten Immobilie",
  acquired_on: "Tag der Anschaffung („Angeschafft am“; im Kaufvertrag der Übergang von Besitz, Nutzen und Lasten, nur wenn ein festes Datum genannt ist, nie das Datum der Beurkundung)",
  completed_on: "Tag der Fertigstellung („Fertig gestellt am“)",
  completed_year: "Baujahr oder Jahr der Bezugsfertigkeit des Gebäudes als vierstellige Jahreszahl, nicht das Baujahr der Heizung oder einer anderen Anlage und nicht das Jahr eines Umbaus",
  afa: "Absetzung für Abnutzung für Gebäude: der Betrag des Jahres in Euro, nicht die AfA für bewegliche Wirtschaftsgüter und keine Sonderabschreibung",
  afa_rate: "Prozentsatz dieser Gebäude-AfA, z. B. „2 %“",
  afa_method: "„linear“ oder „degressiv“, wenn der Text es sagt oder das Feld angekreuzt ist",
  building_price: "Teil des Kaufpreises, der auf das Gebäude entfällt, nur wenn der Vertrag ihn getrennt vom Grund und Boden nennt",
  rent_cold: "monatliche Kaltmiete (Nettomiete) ohne Nebenkosten",
  rent_utilities: "monatliche Vorauszahlung auf Betriebs- und Heizkosten, zusammengezählt nur, wenn die Summe im Text steht",
  tenant: "Vor- und Nachname des Mieters",
};

interface SourceSpec {
  name: string;
  fields: FactKey[];
}

const SOURCES: Record<PropertySourceKind, SourceSpec> = {
  anlage_v: { name: "Anlage V (Einkünfte aus Vermietung und Verpachtung) einer Steuererklärung", fields: ["street", "postal_city", "acquired_on", "completed_on", "afa", "afa_rate", "afa_method"] },
  kaufvertrag: { name: "Kaufvertrag oder Unterlage zum Kauf einer Immobilie", fields: ["street", "postal_city", "acquired_on", "completed_year", "building_price"] },
  mietvertrag: { name: "Mietvertrag oder Mietanpassung", fields: ["street", "postal_city", "rent_cold", "rent_utilities", "tenant"] },
  versicherung: { name: "Gebäudeversicherung", fields: ["street", "postal_city", "completed_year"] },
  unterlage: { name: "Unterlage zu einer Immobilie, z. B. Grundsteuererklärung, Energieausweis, Exposé, Gutachten oder Kaufpreisaufteilung", fields: ["street", "postal_city", "completed_year", "building_price"] },
};

const CATEGORY_KIND: Record<string, PropertySourceKind> = {
  "kapitalanlage-immobilie-kaufvertrag": "kaufvertrag",
  "kapitalanlage-immobilie-mietvertrag": "mietvertrag",
  "kapitalanlage-immobilie-gebaeudeversicherung": "versicherung",
};

/** False once a document moved to a category it is not read as: its reading is out of date. */
export function readingFitsCategory(kind: string, categorySlug: string | null): boolean {
  const byCategory = categorySlug ? CATEGORY_KIND[categorySlug] : undefined;
  return byCategory ? kind === byCategory : kind === "anlage_v" || kind === "unterlage";
}

/** The SQL prefilter for a filed Anlage V, the same words `anchors` looks for. */
export const ANLAGE_V_TITLE = "vermietung\\s+und\\s+verpachtung";
export const ANLAGE_V_FIELD = "angeschafft\\s+am|fertig\\s?gestellt\\s+am";

/** Words next to which a paper names the building's year or value; also the SQL prefilter. */
export const BUILDING_CLUE = "baujahr|bezugsfertig|fertig\\s?gestellt|geb(ä|ae)ude(wert|anteil)|kaufpreisaufteilung";
/** The categories of rented property: a paper there needs no street to be about one. */
export const PROPERTY_CATEGORY = "kapitalanlage-immobilie";

/** "Beispielstr." and "Beispielstraße 1" as the words before the number: ["Beispiel", with "str"]; null for too little. */
function streetStem(street: string): { base: string; isStreet: boolean } | null {
  const name = street.split(/[\d,;(]/)[0]!.trim();
  const base = name.replace(/[\s-]*str(?:a(?:ß|ss)e|\.)?$/i, "").trim();
  if (base.replace(/[^a-zäöüß]/gi, "").length < 3) return null;
  return { base, isStreet: base !== name };
}

/** The part of a street a text search can look for with ILIKE, or null. */
export const streetNeedle = (street: string): string | null => streetStem(street)?.base.split(/[\s-]+/).sort((a, b) => b.length - a.length)[0] ?? null;

/** Whether the text names the street, however "Straße" is written; "Beispielstrand" is not "Beispielstr.". */
export function namesStreet(text: string, street: string): boolean {
  const stem = streetStem(street);
  if (!stem) return false;
  const words = stem.base.split(/[\s-]+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s-]+");
  const tail = stem.isStreet ? "[\\s-]*str(?:a(?:ß|ss)e|\\.)?" : "";
  return new RegExp(`(?<![a-zäöüß])${words}${tail}(?![a-zäöüß])`, "i").test(text);
}

/**
 * What to read a document as, or null. An Einkommensteuerbescheid is no
 * source: it states the sum of the income, not the property. `streets` are
 * those of the owner's rented properties.
 */
export function propertySourceKind(categorySlug: string | null, text: string, streets: readonly string[] = []): PropertySourceKind | null {
  if (!text.trim()) return null;
  const byCategory = categorySlug ? CATEGORY_KIND[categorySlug] : undefined;
  if (byCategory) return byCategory;
  if (isIncomeTaxAssessment(text)) return null;
  if (new RegExp(ANLAGE_V_TITLE, "i").test(text) && new RegExp(ANLAGE_V_FIELD, "i").test(text)) return "anlage_v";
  if (!new RegExp(BUILDING_CLUE, "i").test(text)) return null;
  return categorySlug?.startsWith(PROPERTY_CATEGORY) || streets.some((s) => namesStreet(text, s)) ? "unterlage" : null;
}

// -----------------------------------------------------------------------
// The part of the text that matters
// -----------------------------------------------------------------------

/** The address stands above "Angeschafft am", the AfA on the form's second page. */
const BEFORE = 1500;
const WINDOW = 11000;
/** Two dates of one form ("Angeschafft am", "Fertig gestellt am") lie close together. */
const SAME_FORM = 1500;
export const MAX_PROPERTIES = 5;

/** Of a long document its beginning is read, and this much around each clue after it. */
const HEAD = 7000;
const AROUND = 500;

/** The beginning, and the passages further on that name the building's year or value. */
function excerpts(text: string): string {
  if (text.length <= WINDOW + BEFORE) return text;
  let out = text.slice(0, HEAD);
  let end = HEAD;
  for (const m of text.matchAll(new RegExp(BUILDING_CLUE, "gi"))) {
    const to = Math.min(text.length, m.index + AROUND);
    if (to <= end) continue;
    const from = Math.max(end, m.index - AROUND);
    const piece = (from > end ? "\n…\n" : "") + text.slice(from, to);
    if (out.length + piece.length > WINDOW + BEFORE) break;
    out += piece;
    end = to;
  }
  // No clue to follow: as much of the beginning as fits.
  return end === HEAD ? text.slice(0, WINDOW + BEFORE) : out;
}

/**
 * The texts to read: one per Anlage V of a tax return, which can be fifty
 * pages with several of them; of any other document one.
 */
export function propertyWindows(kind: PropertySourceKind, text: string): string[] {
  if (kind !== "anlage_v") return [excerpts(text)];
  const starts: number[] = [];
  let last = -Infinity;
  for (const m of text.matchAll(new RegExp(ANLAGE_V_FIELD, "gi"))) {
    if (m.index - last > SAME_FORM) starts.push(m.index);
    last = m.index;
  }
  return starts.slice(0, MAX_PROPERTIES).map((at, i) => {
    const next = starts[i + 1];
    const end = Math.min(at + WINDOW, next === undefined ? Infinity : Math.max(at + SAME_FORM, next - BEFORE));
    return text.slice(Math.max(0, at - BEFORE), end);
  });
}

// -----------------------------------------------------------------------
// Prompt and answer
// -----------------------------------------------------------------------

export const FACTS_SYSTEM =
  "Du liest Angaben zu einer vermieteten Immobilie aus deutschen Dokumenten. Du antwortest nur mit JSON. " +
  "Du erfindest nichts: steht eine Angabe nicht im Text, ist sie null. Du gibst alles genau so an, wie es im Text steht, und rechnest nichts.";

export function buildFactsPrompt(kind: PropertySourceKind, text: string): string {
  const s = SOURCES[kind];
  return (
    `Das Dokument ist: ${s.name}. Lies diese Angaben:\n` +
    `${s.fields.map((f) => `- "${f}": ${FIELD_HINT[f]}`).join("\n")}\n\n` +
    "Antworte als JSON-Objekt mit genau diesen Schlüsseln, jeder Wert wie gedruckt oder null.\n\n" +
    `Dokument:\n"""\n${text}\n"""`
  );
}

export function factsSchema(kind: PropertySourceKind): Record<string, unknown> {
  const fields = SOURCES[kind].fields;
  return {
    type: "object",
    properties: Object.fromEntries(fields.map((f) => [f, { type: ["string", "null"], maxLength: 120 }])),
    required: fields,
    additionalProperties: false,
  };
}

const bare = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** A date as printed: "15.04.2012", "15 04 2012", "15042012", "15. April 2012". */
export function parsePrintedDate(printed: string): string | null {
  const months = ["jan", "feb", "mär", "apr", "mai", "jun", "jul", "aug", "sep", "okt", "nov", "dez"];
  const word = /^\s*(\d{1,2})\.?\s*([a-zäöü]{3,9})\.?\s*(\d{4})\s*$/i.exec(printed);
  let d: number, m: number, y: number;
  if (word) {
    d = Number(word[1]);
    m = months.indexOf(word[2]!.toLowerCase().slice(0, 3).replace("mae", "mär").replace("mrz", "mär")) + 1;
    y = Number(word[3]);
  } else {
    const p = /^\s*(\d{1,2})\s*[.\s/-]\s*(\d{1,2})\s*[.\s/-]\s*(\d{4})\s*$/.exec(printed)
      ?? /^\s*(\d{2})(\d{2})(\d{4})\s*$/.exec(printed.replace(/\s+/g, ""));
    if (!p) return null;
    [d, m, y] = [Number(p[1]), Number(p[2]), Number(p[3])];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || y > 2100 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The facts of one answer, each only when the text prints it; null when nothing is left. */
export function checkFacts(kind: PropertySourceKind, raw: unknown, text: string): PropertyFacts | null {
  const answer = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const haystack = bare(text);
  const read = (f: FactKey): string | null => {
    if (!SOURCES[kind].fields.includes(f)) return null;
    const v = answer[f];
    const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
    return s && !/^(?:null|none|k\.?\s*a\.?|[-–—]+)$/i.test(s) ? s : null;
  };
  const printed = (f: FactKey): string | null => {
    const s = read(f);
    return s && haystack.includes(bare(s)) ? s : null;
  };
  const amount = (f: FactKey): number | null => {
    const s = read(f);
    const cents = s === null ? null : parseGermanAmountCents(s);
    if (s === null || cents === null || cents <= 0) return null;
    const whole = cents + (s.includes(",") ? 0 : centsColumnAfter(text, cents) ?? 0);
    return amountAnchored(text, whole) ? whole : null;
  };
  const date = (f: FactKey): string | null => {
    const s = printed(f);
    return s === null ? null : parsePrintedDate(s);
  };
  const rate = (): number | null => {
    const m = /^(\d{1,2})(?:,(\d{1,2}))?\s*(?:%|v\.\s*H\.|Prozent)?$/i.exec(printed("afa_rate") ?? "");
    if (!m) return null;
    const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
    return bp >= 50 && bp <= 1000 ? bp : null;
  };
  const completedOn = date("completed_on");
  const year = Number(/^(1[5-9]\d{2}|20\d{2})$/.exec(printed("completed_year") ?? "")?.[1] ?? NaN);
  const street = printed("street");
  const city = printed("postal_city");
  const out: PropertyFacts = {
    // A house number belongs to it; a bare name is a heading or a town.
    street: street && /\d/.test(street) ? street : null,
    postal_city: city,
    acquired_on: date("acquired_on") ?? completedOn,
    completed_year: Number.isNaN(year) ? (completedOn ? Number(completedOn.slice(0, 4)) : null) : year,
    afa_cents: amount("afa"),
    afa_rate_bp: rate(),
    degressive: /degressiv/i.test(read("afa_method") ?? ""),
    building_price_cents: amount("building_price"),
    rent_cold_cents: amount("rent_cold"),
    rent_utilities_cents: amount("rent_utilities"),
    tenant: printed("tenant"),
  };
  return Object.values(out).some((v) => v !== null && v !== false) ? out : null;
}
