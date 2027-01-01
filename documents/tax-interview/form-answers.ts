/**
 * The answers of the guided tax return that feed the worksheet: amounts and
 * counts (days, kilometres, Grad der Behinderung), a "ja" the form takes as
 * a 1 (the application under § 32c EStG) and the posts of lists
 * ("Weitere Werbungskosten") of questions with a
 * `formKey`, values without a Beleg (decision 4 of
 * documentation/plans/steuer-durchgang.md).
 */

import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import db from "../../db/database";
import { taxReturnAnswer } from "../../db/schema";
import { INTERVIEW_BLOCKS, askedIn, itemsOf } from "./questions";

export interface FormAnswer {
  question: string;
  label: string;
  /** The form field it feeds. */
  formKey: string;
  /** `self`, `spouse` or `return`: the owner of the form value. */
  owner: string;
  /** Cents for an amount, the number itself for a count. */
  cents: number;
  unit: "cents" | "count";
  /** A post of a list answer: the Beleg or booking it names. */
  document_id?: number | null;
  transaction_id?: number | null;
}

const FEEDING = INTERVIEW_BLOCKS.flatMap((b) => b.questions).filter((q) => q.formKey);

export async function formAnswers(userId: number, year: number, personId: number | null): Promise<FormAnswer[]> {
  const feeding = FEEDING.filter((q) => askedIn(q, year));
  if (!feeding.length) return [];
  const rows = await db
    .select({ question: taxReturnAnswer.question_key, scope: taxReturnAnswer.scope, value: taxReturnAnswer.value })
    .from(taxReturnAnswer)
    .where(and(
      eq(taxReturnAnswer.user_id, userId),
      eq(taxReturnAnswer.tax_year, year),
      personId === null ? isNull(taxReturnAnswer.tax_return_person_id) : eq(taxReturnAnswer.tax_return_person_id, personId),
      inArray(taxReturnAnswer.question_key, feeding.map((q) => q.key)),
      isNotNull(taxReturnAnswer.value),
    ))
    .orderBy(taxReturnAnswer.id);
  return rows.flatMap((r) => {
    const q = feeding.find((f) => f.key === r.question)!;
    // Each post of a list is its own line in the worksheet, under its own text.
    if (q.kind === "items") {
      return itemsOf(r.value, q.label).map((i) => ({
        question: q.key, label: i.text, formKey: q.formKey!, owner: r.scope, cents: i.cents, unit: "cents" as const,
        document_id: i.document_id, transaction_id: i.transaction_id,
      }));
    }
    // A "ja" is the 1 the form prints for it; a "nein" enters nothing.
    const cents = Number(r.value);
    return Number.isInteger(cents) && cents > 0 ? [{ question: q.key, label: q.label, formKey: q.formKey!, owner: r.scope, cents, unit: q.kind === "count" || q.kind === "flag" ? "count" as const : "cents" as const }] : [];
  });
}
