/**
 * "Lohnt sich" for the guided tax return (documentation/plans/
 * steuer-durchgang.md, stage 4): where a block only pays above a threshold,
 * the app computes from the year's form values first and says so beside the
 * question, with the numbers it rests on.
 *
 * - Anlage KAP (gate per person): pays with unused Sparer-Pauschbetrag while
 *   Kapitalertragsteuer was withheld, with foreign tax not yet credited, or
 *   with a Verlustbescheinigung. Otherwise the app proposes "nein".
 * - Further insurances (question per person): only below the Höchstbetrag
 *   of § 10 Abs. 4 EStG, which the Basis-KV/PV usually uses up.
 * - Illness costs: only above the zumutbare Belastung of § 33 Abs. 3 EStG.
 *
 * Pure: the caller loads the values. Where the values say nothing (no Beleg
 * read yet), there is no hint — the app never guesses that something does
 * not pay. Each estimate leans so that "lohnt sich nicht" is only said when
 * it holds even with the figures the app may be missing.
 */

import { vorsorgeCap } from "../tax-form-mapping";

export interface WorthValue {
  key: string;
  owner: string;
  /** Cents: the caller passes amounts only, never counts (days, kilometres). */
  cents: number;
}

export interface WorthInput {
  joint: boolean;
  /** Person scopes of the walk: ["self"] or ["self", "spouse"]. */
  persons: readonly string[];
  /** Children of the household; a few too many only lowers the zumutbare Belastung. */
  children: number;
  values: readonly WorthValue[];
  /** Sparer-Pauschbetrag of the year in cents; null when the table has no row for it. */
  allowance: { single: number; joint: number } | null;
}

export interface InterviewWorth {
  question: string;
  scope: string;
  /** true: pays; false: does not pay (as far as the app sees); null: what it takes to pay. */
  pays: boolean | null;
  reason: string;
  /** Propose this answer for the question (only where it asks whether to declare). */
  propose?: boolean;
}

const euro = (cents: number) =>
  new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(Math.round(cents / 100)).replace(/\u00a0/g, " ");

/** Arbeitnehmer-Pauschbetrag (§ 9a Satz 1 Nr. 1a EStG). */
const WORKER_ALLOWANCE = 123000;

/** § 33 Abs. 3 EStG: the stages of the Gesamtbetrag der Einkünfte, in cents. */
const BURDEN_STAGES = [1534000, 5113000];

/**
 * § 33 Abs. 3 EStG, percent per stage: without children Grundtarif and
 * Splittingtarif, then one or two children, then three or more.
 */
function burdenRates(joint: boolean, children: number): [number, number, number] {
  if (children >= 3) return [1, 1, 2];
  if (children >= 1) return [2, 3, 4];
  return joint ? [4, 5, 6] : [5, 6, 7];
}

/** The zumutbare Belastung, stage by stage (BFH VI R 75/14). */
export function reasonableBurden(income: number, joint: boolean, children: number): number {
  const rates = burdenRates(joint, children);
  const bounds = [0, ...BURDEN_STAGES, Infinity];
  let burden = 0;
  for (let i = 0; i < rates.length; i++) {
    const part = Math.max(0, Math.min(income, bounds[i + 1]!) - bounds[i]!);
    burden += (part * rates[i]!) / 100;
  }
  return Math.round(burden);
}

const sum = (values: readonly WorthValue[], keys: readonly string[], owner?: string) =>
  values.filter((v) => keys.includes(v.key) && (owner === undefined || v.owner === owner)).reduce((s, v) => s + v.cents, 0);

