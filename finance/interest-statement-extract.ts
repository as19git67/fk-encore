// Interest from bank statements (documentation/plans/freistellungsauftraege.md,
// stage 2, issue #1549).
//
// Pure functions, no database and no network:
//
//   looksLikeInterestStatement — a statement that credits interest, not a
//                                securities paper (those are the depot
//                                reader's) and not a loan.
//   parseInterestText          — fixed patterns for Habenzinsen,
//                                Zinsgutschrift, Zinssatz, period, taxes,
//                                the allowance used and the year's total.
//   parseLlmInterest           — what the model returned, typed.
//   mergeInterestValues        — one value set from both; every value passes
//                                the same plausibility checks, and a value
//                                of the model counts only when the text
//                                states it.
//   pickInterestBooking        — the FinTS booking of the same credit, so the
//                                interest is not counted twice.
//
// The pattern of forecast-statements-extract.ts: the patterns are a floor,
// the model reads the rest.

import { parseGermanAmount } from "./forecast-statements-extract";

/** Amounts in euros, dates as YYYY-MM-DD, the rate in percent per year. */
export interface InterestValues {
  periodFrom: string | null;
  periodTo: string | null;
  interest: number | null;
  ratePercent: number | null;
  /** Kapitalertragsteuer, Solidaritätszuschlag and Kirchensteuer together. */
  taxWithheld: number | null;
  /** How much of the exemption order this credit used. */
  allowanceUsed: number | null;
  /** The interest of the calendar year so far, when the statement says it. */
  yearTotal: number | null;
}

export const EMPTY_INTEREST: InterestValues = {
  periodFrom: null,
  periodTo: null,
  interest: null,
  ratePercent: null,
  taxWithheld: null,
  allowanceUsed: null,
  yearTotal: null,
};

type AmountField = "interest" | "taxWithheld" | "allowanceUsed" | "yearTotal";
const AMOUNT_FIELDS: AmountField[] = ["interest", "taxWithheld", "allowanceUsed", "yearTotal"];

/** Above this no private account earns interest in one statement; a misread. */
const MAX_INTEREST = 1_000_000;
/** Kapitalertragsteuer plus Soli plus 9 % Kirchensteuer stays under 28 %. */
const MAX_TAX_SHARE = 0.3;
/** A fixed-term deposit may run for years; a statement period never longer than ten. */
const MAX_PERIOD_DAYS = 3660;
const MAX_RATE_PERCENT = 20;

// -----------------------------------------------------------------------
// Which documents
// -----------------------------------------------------------------------

/** Words that only a statement crediting interest uses. Shared with the SQL rescan. */
export const INTEREST_STATEMENT_PATTERN =
  "habenzins|zinsgutschrift|zinsertrag|guthabenzins|zinsabrechnung|zinsabschluss|gutgeschriebene zinsen";

/** A securities paper (a coupon of a bond, a fund) belongs to the depot reader. */
export const SECURITIES_PAPER_PATTERN = "\\m(isin|wkn)\\M|\\mnominale?\\M|\\mst(ü|ue)ck\\s+\\d";

const INTEREST_RE = new RegExp(INTEREST_STATEMENT_PATTERN, "i");
const SECURITIES_RE = /\b(ISIN|WKN)\b|\bNominale?\b|\bSt(ü|ue)ck\s+\d/i;

export function looksLikeInterestStatement(text: string | null | undefined): boolean {
  if (!text) return false;
  return INTEREST_RE.test(text) && !SECURITIES_RE.test(text);
}

// -----------------------------------------------------------------------
// Numbers, dates and IBANs as statements write them
// -----------------------------------------------------------------------

const AMOUNT_RE = /(?:(?:EUR|€)\s*)?(-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|-?\d+,\d{1,2})(?:\s*(?:EUR|€|Euro))?/g;

