/**
 * Where a line of a business's EÜR goes on the Anlage EÜR (documentation/
 * plans/steuer-landwirtschaft.md): the positions a small farm, a PV system or
 * a trade needs, each with Zeile and Kennzahl of the year's Vordruck.
 *
 * Lines change every year, so the numbers sit in a table per year; a year
 * without one borrows the nearest and says so. A position is the user's
 * choice; without one the app suggests it from the line's name and tags, and
 * names nothing where the wording leaves it open.
 */

import type { EuerLineDefinition, EuerLineKind } from "../db/schema";

export interface EuerPosition {
  /** Stable across years; stored on the business's line. */
  key: string;
  kind: EuerLineKind;
  label: string;
}

export const EUER_POSITIONS: readonly EuerPosition[] = [
  { key: "einnahmen_kleinunternehmer", kind: "income", label: "Betriebseinnahmen als Kleinunternehmer (§ 19 UStG)" },
  { key: "einnahmen_luf", kind: "income", label: "Betriebseinnahmen als Land- und Forstwirt (Durchschnittssatz, § 24 UStG)" },
  { key: "einnahmen_steuerpflichtig", kind: "income", label: "Umsatzsteuerpflichtige Betriebseinnahmen (netto)" },
  { key: "einnahmen_steuerfrei", kind: "income", label: "Umsatzsteuerfreie, nicht umsatzsteuerbare Betriebseinnahmen" },
  { key: "umsatzsteuer_eingenommen", kind: "income", label: "Vereinnahmte Umsatzsteuer" },
  { key: "umsatzsteuer_erstattet", kind: "income", label: "Vom Finanzamt erstattete Umsatzsteuer" },
  { key: "veraeusserung", kind: "income", label: "Veräußerung oder Entnahme von Anlagevermögen" },
  { key: "afa_unbeweglich", kind: "expense", label: "AfA auf Gebäude und andere unbewegliche Wirtschaftsgüter" },
  { key: "afa_beweglich", kind: "expense", label: "AfA auf bewegliche Wirtschaftsgüter" },
  { key: "gwg", kind: "expense", label: "Geringwertige Wirtschaftsgüter" },
  { key: "restbuchwert", kind: "expense", label: "Restbuchwert ausgeschiedener Anlagegüter" },
  { key: "pacht_gezahlt", kind: "expense", label: "Gezahlte Miete und Pacht für Räume und Grundstücke" },
  { key: "grundstuecke", kind: "expense", label: "Sonstige Aufwendungen für betriebliche Grundstücke (Grundsteuer, Erhaltung, Gebäudeversicherung)" },
  { key: "telekommunikation", kind: "expense", label: "Telekommunikation" },
  { key: "beratung", kind: "expense", label: "Rechts- und Steuerberatung, Buchführung" },
  { key: "erhaltung", kind: "expense", label: "Erhaltungsaufwendungen (ohne Gebäude und Fahrzeuge)" },
  { key: "beitraege_versicherungen", kind: "expense", label: "Beiträge, Gebühren, Abgaben, Versicherungen (ohne Gebäude und Fahrzeuge)" },
  { key: "schuldzinsen_anlagevermoegen", kind: "expense", label: "Schuldzinsen zur Finanzierung von Anlagevermögen" },
  { key: "schuldzinsen", kind: "expense", label: "Übrige Schuldzinsen" },
  { key: "uebrige", kind: "expense", label: "Übrige unbeschränkt abziehbare Betriebsausgaben" },
];

interface FormPlace { line: number; kennzahl: string }

interface EuerForm {
  places: Readonly<Record<string, FormPlace>>;
  total_income: FormPlace;
  total_expenses: FormPlace;
  result: FormPlace;
  source: string;
}

/**
 * Anlage EÜR 2025 as published by the BMF on 29.8.2025, read from copies of
 * the form and its Anleitung on 1.1.2027.
 */
