/**
 * The Einnahmen-Überschuss-Rechnung of one business for one year
 * (documentation/plans/betriebe-euer.md, stage 2), as a pure function.
 * The year is the business's Wirtschaftsjahr, named by the year it begins
 * in (finance/fiscal-year.ts); each line goes to a position of the Anlage
 * EÜR (finance/euer-form.ts).
 *
 * The bookings of the year that carry the business's tag are sorted into
 * the lines of the Anlage EÜR by their other tags: a booking goes to the
 * first line that names one of its tags; a booking no line claims goes to
 * "Sonstige Betriebseinnahmen" or "Sonstige Betriebsausgaben" by its sign,
 * never dropped. The year's depreciation of the asset register is the one
 * expense line without bookings. Amounts are summed in cents.
 *
 *   Betriebseinnahmen  = sum of the income lines
 *   Betriebsausgaben   = sum of the expense lines + AfA
 *   Gewinn/Verlust     = Betriebseinnahmen − Betriebsausgaben
 *
 * An income line sums what came in as positive; an expense line sums what
 * went out as positive too, so both totals read as the form prints them.
 * A refund tagged into an expense line lowers it; income paid back lowers
 * the income line.
 */

import type { EuerLineDefinition, EuerLineKind } from "../db/schema";
import { afaPosition, buildEuerForm, findPosition, suggestPosition, type EuerFormView } from "./euer-form";
import { fiscalPeriod, type FiscalPeriod } from "./fiscal-year";
import { cents } from "./grouped-report";

export interface EuerBooking {
  id: number;
  booking_date: string;
  counterparty: string | null;
  purpose: string | null;
  amount: string;
  /** Names of every tag on the booking, whatever its source. */
  tags: string[];
  is_tax_relevant: boolean;
}

export interface EuerAssetAfa {
  asset_id: number;
  name: string;
  /** Cents. */
  afa: number;
  /** The asset's kind, which decides the AfA line of the form. */
  kind?: string;
}

export interface EuerLine {
  name: string;
  kind: EuerLineKind;
  form_line: string | null;
  /** Position of the Anlage EÜR: the user's choice, else the app's suggestion. */
  position: string | null;
  position_suggested: boolean;
  tags: string[];
  count: number;
  /** Cents, positive in the line's own direction (income in, expense out). */
  sum: number;
  bookings: EuerBooking[];
  /** The line no definition made: what nothing else claimed, by sign. */
  other: boolean;
}

export interface EuerReport {
  /** The calendar year the Wirtschaftsjahr begins in. */
  year: number;
  /** The Wirtschaftsjahr: YYYY-MM-DD, and "2025" or "2025/2026". */
  from: string;
  to: string;
  label: string;
  /** The Wirtschaftsjahr has not ended yet: every figure is so far. */
  provisional: boolean;
  /** The amounts by line of the Anlage EÜR. */
  form: EuerFormView;
  business: string;
  tag: string | null;
  income: EuerLine[];
  expenses: EuerLine[];
  /** The register's depreciation of the year, as an expense without bookings. */
  afa: { sum: number; assets: EuerAssetAfa[] };
  /** Cents. */
  total_income: number;
  total_expenses: number;
  result: number;
  booking_count: number;
  /** Bookings of the business that are not flagged tax-relevant; a hint, not an error. */
  unflagged: number;
  hints: string[];
  /** PV only (stage 3): the § 3 Nr. 72 EStG status; an exempt system's EÜR is for information. */
  tax_exempt?: { exempt: boolean | null; reason: string };
}

export const OTHER_INCOME = "Sonstige Betriebseinnahmen";
export const OTHER_EXPENSES = "Sonstige Betriebsausgaben";

function norm(tag: string): string {
  return tag.trim().toLowerCase();
}