/** The first amount with cents or thousands dots in `window`; percentages and dates skipped. */
function firstAmount(window: string): number | null {
  AMOUNT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AMOUNT_RE.exec(window))) {
    const after = window.slice(m.index + m[0].length, m.index + m[0].length + 3);
    if (/^\s*%/.test(after)) continue;
    if (/^\d{1,2}\.\d{1,2}\.\d{2,4}/.test(window.slice(m.index))) {
      AMOUNT_RE.lastIndex = m.index + 10;
      continue;
    }
    const digits = m[1].replace(/^-/, "");
    const n = parseGermanAmount(digits);
    if (n != null) return n;
  }
  return null;
}

const DATE = String.raw`(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})`;

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  // 31.02. is not a day.
  const back = new Date(`${s}T00:00:00Z`);
  return back.toISOString().slice(0, 10) === s ? s : null;
}

/** "Zeitraum 01.10.2026 bis 31.12.2026", "vom … bis …", "… - …". */
const PERIOD_LABEL =
  /(Rechnungsabschluss|Abrechnungszeitraum|Zinsperiode|Zinszeitraum|Zeitraum|Laufzeit|Abschluss|Zinsen|vom)\b[^\d\n]{0,30}/gi;
const PERIOD_PAIR = new RegExp(`^${DATE}\\s*(?:bis|-|–|—)\\s*(?:zum\\s+)?${DATE}`);
const ANY_PAIR = new RegExp(`${DATE}\\s*(?:bis|-|–|—)\\s*(?:zum\\s+)?${DATE}`);

function pairOf(m: RegExpExecArray | null): { from: string; to: string } | null {
  if (!m) return null;
  const from = iso(Number(m[3]), Number(m[2]), Number(m[1]));
  const to = iso(Number(m[6]), Number(m[5]), Number(m[4]));
  return from && to ? { from, to } : null;
}

function findPeriod(text: string): { from: string; to: string } | null {
  PERIOD_LABEL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PERIOD_LABEL.exec(text))) {
    const hit = pairOf(PERIOD_PAIR.exec(text.slice(m.index + m[0].length)));
    if (hit) return hit;
  }
  return pairOf(ANY_PAIR.exec(text));
}

/** IBANs on the statement, without spaces, upper case. */
export function findIbans(text: string): string[] {
  const out = new Set<string>();
  const re = /\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const iban = m[1].replace(/\s/g, "").toUpperCase();
    if (iban.length >= 15 && iban.length <= 34) out.add(iban);
  }
  return [...out];
}

// -----------------------------------------------------------------------
// Fixed patterns
// -----------------------------------------------------------------------

interface Pattern {
  field: AmountField;
  label: RegExp;
  /** Context before the label that disqualifies a hit. */
  not?: RegExp;
}

// Order matters where labels overlap: the year's total and the allowance
// claim their position first, so "Habenzinsen 2026 gesamt" is not read as
// this period's interest.
const PATTERNS: Pattern[] = [
  {
    field: "yearTotal",
    label:
      /((Haben)?[Zz]insen|Zinsertr(ä|ae)ge?)\s+(im\s+(Kalender)?jahr\s+)?\d{4}\s+(gesamt|insgesamt)[^\d\n]{0,20}|(Summe|Gesamt(betrag)?)\s+(der\s+)?((Haben|Guthaben)?zinsen|Zinsertr(ä|ae)ge?)\s*(im\s+(Kalender)?jahr\s*)?(\d{4})?[^\d\n]{0,20}|Zins(en|ertrag)\s+(lfd\.?|laufendes)\s+Jahr[^\d\n]{0,20}|Zins(en|ertrag)\s+seit\s+Jahresbeginn[^\d\n]{0,20}/i,
  },
  {
    field: "allowanceUsed",
    label:
      /((in\s+Anspruch\s+genommene[rns]?|genutzte[rns]?|verbrauchte[rns]?|verrechnete[rns]?|angerechnete[rns]?)\s+(Freistellungs(auftrag|betrag)|Frei(stellungs)?betrag|Sparer-?\s?Pauschbetrag)|(Freistellungsauftrag|Freistellungsbetrag|Freibetrag|Sparer-?\s?Pauschbetrag)\w*\s+(in\s+Anspruch\s+genommen|genutzt|verbraucht|verrechnet|angerechnet|ber(ü|ue)cksichtigt)|davon\s+freigestellt|freigestellte[rn]?\s+(Betrag|Ertrag|Zinsen))[^\d\n]{0,30}/i,
  },
  {
    field: "interest",
    label:
      /(Habenzinsen|Guthabenzinsen|Zinsgutschrift|Zinsertrag|gutgeschriebene\s+Zinsen|Zinsbetrag|Zinsen\s+f(ü|ue)r\s+(den\s+)?Zeitraum)[^\d\n]{0,40}/i,
    not: /Soll|Dispo|Überziehung|Ueberziehung|Darlehen|Kredit/i,
  },
];

