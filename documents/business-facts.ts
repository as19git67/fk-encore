/**
 * What documents say about a farm, its fixed assets and its parcels
 * (documentation/plans/steuer-landwirtschaft.md, "Proposals from documents"),
 * as pure functions: which documents are worth reading, which part of the
 * text, the prompt, and what of the answer is kept.
 *
 * Four kinds of documents name them:
 *   - a register of fixed assets (Anlagenverzeichnis, Anlage AVEÜR): each
 *     asset with its date, cost and rate, and the land parcel by parcel with
 *     its value; also as part of an Einnahmenüberschussrechnung;
 *   - a lease of farm land: the parcels, the lessee, the term, the rent;
 *   - a paper about the land (Grundbuchauszug, Grundsteuer, list of areas):
 *     the parcels with area and use;
 *   - an invoice or contract for a machine or building bought for the farm.
 *
 * The model only reads. A value is kept only when the text prints it.
 */

import type { BusinessAssetKind, ParcelUsage } from "../db/schema";
import { FARM_YEAR_STARTS } from "../finance/fiscal-year";
import { parsePrintedDate } from "./property-facts";
import { amountAnchored, centsColumnAfter, parseGermanAmountCents } from "./tax-amounts";
import { isIncomeTaxAssessment } from "./tax-rules";

export type BusinessSourceKind = "anlagenverzeichnis" | "pachtvertrag" | "grundbesitz" | "kauf";

export interface AssetFact {
  name: string;
  kind: BusinessAssetKind;
  acquired_on: string | null;
  cost_cents: number | null;
  /** An invoice's price without VAT, where it prints both. */
  net_cents: number | null;
  rate_bp: number | null;
  disposed_on: string | null;
  /** Write-off of the register's year and book value at its end: what the cost is worked out from where it is not printed. Absent in readings before version 3. */
  afa_cents?: number | null;
  book_cents?: number | null;
}

export interface ParcelFact {
  gemarkung: string | null;
  flur: string | null;
  flurstueck: string;
  area_m2: number | null;
  usage: ParcelUsage | null;
  /** What the land stands at in a register; land is never written off, so cost and book value are one. Absent in readings before version 2. */
  value_cents?: number | null;
  acquired_on?: string | null;
}

export interface LeaseFact {
  lessor: string | null;
  lessee: string | null;
  from: string | null;
  to: string | null;
  /** The rent of a year for everything the lease covers. */
  rent_cents: number | null;
}

/** What one document says; stored per document. */
export interface BusinessFacts {
  assets: AssetFact[];
  parcels: ParcelFact[];
  lease: LeaseFact | null;
  /** First month of the Wirtschaftsjahr, when the text prints its dates. */
  fiscal_year_start: number | null;
  /** Last day of the year a register covers. */
  period_end?: string | null;
  /** The document is longer than what was read. */
  cut: boolean;
  /** FACTS_VERSION at the time of reading; an older reading is done again. */
  version?: number;
}

/** Raised when a document would be read differently than before. 2: land in registers, long documents to their end. 3: write-off and book value. 4: registers of a scanned profit statement (dates as month/year, codes). */
export const FACTS_VERSION = 4;

// -----------------------------------------------------------------------
// Which documents
// -----------------------------------------------------------------------

export const FARM_CATEGORY = "landwirtschaft";