export function buildEuer(input: {
  year: number;
  business: string;
  tag: string | null;
  lines: EuerLineDefinition[];
  bookings: EuerBooking[];
  afa: EuerAssetAfa[];
  /** The Wirtschaftsjahr; the calendar year when left out. */
  period?: FiscalPeriod;
  kind?: string;
  /** Kleinunternehmer (§ 19 UStG); null when not said. */
  smallBusiness?: boolean | null;
  /** Names of the assets disposed of in the Wirtschaftsjahr. */
  disposed?: string[];
  /** YYYY-MM-DD; without it the year counts as ended. */
  today?: string;
}): EuerReport {
  const period = input.period ?? fiscalPeriod(input.year, 1);
  const traits = { kind: input.kind ?? "", small_business: input.smallBusiness ?? null };
  const lines: EuerLine[] = input.lines.map((l) => ({
    name: l.name,
    kind: l.kind,
    form_line: l.form_line ?? null,
    ...positionOf(l, traits),
    tags: l.tags,
    count: 0,
    sum: 0,
    bookings: [],
    other: false,
  }));
  const byTag = new Map<string, EuerLine>();
  for (const line of lines) {
    for (const tag of line.tags) if (!byTag.has(norm(tag))) byTag.set(norm(tag), line);
  }
  const otherIncome: EuerLine = { name: OTHER_INCOME, kind: "income", form_line: null, position: traits.small_business ? "einnahmen_kleinunternehmer" : null, position_suggested: true, tags: [], count: 0, sum: 0, bookings: [], other: true };
  const otherExpenses: EuerLine = { name: OTHER_EXPENSES, kind: "expense", form_line: null, position: "uebrige", position_suggested: true, tags: [], count: 0, sum: 0, bookings: [], other: true };

  const sorted = [...input.bookings].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id - b.id);
  let unflagged = 0;
  for (const b of sorted) {
    const amount = cents(b.amount);
    let line: EuerLine | undefined;
    // The first line in the definition's order whose tag the booking carries.
    for (const candidate of lines) {
      if (candidate.tags.some((t) => b.tags.some((bt) => norm(bt) === norm(t)))) { line = candidate; break; }
    }
    if (!line) line = amount >= 0 ? otherIncome : otherExpenses;
    line.bookings.push(b);
    line.count++;
    line.sum += line.kind === "income" ? amount : -amount;
    if (!b.is_tax_relevant) unflagged++;
  }

  const income = [...lines.filter((l) => l.kind === "income"), ...(otherIncome.count ? [otherIncome] : [])];
  const expenses = [...lines.filter((l) => l.kind === "expense"), ...(otherExpenses.count ? [otherExpenses] : [])];
  const afaSum = input.afa.reduce((s, a) => s + a.afa, 0);
  const totalIncome = income.reduce((s, l) => s + l.sum, 0);
  const totalExpenses = expenses.reduce((s, l) => s + l.sum, 0) + afaSum;

  const provisional = input.today !== undefined && input.today <= period.to;
  const form = buildEuerForm(input.year, [
    ...[...income, ...expenses].map((l) => ({ name: l.name, position: l.position, cents: l.sum })),
    ...input.afa.map((a) => ({ name: a.name, position: afaPosition(a.kind ?? "sonstiges"), cents: a.afa })),
  ]);

  const n = (count: number) => (count === 1 ? "1 Buchung" : `${count} Buchungen`);
  const year = input.period && period.label !== String(input.year) ? `im Wirtschaftsjahr ${period.label}` : String(input.year);
  const hints: string[] = [];
  if (!input.tag) hints.push("Der Betrieb hat noch keinen Buchungs-Tag; ohne ihn gehört keine Buchung zu ihm.");
  if (input.tag && !input.bookings.length) hints.push(`Keine Buchung ${year} trägt den Tag „${input.tag}“.`);
  if (provisional) hints.push(`Das Wirtschaftsjahr endet erst am ${germanDate(period.to)}: Einnahmen und Ausgaben sind der Stand bis heute, die AfA zählt schon für das ganze Jahr.`);
  if (otherIncome.count) hints.push(`${n(otherIncome.count)} unter „${OTHER_INCOME}“: keine Zeile nennt einen ihrer Tags.`);
  if (otherExpenses.count) hints.push(`${n(otherExpenses.count)} unter „${OTHER_EXPENSES}“: keine Zeile nennt einen ihrer Tags.`);
  if (unflagged) hints.push(`${n(unflagged)} des Betriebs ${unflagged === 1 ? "ist" : "sind"} nicht als steuerrelevant markiert.`);
  const negative = [...income, ...expenses].filter((l) => l.sum < 0);
  for (const l of negative) hints.push(`„${l.name}“ ergibt einen negativen Betrag: die Buchungen laufen überwiegend gegen die Richtung der Zeile.`);
  if (form.open.length) hints.push(`Noch keine Zeile der Anlage EÜR: ${form.open.map((o) => `„${o.name}“`).join(", ")}. Wähle sie unter „Zeilen“.`);
  if (traits.small_business === null && totalIncome > 0 && input.kind === "landwirtschaft") {
    hints.push("Ob der Betrieb Kleinunternehmer ist (§ 19 UStG), steht noch nicht fest: dann gehören alle Einnahmen in Zeile 12 statt in die Zeilen 14 bis 16.");
  }
  if (input.disposed?.length) hints.push(`Abgegangen in diesem Jahr: ${input.disposed.join(", ")}. Erlös und Restbuchwert sind nicht enthalten; ein Veräußerungsgewinn wird nicht auf zwei Kalenderjahre verteilt.`);
  const edge = sorted.filter((b) => nearTurn(b.booking_date, period));
  if (period.label !== String(input.year) && edge.length) {
    hints.push(`${n(edge.length)} innerhalb von zehn Tagen nach Beginn oder vor Ende des Wirtschaftsjahres: regelmäßig wiederkehrende Zahlungen zählen in dem Jahr, zu dem sie gehören (§ 11 EStG).`);
  }

  return {
    year: input.year,
    from: period.from,
    to: period.to,
    label: period.label,
    provisional,
    form,
    business: input.business,
    tag: input.tag,
    income,
    expenses,
    afa: { sum: afaSum, assets: input.afa },
    total_income: totalIncome,
    total_expenses: totalExpenses,
    result: totalIncome - totalExpenses,
    booking_count: sorted.length,
    unflagged,
    hints,
  };
}

const germanDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

/** Within the ten days § 11 Abs. 1 Satz 2 EStG calls "kurze Zeit" of the period's first or last day. */
function nearTurn(date: string, p: FiscalPeriod): boolean {
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  return days(p.from, date) < 10 || days(date, p.to) < 10;
}

/** The user's position, else a suggestion. */
function positionOf(line: EuerLineDefinition, traits: { kind: string; small_business: boolean | null }): { position: string | null; position_suggested: boolean } {
  const chosen = findPosition(line.position);
  if (chosen?.kind === line.kind) return { position: chosen.key, position_suggested: false };
  return { position: suggestPosition(line, traits), position_suggested: true };
}

/** The lines a new business starts with; the user edits them on the page. */
export function defaultEuerLines(kind: string): EuerLineDefinition[] {
  switch (kind) {
    case "landwirtschaft":
      return [
        { name: "Pachteinnahmen", kind: "income", tags: ["Pacht", "Pachteinnahmen"], form_line: null },
        { name: "Jagdpacht", kind: "income", tags: ["Jagdpacht"], form_line: null },
        { name: "Grundsteuer", kind: "expense", tags: ["Grundsteuer"], form_line: null },
        { name: "Versicherungen", kind: "expense", tags: ["Versicherung", "Versicherungen"], form_line: null },
        { name: "Berufsgenossenschaft", kind: "expense", tags: ["Berufsgenossenschaft", "SVLFG"], form_line: null },
        { name: "Instandhaltung", kind: "expense", tags: ["Instandhaltung", "Reparatur"], form_line: null },
        { name: "Beratung und Verwaltung", kind: "expense", tags: ["Steuerberater", "Verwaltung"], form_line: null },
      ];
    case "photovoltaik":
      return [
        { name: "Einspeisevergütung", kind: "income", tags: ["Einspeisung", "Einspeisevergütung"], form_line: null },
        { name: "Versicherung", kind: "expense", tags: ["Versicherung"], form_line: null },
        { name: "Wartung und Reparatur", kind: "expense", tags: ["Wartung", "Reparatur", "Instandhaltung"], form_line: null },
        { name: "Zählergebühren", kind: "expense", tags: ["Zähler", "Messstellenbetrieb"], form_line: null },
      ];
    case "vermietung":
      return [
        { name: "Mieteinnahmen", kind: "income", tags: ["Miete", "Mieteinnahmen"], form_line: null },
        { name: "Nebenkosten (Umlagen)", kind: "income", tags: ["Nebenkosten"], form_line: null },
        { name: "Grundsteuer", kind: "expense", tags: ["Grundsteuer"], form_line: null },
        { name: "Hausgeld und Verwaltung", kind: "expense", tags: ["Hausgeld", "Verwaltung"], form_line: null },
        { name: "Instandhaltung", kind: "expense", tags: ["Instandhaltung", "Reparatur"], form_line: null },
        { name: "Versicherungen", kind: "expense", tags: ["Versicherung"], form_line: null },
      ];
    default:
      return [
        { name: "Betriebseinnahmen", kind: "income", tags: ["Einnahmen", "Umsatz"], form_line: null },
        { name: "Betriebsausgaben", kind: "expense", tags: ["Ausgaben", "Betriebsausgaben"], form_line: null },
      ];
  }
}

/** The tag a new business of this kind starts with. */
export function defaultBookingTag(kind: string): string {
  return ({ landwirtschaft: "Landwirtschaft", photovoltaik: "Photovoltaik", gewerbe: "Gewerbe", vermietung: "Vermietung" } as Record<string, string>)[kind] ?? "Betrieb";
}

/** The document category a new business of this kind starts with. */
export function defaultDocumentCategory(kind: string): string | null {
  return ({ landwirtschaft: "landwirtschaft", vermietung: "kapitalanlage-immobilie" } as Record<string, string>)[kind] ?? null;
}
