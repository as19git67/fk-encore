/**
 * From values read off the evidence to the values of the form
 * (documentation/plans/steuer-ausfuellhilfe.md, stage 1).
 *
 * Every evidence value names the form field it feeds; here they are summed
 * per field and per owner (the taxpayer, the spouse, the household, a child
 * or a property) and the law is applied where a value is not entered as it
 * was read. Each rule cites its paragraph; what the law only limits after
 * the return is assessed (caps, zumutbare Belastung) is a note beside the
 * value, never a changed number — the form takes the expense, the
 * Finanzamt applies the cap.
 *
 * Pure: no database, no model. Stage 2 feeds it the stored values.
 */

import { findEvidenceKind } from "./tax-evidence-kinds";
import { describeMonths, kindergeldRate, monthsInYear, previousMonth } from "./kindergeld";
import { formCatalogue, kennzahlFor, type FormField } from "./tax-forms/catalogue";

export type EvidenceValueStatus = "read" | "rejected" | "confirmed" | "corrected";

/**
 * Whose value it is: `self` / `spouse` (the two of a joint return), `joint`
 * (a shared account, a household invoice), `child:<id>`, `property:<id>`,
 * or `none` when the document names neither spouse.
 */
export type ValueOwner = "self" | "spouse" | "joint" | "none" | `child:${number}` | `property:${number}`;

export interface EvidenceValue {
  /** The stored row (`document_tax_value.id`), carried through so a value can be confirmed or corrected. */
  id?: number;
  documentId: number;
  evidenceKind: string;
  /** The evidence field's key within its kind. */
  field: string;
  /** Cents for amounts; 0 or 1 for flags. */
  value: number;
  owner: ValueOwner;
  status: EvidenceValueStatus;
  /** The passage the value was read from, when the input carries it. */
  quote?: string | null;
}

export interface Contribution {
  /** The stored evidence value, when the input carried it. */
  valueId?: number;
  documentId: number;
  evidenceKind: string;
  field: string;
  /** What this document adds to the form value, in cents (half of a shared value). */
  cents: number;
  status: EvidenceValueStatus;
  /** Where the amount comes from when it is not the value read: "12 Abbuchungen 2025". */
  basis?: string;
}

/**
 * What the linked bookings of the tax year paid for one Beleg, for kinds
 * whose value comes from the bookings (`amountFrom`). `cents` is the money
 * that left, refunds deducted; `changes` names where the instalment changed.
 */
export interface PaidInYear {
  cents: number;
  /** Bookings counted. */
  count: number;
  /** "ab 01.07.2025 14,10 € statt 12,90 €", one per change. */
  changes: string[];
}

export interface FormValue {
  field: FormField;
  /** `self`, `spouse`, `return`, `child:<id>`, `property:<id>`, or `person:?` / `child:?` / `property:?` while unassigned. */
  owner: string;
  /** The Kennzahl this owner's value goes under (the spouse's column where the Vordruck has one). */
  kennzahl: string | null;
  cents: number;
  contributions: Contribution[];
  notes: string[];
}

export interface FormMapping {
  year: number;
  /** The catalogue used; differs from `year` when that year has none yet. */
  catalogueYear: number;
  values: FormValue[];
  /** Values that feed no field of the catalogue, or were rejected. */
  skipped: { value: EvidenceValue; reason: string }[];
}