/** The clues below double as the SQL prefilter of the job, so they are plain POSIX patterns. */
export const REGISTER_CLUE = "anlagenverzeichnis|anlagenspiegel|ave(ü|ue)r|abschreibungs(verzeichnis|plan|liste)|verzeichnis der anlageg(ü|ue)ter";
/** Profit statement with its annexes: a register of the farm when it lies with the farm or lists parcels. */
export const EUER_CLUE = "einnahmen-? ?(ü|ue)berschu(ss|ß)-? ?rechnung|einnahmen-? ?/ ?ausgaben-? ?rechnung|entwicklung des anlageverm(ö|oe)gens";
/** Some states print "Fl.Nr." or "Flurnummer" for the Flurstück; a scan reads the l as a capital I. */
export const PARCEL_CLUE = "flurst(ü|ue)ck|flst\\.?|fl\\.? ?-?st\\.|f[li]\\.? ?-?nr|flurnr|flurnummer|flur-nr";
/** The form of the Grundsteuererklärung prints "Land- und Forstwirtschaft" for a house too: only the land's use counts. */
export const FARM_LAND = "ackerland|ackerfl(ä|ae)che|gr(ü|ue)nland|landwirtschaftsfl(ä|ae)che|waldfl(ä|ae)che|landwirtschaftlich genutzt";
export const FARM_WORD = "forstwirtschaft|landwirtschaft";
const LEASE_CLUE = "pachtvertrag|verp(ä|ae)chter|pachtverh(ä|ae)ltnis";
const PURCHASE_CLUE = "kaufvertrag|kaufpreis|rechnung|lieferschein";
const MACHINE = "traktor|schlepper|m(ä|ae)hdrescher|h(ä|ae)nger|kipper|pflug|egge|frontlader|ballenpresse|m(ä|ae)hwerk|g(ü|ue)llefass|spritze|holzspalter|seilwinde|motors(ä|ae)ge|teleskoplader|hoflader|s(ä|ae)maschine|heuwender|schwader|miststreuer";

const has = (clue: string, text: string) => new RegExp(clue, "i").test(text);

/** True for a category of the farm. */
export const isFarmCategory = (slug: string | null): boolean => slug === FARM_CATEGORY || !!slug?.startsWith(`${FARM_CATEGORY}-`);

/** What to read a document as, or null. */
export function businessSourceKind(categorySlug: string | null, text: string): BusinessSourceKind | null {
  if (!text.trim() || isIncomeTaxAssessment(text)) return null;
  const farm = isFarmCategory(categorySlug);
  if (has(REGISTER_CLUE, text) && (farm || has(FARM_WORD, text))) return "anlagenverzeichnis";
  const parcels = has(PARCEL_CLUE, text);
  if (has(EUER_CLUE, text) && (farm || (parcels && has(FARM_WORD, text)))) return "anlagenverzeichnis";
  if (has(LEASE_CLUE, text) && (categorySlug === "landwirtschaft-pacht" || (parcels && (farm || has(FARM_LAND, text))))) return "pachtvertrag";
  if (parcels && (farm || has(FARM_LAND, text))) return "grundbesitz";
  if (farm && has(PURCHASE_CLUE, text) && has(MACHINE, text)) return "kauf";
  return null;
}

// -----------------------------------------------------------------------
// The part of the text that matters
// -----------------------------------------------------------------------

/** The answer lists every row: a part must stay short enough to be answered in full. */
const PART = 3000;
const MAX_PARTS = 40;
/** What stands around a clue: the rows of a table, the sentence of a contract. */
const AROUND = 700;
/** A page of a register names its columns once, at its top. */
const AROUND_REGISTER = 1500;

const PART_CLUE: Record<BusinessSourceKind, string> = {
  anlagenverzeichnis: `${REGISTER_CLUE}|${PARCEL_CLUE}|entwicklung des anlageverm(ö|oe)gens|anschaffung|nutzungsdauer|buchwert|grund und boden`,
  pachtvertrag: `${PARCEL_CLUE}|pachtzins|pachtpreis|pachtdauer|pachtzeit`,
  grundbesitz: PARCEL_CLUE,
  kauf: `${MACHINE}|gesamtbetrag|rechnungsbetrag|kaufpreis`,
};

/** Where a row of a register or list begins: at its inventory number or its Flurstück. */
const ROW_START = /\n(?=\s*(?:\d{4,6}\s+(?=[A-ZÄÖÜ])|flurst(?:ü|ue)ck|flst|f[li]\.?\s?-?(?:st|nr)))/gi;