/** Anlage KAP per person. */
function capitalIncome(input: WorthInput): InterviewWorth[] {
  const { values, persons, joint, allowance } = input;
  const out: InterviewWorth[] = [];
  const usedAll = sum(values, ["kap.sparer_pauschbetrag"]);
  for (const scope of persons) {
    const at = (key: string) => sum(values, [key], scope);
    const foreign = at("kap.auslaendische_steuer");
    const losses = at("kap.verluste_aktien") + at("kap.verluste_sonstige");
    const withheld = at("kap.kapitalertragsteuer");
    const used = at("kap.sparer_pauschbetrag");
    const income = at("kap.ertraege");
    const put = (pays: boolean, reason: string) => out.push({ question: "kapital.gate", scope, pays, reason, propose: pays });
    if (foreign > 0) {
      put(true, `${euro(foreign)} ausländische Steuer sind noch nicht angerechnet; das holt nur die Erklärung zurück.`);
    } else if (losses > 0) {
      put(true, `Eine Verlustbescheinigung über ${euro(losses)} liegt vor; die Verluste lassen sich nur über die Erklärung mit Erträgen anderer Banken verrechnen.`);
    } else if (withheld > 0 && allowance) {
      // Spouses share their allowance: what one leaves, the other may use.
      const limit = joint ? allowance.joint : allowance.single;
      const left = limit - (joint ? usedAll : used);
      if (left > 0) {
        put(true, `${euro(withheld)} Kapitalertragsteuer wurden einbehalten, vom Sparer-Pauschbetrag (${euro(limit)}) sind aber erst ${euro(limit - left)} genutzt; bis zu ${euro(left)} Erträge werden dann steuerfrei.`);
      } else {
        put(false, `Der Sparer-Pauschbetrag (${euro(limit)}) ist ausgeschöpft, es ist keine ausländische Steuer offen und keine Verlustbescheinigung da. Lohnt sich nur noch bei einem persönlichen Steuersatz unter 25 % (Günstigerprüfung).`);
      }
    } else if (income > 0 && withheld === 0 && used >= income) {
      put(false, `Die Erträge von ${euro(income)} sind ganz vom Sparer-Pauschbetrag gedeckt, und es wurde keine Kapitalertragsteuer einbehalten.`);
    }
  }
  return out;
}

/** Further insurances against the Höchstbetrag of § 10 Abs. 4 EStG, for each person (the cap is shared). */
function furtherInsurance(input: WorthInput): InterviewWorth[] {
  const { basis, cap } = vorsorgeCap(input.joint, input.values);
  if (basis <= 0) return [];
  const reason = basis >= cap
    ? `Die Basis-Kranken- und Pflegeversicherung (${euro(basis)}) schöpft den Höchstbetrag von ${euro(cap)} schon aus; Haftpflicht, Unfall und Berufsunfähigkeit wirken sich nicht aus. Eintragen schadet nicht.`
    : `Nach der Basis-Kranken- und Pflegeversicherung (${euro(basis)}) bleiben vom Höchstbetrag ${euro(cap)} noch ${euro(cap - basis)} für weitere Versicherungen.`;
  return input.persons.map((scope) => ({ question: "vorsorge.weitere", scope, pays: basis < cap, reason }));
}

/**
 * Illness costs against the zumutbare Belastung. The Gesamtbetrag der
 * Einkünfte is estimated from wages only (minus Werbungskosten, at least the
 * Pauschbetrag): pensions, rents and businesses would only raise it, so the
 * burden can only be higher than said here.
 */
function illness(input: WorthInput): InterviewWorth[] {
  const { values, persons, joint, children } = input;
  let income = 0;
  for (const p of persons) {
    const wage = sum(values, ["n.bruttoarbeitslohn"], p);
    if (wage <= 0) continue;
    const costs = values.filter((v) => v.owner === p && v.key.startsWith("werbungskosten.")).reduce((s, v) => s + v.cents, 0);
    income += Math.max(0, wage - Math.max(costs, WORKER_ALLOWANCE));
  }
  if (income <= 0) return [];
  const burden = reasonableBurden(income, joint, children);
  const costs = sum(values, ["agb.krankheitskosten"]) - sum(values, ["agb.krankheitskosten_erstattung"]);
  // Other income only raises the burden: say so where the app sees some.
  const other = values.some((v) => v.cents > 0 && (v.key.startsWith("r.") || v.key.startsWith("v.") || v.key.startsWith("so.")));
  const base = `zumutbaren Belastung von etwa ${euro(burden)} bei Einkünften aus Arbeit von etwa ${euro(income)}${other ? " (mit Renten, Mieten oder sonstigen Einkünften liegt sie höher)" : ""}`;
  if (costs <= 0) {
    return [{ question: "agb.krankheit", scope: "return", pays: null, reason: `Krankheitskosten zählen erst über der ${base}.` }];
  }
  if (costs <= burden) {
    return [{ question: "agb.krankheit", scope: "return", pays: false, reason: `Die Krankheitskosten von ${euro(costs)} (nach Erstattungen) liegen unter der ${base}; sie wirken sich voraussichtlich nicht aus. Pflege- und Behinderten-Pauschbetrag zählen trotzdem.` }];
  }
  return [{ question: "agb.krankheit", scope: "return", pays: true, reason: `Die Krankheitskosten von ${euro(costs)} (nach Erstattungen) liegen ${euro(costs - burden)} über der ${base}.` }];
}

/** What pays, per question and scope, from the year's form values. */
export function worthHints(input: WorthInput): InterviewWorth[] {
  return [...capitalIncome(input), ...furtherInsurance(input), ...illness(input)];
}
