/**
 * The log of every write through MCP and its undo (Haus › Anlagen, stage 6).
 * A change keeps the state it left behind (`result`) and the state before
 * (`previous`, null when it created something). Undo puts the state before
 * back, or deletes what was created, through the module's own functions as
 * the user, and refuses when the target changed since: then somebody else's
 * edit would be lost.
 */

import { and, desc, eq } from "drizzle-orm";
import { APIError } from "encore.dev/api";
import db from "../db/database";
import { dbAll, dbFirst } from "../db/adapter";
import {
  homeParts,
  homeSystemGuides,
  homeSystemNotes,
  homeSystems,
  mcpChanges,
  meterReadings,
  users,
  type McpTargetKind,
} from "../db/schema";
import {
  deleteGuide,
  deleteItem,
  deleteNote,
  deleteSystem,
  guideStamp,
  itemState,
  updateGuide,
  updateItem,
  updateSystem,
} from "../home/systems.service";
import { deletePart, updatePart } from "../home/parts.service";
import { deleteMedia } from "../home/media.service";
import { currentPartState, currentSystemFields, itemFields, setPartFitted } from "../home/tools";
import { deleteMeter, meterStamp } from "../meter/meter.service";
import { deleteReading } from "../meter/readings.service";
import { sameValue } from "../lib/tool-kit";
import type { McpCaller } from "./tokens.service";

export interface ChangeInput {
  tool: string;
  kind: McpTargetKind;
  targetId: number;
  summary: string;
  previous: Record<string, unknown> | null;
  result: Record<string, unknown>;
}

export async function recordChange(caller: McpCaller, change: ChangeInput): Promise<number> {
  const [row] = await db
    .insert(mcpChanges)
    .values({
      user_id: caller.userId,
      token_id: caller.tokenId,
      client_name: caller.clientName,
      tool: change.tool,
      target_kind: change.kind,
      target_id: change.targetId,
      summary: change.summary,
      previous: change.previous,
      result: change.result,
    })
    .returning({ id: mcpChanges.id });
  return row!.id;
}

export interface ChangeDto {
  id: number;
  tokenId: number | null;
  clientName: string;
  tool: string;
  targetKind: McpTargetKind;
  targetId: number;
  summary: string;
  createdAt: string;
  undoneAt: string | null;
  /** Where the target is shown in the app; null once it is gone. */
  route: string | null;
}

function routeOf(kind: McpTargetKind, result: Record<string, unknown>, targetId: number): string | null {
  if (kind === "part") return `/haus/ersatzteile/${targetId}`;
  if (kind === "system") return `/haus/anlagen/${targetId}`;
  if (kind === "meter") return `/zaehler/${targetId}`;
  if (kind === "reading") return typeof result.meterId === "number" ? `/zaehler/${result.meterId}` : null;
  if (kind === "media" && typeof result.partId === "number") return `/haus/ersatzteile/${result.partId}`;
  return typeof result.systemId === "number" ? `/haus/anlagen/${result.systemId}` : null;
}

/** The user's MCP writes, newest first. */
export async function listChanges(userId: number, limit = 50): Promise<ChangeDto[]> {
  const rows = await dbAll<typeof mcpChanges.$inferSelect>(
    db
      .select()
      .from(mcpChanges)
      .where(eq(mcpChanges.user_id, userId))
      .orderBy(desc(mcpChanges.created_at), desc(mcpChanges.id))
      .limit(Math.min(Math.max(1, limit), 200)),
  );
  return rows.map((r) => ({
    id: r.id,
    tokenId: r.token_id,
    clientName: r.client_name,
    tool: r.tool,
    targetKind: r.target_kind,
    targetId: r.target_id,
    summary: r.summary,
    createdAt: r.created_at,
    undoneAt: r.undone_at,
    route: r.undone_at && r.previous === null ? null : routeOf(r.target_kind, r.result, r.target_id),
  }));
}

/** What undoing a change of this kind needs of the user's permissions. */
export const UNDO_PERMISSIONS: Record<McpTargetKind, string[]> = {
  note: ["module.home", "home.manage"],
  part: ["module.home", "home.manage"],
  guide: ["module.home", "home.manage"],
  system: ["module.home", "home.manage"],
  item: ["module.home", "home.manage"],
  media: ["module.home", "home.manage"],
  reading: ["module.meters", "meters.read_entry"],
  meter: ["module.meters", "meters.manage"],
};

function changedSince(by?: string | null): never {
  throw APIError.failedPrecondition(
    by ? `changed since by ${by}; nothing was undone` : "changed since; nothing was undone",
  );
}

/** Same instant, whatever text form the timestamp took on the way. */
function sameTime(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string" && Date.parse(a) === Date.parse(b);
}