/** The last place between `from` and `to` where a row begins, else where a line ends; a row spans several lines in a scan. */
function rowBreak(text: string, from: number, to: number): number | null {
  const start = Math.ceil(from);
  const last = [...text.slice(start, to).matchAll(ROW_START)].at(-1);
  if (last) return start + last.index;
  const nl = text.lastIndexOf("\n", to);
  return nl > from ? nl : null;
}

/** The passages to read, each answered on its own; a lease also starts with its beginning, where the parties stand. */
export function businessParts(kind: BusinessSourceKind, text: string): { parts: string[]; cut: boolean } {
  if (text.length <= PART) return { parts: [text], cut: false };
  const spans: [number, number][] = kind === "grundbesitz" ? [] : [[0, 2000]];
  const around = kind === "anlagenverzeichnis" ? AROUND_REGISTER : AROUND;
  for (const m of text.matchAll(new RegExp(PART_CLUE[kind], "gi"))) {
    // Whole lines: half a row of a table would be read as a row.
    const from = m.index <= around ? 0 : text.lastIndexOf("\n", m.index - around) + 1 || m.index - around;
    const end = text.indexOf("\n", m.index + around);
    const to = end < 0 || end > m.index + 2 * around ? Math.min(text.length, m.index + around) : end;
    const last = spans.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else spans.push([from, to]);
  }
  const pieces = spans.flatMap(([from, to]) => {
    const out: string[] = [];
    for (let at = from; at < to;) {
      let end = Math.min(to, at + PART);
      if (end < to) end = rowBreak(text, at + PART / 2, end) ?? end;
      out.push(text.slice(at, end));
      at = end;
    }
    return out;
  });
  const parts: string[] = [];
  for (const p of pieces) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + p.length + 3 <= PART) parts[parts.length - 1] = `${last}\n…\n${p}`;
    else parts.push(p);
  }
  return { parts: parts.slice(0, MAX_PARTS), cut: parts.length > MAX_PARTS };
}

/** A passage this short does not hold more rows than one answer does. */
const SMALLEST_PART = 400;

/** The two halves of a passage whose answer was too long, cut between two rows; null when it is too short for that. */
export function halves(part: string): [string, string] | null {
  if (part.length <= SMALLEST_PART) return null;
  const middle = Math.floor(part.length / 2);
  const at = rowBreak(part, part.length / 4, middle) ?? middle;
  return [part.slice(0, at), part.slice(at)];
}

// -----------------------------------------------------------------------
// Prompt and answer
// -----------------------------------------------------------------------

