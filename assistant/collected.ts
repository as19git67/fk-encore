/**
 * The collection of a conversation: what list tools put aside with `collect`
 * over many calls, for one card at the end. A loop over years or albums
 * ("for every album with Lena the 5 % best") gathers step by step without a
 * card per step; the write tool then takes everything with `from_collected`.
 * Putting aside changes nothing outside the chat, so it needs no card.
 */

import { and, count, eq, inArray } from "drizzle-orm";
import db from "../db/database";
import { assistantCollected } from "../db/schema";

export type CollectedType = "photo";

/** Ids written per insert. */
const INSERT_BATCH = 1000;

/** Adds ids to the collection; returns how many were new and the total now. */
export async function collect(conversationId: number, type: CollectedType, ids: number[]): Promise<{ added: number; total: number }> {
  const unique = [...new Set(ids)];
  let added = 0;
  for (let i = 0; i < unique.length; i += INSERT_BATCH) {
    const rows = await db
      .insert(assistantCollected)
      .values(unique.slice(i, i + INSERT_BATCH).map((item_id) => ({ conversation_id: conversationId, type, item_id })))
      .onConflictDoNothing()
      .returning({ id: assistantCollected.item_id });
    added += rows.length;
  }
  return { added, total: await collectedCount(conversationId, type) };
}

export async function collectedCount(conversationId: number, type: CollectedType): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(assistantCollected)
    .where(and(eq(assistantCollected.conversation_id, conversationId), eq(assistantCollected.type, type)));
  return Number(row?.n ?? 0);
}

/** Everything collected of a type, in the order it was put aside. */
export async function collectedIds(conversationId: number, type: CollectedType): Promise<number[]> {
  const rows = await db
    .select({ id: assistantCollected.item_id })
    .from(assistantCollected)
    .where(and(eq(assistantCollected.conversation_id, conversationId), eq(assistantCollected.type, type)))
    .orderBy(assistantCollected.collected_at, assistantCollected.item_id);
  return rows.map((r) => r.id);
}

/** Empties the collection, or takes out the given ids (what a card just wrote). */
export async function clearCollected(conversationId: number, type: CollectedType, ids?: number[]): Promise<void> {
  const scope = and(eq(assistantCollected.conversation_id, conversationId), eq(assistantCollected.type, type));
  if (!ids) {
    await db.delete(assistantCollected).where(scope);
    return;
  }
  for (let i = 0; i < ids.length; i += INSERT_BATCH) {
    await db.delete(assistantCollected).where(and(scope, inArray(assistantCollected.item_id, ids.slice(i, i + INSERT_BATCH))));
  }
}