const TAX_LABELS: RegExp[] = [
  /(Kapitalertrag(s)?steuer|KapESt|Abgeltung(s)?steuer)[^\d\n]{0,30}/gi,
  /(Solidarit(ä|ae)tszuschlag|SolZ)[^\d\n]{0,30}/gi,
  /(Kirchensteuer|KiSt)[^\d\n]{0,30}/gi,
];
const TAX_NOT = /Bemessungsgrundlage|pflichtig|Bescheinigung/i;

const RATE_RE = /(Zinssatz|Zins\s+p\.\s?a\.|Habenzins(satz)?|Zins)[^\n%]{0,40}?(?<![\d,.])(\d{1,2}(?:,\d{1,4})?)\s*%/i;

export interface InterestReadingText {
  values: InterestValues;
  /** The line the interest was read from. */
  quote: string | null;
  /** 1-based page, when the text marks pages with form feeds. */
  page: number | null;
}

function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index) + 1;
  const endNl = text.indexOf("\n", index);
  const end = endNl === -1 ? text.length : endNl;
  return text.slice(start, end).replace(/\f/g, "").trim().slice(0, 300);
}

function pageAt(text: string, index: number): number | null {
  if (!text.includes("\f")) return null;
  return text.slice(0, index).split("\f").length;
}

/** Values the fixed patterns find in a statement's text. */
export function parseInterestText(text: string): InterestReadingText {
  const values: InterestValues = { ...EMPTY_INTEREST };
  let quote: string | null = null;
  let page: number | null = null;
  if (!text) return { values, quote, page };

  const claimed: Array<[number, number]> = [];
  const overlaps = (a: number, b: number) => claimed.some(([s, e]) => a < e && b > s);
  for (const p of PATTERNS) {
    if (values[p.field] != null) continue;
    const re = new RegExp(p.label.source, p.label.flags.includes("g") ? p.label.flags : p.label.flags + "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlaps(start, end)) continue;
      if (p.not && p.not.test(text.slice(Math.max(0, start - 25), end))) continue;
      const v = firstAmount(text.slice(end, end + 80).split("\n")[0]);
      if (v == null) continue;
      values[p.field] = v;
      claimed.push([start, end]);
      if (p.field === "interest") {
        quote = lineAt(text, start);
        page = pageAt(text, start);
      }
      break;
    }
  }

  let tax: number | null = null;
  for (const label of TAX_LABELS) {
    label.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = label.exec(text))) {
      const end = m.index + m[0].length;
      if (TAX_NOT.test(text.slice(Math.max(0, m.index - 30), end))) continue;
      const v = firstAmount(text.slice(end, end + 60).split("\n")[0]);
      if (v == null) continue;
      tax = (tax ?? 0) + v;
      break;
    }
  }
  values.taxWithheld = tax == null ? null : round2(tax);

  const rate = RATE_RE.exec(text);
  if (rate) values.ratePercent = Number(rate[3].replace(",", "."));

  const period = findPeriod(text);
  if (period) {
    values.periodFrom = period.from;
    values.periodTo = period.to;
  }
  return { values, quote, page };
}

// -----------------------------------------------------------------------
// Model output
// -----------------------------------------------------------------------