const ASSET_FIELDS = {
  name: "Bezeichnung des Wirtschaftsguts wie gedruckt, z. B. „Traktor Muster 500“ oder „Maschinenhalle“",
  acquired_on: "Tag der Anschaffung oder Herstellung, auch nur Monat und Jahr wie „04/13“",
  cost: "Anschaffungs- oder Herstellungskosten, nicht der Buchwert, nicht die AfA; null, wenn nur Buchwerte dastehen",
  rate: "AfA-Satz in Prozent, z. B. „10 %“",
  useful_life: "Nutzungsdauer in Jahren, nur die Zahl, nicht die Restnutzungsdauer. Unter „Art ND“ steht davor die Art der AfA",
  afa: "AfA (Abschreibung) des Jahres in Euro, nicht die Summe aller Jahre",
  book_value: "Buchwert (Restwert) am Ende des Jahres",
  disposed_on: "Tag des Abgangs oder Verkaufs",
};
const PURCHASE_FIELDS = {
  name: "Bezeichnung der gekauften Maschine, des Geräts oder Gebäudes, mit Hersteller und Typ",
  acquired_on: "Lieferdatum; wenn keines dasteht, das Rechnungs- oder Vertragsdatum",
  cost: "Gesamtpreis dieses Gegenstands mit Umsatzsteuer",
  net: "sein Preis ohne Umsatzsteuer, nur wenn gedruckt",
};
const PARCEL_FIELDS = {
  gemarkung: "Gemarkung, nur wenn sie so genannt ist; der Name eines Feldes oder einer Straße ist keine",
  flur: "Nummer der Flur, nur wenn sie neben der Nummer des Flurstücks gedruckt ist",
  flurstueck: "Nummer des Flurstücks, auch „Flst.“, „Fl.Nr.“ oder „Flurnummer“ genannt, z. B. „123/4“",
  area: "Fläche mit Einheit wie gedruckt, z. B. „1,2345 ha“, „12.345 m²“ oder „1 ha 23 a 45 m²“",
  area_unit: "Einheit der Fläche, wenn sie nur in der Überschrift der Spalte steht, z. B. „ha“, „qm“ oder „ha a qm“",
  usage: "Nutzung wie gedruckt, z. B. „Ackerland“, „Grünland“, „Wald“, „Gebäude- und Freifläche“, auch nur das Kürzel hinter dem Namen, z. B. „A“ oder „HF“",
};
const LAND_FIELDS = {
  ...PARCEL_FIELDS,
  value: "Wert dieser Fläche in Euro: die Anschaffungskosten, sonst der Buchwert; nicht der Wert je Quadratmeter oder Hektar",
  acquired_on: "Tag der Anschaffung, nur wenn gedruckt, auch nur Monat und Jahr wie „04/13“",
};
const REGISTER_FIELDS = {
  period_end: "Letzter Tag des Jahres, für das das Verzeichnis gilt, als Datum, z. B. „30.06.2024“ oder „31.12.2024“",
};
const LEASE_FIELDS = {
  lessor: "Name des Verpächters",
  lessee: "Name des Pächters",
  from: "Beginn der Pacht als Datum",
  to: "Ende der Pacht als Datum, nur wenn ein festes Datum dasteht",
  rent: "Pacht für ein Jahr für alle Flächen zusammen, nie der Preis je Hektar",
};

interface Spec {
  name: string;
  lists: { key: "assets" | "parcels"; of: string; fields: Record<string, string> }[];
  head?: Record<string, string>;
}

const SPECS: Record<BusinessSourceKind, Spec> = {
  anlagenverzeichnis: { name: "Anlagenverzeichnis oder Einnahmenüberschussrechnung eines land- und forstwirtschaftlichen Betriebs", lists: [
    { key: "assets", of: "je Wirtschaftsgut einen Eintrag, keine Summen, Zwischensummen oder Überschriften von Gruppen, keine laufenden Einnahmen oder Ausgaben und keine Grundstücke mit eigener Flurstücksnummer", fields: ASSET_FIELDS },
    { key: "parcels", of: "je Grundstück mit Flurstücksnummer einen Eintrag, keine Summen", fields: LAND_FIELDS },
  ], head: REGISTER_FIELDS },
  pachtvertrag: { name: "Pachtvertrag über land- oder forstwirtschaftliche Flächen", lists: [{ key: "parcels", of: "je verpachtetem Flurstück einen Eintrag", fields: PARCEL_FIELDS }], head: LEASE_FIELDS },
  grundbesitz: { name: "Unterlage zu Grundstücken, z. B. Grundbuchauszug, Grundsteuerbescheid oder Flächenverzeichnis", lists: [{ key: "parcels", of: "je Flurstück einen Eintrag", fields: PARCEL_FIELDS }] },
  kauf: { name: "Rechnung oder Kaufvertrag eines landwirtschaftlichen Betriebs", lists: [{ key: "assets", of: "nur gekaufte Maschinen, Geräte, Fahrzeuge oder Gebäude. Reparaturen, Wartung, Ersatzteile, Öl, Miete und Arbeitslohn sind keine: dann ist die Liste leer", fields: PURCHASE_FIELDS }] },
};

