/**
 * Reading the values off tax evidence (documentation/plans/
 * steuer-ausfuellhilfe.md, stage 2).
 *
 * Once classify has settled a document as `beleg` for one or more sections,
 * the `tax_values` job reads it in two small steps: which kind of evidence
 * it is, among the kinds that fit its sections and document type, and then
 * exactly that kind's fields, each with the number as printed and the line
 * it stands in. The model only reads; the code decides what is kept:
 *
 * - an amount must stand in the text on its own (`amountAnchored`), else it
 *   is stored as `rejected` with the reason, never silently dropped;
 * - a flag is kept only with a quote the text really contains, and a cash
 *   payment only with a quote that says the invoice was paid in cash;
 * - the kind's plausibility rules attach a note to values that cannot all
 *   be right;
 * - the owner comes from the household: the Bezugspersonen linked to the
 *   document (`relation_kind` self / spouse / child), never from the model.
 *
 * A re-read replaces `read` and `rejected` rows and leaves what the user
 * confirmed or corrected.
 *
 * What the user corrected is learned (stage 5): when a document of the same
 * sender and kind is read, the latest corrections of that sender's earlier
 * evidence go into the prompt as examples — the number that was read, the
 * number that is right, the line it stands in. Only the same owner's
 * documents teach, so no household sees another's evidence.
 */

import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import db from "../db/database";
import {
  documentSubjectPersons,
  documentTaxReading,
  documentTaxSections,
  documentTaxValue,
  documents,
  userSubjectPersons,
} from "../db/schema";
import { amountAnchored, amountOccurrences, centsColumnAfter, parseGermanAmountCents } from "./tax-amounts";
import { parseMonth } from "./kindergeld";
import { statesCashPayment } from "./tax-form-mapping";
import {
  checkEvidenceValues,
  evidenceKindsFor,
  findEvidenceKind,
  type EvidenceField,
  type EvidenceKind,
} from "./tax-evidence-kinds";
import { findFormField, type FormScope } from "./tax-forms/catalogue";
import type { ValueOwner } from "./tax-form-mapping";
import { jsonPrompt } from "./llm-client";
import { findTextBoxes } from "./page-words-store";
import { enqueueDocumentScan } from "./scan-queue";

/** Queue priority: after uploads and their classification, before backfills. */
export const TAX_VALUES_PRIORITY = 5;

/**
 * How much of the text the model sees. Evidence is short (a
 * Lohnsteuerbescheinigung is one page); the cap keeps a long document from
 * filling the context window.
 */
export const MAX_TEXT_CHARS = 12000;

const SYSTEM =
  "Du liest Werte aus deutschen Steuerbelegen. Du antwortest nur mit JSON. " +
  "Du erfindest nichts: steht ein Wert nicht im Text, ist er null. " +
  "Zahlen gibst du genau so an, wie sie im Text stehen.";

// -----------------------------------------------------------------------
// Prompts and their answers (pure)
// -----------------------------------------------------------------------

/**
 * Lines of an OCR'd table that carry no character but its rules (`|`, `-`,
 * `+`, `_`, `=`). A run of them gave the model a pattern to repeat: a quote
 * of "Rechnungsbetrag:\n|\n|\n|…" until the token cap cut the JSON off.
 */
const RULE_ONLY_LINE = /^[\s|¦│┃+\-–—_=:.]*$/;

/** The text as the model sees it: rule-only lines and blank runs gone, then capped. */
export function promptText(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const blank = RULE_ONLY_LINE.test(line);
    if (blank && (lines.length === 0 || lines[lines.length - 1] === "")) continue;
    lines.push(blank ? "" : line.replace(/[ \t]+$/, ""));
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return clipText(lines.join("\n"));
}