const FORM_2025: EuerForm = {
  places: {
    einnahmen_kleinunternehmer: { line: 12, kennzahl: "111" },
    einnahmen_luf: { line: 14, kennzahl: "104" },
    einnahmen_steuerpflichtig: { line: 15, kennzahl: "112" },
    einnahmen_steuerfrei: { line: 16, kennzahl: "103" },
    umsatzsteuer_eingenommen: { line: 17, kennzahl: "140" },
    umsatzsteuer_erstattet: { line: 18, kennzahl: "141" },
    veraeusserung: { line: 19, kennzahl: "102" },
    afa_unbeweglich: { line: 31, kennzahl: "136" },
    afa_beweglich: { line: 33, kennzahl: "130" },
    gwg: { line: 36, kennzahl: "132" },
    restbuchwert: { line: 38, kennzahl: "135" },
    pacht_gezahlt: { line: 39, kennzahl: "150" },
    grundstuecke: { line: 41, kennzahl: "151" },
    telekommunikation: { line: 43, kennzahl: "280" },
    beratung: { line: 46, kennzahl: "194" },
    erhaltung: { line: 48, kennzahl: "225" },
    beitraege_versicherungen: { line: 49, kennzahl: "223" },
    schuldzinsen_anlagevermoegen: { line: 55, kennzahl: "232" },
    schuldzinsen: { line: 56, kennzahl: "234" },
    uebrige: { line: 60, kennzahl: "183" },
  },
  total_income: { line: 23, kennzahl: "159" },
  total_expenses: { line: 75, kennzahl: "199" },
  result: { line: 97, kennzahl: "219" },
  source: "Anlage EÜR 2025 (BMF, 29.8.2025)",
};

/**
 * Anlage EÜR 2026 as published by the BMF on 1.9.2026 (print 2026AnlEÜR801
 * to 804), read from a copy of the form and its Anleitung on 1.1.2027. A new
 * Zeile 27 (reserve for the valuation of livestock) moves every later line
 * down by one; the Kennzahlen stayed.
 */
const FORM_2026: EuerForm = {
  places: {
    einnahmen_kleinunternehmer: { line: 12, kennzahl: "111" },
    einnahmen_luf: { line: 14, kennzahl: "104" },
    einnahmen_steuerpflichtig: { line: 15, kennzahl: "112" },
    einnahmen_steuerfrei: { line: 16, kennzahl: "103" },
    umsatzsteuer_eingenommen: { line: 17, kennzahl: "140" },
    umsatzsteuer_erstattet: { line: 18, kennzahl: "141" },
    veraeusserung: { line: 19, kennzahl: "102" },
    afa_unbeweglich: { line: 32, kennzahl: "136" },
    afa_beweglich: { line: 34, kennzahl: "130" },
    gwg: { line: 37, kennzahl: "132" },
    restbuchwert: { line: 39, kennzahl: "135" },
    pacht_gezahlt: { line: 40, kennzahl: "150" },
    grundstuecke: { line: 42, kennzahl: "151" },
    telekommunikation: { line: 44, kennzahl: "280" },
    beratung: { line: 47, kennzahl: "194" },
    erhaltung: { line: 49, kennzahl: "225" },
    beitraege_versicherungen: { line: 50, kennzahl: "223" },
    schuldzinsen_anlagevermoegen: { line: 56, kennzahl: "232" },
    schuldzinsen: { line: 57, kennzahl: "234" },
    uebrige: { line: 61, kennzahl: "183" },
  },
  total_income: { line: 23, kennzahl: "159" },
  total_expenses: { line: 76, kennzahl: "199" },
  result: { line: 98, kennzahl: "219" },
  source: "Anlage EÜR 2026 (BMF, 1.9.2026)",
};

const FORMS: Readonly<Record<number, EuerForm>> = { 2025: FORM_2025, 2026: FORM_2026 };

/** The form of a year, or the nearest one there is. */
export function euerForm(year: number): EuerForm & { year: number; exact: boolean } {
  const years = Object.keys(FORMS).map(Number);
  const nearest = years.reduce((a, b) => (Math.abs(b - year) < Math.abs(a - year) ? b : a));
  return { ...FORMS[nearest]!, year: nearest, exact: nearest === year };
}

