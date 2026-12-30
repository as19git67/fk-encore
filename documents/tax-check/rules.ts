/**
 * The check after the guided tax return, decided without the database
 * (documentation/plans/steuer-durchgang.md, stage 5, "Check after the walk").
 *
 * A read value goes through without a question ("von der App geprüft") only
 * when nothing speaks against it:
 *
 * 1. the rules pass — person known, amount anchored in the Beleg, a "davon"
 *    not above its whole, the Beleg dated in the tax year or the year after,
 *    payment to an account where the law asks for it, the form value close to
 *    last year's;
 * 2. the local model calls the Beleg "schlüssig" for its kind;
 * 3. the field earned trust: the user's own recent decisions on the same
 *    field confirmed the reading practically every time (`fieldTrust`).
 *
 * Each finding is a German sentence the worksheet shows. Caps (Höchstbeträge)
 * are no finding: a capped value is still read right, and the worksheet's
 * notes already say what the cap does. The model never sets a number; only
 * its verdict counts.
 */

export type ModelVerdict = "schluessig" | "fraglich" | "fehlt";

/** At least this many of the user's own decisions on a field before the app trusts its reading there. */
export const MIN_DECISIONS = 10;
/** The most recent decisions per field that count: an old record does not outweigh a new correction. */
export const RECENT_DECISIONS = 20;
/** Share of corrections among them the app still accepts: practically never wrong. */
export const MAX_WRONG_SHARE = 0.05;

/** Deviation from last year that wants a look: above this share and this absolute amount. */
export const PREVIOUS_SHARE = 0.5;
export const PREVIOUS_MIN_CENTS = 20_000;
export const PREVIOUS_MIN_COUNT = 5;

/** One decision of the user on a read value: confirmed as read, or corrected. */
export interface FieldDecision {
  kind: string;
  field: string;
  status: "confirmed" | "corrected";
  /** ISO time of the decision; the most recent count. */
  at: string;
}

export interface FieldTrust {
  decisions: number;
  wrong: number;
  trusted: boolean;
}

export const fieldKey = (kind: string, field: string): string => `${kind}|${field}`;

/** Whether the reading of each field can go through, from the user's own decisions. */
export function fieldTrust(decisions: readonly FieldDecision[]): Map<string, FieldTrust> {
  const byField = new Map<string, FieldDecision[]>();
  for (const d of decisions) {
    const k = fieldKey(d.kind, d.field);
    byField.set(k, [...(byField.get(k) ?? []), d]);
  }
  const out = new Map<string, FieldTrust>();
  for (const [k, list] of byField) {
    const recent = [...list].sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT_DECISIONS);
    const wrong = recent.filter((d) => d.status === "corrected").length;
    out.set(k, {
      decisions: recent.length,
      wrong,
      trusted: recent.length >= MIN_DECISIONS && wrong / recent.length <= MAX_WRONG_SHARE,
    });
  }
  return out;
}

/** A read value as the check sees it. */
export interface CheckedValue {
  valueId: number;
  documentId: number;
  kind: string;
  field: string;
  /** The form value's owner: `person:?` and the like are unresolved. */
  owner: string;
  cents: number;
  quote: string | null;
  page: number | null;
  /** The whole of a "davon" value as read off the same Beleg. */
  partOf: { label: string; cents: number | null } | null;
  /** Where the form takes the value from instead of the Beleg (the year's bookings); null for a value read off it. */
  basis: string | null;
}

/** The form value a read value feeds, with last year's. */
export interface CheckedFormValue {
  label: string;
  unit: "cents" | "count";
  cents: number;
  previousCents: number | null;
  values: readonly CheckedValue[];
}

export interface CheckedDocument {
  /** `YYYY-MM-DD`, or null when the Beleg has no date. */
  date: string | null;
  /** The law asks for payment to an account, and no such booking is linked. */
  paymentMissing: boolean;
  /** The model's verdict for the kind it was read as; undefined while it is still waiting. */
  verdict?: { verdict: ModelVerdict; reason: string };
}

export interface ValueOutcome {
  valueId: number;
  accepted: boolean;
  findings: string[];
}

export interface CheckInput {
  year: number;
  formValues: readonly CheckedFormValue[];
  documents: ReadonlyMap<number, CheckedDocument>;
  trust: ReadonlyMap<string, FieldTrust>;
}

