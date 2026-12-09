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
 *
 * Church tax is a person's own (`church_tax_pct`, 8 or 9, null = none):
 * a bank withholds it on top of the Kapitalertragsteuer above the order.
 * A joint order's income is split half to each spouse, so its rate is the
 * mean of the two (`withholdingRate`, `poolRate`).
 */

import { and, asc, eq, inArray } from "drizzle-orm";

import db from "../db/database";
import { userSubjectPersons } from "../db/schema";
import { getEffectiveAssessmentType } from "../documents/subject-persons";

export type AssessmentType = "zusammen" | "einzeln" | "unknown";

export interface HouseholdPerson {
  role: "self" | "spouse";
  name: string | null;
  /** Church tax rate in percent (8 or 9); null = no church tax. */
  church_tax_pct: number | null;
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
  church_tax_pct?: number | null;
}

/** Pure: the household from the persons and the assessment of the year. */
export function householdOf(year: number, assessment: AssessmentType, rows: PersonRow[]): TaxHousehold {
  const self = rows.find((r) => r.relation_kind === "self");
  const spouse = rows.find((r) => r.relation_kind === "spouse");
  const spouseShares = spouse !== undefined
    && (spouse.own_tax_return_from_tax_year === null || spouse.own_tax_return_from_tax_year > year);
  const joint = assessment === "zusammen" || (assessment === "unknown" && spouseShares);
  const persons: HouseholdPerson[] = [{ role: "self", name: self?.full_name ?? null, church_tax_pct: self?.church_tax_pct ?? null }];
  if (spouse || joint) persons.push({ role: "spouse", name: spouse?.full_name ?? null, church_tax_pct: spouse?.church_tax_pct ?? null });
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
        church_tax_pct: userSubjectPersons.church_tax_pct,
      })
      .from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, userId), inArray(userSubjectPersons.relation_kind, ["self", "spouse"])))
      .orderBy(asc(userSubjectPersons.id)),
  ]);
  return householdOf(year, assessment as AssessmentType, rows);
}

/**
 * The share of capital income a bank withholds above the order: 25 %
 * Kapitalertragsteuer reduced by church tax (§ 32d Abs. 1 EStG: income
 * / (4 + k)), plus 5.5 % Solidaritätszuschlag on it and church tax at the
 * rate k. Without church tax 26.375 %; with 8 % 27.82 %, with 9 % 28.00 %.
 */
export function withholdingRate(churchTaxPct: number | null): number {
  const k = (churchTaxPct ?? 0) / 100;
  return (1.055 + k) / (4 + k);
}

/** The rate for an order of `owner`: a joint order is half each spouse's. */
export function poolRate(household: TaxHousehold, owner: "self" | "spouse" | "joint"): number {
  const pct = (role: "self" | "spouse") => household.persons.find((p) => p.role === role)?.church_tax_pct ?? null;
  if (owner !== "joint") return withholdingRate(pct(owner));
  return (withholdingRate(pct("self")) + withholdingRate(pct("spouse"))) / 2;
}