/** Rows of one answer, over all its lists: what fits into the 4096 tokens of a `/json-prompt`. */
const MAX_ROWS = 36;
const maxRows = (s: Spec) => Math.floor(MAX_ROWS / s.lists.length);

export const BUSINESS_SYSTEM =
  "Du liest Angaben zu einem land- und forstwirtschaftlichen Betrieb aus deutschen Dokumenten. Du antwortest nur mit JSON. " +
  "Du erfindest nichts: steht eine Angabe nicht im Text, ist sie null. Du gibst alles genau so an, wie es im Text steht, und rechnest nichts.";

const lines = (fields: Record<string, string>) => Object.entries(fields).map(([k, hint]) => `- "${k}": ${hint}`).join("\n");

export function buildBusinessPrompt(kind: BusinessSourceKind, text: string): string {
  const s = SPECS[kind];
  return (
    `Das Dokument ist: ${s.name}.\n` +
    s.lists.map((l) => `Lies die Liste "${l.key}": ${l.of}. Jeder Eintrag hat:\n${lines(l.fields)}\n`).join("") +
    (s.head ? `Lies außerdem:\n${lines(s.head)}\n` : "") +
    "\nAntworte als JSON-Objekt, jeder Wert wie gedruckt oder null. Ist nichts davon im Text, ist die Liste leer.\n\n" +
    `Dokument:\n"""\n${text}\n"""`
  );
}

const nullable = (fields: Record<string, string>) =>
  Object.fromEntries(Object.keys(fields).map((f) => [f, { type: ["string", "null"], maxLength: 120 }]));

export function businessSchema(kind: BusinessSourceKind): Record<string, unknown> {
  const s = SPECS[kind];
  return {
    type: "object",
    properties: {
      ...Object.fromEntries(s.lists.map((l) => [l.key, {
        type: "array",
        maxItems: maxRows(s),
        items: { type: "object", properties: nullable(l.fields), required: Object.keys(l.fields), additionalProperties: false },
      }])),
      ...nullable(s.head ?? {}),
    },
    required: [...s.lists.map((l) => l.key), ...Object.keys(s.head ?? {})],
    additionalProperties: false,
  };
}

const bare = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** "1,2345 ha", "12.345 m²", "1 ha 23 a 45 m²" in square metres; null for a number without a unit. */
export function parseArea(printed: string): number | null {
  const s = printed.replace(/\u00a0/g, " ").trim();
  const unit = { ha: 10_000, a: 100, ar: 100, "m²": 1, m2: 1, qm: 1 } as Record<string, number>;
  let sum = 0;
  let rest = s;
  for (const m of s.matchAll(/(\d[\d.]*(?:,\d+)?)\s*(ha|ar|a|m²|m2|qm)(?![a-z0-9])/gi)) {
    const raw = m[1]!;
    // A dot groups thousands in front of m², and in "1.2345 ha" it is the decimal point.
    const grouped = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(raw) && !/^ha$/i.test(m[2]!);
    const n = Number(grouped || raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw);
    if (!Number.isFinite(n)) return null;
    sum += n * unit[m[2]!.toLowerCase()]!;
    rest = rest.replace(m[0], "");
  }
  if (sum <= 0 || /\d/.test(rest)) return null;
  const m2 = Math.round(sum);
  return m2 <= 100_000_000 ? m2 : null;
}

/** An area whose unit stands in the heading of its column: "12.345" under "qm", "1 23 45" under "ha a qm". */
export function areaUnder(printed: string, heading: string | null): number | null {
  const own = parseArea(printed);
  if (own !== null || !heading || /[a-zäöü²]/i.test(printed)) return own;
  const units = heading.match(/(?<![a-zäöü])(?:ha|ar|a|m²|m2|qm)(?![a-z0-9])/gi) ?? [];
  const numbers = printed.trim().split(/\s+/);
  return units.length && units.length === numbers.length ? parseArea(numbers.map((n, i) => `${n} ${units[i]}`).join(" ")) : null;
}