const euro = (cents: number) =>
  `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** What speaks against the form value as a whole: a strong move from last year. */
export function previousFinding(v: CheckedFormValue): string | null {
  if (v.previousCents === null || v.previousCents === 0) return null;
  const diff = Math.abs(v.cents - v.previousCents);
  const floor = v.unit === "count" ? PREVIOUS_MIN_COUNT : PREVIOUS_MIN_CENTS;
  if (diff <= floor || diff <= Math.abs(v.previousCents) * PREVIOUS_SHARE) return null;
  const shown = (n: number) => (v.unit === "count" ? String(n) : euro(n));
  return `Weicht stark vom Vorjahr ab (${shown(v.previousCents)} → ${shown(v.cents)}).`;
}

/** The rules for one read value, without the model and the field's trust. */
export function ruleFindings(year: number, v: CheckedValue, doc: CheckedDocument | undefined): string[] {
  const out: string[] = [];
  if (v.owner === "property:?") out.push("Objekt nicht zugeordnet.");
  else if (v.owner.includes("?")) out.push("Person nicht zugeordnet.");
  if (!v.basis && (!v.quote || v.page === null)) out.push("Betrag nicht im Beleg verankert.");
  if (v.cents < 0) out.push("Negativer Betrag.");
  if (v.partOf?.cents != null && v.cents > v.partOf.cents) out.push(`Größer als „${v.partOf.label}“ auf demselben Beleg.`);
  if (doc?.date) {
    const docYear = Number(doc.date.slice(0, 4));
    if (docYear < year || docYear > year + 1) out.push(`Belegdatum ${doc.date.split("-").reverse().join(".")} liegt nicht in ${year} oder Anfang ${year + 1}.`);
  }
  if (doc?.paymentMissing) out.push("Keine Zahlung aufs Konto verknüpft.");
  return out;
}

/** What the model and the field's record say against a value. */
function judgementFindings(v: CheckedValue, doc: CheckedDocument | undefined, trust: ReadonlyMap<string, FieldTrust>): string[] {
  const out: string[] = [];
  const verdict = doc?.verdict;
  if (!verdict) out.push("Die Prüfung durch das KI-Modell steht noch aus.");
  else if (verdict.verdict !== "schluessig") {
    out.push(`KI-Modell: ${verdict.verdict === "fraglich" ? "fraglich" : "Beleg fehlt"}${verdict.reason ? ` – ${verdict.reason}` : ""}`);
  }
  const t = trust.get(fieldKey(v.kind, v.field));
  if (!t || t.decisions < MIN_DECISIONS) {
    out.push(`Für dieses Feld hast du erst ${t?.decisions ?? 0} von ${MIN_DECISIONS} Werten selbst geprüft.`);
  } else if (!t.trusted) {
    out.push(`In diesem Feld hast du zuletzt ${t.wrong} von ${t.decisions} gelesenen Werten korrigiert.`);
  }
  return out;
}

/** The outcome for every read value of the year's form. */
export function judgeValues(input: CheckInput): ValueOutcome[] {
  const out: ValueOutcome[] = [];
  for (const fv of input.formValues) {
    const previous = previousFinding(fv);
    for (const v of fv.values) {
      const doc = input.documents.get(v.documentId);
      const findings = [
        ...ruleFindings(input.year, v, doc),
        ...(previous ? [previous] : []),
        ...judgementFindings(v, doc, input.trust),
      ];
      out.push({ valueId: v.valueId, accepted: findings.length === 0, findings });
    }
  }
  return out;
}

const VERDICTS: readonly ModelVerdict[] = ["schluessig", "fraglich", "fehlt"];
const MAX_REASON = 240;

/**
 * The model's answer, if it is one: a verdict of the three and one short
 * sentence. Anything else is no verdict, and the value waits.
 */
export function parseVerdict(raw: unknown): { verdict: ModelVerdict; reason: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const verdict = typeof r.verdict === "string" ? r.verdict.trim().toLowerCase().replace("ü", "ue") : "";
  if (!VERDICTS.includes(verdict as ModelVerdict)) return null;
  const reason = typeof r.reason === "string" ? r.reason.replace(/\s+/g, " ").trim() : "";
  return { verdict: verdict as ModelVerdict, reason: reason.length > MAX_REASON ? `${reason.slice(0, MAX_REASON - 1)}…` : reason };
}
