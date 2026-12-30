/**
 * The first names of the household for the tax pages: "Person A (Vorname)"
 * reads better than "Person A (du)". From the Bezugspersonen
 * (`user_subject_persons` with relation `self`, `spouse`, `child`); without a
 * name the labels fall back to "du", "Ehegatte" and "Kind <id>".
 */

import { and, eq, inArray } from "drizzle-orm";
import db from "../db/database";
import { userSubjectPersons } from "../db/schema";

/** The first word of a full name, or null for an empty one. */
export function firstName(full: string | null | undefined): string | null {
  const word = (full ?? "").trim().split(/\s+/)[0];
  return word ? word : null;
}

/** By owner scope: `self`, `spouse`, `child:<id>`. */
export async function householdNames(userId: number): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: userSubjectPersons.id, name: userSubjectPersons.full_name, kind: userSubjectPersons.relation_kind })
    .from(userSubjectPersons)
    .where(and(eq(userSubjectPersons.user_id, userId), inArray(userSubjectPersons.relation_kind, ["self", "spouse", "child"])))
    .orderBy(userSubjectPersons.id);
  const out = new Map<string, string>();
  for (const r of rows) {
    const name = firstName(r.name);
    if (!name) continue;
    const scope = r.kind === "child" ? `child:${r.id}` : r.kind!;
    // The first Bezugsperson of a relation wins: one "self", one "spouse".
    if (!out.has(scope)) out.set(scope, name);
  }
  return out;
}

/** "Person A (Max)" under joint assessment, else the name alone; "du"/"Ehegatte" without a name. */
export function personLabel(scope: "self" | "spouse", joint: boolean, names: ReadonlyMap<string, string>): string {
  const name = names.get(scope);
  if (scope === "self") return joint ? `Person A (${name ?? "du"})` : name ?? "Du";
  return `Person B (${name ?? "Ehegatte"})`;
}