export function usageOf(printed: string | null): ParcelUsage | null {
  if (!printed) return null;
  const code = ({ a: "acker", gr: "gruenland", gl: "gruenland", hf: "hof" } as Record<string, ParcelUsage>)[printed.trim().toLowerCase()];
  if (code) return code;
  if (/acker/i.test(printed)) return "acker";
  if (/gr(ü|ue)nland|wiese|weide/i.test(printed)) return "gruenland";
  if (/wald|forst|holzung/i.test(printed)) return "wald";
  if (/geb(ä|ae)ude|hof/i.test(printed)) return "hof";
  return null;
}

/** The asset's kind by its name: a Maschinenhalle is a building, a field is land. */
export function assetKindOf(name: string): BusinessAssetKind {
  if (/photovoltaik|solar|\bpv\b/i.test(name)) return "pv_anlage";
  if (/halle|stall(?!besen)|scheune|schuppen|geb(ä|ae)ude|remise|garage|wohnhaus/i.test(name)) return "gebaeude";
  if (/grund und boden|acker(?!schlepper)|wiese|wald(?!schlepper)|gr(ü|ue)nland|flurst|grundst(ü|ue)ck/i.test(name)) return "flaeche";
  if (has(`${MACHINE}|maschine|ger(ä|ae)t|lader|presse`, name)) return "maschine";
  return "sonstiges";
}

type Row = Record<string, unknown>;

/** Names of the groups of a register, which print the sum of their rows. */
const GROUP = /^(?:\d+\s+)?(?:wirtschaftsgeb(?:ä|ae)ude|(?:betriebs)?geb(?:ä|ae)ude|technische anlagen(?: und maschinen)?|maschinen(?: und ger(?:ä|ae)te)?|betriebsvorrichtungen|fuhrpark|grund und boden|grundst(?:ü|ue)cke.*|(?:sach)?anlageverm(?:ö|oe)gen)$/i;

/**
 * "04/13" in a register as the first of that month. A scan reads the slash as
 * a 1, an I or not at all ("04113", "0413"). The century is the last one the
 * year fits before the register's own year.
 */
export function monthDate(printed: string, until: number): string | null {
  const m = /^\s*(0?[1-9]|1[0-2])\s*[/.]\s*(\d{4}|\d{2})\s*$/.exec(printed) ?? /^\s*(0[1-9]|1[0-2])[1Il|]?(\d{2})\s*$/.exec(printed);
  if (!m) return null;
  let year = Number(m[2]);
  if (m[2]!.length === 2) {
    year += Math.floor(until / 100) * 100;
    if (year > until) year -= 100;
  }
  return year >= 1900 && year <= until ? `${year}-${m[1]!.padStart(2, "0")}-01` : null;
}

/** A month the text prints, also where its slash was misread. */
function monthPrinted(month: string, text: string): boolean {
  const [y, m] = [month.slice(0, 4), month.slice(5, 7)];
  return new RegExp(`(?<![\\d.,/])(?:${m}|${m.replace(/^0/, "")}(?=[/.]))\\s*[/.1Il|]?\\s*(?:${y}|${y.slice(2)})(?![\\d.,/])`).test(text);
}