export function clipText(text: string): string {
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[…gekürzt]` : text;
}

export function buildKindPrompt(kinds: readonly EvidenceKind[], text: string): string {
  const list = kinds.map((k) => `- "${k.key}": ${k.name}. ${k.recognise}`).join("\n");
  return (
    "Welche Art von Steuerbeleg ist dieses Dokument?\n\n" +
    `Mögliche Arten:\n${list}\n\n` +
    'Antworte als {"kind": "<key>"} mit einem der Keys oben, oder {"kind": null}, ' +
    "wenn keine Art passt.\n\n" +
    `Dokument:\n"""\n${promptText(text)}\n"""`
  );
}

/** The kind the model named, if it is one of the candidates. */
export function parseKindAnswer(raw: unknown, kinds: readonly EvidenceKind[]): EvidenceKind | null {
  const key = raw && typeof raw === "object" ? (raw as Record<string, unknown>).kind : null;
  return typeof key === "string" ? kinds.find((k) => k.key === key.trim()) ?? null : null;
}

function describeField(f: EvidenceField): string {
  const what = f.kind === "flag" ? "ja/nein" : f.kind === "month" ? "Monat und Jahr" : "Betrag";
  return `- "${f.key}" (${what}): ${f.label}${f.hint ? ` — ${f.hint}` : ""}`;
}

/** A value the user corrected on an earlier document of the same sender and kind. */
export interface CorrectionExample {
  field: string;
  /** What was read, as printed. */
  printed: string | null;
  /** What is right, in cents. */
  cents: number;
  quote: string | null;
}

const germanAmount = (cents: number) =>
  (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The corrections as the prompt states them; fields the kind does not have are left out. */
export function describeCorrections(kind: EvidenceKind, examples: readonly CorrectionExample[]): string {
  const lines = examples.flatMap((e) => {
    const f = field(kind, e.field);
    if (!f || f.kind !== "amount") return [];
    const read = e.printed ? `gelesen wurde "${e.printed}", ` : "";
    const where = e.quote ? ` (steht in: "${e.quote}")` : "";
    return [`- "${f.key}" (${f.label}): ${read}richtig ist ${germanAmount(e.cents)}${where}`];
  });
  if (!lines.length) return "";
  return (
    "Bei früheren Belegen desselben Absenders hat der Nutzer diese Werte berichtigt. " +
    "Lies die Felder genauso, wenn das Dokument gleich aufgebaut ist; " +
    "die Beträge dort gelten nicht für dieses Dokument:\n" +
    `${lines.join("\n")}\n\n`
  );
}

export function buildValuesPrompt(kind: EvidenceKind, year: number, text: string, examples: readonly CorrectionExample[] = []): string {
  return (
    `Das Dokument ist: ${kind.name} (Steuerjahr ${year}).\n` +
    "Lies diese Felder:\n" +
    `${kind.fields.map(describeField).join("\n")}\n\n` +
    describeCorrections(kind, examples) +
    "Antworte als " +
    '{"values": [{"field": "<key>", "printed": "<Zahl wie gedruckt>", "quote": "<die Zeile, in der sie steht>"}], ' +
    '"flags": [{"field": "<key>", "value": true|false, "quote": "<die Stelle, die es sagt>"}]}.\n' +
    "Nur Felder, die im Text stehen; ein Feld, das fehlt, lässt du weg. " +
    "Beträge in Euro mit Komma, wie gedruckt (z. B. \"1.234,56\"). " +
    (kind.fields.some((f) => f.kind === "month") ? "Monat und Jahr wie gedruckt (z. B. \"03/2025\" oder \"März 2025\"). " : "") +
    "Stehen Euro und Cent in getrennten Spalten (\"1.234  56\"), gehören beide zum Betrag: \"1.234,56\". " +
    "Steht ein Betrag für mehrere Personen getrennt da, nimm den Gesamtbetrag. " +
    `Ein Zitat ist eine Zeile, höchstens ${MAX_QUOTE_CHARS} Zeichen.\n\n` +
    `Dokument:\n"""\n${promptText(text)}\n"""`
  );
}

/** Longest quote the grammar lets the model write; a line of a receipt fits. */
export const MAX_QUOTE_CHARS = 160;
const MAX_PRINTED_CHARS = 40;

/**
 * The answer's shape as a JSON schema, turned into a grammar by the
 * llm-service: only the kind's keys, one entry per field at most, and
 * strings with a length cap. Without the cap a model caught in a loop
 * writes one quote until `max_tokens` and the JSON never closes.
 */
export function valuesSchema(kind: EvidenceKind): Record<string, unknown> {
  // A month is printed like an amount: a short string the code parses.
  const amounts = kind.fields.filter((f) => f.kind === "amount" || f.kind === "month").map((f) => f.key);
  const flags = kind.fields.filter((f) => f.kind === "flag").map((f) => f.key);
  const quote = { type: ["string", "null"], maxLength: MAX_QUOTE_CHARS };
  const list = (keys: string[], value: Record<string, unknown>) => keys.length === 0 ? { type: "array", maxItems: 0 } : ({
    type: "array",
    maxItems: keys.length,
    items: {
      type: "object",
      properties: { field: { type: "string", enum: keys }, ...value, quote },
      required: ["field", ...Object.keys(value), "quote"],
      additionalProperties: false,
    },
  });
  return {
    type: "object",
    properties: {
      values: list(amounts, { printed: { type: ["string", "null"], maxLength: MAX_PRINTED_CHARS } }),
      flags: list(flags, { value: { type: "boolean" } }),
    },
    required: ["values", "flags"],
    additionalProperties: false,
  };
}

export type ReadStatus = "read" | "rejected";

export interface ReadValue {
  field: string;
  /** Cents for amounts, 0/1 for flags. */
  value: number;
  printed: string | null;
  quote: string | null;
  status: ReadStatus;
  note: string | null;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

function entries(raw: unknown, key: string): Record<string, unknown>[] {
  const list = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : null;
  return Array.isArray(list) ? list.filter((e): e is Record<string, unknown> => !!e && typeof e === "object") : [];
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The values of an answer, each checked against the text. Fields the kind
 * does not have, and a second answer for a field already read, are ignored.
 */
export function checkReadValues(kind: EvidenceKind, raw: unknown, text: string): ReadValue[] {
  const out: ReadValue[] = [];
  const seen = new Set<string>();
  const fieldOf = (key: unknown) => (typeof key === "string" ? kind.fields.find((f) => f.key === key.trim()) : undefined);

  for (const e of entries(raw, "values")) {
    const field = fieldOf(e.field);
    if (!field || (field.kind !== "amount" && field.kind !== "month") || seen.has(field.key)) continue;
    const printed = str(e.printed) ?? (typeof e.printed === "number" ? String(e.printed).replace(".", ",") : null);
    // "null", "-", "k. A.": the model saying the field is not there, in a string.
    if (printed === null || /^(?:null|none|undefined|n\/?a|k\.?\s*a\.?|[-–—]+|keine?|fehlt|nicht vorhanden)$/i.test(printed)) continue;
    seen.add(field.key);
    const quote = str(e.quote);
    if (field.kind === "month") {
      const month = parseMonth(printed);
      // A month is kept only as printed: one the model worked out ("the
      // month before") does not stand in the text.
      const anchored = month !== null && squash(text).includes(squash(printed));
      out.push({
        field: field.key,
        value: month ?? 0,
        printed,
        quote,
        status: anchored ? "read" : "rejected",
        note: month === null ? "Monat nicht lesbar" : anchored ? null : "Monat steht nicht im Text",
      });
      continue;
    }
    const parsed = parseGermanAmountCents(printed);
    if (parsed === null) {
      out.push({ field: field.key, value: 0, printed, quote, status: "rejected", note: "Zahl nicht lesbar" });
      continue;
    }
    let cents = Math.abs(parsed);
    let note: string | null = null;
    // Euro read, Cent column left behind: "48.200 78" read as "48.200".
    const column = printed.includes(",") ? null : centsColumnAfter(text, cents);
    if (column) {
      cents += column;
      note = "Cent aus der Cent-Spalte ergänzt";
    }
    const anchored = amountAnchored(text, cents);
    out.push({
      field: field.key,
      value: cents,
      printed,
      quote,
      status: anchored ? "read" : "rejected",
      note: anchored ? note : "Zahl steht nicht im Text",
    });
  }

  const haystack = squash(text);
  for (const e of entries(raw, "flags")) {
    const field = fieldOf(e.field);
    if (!field || field.kind !== "flag" || seen.has(field.key) || typeof e.value !== "boolean") continue;
    seen.add(field.key);
    const quote = str(e.quote);
    const anchored = quote !== null && haystack.includes(squash(quote));
    // § 35a Abs. 5 EStG: payment terms or the hint that cash does not count are no cash payment.
    const unfounded = anchored && field.key === "bargeld" && e.value && !statesCashPayment(quote);
    out.push({
      field: field.key,
      value: e.value ? 1 : 0,
      printed: null,
      quote,
      status: anchored && !unfounded ? "read" : "rejected",
      note: !anchored ? "Zitat steht nicht im Text" : unfounded ? "Zitat sagt nicht, dass bar bezahlt wurde" : null,
    });
  }

  // The whole's amount given for its part ("davon"), and the text prints it
  // once: the part's own line is missing or empty, the number is the whole's.
  for (const v of out) {
    const part = field(kind, v.field)?.partOf;
    if (v.status !== "read" || !part?.ownLine || v.value === 0) continue;
    const whole = out.find((w) => w.field === part.field && w.status === "read");
    if (whole?.value !== v.value || amountOccurrences(text, v.value) > 1) continue;
    v.status = "rejected";
    v.note = `Der Betrag ist „${field(kind, part.field)!.label}“; eine eigene Zeile für diesen Wert steht nicht im Text`;
  }

  // Pairs that cannot both be right: the values stay, with what to check.
  const kept = Object.fromEntries(out.filter((v) => v.status === "read").map((v) => [v.field, v.value]));
  const reasons = checkEvidenceValues(kind, kept);
  if (reasons.length) {
    const note = `Prüfen: ${reasons.join("; ")}`;
    for (const v of out) if (v.status === "read" && field(kind, v.field)?.kind === "amount") v.note = v.note ? `${v.note}; ${note}` : note;
  }
  return out;
}

const field = (kind: EvidenceKind, key: string) => kind.fields.find((f) => f.key === key);

// -----------------------------------------------------------------------
// Whose value it is (pure)
// -----------------------------------------------------------------------

export interface LinkedPerson {
  id: number;
  relationKind: string;
}

/**
 * The owner of a value, from the form field's scope and the Bezugspersonen
 * linked to the document. A person-scope value of both spouses is `joint`
 * (a shared account); the mapping splits it under joint assessment. A child
 * is named only when exactly one is linked.
 */
export function ownerFor(scope: FormScope | undefined, persons: readonly LinkedPerson[]): ValueOwner {
  const children = persons.filter((p) => p.relationKind === "child");
  if (scope === "child" && children.length === 1) return `child:${children[0]!.id}`;
  if (scope === "return") return "joint";
  const self = persons.some((p) => p.relationKind === "self");
  const spouse = persons.some((p) => p.relationKind === "spouse");
  if (self && spouse) return "joint";
  if (spouse) return "spouse";
  if (self) return "self";
  // Whose it is depends on the assessment: alone it is the user's, jointly
  // it could be either spouse's (tax-form-mapping.ts).
  return "none";
}

/**
 * The owner as the household stands now. Without an "Ich selbst" among the
 * Bezugspersonen no document can name the user, so one that names neither
 * spouse is the user's; with one, it could be either spouse's and stays
 * `none` for the user to assign.
 */
export function householdOwner(
  scope: FormScope | undefined,
  persons: readonly LinkedPerson[],
  householdHasSelf: boolean,
): ValueOwner {
  const owner = ownerFor(scope, persons);
  return owner === "none" && !householdHasSelf ? "self" : owner;
}

// -----------------------------------------------------------------------
// The job
// -----------------------------------------------------------------------

interface EvidenceDocument {
  id: number;
  userId: number;
  correspondent: string | null;
  taxRole: string;
  taxYear: number | null;
  documentType: string | null;
  text: string;
  sections: string[];
}

async function loadEvidenceDocument(documentId: number): Promise<EvidenceDocument | null> {
  const [row] = await db
    .select({
      id: documents.id,
      userId: documents.user_id,
      correspondent: documents.correspondent_slug,
      taxRole: documents.tax_role,
      taxYear: documents.tax_year,
      documentType: documents.document_type,
      text: documents.extracted_text,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!row) return null;
  const sections = await db
    .select({ slug: documentTaxSections.tax_section })
    .from(documentTaxSections)
    .where(eq(documentTaxSections.document_id, documentId));
  return { ...row, text: row.text ?? "", sections: sections.map((s) => s.slug) };
}

/**
 * The kind the user chose in the Beleg dialog, while the document is still
 * evidence to read and still in one of the kind's sections; null otherwise,
 * and then the model picks among the candidates again.
 */
export async function chosenKind(doc: Pick<EvidenceDocument, "id" | "taxRole" | "taxYear" | "text" | "sections">): Promise<EvidenceKind | null> {
  if (doc.taxRole !== "beleg" || doc.taxYear === null || !doc.text.trim()) return null;
  const [row] = await db
    .select({ kind: documentTaxReading.evidence_kind, source: documentTaxReading.kind_source })
    .from(documentTaxReading)
    .where(eq(documentTaxReading.document_id, doc.id));
  if (row?.source !== "user" || !row.kind) return null;
  const kind = findEvidenceKind(row.kind);
  return kind && kind.sections.some((s) => doc.sections.includes(s)) ? kind : null;
}

/** The kinds a document could be read as; empty when it is no evidence to read. */
export function candidateKinds(doc: Pick<EvidenceDocument, "taxRole" | "taxYear" | "documentType" | "text" | "sections">): EvidenceKind[] {
  if (doc.taxRole !== "beleg" || doc.taxYear === null || !doc.text.trim()) return [];
  return evidenceKindsFor(doc.sections, doc.documentType);
}

export async function linkedPersons(documentId: number): Promise<LinkedPerson[]> {
  return db
    .select({ id: userSubjectPersons.id, relationKind: userSubjectPersons.relation_kind })
    .from(documentSubjectPersons)
    .innerJoin(userSubjectPersons, eq(userSubjectPersons.id, documentSubjectPersons.subject_person_id))
    .where(eq(documentSubjectPersons.document_id, documentId));
}

/** The first page an amount stands on, when the word positions are kept. */
async function pageOf(documentId: number, printed: string | null): Promise<number | null> {
  if (!printed) return null;
  const found = await findTextBoxes(documentId, printed).catch(() => null);
  return found?.boxes.length ? Math.min(...found.boxes.map((b) => b.page)) : null;
}

/** At most this many corrections go into one prompt, the latest first. */
export const MAX_CORRECTION_EXAMPLES = 6;

/**
 * The latest correction per field on the owner's other evidence of the same
 * sender and kind. Without a known sender nothing is learned: another
 * issuer prints its certificate differently.
 */
export async function correctionExamples(doc: Pick<EvidenceDocument, "id" | "userId" | "correspondent">, kind: string): Promise<CorrectionExample[]> {
  if (!doc.correspondent) return [];
  const rows = await db
    .select({
      field: documentTaxValue.field_key,
      printed: documentTaxValue.printed,
      cents: documentTaxValue.value,
      quote: documentTaxValue.quote,
    })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .where(and(
      eq(documentTaxValue.status, "corrected"),
      eq(documentTaxValue.evidence_kind, kind),
      eq(documents.user_id, doc.userId),
      eq(documents.correspondent_slug, doc.correspondent),
      ne(documents.id, doc.id),
    ))
    .orderBy(desc(documentTaxValue.updated_at), desc(documentTaxValue.id))
    .limit(50);
  const out: CorrectionExample[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.field)) continue;
    // A "correction" to the number that was read teaches nothing.
    if (r.printed !== null && parseGermanAmountCents(r.printed) !== null && Math.abs(parseGermanAmountCents(r.printed)!) === Number(r.cents)) continue;
    seen.add(r.field);
    out.push({ field: r.field, printed: r.printed, cents: Number(r.cents), quote: r.quote });
    if (out.length >= MAX_CORRECTION_EXAMPLES) break;
  }
  return out;
}

/** The model's two steps; injectable for tests. */
export interface TaxValueReader {
  pickKind(kinds: readonly EvidenceKind[], text: string): Promise<EvidenceKind | null>;
  readValues(kind: EvidenceKind, year: number, text: string, examples: readonly CorrectionExample[]): Promise<unknown>;
}

export const modelReader: TaxValueReader = {
  async pickKind(kinds, text) {
    // One candidate needs no question: sections and type already decided it.
    if (kinds.length === 1) return kinds[0]!;
    return parseKindAnswer(await jsonPrompt(buildKindPrompt(kinds, text), SYSTEM, 100), kinds);
  },
  readValues(kind, year, text, examples) {
    return jsonPrompt(buildValuesPrompt(kind, year, text, examples), SYSTEM, 1500, valuesSchema(kind));
  },
};

export interface TaxValuesResult {
  kind: string | null;
  read: number;
  rejected: number;
}

/**
 * Job: `tax_values`. Reads the values of one evidence document and stores
 * them. A document that is no longer `beleg` (the user changed its role)
 * loses its read values; confirmed and corrected ones stay.
 */
export async function runTaxValues(documentId: number, reader: TaxValueReader = modelReader): Promise<TaxValuesResult | null> {
  const doc = await loadEvidenceDocument(documentId);
  if (!doc) return null;
  const chosen = await chosenKind(doc);
  const kinds = chosen ? [chosen] : candidateKinds(doc);
  const kind = chosen ?? (kinds.length ? await reader.pickKind(kinds, doc.text) : null);
  const examples = kind ? await correctionExamples(doc, kind.key) : [];
  const values = kind ? checkReadValues(kind, await reader.readValues(kind, doc.taxYear!, doc.text, examples), doc.text) : [];

  const persons = await linkedPersons(documentId);
  const rows = await Promise.all(values.map(async (v) => {
    const formKey = field(kind!, v.field)?.formKey ?? null;
    const scope = formKey ? findFormField(doc.taxYear!, formKey)?.scope : undefined;
    return {
      document_id: documentId,
      tax_year: doc.taxYear!,
      owner: ownerFor(scope, persons),
      evidence_kind: kind!.key,
      field_key: v.field,
      value: v.value,
      printed: v.printed,
      quote: v.quote,
      page: v.status === "read" ? await pageOf(documentId, v.printed) : null,
      status: v.status,
      note: v.note,
    };
  }));

  await db.transaction(async (tx) => {
    await tx
      .delete(documentTaxValue)
      .where(and(eq(documentTaxValue.document_id, documentId), inArray(documentTaxValue.status, ["read", "rejected"])));
    // The user said what the Beleg is: what was confirmed or stated for
    // another kind no longer belongs to it.
    if (chosen) {
      await tx
        .delete(documentTaxValue)
        .where(and(eq(documentTaxValue.document_id, documentId), ne(documentTaxValue.evidence_kind, chosen.key)));
    }
    // What the user confirmed or corrected wins over a new reading.
    if (rows.length) await tx.insert(documentTaxValue).values(rows).onConflictDoNothing();
    await tx
      .insert(documentTaxReading)
      .values({ document_id: documentId, evidence_kind: kind?.key ?? null, kind_source: chosen ? "user" : "model" })
      .onConflictDoUpdate({
        target: documentTaxReading.document_id,
        set: { evidence_kind: kind?.key ?? null, kind_source: chosen ? "user" : "model", read_at: sql`now()` },
      });
  });

  const result = {
    kind: kind?.key ?? null,
    read: values.filter((v) => v.status === "read").length,
    rejected: values.filter((v) => v.status === "rejected").length,
  };
  if (kinds.length) {
    console.log(`[documents] tax_values(${documentId}) — ${result.kind ?? "no kind"}, ${result.read} read, ${result.rejected} rejected`);
  }
  return result;
}

/**
 * Queues the reading after classify, when the document is evidence of a
 * kind we can read — or when it was read before and is no longer, so its
 * old values go.
 */
export async function queueTaxValuesIfEvidence(documentId: number, priority = TAX_VALUES_PRIORITY): Promise<boolean> {
  const doc = await loadEvidenceDocument(documentId);
  if (!doc) return false;
  const wasRead = (await db
    .select({ id: documentTaxReading.document_id })
    .from(documentTaxReading)
    .where(eq(documentTaxReading.document_id, documentId))).length > 0;
  if (!candidateKinds(doc).length && !wasRead && !(await chosenKind(doc))) return false;
  await enqueueDocumentScan(documentId, ["tax_values"], priority);
  return true;
}
