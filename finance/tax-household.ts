/**
 * The tax household of a user for one year (documentation/plans/
 * freistellungsauftraege.md): who shares the saver's allowance and whether
 * it is one joint allowance or one per person.
 *
 * The persons come from the user's Bezugspersonen (`relation_kind` `self`
 * and `spouse`), the assessment from `user_assessment_settings` for the
 * year. Joint when the settings say `zusammen`; with no setting
 * (`unknown`), joint while a spouse without an own tax return for the year
 * is in the list — the rule the tax worksheet uses
 * (`isJointReturn` in documents/tax-form-values.ts). `einzeln` is never
 * joint.
 */

import { and, asc, eq, inArray } from "drizzle-orm";

import db from "../db/database";
import { userSubjectPersons } from "../db/schema";
import { getEffectiveAssessmentType } from "../documents/subject-persons";

export type AssessmentType = "zusammen" | "einzeln" | "unknown";

export interface HouseholdPerson {
  role: "self" | "spouse";
  name: string | null;
}

export interface TaxHousehold {
  year: number;
  assessment: AssessmentType;
  joint: boolean;
  /** `self` always, `spouse` when there is one (a person or a joint assessment). */
  persons: HouseholdPerson[];
}

interface PersonRow {
  relation_kind: string;
  full_name: string;
  own_tax_return_from_tax_year: number | null;
}

/** Pure: the household from the persons and the assessment of the year. */
export function householdOf(year: number, assessment: AssessmentType, rows: PersonRow[]): TaxHousehold {
  const self = rows.find((r) => r.relation_kind === "self");
  const spouse = rows.find((r) => r.relation_kind === "spouse");
  const spouseShares = spouse !== undefined
    && (spouse.own_tax_return_from_tax_year === null || spouse.own_tax_return_from_tax_year > year);
  const joint = assessment === "zusammen" || (assessment === "unknown" && spouseShares);
  const persons: HouseholdPerson[] = [{ role: "self", name: self?.full_name ?? null }];
  if (spouse || joint) persons.push({ role: "spouse", name: spouse?.full_name ?? null });
  return { year, assessment, joint, persons };
}

export async function taxHouseholdFor(userId: number, year: number): Promise<TaxHousehold> {
  const [assessment, rows] = await Promise.all([
    getEffectiveAssessmentType(userId, year),
    db
      .select({
        relation_kind: userSubjectPersons.relation_kind,
        full_name: userSubjectPersons.full_name,
        own_tax_return_from_tax_year: userSubjectPersons.own_tax_return_from_tax_year,
      })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, userId), inArray(userSubjectPersons.relation_kind, ["self", "spouse"])))
      .orderBy(asc(userSubjectPersons.id)),
  ]);
  return householdOf(year, assessment as AssessmentType, rows);
}