/** Reads the values of one object, each only as the text prints it. */
function reader(row: Row, text: string, haystack: string, until = new Date().getUTCFullYear()) {
  const read = (k: string): string | null => {
    const v = row[k];
    const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
    return s && !/^(?:null|none|k\.?\s*a\.?|[-–—]+)$/i.test(s) ? s : null;
  };
  const printed = (k: string): string | null => {
    const s = read(k);
    return s && haystack.includes(bare(s)) ? s : null;
  };
  return {
    printed,
    /** A date of a register, which may print the month only. */
    month: (k: string): string | null => {
      const s = read(k);
      if (s === null) return null;
      const whole = printed(k) === null ? null : parsePrintedDate(s);
      const month = whole ? null : monthDate(s, until);
      return whole ?? (month && monthPrinted(month, text) ? month : null);
    },
    date: (k: string): string | null => {
      const s = printed(k);
      return s === null ? null : parsePrintedDate(s);
    },
    amount: (k: string): number | null => {
      const s = read(k);
      const cents = s === null ? null : parseGermanAmountCents(s);
      if (s === null || cents === null || cents <= 0) return null;
      const whole = cents + (s.includes(",") ? 0 : centsColumnAfter(text, cents) ?? 0);
      return amountAnchored(text, whole) ? whole : null;
    },
    /** A number of its own, not the tail of a longer one. */
    number: (k: string): string | null => {
      const s = read(k)?.replace(/^(?:(?:flurst(?:ü|ue)ck(?:snummer)?|flurnummer|flur|flst|f[li]|st|nr)[.\s-]*)+/i, "").replace(/\s*\/\s*/g, "/") ?? null;
      if (s === null || !/^\d{1,6}(?:\/\d{1,5})?$/.test(s)) return null;
      const pattern = s.replace("/", "\\s*/\\s*");
      return new RegExp(`(?<![\\d/.,])${pattern}(?!\\d|\\s*/\\s*\\d|[.,]\\d)`).test(text) ? s : null;
    },
  };
}

function rateOf(r: ReturnType<typeof reader>): number | null {
  const pct = /^(\d{1,2})(?:,(\d{1,2}))?\s*(?:%|v\.\s*H\.|Prozent)?$/i.exec(r.printed("rate") ?? "");
  if (pct) {
    const bp = Number(pct[1]) * 100 + Number((pct[2] ?? "").padEnd(2, "0"));
    return bp > 0 ? bp : null;
  }
  const years = Number(/^(?:\d\s+)?(\d{1,3})\s*(?:Jahre?|J\.?)?$/i.exec(r.printed("useful_life") ?? "")?.[1] ?? NaN);
  // "1 50" under "Art ND" is the kind of AfA and 50 years; a scan runs them together as "150".
  const own = years > 100 ? years % 100 : years;
  return own >= 1 ? Math.round(10_000 / own) : null;
}

export const NO_FACTS: BusinessFacts = { assets: [], parcels: [], lease: null, fiscal_year_start: null, cut: false };