/** What the model is asked for; the prompt lists the same keys. */
export const INTEREST_LLM_FIELDS: Record<keyof InterestValues, string> = {
  periodFrom: "Beginn des Zeitraums, für den die Zinsen gezahlt werden (YYYY-MM-DD)",
  periodTo: "Ende dieses Zeitraums (YYYY-MM-DD)",
  interest: "gutgeschriebene Habenzinsen dieses Zeitraums in Euro vor Steuern (keine Sollzinsen, keine Entgelte)",
  ratePercent: "Zinssatz in Prozent pro Jahr (z. B. 2.25)",
  taxWithheld: "einbehaltene Steuern zusammen (Kapitalertragsteuer, Solidaritätszuschlag, Kirchensteuer) in Euro",
  allowanceUsed: "davon über den Freistellungsauftrag freigestellter Betrag in Euro",
  yearTotal: "Summe der Zinsen im laufenden Kalenderjahr in Euro, wenn der Auszug sie nennt",
};

function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.replace(/EUR|€|Euro|%/gi, "").trim();
    if (/^\d+\.\d{1,4}$/.test(s)) return Number(s);
    return parseGermanAmount(s);
  }
  return null;
}

function asDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const isoM = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoM) return iso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]));
  const de = new RegExp(`^${DATE}$`).exec(s);
  return de ? iso(Number(de[3]), Number(de[2]), Number(de[1])) : null;
}

/** The model's JSON, reduced to typed values. Unknown keys and junk are dropped. */
export function parseLlmInterest(raw: unknown): InterestValues {
  const out: InterestValues = { ...EMPTY_INTEREST };
  if (!raw || typeof raw !== "object") return out;
  const o = raw as Record<string, unknown>;
  for (const f of AMOUNT_FIELDS) out[f] = asNumber(o[f]);
  out.ratePercent = asNumber(o.ratePercent);
  out.periodFrom = asDate(o.periodFrom);
  out.periodTo = asDate(o.periodTo);
  return out;
}

// -----------------------------------------------------------------------
// Plausibility, anchoring and merging
// -----------------------------------------------------------------------

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Drops values no real statement would state. `today` is YYYY-MM-DD. */
export function validateInterest(v: InterestValues, today: string): InterestValues {
  const out: InterestValues = { ...v };
  for (const f of AMOUNT_FIELDS) {
    const n = out[f];
    if (n == null) continue;
    if (!(n >= 0) || n > MAX_INTEREST) out[f] = null;
    else out[f] = round2(n);
  }
  // Interest of zero says nothing about income.
  if (out.interest === 0) out.interest = null;
  if (out.ratePercent != null && !(out.ratePercent > 0 && out.ratePercent <= MAX_RATE_PERCENT)) out.ratePercent = null;

  const limit = addDays(today, 45);
  for (const f of ["periodFrom", "periodTo"] as const) {
    const d = out[f];
    if (d == null) continue;
    const y = Number(d.slice(0, 4));
    if (y < 1990 || y > 2100) out[f] = null;
  }
  if (out.periodTo && out.periodTo > limit) out.periodTo = null;
  if (out.periodFrom && out.periodTo) {
    const days = daysBetween(out.periodFrom, out.periodTo);
    if (days < 0 || days > MAX_PERIOD_DAYS) {
      out.periodFrom = null;
      out.periodTo = null;
    }
  }
  // The year's total includes this credit.
  if (out.yearTotal != null && out.interest != null && out.yearTotal + 0.005 < out.interest) out.yearTotal = null;
  const base = Math.max(out.interest ?? 0, out.yearTotal ?? 0);
  if (out.taxWithheld != null && (base === 0 || out.taxWithheld > base * MAX_TAX_SHARE + 0.01)) out.taxWithheld = null;
  if (out.allowanceUsed != null && (base === 0 || out.allowanceUsed > base + 0.005)) out.allowanceUsed = null;
  return out;
}

function germanAmount(n: number): string[] {
  const [int, dec] = n.toFixed(2).split(".");
  const dotted = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return [...new Set([`${dotted},${dec}`, `${int},${dec}`])];
}

function germanDate(isoDate: string): RegExp {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new RegExp(`\\b0?${d}\\.\\s?0?${m}\\.\\s?${y}\\b`);
}

