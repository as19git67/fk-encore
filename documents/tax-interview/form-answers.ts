/**
 * The answers of the guided tax return that feed the worksheet: amounts and
 * counts (days, kilometres, Grad der Behinderung) of questions with a
 * `formKey`, values without a Beleg (decision 4 of
 * documentation/plans/steuer-durchgang.md).
 */

import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import db from "../../db/database";
import { taxReturnAnswer } from "../../db/schema";
import { INTERVIEW_BLOCKS } from "./questions";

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
}

const FEEDING = INTERVIEW_BLOCKS.flatMap((b) => b.questions).filter((q) => q.formKey && (q.kind === "amount" || q.kind === "count"));

export async function formAnswers(userId: number, year: number, personId: number | null): Promise<FormAnswer[]> {
  if (!FEEDING.length) return [];
  const rows = await db
    .select({ question: taxReturnAnswer.question_key, scope: taxReturnAnswer.scope, value: taxReturnAnswer.value })
    .from(taxReturnAnswer)
    .where(and(
      eq(taxReturnAnswer.user_id, userId),
      eq(taxReturnAnswer.tax_year, year),
      personId === null ? isNull(taxReturnAnswer.tax_return_person_id) : eq(taxReturnAnswer.tax_return_person_id, personId),
      inArray(taxReturnAnswer.question_key, FEEDING.map((q) => q.key)),
      isNotNull(taxReturnAnswer.value),
    ))
    .orderBy(taxReturnAnswer.id);
  return rows.flatMap((r) => {
    const q = FEEDING.find((f) => f.key === r.question)!;
    const cents = Number(r.value);
    return Number.isInteger(cents) && cents > 0 ? [{ question: q.key, label: q.label, formKey: q.formKey!, owner: r.scope, cents, unit: q.kind === "count" ? "count" as const : "cents" as const }] : [];
  });
}