/** What of one answer is kept: a row needs a name or a number the text prints. */
export function checkBusinessFacts(kind: BusinessSourceKind, raw: unknown, text: string): BusinessFacts {
  const answer = raw && typeof raw === "object" ? (raw as Row) : {};
  const haystack = bare(text);
  const spec = SPECS[kind];
  const out: BusinessFacts = { ...NO_FACTS, assets: [], parcels: [] };
  const register = kind === "anlagenverzeichnis";
  if (register) out.period_end = reader(answer, text, haystack).date("period_end");
  const until = out.period_end ? Number(out.period_end.slice(0, 4)) : undefined;
  const rows = spec.lists.flatMap(({ key }) => {
    const list = Array.isArray(answer[key]) ? (answer[key] as unknown[]) : [];
    // A full list may have lost its last rows.
    if (list.length >= maxRows(spec)) out.cut = true;
    return list.filter((r): r is Row => !!r && typeof r === "object").slice(0, maxRows(spec)).map((row) => ({ key, row }));
  });
  for (const { key, row } of rows) {
    const r = reader(row, text, haystack, until);
    const acquired = register ? r.month("acquired_on") : r.date("acquired_on");
    if (key === "assets") {
      const name = r.printed("name")?.replace(/^\d{1,6}\s+(?=[a-zäöü]{3})/i, "") ?? null;
      const afa = r.amount("afa");
      const book = r.amount("book_value");
      const read = r.amount("cost");
      // Book value plus the year's write-off is the book value at the start of the year, unless it was bought in it.
      const opening = register && read !== null && afa !== null && book !== null && read === book + afa
        && acquired !== null && out.period_end != null && Number(acquired.slice(0, 7).replace("-", "")) + 100 <= Number(out.period_end.slice(0, 7).replace("-", ""));
      const cost = opening ? null : read;
      // A heading of a group has none of them, a sum only amounts.
      if (!name || !/[a-zäöü]{3}/i.test(name) || /^(?:(?:zwischen|gesamt|end)?summen?|gesamt|insgesamt|übertrag)\b/i.test(name)) continue;
      if (cost === null && acquired === null && afa === null) continue;
      if (register && acquired === null && GROUP.test(name)) continue;
      const net = r.amount("net");
      out.assets.push({
        name, kind: assetKindOf(name), acquired_on: acquired, cost_cents: cost ?? net, net_cents: cost !== null && net !== null && net < cost ? net : null,
        rate_bp: rateOf(r), disposed_on: r.date("disposed_on"),
        ...(register ? { afa_cents: afa, book_cents: book } : {}),
      });
    } else {
      const flurstueck = r.number("flurstueck");
      if (!flurstueck) continue;
      const area = r.printed("area");
      const flur = r.number("flur");
      out.parcels.push({
        // A register that never says "Gemarkung" prints the name of the field.
        gemarkung: register && !/gemarkung/i.test(text) ? null : r.printed("gemarkung")?.replace(/^gemarkung\s+/i, "") ?? null,
        // "Flurnummer 123" read twice: the same number is a Flur only where one is printed.
        flur: flur === flurstueck && !new RegExp(`flur\\s+0*${flur}(?!\\d)`, "i").test(text) ? null : flur,
        flurstueck,
        area_m2: area === null ? null : areaUnder(area, r.printed("area_unit")), usage: usageOf(r.printed("usage")),
        ...(register ? { value_cents: r.amount("value"), acquired_on: acquired } : {}),
      });
    }
  }
  // Land the model listed twice, as an asset and as a parcel, is the parcel.
  out.assets = out.assets.filter((a) => a.kind !== "flaeche" || !out.parcels.some((p) => new RegExp(`(?<![\\d/])${p.flurstueck}(?![\\d/])`).test(a.name)));
  if (kind === "pachtvertrag") {
    const r = reader(answer, text, haystack);
    const lease: LeaseFact = { lessor: r.printed("lessor"), lessee: r.printed("lessee"), from: r.date("from"), to: r.date("to"), rent_cents: r.amount("rent") };
    if (Object.values(lease).some((v) => v !== null)) out.lease = lease;
  }
  return out;
}

/** The answers of a document's parts as one: the first part that names a detail of the lease wins. */
export function mergeBusinessFacts(parts: readonly BusinessFacts[], cut: boolean, text: string): BusinessFacts {
  const leases = parts.flatMap((p) => (p.lease ? [p.lease] : []));
  const first = <K extends keyof LeaseFact>(k: K): LeaseFact[K] => leases.find((l) => l[k] !== null)?.[k] ?? (null as LeaseFact[K]);
  return {
    assets: parts.flatMap((p) => p.assets),
    parcels: parts.flatMap((p) => p.parcels),
    lease: leases.length ? { lessor: first("lessor"), lessee: first("lessee"), from: first("from"), to: first("to"), rent_cents: first("rent_cents") } : null,
    fiscal_year_start: printedYearStart(text),
    period_end: parts.find((p) => p.period_end)?.period_end ?? null,
    cut: cut || parts.some((p) => p.cut),
    version: FACTS_VERSION,
  };
}

/** "Wirtschaftsjahr vom 01.07.2024 bis 30.06.2025" gives 7; null without printed dates of a year the law allows. */
export function printedYearStart(text: string): number | null {
  for (const m of text.matchAll(/wirtschaftsjahr[^\d]{0,30}0?1\.\s?(\d{1,2})\.\s?(?:\d{4}\s*)?(?:bis|[-–])/gi)) {
    const month = Number(m[1]);
    if (FARM_YEAR_STARTS.includes(month)) return month;
  }
  return null;
}
