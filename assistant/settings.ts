/**
 * The assistant's settings per user. `review_scripts`: a program the
 * assistant writes (`run_script`) is shown on a card first and runs only
 * after "Ausführen" (documentation/plans/assistent-skripte.md).
 */

import { and, eq, sql } from "drizzle-orm";
import db from "../db/database";
import { assistantUserPref } from "../db/schema";

export interface AssistantSettings {
  review_scripts: boolean;
}

const DEFAULTS: AssistantSettings = { review_scripts: false };
const KEYS = Object.keys(DEFAULTS) as Array<keyof AssistantSettings>;

export async function assistantSettings(userId: number): Promise<AssistantSettings> {
  const rows = await db
    .select({ key: assistantUserPref.key, value: assistantUserPref.value })
    .from(assistantUserPref)
    .where(eq(assistantUserPref.user_id, userId));
  const out = { ...DEFAULTS };
  for (const r of rows) {
    if (r.key === "review_scripts" && typeof r.value === "boolean") out.review_scripts = r.value;
  }
  return out;
}

export async function setAssistantSettings(userId: number, changes: Partial<AssistantSettings>): Promise<AssistantSettings> {
  for (const key of KEYS) {
    const value = changes[key];
    if (typeof value !== "boolean") continue;
    await db
      .insert(assistantUserPref)
      .values({ user_id: userId, key, value })
      .onConflictDoUpdate({
        target: [assistantUserPref.user_id, assistantUserPref.key],
        set: { value, updated_at: sql`now()` },
      });
  }
  return assistantSettings(userId);
}

/** For tests: one user's settings gone. */
export async function clearAssistantSettings(userId: number): Promise<void> {
  await db.delete(assistantUserPref).where(and(eq(assistantUserPref.user_id, userId)));
}