const euro = (cents: number): string =>
  `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

export const CASH_REASON = "§ 35a Abs. 5 EStG: bar bezahlt, zählt nicht";

/** A Beleg whose value comes from its bookings, with none in the year. */
export const NO_BOOKINGS_REASON =
  "Jahreswert aus den Abbuchungen: keine verknüpfte Buchung in diesem Jahr. Verknüpfe die Abbuchungen mit dem Beleg; hochgerechnet wird nie.";

/** The caller cannot read bookings, so a value that comes from them cannot be summed. */
export const NO_FINANCE_REASON = "Jahreswert aus den Abbuchungen: ohne Zugriff auf Finanzen nicht zu ermitteln.";

/** A Beleg whose value comes from its period, with no start read. */
export const NO_PERIOD_REASON =
  "Anspruch aus dem Zeitraum: kein Beginn („festgesetzt ab“) gelesen. Ohne ihn lässt sich nicht sagen, welche Monate des Jahres er abdeckt.";

/** A Beleg whose period does not reach the year: no loss, the worksheet leaves it out. */
export const OUTSIDE_PERIOD_REASON = "Zeitraum des Bescheids reicht nicht in dieses Jahr";

/** The full private health insurance: its Basis share is on the insurer's certificate, never on the invoice. */
export const BASIS_KV_REASON =
  "Krankenvollversicherung: der Basisanteil steht in der Beitragsbescheinigung des Versicherers (die er auch dem Finanzamt meldet), nicht in der Beitragsrechnung.";

/**
 * Whether a passage says the invoice was paid in cash (§ 35a Abs. 5 EStG).
 * Payment terms, a cash discount, bank details or the usual hint that cash
 * payments do not count are no such statement: they name cash without
 * saying it was paid that way.
 */
export function statesCashPayment(quote: string | null | undefined): boolean {
  if (!quote) return false;
  const q = quote.toLowerCase();
  if (/\bbei\s+bar|skonto|unbar|überweis|lastschrift|abbuch|einzug|karte|girocard|\biban\b|\bbic\b|bankverbindung|konto|zahlbar|zahlungsziel|35\s*a|nicht\s+(?:steuerlich\s+)?(?:begünstigt|anerkannt|absetzbar|abzugsfähig|berücksichtigt|förderfähig)/.test(q)) return false;
  return /\bbar\b|\bbar(?:zahlung|geld|betrag|kasse)|\bin\s+bar\b|\bkasse\b|dankend\s+erhalten|betrag\s+erhalten/.test(q);
}

/**
 * Flags of one document, by evidence field key. A cash flag the model read
 * from a passage that does not say so is no flag; one the user set stays.
 */
function flagsByDocument(values: readonly EvidenceValue[], paidByBank: ReadonlySet<number>): Map<number, Map<string, number>> {
  const out = new Map<number, Map<string, number>>();
  for (const v of values) {
    if (v.status === "rejected") continue;
    const kind = findEvidenceKind(v.evidenceKind);
    if (kind?.fields.find((f) => f.key === v.field)?.kind !== "flag") continue;
    if (v.field === "bargeld" && v.value === 1 && v.status === "read") {
      // A booking on a bank account linked to the document is the proof of a non-cash payment.
      if (paidByBank.has(v.documentId)) continue;
      if (v.quote !== undefined && !statesCashPayment(v.quote)) continue;
    }
    const flags = out.get(v.documentId) ?? new Map<string, number>();
    flags.set(v.field, v.value);
    out.set(v.documentId, flags);
  }
  return out;
}

/**
 * The period each document's `month` fields set: from `ab_monat` to
 * `bis_monat`, or to the month before `aufgehoben_ab`, whichever ends
 * first; `to` null when the document names no end.
 */
function periodsByDocument(values: readonly EvidenceValue[]): Map<number, { from: number | null; to: number | null }> {
  const out = new Map<number, { from: number | null; to: number | null }>();
  for (const v of values) {
    if (v.status === "rejected") continue;
    if (findEvidenceKind(v.evidenceKind)?.fields.find((f) => f.key === v.field)?.kind !== "month") continue;
    const period = out.get(v.documentId) ?? { from: null, to: null };
    const end = v.field === "aufgehoben_ab" ? previousMonth(v.value) : v.field === "bis_monat" ? v.value : null;
    if (v.field === "ab_monat") period.from = v.value;
    if (end !== null) period.to = period.to === null ? end : Math.min(period.to, end);
    out.set(v.documentId, period);
  }
  return out;
}

/** The form field a value feeds, after the rules that redirect it. */
function targetKey(v: EvidenceValue, flags: Map<string, number> | undefined): string | null {
  const field = findEvidenceKind(v.evidenceKind)?.fields.find((f) => f.key === v.field);
  if (!field || field.kind !== "amount" || !field.formKey) return null;
  // § 34g EStG: donations to a party are a field of their own.
  if (v.evidenceKind === "zuwendungsbestaetigung" && flags?.get("partei") === 1) return "sonder.spenden_parteien";
  // Anlage Vorsorgeaufwand: a health top-up is a Wahlleistung, BU a line of its own.
  if (v.evidenceKind === "versicherungsbeitrag") {
    if (flags?.get("kv_zusatz") === 1) return "vorsorge.kv_wahlleistungen";
    if (flags?.get("berufsunfaehigkeit") === 1) return "vorsorge.berufsunfaehigkeit";
  }
  return field.formKey;
}

/** The owners a value lands on for a field's scope, with each one's share. */
function owners(field: FormField, owner: ValueOwner, joint: boolean): { owner: string; share: number; note?: string }[] {
  switch (field.scope) {
    case "return":
      return [{ owner: "return", share: 1 }];
    case "child":
      return [{ owner: owner.startsWith("child:") ? owner : "child:?", share: 1 }];
    case "property":
      return [{ owner: owner.startsWith("property:") ? owner : "property:?", share: 1 }];
    case "person":
      if (owner === "self" || owner === "spouse") return [{ owner, share: 1 }];
      // A shared account under joint assessment: each spouse enters half.
      if (owner === "joint" && joint) {
        const note = "Gemeinsamer Beleg: jedem Ehegatten zur Hälfte zugeordnet.";
        return [{ owner: "self", share: 0.5, note }, { owner: "spouse", share: 0.5, note }];
      }
      // Under joint assessment a document that names neither spouse could be
      // either one's: never guess, the user assigns it.
      if (owner === "none" && joint) return [{ owner: "person:?", share: 1 }];
      return [{ owner: "self", share: 1 }];
  }
}

/** How the worksheet names a value taken from bookings: "Summe von 12 Abbuchungen 2025; ab 01.07.2025 14,10 € statt 12,90 €". */
export function paidBasis(year: number, paid: PaidInYear, share = 1): string {
  const what = paid.count === 1 ? `1 Abbuchung ${year}` : `Summe von ${paid.count} Abbuchungen ${year}`;
  const half = share !== 1 ? `, davon die Hälfte von ${euro(paid.cents)}` : "";
  return [`${what}${half}`, ...paid.changes].join("; ");
}

/** Statutory KV and PV (employee contributions off the Lohnsteuerbescheinigung) and private Basis-KV/PV. */
const STATUTORY_KEYS = new Set(["vorsorge.kv_arbeitnehmer", "vorsorge.pv_arbeitnehmer"]);
const PRIVATE_BASIS_KEYS = new Set(["vorsorge.kv_basis_privat", "vorsorge.pv_privat"]);

/**
 * What the Basis is made of, in words: "gesetzliche Kranken- und
 * Pflegeversicherung" when it is all statutory, so nobody reads the
 * Rentenversicherung into it (it has a cap of its own).
 */
function basisNameOf(all: readonly { key: string; cents: number }[]): string {
  const has = (keys: Set<string>) => all.some((x) => keys.has(x.key) && x.cents > 0);
  const statutory = has(STATUTORY_KEYS);
  const privat = has(PRIVATE_BASIS_KEYS);
  if (statutory && !privat) return "gesetzliche Kranken- und Pflegeversicherung";
  if (privat && !statutory) return "private Kranken- und Pflegeversicherung (Basisabsicherung)";
  return "Kranken- und Pflegeversicherung (Basisabsicherung)";
}

/** The KV and PV contributions that come first against the Höchstbetrag of § 10 Abs. 4 EStG. */
const BASIS_KEYS = ["vorsorge.kv_arbeitnehmer", "vorsorge.pv_arbeitnehmer", "vorsorge.kv_basis_privat", "vorsorge.pv_privat"];
/** Values that say a person gets a tax-free subsidy to their health insurance (employee, pensioner): the lower cap. */
const SUBSIDISED_KEYS = ["n.bruttoarbeitslohn", "vorsorge.kv_arbeitnehmer", "r.rente_jahresbetrag"];
/** The sonstige Vorsorgeaufwendungen that share the Höchstbetrag. */
const CAPPED_KEYS = new Set(["vorsorge.kv_wahlleistungen", "vorsorge.berufsunfaehigkeit", "vorsorge.unfall_haftpflicht_risiko"]);

/**
 * § 10 Abs. 4 EStG: Basis-KV and PV come first against 1.900 € per person
 * with a tax-free subsidy (employee, pensioner, Beihilfe) and 2.800 € for
 * who pays it all alone; spouses assessed jointly share the sum. Whatever
 * the Basis leaves is all the other Vorsorge gets — usually nothing. In
 * cents, from values by field key and owner.
 */
export function vorsorgeCap(joint: boolean, all: readonly { key: string; owner: string; cents: number }[]): { basis: number; cap: number; subsidised: boolean[]; basisName: string } {
  const persons = joint ? ["self", "spouse"] : ["self"];
  const of = (keys: readonly string[], owner: string) => all.filter((x) => keys.includes(x.key) && x.owner === owner);
  const assigned = (keys: readonly string[]) => all.filter((x) => keys.includes(x.key) && !persons.includes(x.owner) && x.owner !== "return");
  const basis = persons.reduce((s, p) => s + of(BASIS_KEYS, p).reduce((t, x) => t + x.cents, 0), 0)
    + assigned(BASIS_KEYS).reduce((t, x) => t + x.cents, 0)
    - all.filter((x) => x.key === "vorsorge.kv_erstattungen").reduce((t, x) => t + x.cents, 0);
  const subsidised = persons.map((p) => of(SUBSIDISED_KEYS, p).some((x) => x.cents > 0));
  const cap = subsidised.reduce((s, sub) => s + (sub ? 190000 : 280000), 0);
  return { basis, cap, subsidised, basisName: basisNameOf(all) };
}

function vorsorgeCapNote(joint: boolean, all: readonly FormValue[]): string {
  const { basis, cap, subsidised, basisName } = vorsorgeCap(joint, all.map((x) => ({ key: x.field.key, owner: x.owner, cents: x.cents })));
  const caps = subsidised.map((sub) => (sub ? "1.900 €" : "2.800 €")).join(" + ");
  if (basis <= 0) {
    return "§ 10 Abs. 4 EStG: wirkt sich nur aus, soweit die Beiträge zur Basis-Kranken- und Pflegeversicherung den Höchstbetrag (1.900 € mit steuerfreiem Zuschuss, sonst 2.800 € je Person) nicht schon ausschöpfen; die sind hier noch nicht erfasst.";
  }
  if (basis >= cap) {
    return `§ 10 Abs. 4 EStG: die ${basisName} (${euro(basis)}, ohne Rentenversicherung) schöpft den Höchstbetrag von ${euro(cap)} (${caps}) schon aus; dieser Wert wirkt sich voraussichtlich nicht aus. Eintragen schadet nicht.`;
  }
  return `§ 10 Abs. 4 EStG: Höchstbetrag ${euro(cap)} (${caps}) abzüglich ${euro(basis)} ${basisName}: für alle weiteren Vorsorgeaufwendungen zusammen bleiben höchstens ${euro(cap - basis)}.`;
}

/** Notes the law adds to a summed value. */
function lawNotes(f: FormValue, year: number, joint: boolean, all: readonly FormValue[]): string[] {
  const n: string[] = [];
  const c = f.cents;
  switch (f.field.key) {
    case "haushaltsnahe.dienstleistungen":
      n.push(`§ 35a Abs. 2 EStG: Steuerermäßigung 20 % davon, höchstens 4.000 € (hier ${euro(Math.min(Math.round(c * 0.2), 400000))}).`);
      break;
    case "haushaltsnahe.handwerker":
      n.push(`§ 35a Abs. 3 EStG: Steuerermäßigung 20 % der Arbeitskosten, höchstens 1.200 € (hier ${euro(Math.min(Math.round(c * 0.2), 120000))}). Material zählt nicht.`);
      break;
    case "kap.sparer_pauschbetrag": {
      if (c > 100000) n.push("§ 20 Abs. 9 EStG: mehr als 1.000 € Sparer-Pauschbetrag für eine Person in Anspruch genommen; Freistellungsaufträge prüfen.");
      if (joint && f.owner === "spouse") {
        const total = all.filter((x) => x.field.key === f.field.key).reduce((s, x) => s + x.cents, 0);
        if (total > 200000) n.push("§ 20 Abs. 9 EStG: zusammen mehr als 2.000 € Sparer-Pauschbetrag in Anspruch genommen.");
      }
      break;
    }
    case "kap.kapitalertragsteuer":
    case "kap.solidaritaetszuschlag": {
      // § 3 Abs. 1 Nr. 5 SolZG 1995: 5,5 % of the Kapitalertragsteuer, with
      // no Freigrenze — that one is for the income tax and the Lohnsteuer.
      const sum = (key: string) => all.filter((x) => x.field.key === key && x.owner === f.owner).reduce((s, x) => s + x.cents, 0);
      const kest = sum("kap.kapitalertragsteuer");
      const soli = sum("kap.solidaritaetszuschlag");
      const expected = Math.round(kest * 0.055);
      const hasSoli = all.some((x) => x.field.key === "kap.solidaritaetszuschlag" && x.owner === f.owner);
      // The note stands on the Soli, or on the Kapitalertragsteuer when no Soli was read at all.
      const here = f.field.key === "kap.solidaritaetszuschlag" || !hasSoli;
      if (here && kest > 0 && soli < expected - 100) {
        n.push(`§ 3 Abs. 1 Nr. 5 SolZG: auf Kapitalertragsteuer von ${euro(kest)} fallen 5,5 % Solidaritätszuschlag an, etwa ${euro(expected)}; die Freigrenze gilt hier nicht. Beleg prüfen.`);
      }
      break;
    }
    case "kind.betreuungskosten":
      n.push(year >= 2025
        ? `§ 10 Abs. 1 Nr. 5 EStG: abziehbar 80 %, höchstens 4.800 € je Kind (hier ${euro(Math.min(Math.round(c * 0.8), 480000))}). Verpflegung zählt nicht.`
        : `§ 10 Abs. 1 Nr. 5 EStG: abziehbar zwei Drittel, höchstens 4.000 € je Kind (hier ${euro(Math.min(Math.round((c * 2) / 3), 400000))}). Verpflegung zählt nicht.`);
      break;
    case "kind.kindergeld_anspruch":
      n.push("§ 31 EStG: das Finanzamt prüft selbst, ob die Freibeträge für Kinder günstiger sind; dann rechnet es den Anspruch der Einkommensteuer hinzu.");
      break;
    case "kind.schulgeld":
      n.push(`§ 10 Abs. 1 Nr. 9 EStG: abziehbar 30 %, höchstens 5.000 € je Kind (hier ${euro(Math.min(Math.round(c * 0.3), 500000))}).`);
      break;
    case "sonder.spenden":
      n.push("§ 10b Abs. 1 EStG: abziehbar bis 20 % des Gesamtbetrags der Einkünfte.");
      break;
    case "sonder.spenden_parteien":
      n.push(`§ 34g EStG: Steuerermäßigung 50 %, höchstens ${joint ? "1.650" : "825"} €; der Rest ist Sonderausgabe nach § 10b Abs. 2.`);
      break;
    case "agb.krankheitskosten":
    case "agb.pflegekosten":
      n.push("§ 33 Abs. 3 EStG: die zumutbare Belastung wird abgezogen; sie hängt vom Gesamtbetrag der Einkünfte und der Zahl der Kinder ab.");
      break;
  }
  if (CAPPED_KEYS.has(f.field.key)) n.push(vorsorgeCapNote(joint, all));
  if (f.field.key.startsWith("werbungskosten.")) {
    const total = all.filter((x) => x.owner === f.owner && x.field.key.startsWith("werbungskosten.")).reduce((s, x) => s + x.cents, 0);
    if (total < 123000) n.push(`§ 9a Satz 1 Nr. 1a EStG: Werbungskosten dieser Person zusammen ${euro(total)}, unter dem Arbeitnehmer-Pauschbetrag von 1.230 €, der ohnehin abgezogen wird.`);
  }
  if (f.field.prefilled) n.push("Vom Finanzamt elektronisch vorausgefüllt: nur prüfen.");
  if (f.owner === "person:?") n.push("Person zuordnen: der Beleg ist mit keinem der Ehegatten als Bezugsperson verknüpft.");
  if (f.owner === "child:?") n.push("Kind zuordnen: der Beleg nennt kein Kind des Haushalts.");
  if (f.owner === "property:?") n.push("Objekt zuordnen: der Beleg nennt kein vermietetes Objekt.");
  return n;
}

/**
 * Sum the evidence values of a year into form values.
 * `joint`: the year is a joint assessment (Zusammenveranlagung).
 * `paidByBank`: documents linked to a booking on a bank account, i.e. paid
 * without cash whatever was read off them.
 * `paidInYear`: per document, what its bookings of the year paid — the value
 * of kinds with `amountFrom: "bookings"`; absent when the caller may not
 * read bookings.
 */
export function mapToForm(
  year: number,
  values: readonly EvidenceValue[],
  opts: {
    joint: boolean;
    paidByBank?: ReadonlySet<number>;
    paidInYear?: ReadonlyMap<number, PaidInYear>;
    /** Per document, the sender as the documents list names it: the Familienkasse of a Kindergeldbescheid. */
    issuers?: ReadonlyMap<number, string>;
  },
): FormMapping {
  const catalogue = formCatalogue(year);
  const fields = new Map(catalogue.fields.map((f) => [f.key, f]));
  const order = new Map(catalogue.fields.map((f, i) => [f.key, i]));
  const paidByBank = opts.paidByBank ?? new Set<number>();
  const flags = flagsByDocument(values, paidByBank);
  const byKey = new Map<string, FormValue>();
  const skipped: FormMapping["skipped"] = [];

  const periods = periodsByDocument(values);
  const fromPeriod: EvidenceValue[] = [];

  for (const v of values) {
    const kind = findEvidenceKind(v.evidenceKind);
    const evidenceField = kind?.fields.find((f) => f.key === v.field);
    if (evidenceField?.kind === "flag" || evidenceField?.kind === "month") continue;
    if (kind?.amountFrom === "months" && evidenceField?.formKey) {
      fromPeriod.push(v);
      continue;
    }
    // The year's value of an instalment Beleg is what its bookings paid; a
    // value the user corrected states the year's value and wins.
    const fromBookings = kind?.amountFrom === "bookings" && !!evidenceField?.formKey && v.status !== "corrected";
    if (kind?.amountFrom === "bookings" && flags.get(v.documentId)?.get("kv_basis") === 1) {
      skipped.push({ value: v, reason: BASIS_KV_REASON });
      continue;
    }
    const paid = fromBookings ? opts.paidInYear?.get(v.documentId) : undefined;
    if (fromBookings && (!paid || paid.count === 0 || paid.cents <= 0)) {
      skipped.push({
        value: v,
        reason: !opts.paidInYear ? NO_FINANCE_REASON
          : paid?.count ? "Jahreswert aus den Abbuchungen: die Erstattungen des Jahres sind so hoch wie die Beiträge."
          : NO_BOOKINGS_REASON,
      });
      continue;
    }
    // A misread instalment does not matter when the bookings give the value.
    if (v.status === "rejected" && !fromBookings) {
      skipped.push({ value: v, reason: "rejected" });
      continue;
    }
    const key = targetKey(v, flags.get(v.documentId));
    const field = key ? fields.get(key) : undefined;
    if (!field) {
      skipped.push({ value: v, reason: key ? `no field ${key} in the ${catalogue.year} catalogue` : "feeds no form field" });
      continue;
    }
    // § 35a Abs. 5 Satz 3 EStG: only a non-cash payment to the provider's account counts.
    const docFlags = flags.get(v.documentId);
    const is35a = field.key.startsWith("haushaltsnahe.") && v.evidenceKind !== "nebenkostenabrechnung";
    if (is35a && docFlags?.get("bargeld") === 1) {
      skipped.push({ value: v, reason: CASH_REASON });
      continue;
    }
    for (const target of owners(field, v.owner, opts.joint)) {
      const id = `${field.key}|${target.owner}`;
      const entry = byKey.get(id) ?? { field, owner: target.owner, kennzahl: kennzahlFor(field, target.owner), cents: 0, contributions: [], notes: [] };
      const cents = Math.round((paid ? paid.cents : v.value) * target.share);
      entry.cents += cents;
      const basis = paid ? paidBasis(year, paid, target.share) : undefined;
      entry.contributions.push({ ...(v.id !== undefined ? { valueId: v.id } : {}), documentId: v.documentId, evidenceKind: v.evidenceKind, field: v.field, cents, status: v.status, ...(basis ? { basis } : {}) });
      if (target.note && !entry.notes.includes(target.note)) entry.notes.push(target.note);
      if (is35a && docFlags?.get("bargeld") === undefined && !paidByBank.has(v.documentId)) {
        const note = "Zahlungsart prüfen: nach § 35a Abs. 5 EStG zählt nur unbare Zahlung.";
        if (!entry.notes.includes(note)) entry.notes.push(note);
      }
      byKey.set(id, entry);
    }
  }

  // The newest Bescheid first: where two cover the same months, the newer
  // one counts and the older adds nothing.
  const counted = new Map<string, Set<number>>();
  for (const v of [...fromPeriod].sort((a, b) => b.documentId - a.documentId)) {
    const period = periods.get(v.documentId);
    if (!period?.from) {
      skipped.push({ value: v, reason: NO_PERIOD_REASON });
      continue;
    }
    const months = monthsInYear(year, period.from, period.to);
    if (!months.length) {
      skipped.push({ value: v, reason: OUTSIDE_PERIOD_REASON });
      continue;
    }
    const rate = kindergeldRate(year, v.value);
    // Before 2023 the amount on the Bescheid is the rate: a misread one is no rate.
    if (v.status === "rejected" && rate.fromBescheid) {
      skipped.push({ value: v, reason: "rejected" });
      continue;
    }
    const field = fields.get(findEvidenceKind(v.evidenceKind)!.fields.find((f) => f.key === v.field)!.formKey!);
    if (!field) {
      skipped.push({ value: v, reason: `no field in the ${catalogue.year} catalogue` });
      continue;
    }
    for (const target of owners(field, v.owner, opts.joint)) {
      const id = `${field.key}|${target.owner}`;
      const seen = counted.get(id) ?? new Set<number>();
      const fresh = months.filter((m) => !seen.has(m));
      for (const m of fresh) seen.add(m);
      counted.set(id, seen);
      const entry = byKey.get(id) ?? { field, owner: target.owner, kennzahl: kennzahlFor(field, target.owner), cents: 0, contributions: [], notes: [] };
      const cents = fresh.length * rate.cents;
      entry.cents += cents;
      const basis = fresh.length
        ? `${fresh.length} ${fresh.length === 1 ? "Monat" : "Monate"} (${describeMonths(fresh)}) × ${euro(rate.cents)} (${rate.source}, § 66 Abs. 1 EStG)`
        : `Monate ${describeMonths(months)} schon durch einen neueren Bescheid abgedeckt`;
      entry.contributions.push({ ...(v.id !== undefined ? { valueId: v.id } : {}), documentId: v.documentId, evidenceKind: v.evidenceKind, field: v.field, cents, status: v.status, basis });
      const notes = [
        rate.caveat,
        period.to === null && fresh.includes(year * 100 + 12)
          ? `Kein Ende im Bescheid gelesen: Anspruch bis 12/${year} angenommen. Endete er früher (Ausbildung beendet, 25. Geburtstag), Monate prüfen.`
          : null,
        opts.issuers?.get(v.documentId) ? `Zeile 7: zuständige Familienkasse laut Bescheid: ${opts.issuers.get(v.documentId)}.` : null,
      ];
      for (const note of notes) if (note && !entry.notes.includes(note)) entry.notes.push(note);
      byKey.set(id, entry);
    }
  }

  const ownerRank = (o: string) => (o === "self" ? 0 : o === "spouse" ? 1 : o === "person:?" ? 2 : o === "return" ? 3 : 4);
  const result = [...byKey.values()].sort((a, b) =>
    (order.get(a.field.key)! - order.get(b.field.key)!) || ownerRank(a.owner) - ownerRank(b.owner) || a.owner.localeCompare(b.owner));
  for (const f of result) f.notes.push(...lawNotes(f, year, opts.joint, result));
  return { year, catalogueYear: catalogue.year, values: result, skipped };
}