export async function undoChange(userId: number, permissions: string[], changeId: number): Promise<void> {
  const change = await dbFirst<typeof mcpChanges.$inferSelect>(
    db.select().from(mcpChanges).where(and(eq(mcpChanges.id, changeId), eq(mcpChanges.user_id, userId))),
  );
  if (!change) throw APIError.notFound("change not found");
  if (change.undone_at) throw APIError.failedPrecondition("already undone");
  const missing = UNDO_PERMISSIONS[change.target_kind].filter((p) => !permissions.includes(p));
  if (missing.length) throw APIError.permissionDenied(`missing permission: ${missing.join(", ")}`);
  const result = change.result;
  const previous = change.previous;
  const id = change.target_id;

  switch (change.target_kind) {
    case "note": {
      const note = await dbFirst<{ updated_at: string; system_id: number }>(
        db.select({ updated_at: homeSystemNotes.updated_at, system_id: homeSystemNotes.system_id })
          .from(homeSystemNotes).where(eq(homeSystemNotes.id, id)),
      );
      if (!note) throw APIError.failedPrecondition("the note is gone already");
      if (!sameTime(note.updated_at, result.updatedAt)) changedSince();
      await deleteNote(userId, note.system_id, id);
      break;
    }
    case "reading": {
      const reading = await dbFirst<{ value: string; taken_at: string }>(
        db.select({ value: meterReadings.value, taken_at: meterReadings.taken_at })
          .from(meterReadings).where(eq(meterReadings.id, id)),
      );
      if (!reading) throw APIError.failedPrecondition("the reading is gone already");
      if (Number(reading.value) !== Number(result.value) || !sameTime(reading.taken_at, result.takenAt)) changedSince();
      await deleteReading(userId, permissions.includes("meters.manage"), id);
      break;
    }
    case "part": {
      const part = await dbFirst<{ updated_at: string }>(
        db.select({ updated_at: homeParts.updated_at }).from(homeParts).where(eq(homeParts.id, id)),
      );
      if (!part) throw APIError.failedPrecondition("the part is gone already");
      if (previous && "fields" in previous) {
        // update_part: its fields and systems as they were, unless changed since.
        const fields = previous.fields as Record<string, unknown>;
        const now = await currentPartState(userId, id, Object.keys(fields));
        if (!sameValue(now.fields, result.fields) || !sameValue(now.systems, result.systems)) changedSince();
        await updatePart(userId, id, fields);
        const before = new Set(previous.systems as number[]);
        const after = new Set(result.systems as number[]);
        for (const s of after) if (!before.has(s)) await setPartFitted(userId, s, id, false);
        for (const s of before) if (!after.has(s)) await setPartFitted(userId, s, id, true);
        break;
      }
      if (!sameTime(part.updated_at, result.updatedAt)) changedSince();
      if (previous === null) await deletePart(userId, id);
      else await updatePart(userId, id, { stock: (previous.stock as number | null) ?? null });
      break;
    }
    case "guide": {
      const guide = await dbFirst<{ updated_at: string; system_id: number; by: string | null }>(
        db.select({ updated_at: homeSystemGuides.updated_at, system_id: homeSystemGuides.system_id, by: users.name })
          .from(homeSystemGuides)
          .leftJoin(users, eq(users.id, homeSystemGuides.updated_by))
          .where(eq(homeSystemGuides.id, id)),
      );
      if (!guide) throw APIError.failedPrecondition("the guide is gone already");
      if (!sameTime(guide.updated_at, result.updatedAt)) changedSince(guide.by);
      // A guide the tool created goes; an appended one gets its text back.
      if (previous === null) await deleteGuide(userId, guide.system_id, id);
      else await updateGuide(userId, guide.system_id, id, { body: String(previous.body ?? "") });
      break;
    }
    case "system": {
      const system = await dbFirst<{ updated_at: string }>(
        db.select({ updated_at: homeSystems.updated_at }).from(homeSystems).where(eq(homeSystems.id, id)),
      );
      if (!system) throw APIError.failedPrecondition("the system is gone already");
      if (previous !== null) {
        // update_home_system: the fields it changed, unless changed since.
        const fields = previous.fields as Record<string, unknown>;
        const now = await currentSystemFields(userId, id, Object.keys(fields));
        if (!sameValue(now, result.fields)) changedSince();
        await updateSystem(userId, id, fields);
        break;
      }
      // Every guide, item and note touches the system, so this also sees
      // what was added to it since.
      if (!sameTime(system.updated_at, result.updatedAt)) changedSince();
      await deleteSystem(userId, id);
      break;
    }
    case "item": {
      const item = await itemState(id);
      if (!item) throw APIError.failedPrecondition("the item is gone already");
      if (previous === null) {
        if (!sameTime(item.updatedAt, result.updatedAt)) changedSince();
        await deleteItem(userId, item.systemId, id);
        break;
      }
      const fields = previous.fields as Record<string, unknown>;
      const now = Object.fromEntries(Object.keys(fields).map((k) => [k, (itemFields(item) as Record<string, unknown>)[k] ?? null]));
      if (!sameValue(now, result.fields)) changedSince();
      await updateItem(userId, item.systemId, id, fields);
      break;
    }
    case "meter": {
      const meter = await meterStamp(id);
      if (!meter) throw APIError.failedPrecondition("the meter is gone already");
      if (meter.readings > 0) throw APIError.failedPrecondition("the meter has readings since; nothing was undone");
      if (!sameTime(meter.updatedAt, result.updatedAt)) changedSince();
      await deleteMeter(userId, id);
      break;
    }
    case "media": {
      // A photo put into a guide comes out of it again, unless the guide changed since.
      if (typeof result.guideId === "number") {
        const guide = await guideStamp(result.guideId);
        if (guide) {
          if (!sameTime(guide.updatedAt, result.guideUpdatedAt)) changedSince(guide.by);
          await updateGuide(userId, guide.systemId, result.guideId, { body: String(previous?.body ?? "") });
        }
      }
      try {
        await deleteMedia(userId, id);
      } catch (err) {
        if (err instanceof APIError && err.code === "not_found") throw APIError.failedPrecondition("the photo is gone already");
        throw err;
      }
      break;
    }
  }
  await db.update(mcpChanges).set({ undone_at: new Date().toISOString() }).where(eq(mcpChanges.id, change.id));
}