export function findPosition(key: string | null | undefined): EuerPosition | undefined {
  return key ? EUER_POSITIONS.find((p) => p.key === key) : undefined;
}

const has = (text: string, ...words: string[]) => words.some((w) => text.includes(w));

/**
 * The position a line most likely belongs to, or null where its wording does
 * not settle it: a hunting lease may be taxed or not, so nobody guesses.
 */
export function suggestPosition(line: Pick<EuerLineDefinition, "name" | "kind" | "tags">, business: { kind: string; small_business: boolean | null }): string | null {
  const text = [line.name, ...line.tags].join(" ").toLowerCase();
  if (line.kind === "income") {
    if (business.small_business) return "einnahmen_kleinunternehmer";
    if (has(text, "jagd")) return null;
    // Letting of land is free of VAT (§ 4 Nr. 12 UStG).
    if (has(text, "pacht", "miete")) return "einnahmen_steuerfrei";
    return null;
  }
  const land = business.kind === "landwirtschaft" || business.kind === "vermietung";
  if (has(text, "grundsteuer")) return "grundstuecke";
  if (has(text, "gebäudeversicherung")) return "grundstuecke";
  if (has(text, "berufsgenossenschaft", "svlfg", "versicherung", "beitrag", "beiträge")) return "beitraege_versicherungen";
  if (has(text, "steuerberat", "beratung", "buchführung")) return "beratung";
  if (has(text, "instandhaltung", "reparatur", "wartung")) return land ? "grundstuecke" : "erhaltung";
  if (has(text, "zins")) return "schuldzinsen";
  if (has(text, "telefon", "internet")) return "telekommunikation";
  return "uebrige";
}

/** The AfA line of an asset kind. */
export function afaPosition(assetKind: string): string {
  return assetKind === "gebaeude" || assetKind === "flaeche" ? "afa_unbeweglich" : "afa_beweglich";
}

/** One line of the form with its amount, as it is typed in. */
export interface EuerFormRow {
  position: string;
  kind: EuerLineKind;
  label: string;
  line: number;
  kennzahl: string;
  /** Cents. */
  cents: number;
  /** The business's own lines in it. */
  parts: string[];
}

export interface EuerFormView {
  /** The year of the Vordruck the numbers come from. */
  year: number;
  /** False when the Wirtschaftsjahr's own Vordruck is not in the app yet. */
  exact: boolean;
  source: string;
  rows: EuerFormRow[];
  /** Lines with bookings and no position: the user picks one. */
  open: { name: string; cents: number }[];
  total_income: { line: number; kennzahl: string };
  total_expenses: { line: number; kennzahl: string };
  result: { line: number; kennzahl: string };
}

export interface FormPart { name: string; position: string | null; cents: number }

/** The amounts gathered by line of the form, in the form's order. */
export function buildEuerForm(year: number, parts: readonly FormPart[]): EuerFormView {
  const form = euerForm(year);
  const rows = new Map<string, EuerFormRow>();
  const open: EuerFormView["open"] = [];
  for (const p of parts) {
    if (p.cents === 0) continue;
    const position = findPosition(p.position);
    const place = position ? form.places[position.key] : undefined;
    if (!position || !place) { open.push({ name: p.name, cents: p.cents }); continue; }
    const row = rows.get(position.key) ?? { position: position.key, kind: position.kind, label: position.label, line: place.line, kennzahl: place.kennzahl, cents: 0, parts: [] };
    row.cents += p.cents;
    if (!row.parts.includes(p.name)) row.parts.push(p.name);
    rows.set(position.key, row);
  }
  return {
    year: form.year, exact: form.exact, source: form.source,
    rows: [...rows.values()].sort((a, b) => a.line - b.line),
    open, total_income: form.total_income, total_expenses: form.total_expenses, result: form.result,
  };
}