/** Whether the text states the value — a number the model read must be on the page. */
function anchored(text: string, field: keyof InterestValues, v: number | string): boolean {
  if (field === "periodFrom" || field === "periodTo") return germanDate(v as string).test(text);
  if (field === "ratePercent") {
    const [int, dec = ""] = String(v).split(".");
    const re = new RegExp(`\\b${int}(,${dec}0*|,${dec.slice(0, 2)}\\d*)?\\s*%`);
    return re.test(text);
  }
  // A sum the model added up (the taxes) is anchored when its parts are.
  if (field === "taxWithheld") return true;
  return germanAmount(v as number).some((s) => text.includes(s));
}

/**
 * One value set. Both sources are validated; a value of the model counts
 * only when the text states it, and then wins, because the patterns only
 * look next to a label. The patterns fill what the model left out. The
 * quote follows the interest: from the pattern, or the line where the
 * model's figure stands.
 */
export function mergeInterestValues(
  text: string,
  regex: InterestReadingText,
  llm: InterestValues | null,
  today: string,
): InterestReadingText & { method: "regex" | "llm" } {
  const r = validateInterest(regex.values, today);
  if (!llm) return { values: r, quote: regex.quote, page: regex.page, method: "regex" };
  const l = validateInterest(llm, today);
  const values: InterestValues = { ...EMPTY_INTEREST };
  let usedLlm = false;
  for (const k of Object.keys(EMPTY_INTEREST) as Array<keyof InterestValues>) {
    const lv = l[k];
    if (lv != null && anchored(text, k, lv) && lv !== r[k]) {
      (values as unknown as Record<string, unknown>)[k] = lv;
      usedLlm = true;
    } else {
      (values as unknown as Record<string, unknown>)[k] = r[k];
    }
  }
  let { quote, page } = regex;
  if (values.interest != null && values.interest !== r.interest) {
    const at = germanAmount(values.interest)
      .map((s) => text.indexOf(s))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)[0];
    quote = at == null ? null : lineAt(text, at);
    page = at == null ? null : pageAt(text, at);
  }
  return { values: validateInterest(values, today), quote, page, method: usedLlm ? "llm" : "regex" };
}

// -----------------------------------------------------------------------
// The booking of the same credit
// -----------------------------------------------------------------------

export interface BookingCandidate {
  id: number;
  /** YYYY-MM-DD or a timestamp starting with it. */
  booking_date: string;
  amount: number;
  purpose: string | null;
  entry_text: string | null;
  transaction_code: string | null;
}

/** A booking that credits interest: ISO subfamily `INTR`, or "Zins" in purpose or entry text. */
export function isInterestBooking(c: Pick<BookingCandidate, "purpose" | "entry_text" | "transaction_code">): boolean {
  return (c.transaction_code ?? "").toUpperCase() === "INTR" || /zins/i.test(`${c.purpose ?? ""} ${c.entry_text ?? ""}`);
}

/** The same rule in SQL, for `~*` on purpose and entry text. */
export const INTEREST_BOOKING_PATTERN = "zins";

/** Days around the period's end a booking may lie. */
export const BOOKING_WINDOW_DAYS = 7;

/**
 * The booking that is this credit: interest-like (ISO subfamily `INTR`, or
 * "Zins" in purpose or entry text), the same amount gross or after the
 * taxes, within ±7 days of the period's end (or the statement's date).
 * Bookings already linked to another reading are passed in `taken`.
 */
export function pickInterestBooking(
  r: { interest: number; taxWithheld: number | null; periodTo: string | null; docDate: string | null },
  candidates: BookingCandidate[],
  taken: ReadonlySet<number> = new Set(),
): number | null {
  const ref = r.periodTo ?? r.docDate;
  if (!ref) return null;
  const amounts = [r.interest];
  if (r.taxWithheld) amounts.push(round2(r.interest - r.taxWithheld));
  let best: { id: number; distance: number } | null = null;
  for (const c of candidates) {
    if (taken.has(c.id)) continue;
    if (!amounts.some((a) => Math.abs(c.amount - a) < 0.005)) continue;
    if (!isInterestBooking(c)) continue;
    const distance = Math.abs(daysBetween(ref, c.booking_date.slice(0, 10)));
    if (distance > BOOKING_WINDOW_DAYS) continue;
    if (!best || distance < best.distance) best = { id: c.id, distance };
  }
  return best?.id ?? null;
}
