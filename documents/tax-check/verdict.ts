/**
 * The local model's word on one Beleg after the guided tax return
 * (documentation/plans/steuer-durchgang.md, stage 5): does the document fit
 * the kind it was read as, and do the values read off it fit the document?
 * That is what no rule can tell. The answer is a verdict of three and one
 * sentence; the model never gives or changes a number.
 */

import { and, eq, isNotNull, ne } from "drizzle-orm";
import db from "../../db/database";
import { documentTaxCheck, documentTaxReading, documentTaxValue, documents, taxReturnCheck } from "../../db/schema";
import { jsonPrompt } from "../llm-client";
import { findEvidenceKind, type EvidenceKind } from "../tax-evidence-kinds";
import { promptText } from "../tax-values";
import { parseVerdict, type ModelVerdict } from "./rules";

const SYSTEM =
  "Du prüfst deutsche Steuerbelege auf Schlüssigkeit. Du antwortest nur mit JSON. " +
  "Du nennst keine Beträge und rechnest nichts nach; du sagst nur, ob Beleg und gelesene Werte zusammenpassen.";

export interface VerdictValue {
  label: string;
  /** As printed on the Beleg, or the amount in words of the app. */
  shown: string;
}

/** The prompt for one Beleg (pure). */
export function buildVerdictPrompt(kind: EvidenceKind, year: number, values: readonly VerdictValue[], text: string): string {
  const list = values.length ? values.map((v) => `- ${v.label}: ${v.shown}`).join("\n") : "- (keine)";
  return (
    `Dieses Dokument wurde als „${kind.name}“ für das Steuerjahr ${year} eingeordnet. ${kind.recognise}\n\n` +
    `Daraus gelesen:\n${list}\n\n` +
    "Ist das schlüssig? Antworte als " +
    '{"verdict": "schluessig" | "fraglich" | "fehlt", "reason": "<ein kurzer Satz>"}.\n' +
    "- schluessig: das Dokument ist ein solcher Beleg und die Werte gehören dazu.\n" +
    "- fraglich: es ist eine andere Art von Dokument, ein anderes Jahr, eine andere Person, " +
    "eine Mahnung, ein Angebot oder ein Entwurf, oder ein Wert passt nicht zum Text.\n" +
    "- fehlt: das eigentliche Beleg-Dokument fehlt (nur Anschreiben, Umschlag, leere Seite).\n" +
    "Nenne im Satz keine Beträge.\n\n" +
    `Dokument:\n"""\n${promptText(text)}\n"""`
  );
}

export const VERDICT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["schluessig", "fraglich", "fehlt"] },
    reason: { type: "string" },
  },
  required: ["verdict", "reason"],
};

/** Asks the model; swapped in tests. */
export interface TaxCheckJudge {
  judge(prompt: string): Promise<unknown>;
}

export const modelJudge: TaxCheckJudge = {
  judge: (prompt) => jsonPrompt(prompt, SYSTEM, 300, VERDICT_SCHEMA),
};

const euro = (cents: number) =>
  `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/**
 * Judges a Beleg and stores the verdict for the kind it was read as. Every
 * check of that year is then evaluated again the next time it is looked at.
 * Null when there is nothing to judge (no kind, no text, no tax year).
 */
export async function runTaxCheckVerdict(
  documentId: number,
  judge: TaxCheckJudge = modelJudge,
): Promise<{ verdict: ModelVerdict; reason: string } | null> {
  const [doc] = await db
    .select({ text: documents.extracted_text, taxYear: documents.tax_year, kind: documentTaxReading.evidence_kind })
    .from(documents)
    .innerJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(eq(documents.id, documentId));
  const kind = doc?.kind ? findEvidenceKind(doc.kind) : undefined;
  if (!doc || !kind || doc.taxYear === null || !doc.text?.trim()) return null;
  const rows = await db
    .select({ field: documentTaxValue.field_key, value: documentTaxValue.value, printed: documentTaxValue.printed })
    .from(documentTaxValue)
    .where(and(eq(documentTaxValue.document_id, documentId), eq(documentTaxValue.evidence_kind, kind.key), ne(documentTaxValue.status, "rejected")));
  const values = rows.map((r) => {
    const field = kind.fields.find((f) => f.key === r.field);
    const shown = r.printed?.trim() || (field?.kind === "flag" ? (Number(r.value) ? "ja" : "nein") : euro(Number(r.value)));
    return { label: field?.label ?? r.field, shown };
  });
  const verdict = parseVerdict(await judge.judge(buildVerdictPrompt(kind, doc.taxYear, values, doc.text)));
  // No usable answer: the values wait, and the job counts as failed.
  if (!verdict) throw new Error("tax_check: the model gave no verdict");
  await db
    .insert(documentTaxCheck)
    .values({ document_id: documentId, evidence_kind: kind.key, verdict: verdict.verdict, reason: verdict.reason })
    .onConflictDoUpdate({
      target: documentTaxCheck.document_id,
      set: { evidence_kind: kind.key, verdict: verdict.verdict, reason: verdict.reason, checked_at: new Date().toISOString() },
    });
  // A Beleg can count in later years too (premiums, Kindergeld): every check looks again.
  await db.update(taxReturnCheck).set({ evaluated_at: null }).where(isNotNull(taxReturnCheck.evaluated_at));
  return verdict;
}
