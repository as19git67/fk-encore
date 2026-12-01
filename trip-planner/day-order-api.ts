/**
 * "Reihenfolge vorschlagen" and breaks on a day of ideas (ideas plan,
 * stage 4).
 *
 * The order is written, not just proposed: the travellers asked for it,
 * and what they see on the day afterwards is it, with the estimated
 * times the plan read derives from it (`day-times.ts`). Nothing leaves
 * the day; the answer says by how much it overruns and which ideas
 * would make it fit, and the travellers take those off themselves.
 *
 * What is done or skipped stays where it is at the front: the order is
 * of what is still to come.
 */

import { api, APIError, type Query } from "encore.dev/api";
import { eq } from "drizzle-orm";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { tripPlanDays, tripPlans } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { blockStart, excursionIdOf } from "./excursions";
import { dayWalkOfStored } from "./day-walk";
import { lineOf, orderDay } from "./day-order";
import { frameOf, orderBreaksOf, orderStopOf, type DayBreak } from "./day-times";
import { leaveFrom } from "./extent";
import { recomputeDay } from "./move";
import { loadPlan, saveMovedDays, type StoredDay, type StoredLeg, type StoredPlan } from "./plan-store";
import type { CurrentBlock } from "./redistribute";
import { dayTripMode, type Coordinate, type TransportMode } from "./travel";
import { addDays } from "./leg-dates";
import { suggestDay, type DaySuggestion } from "./suggest-day";

export interface OrderTripDayRequest {
  planId: number;
  legIndex?: number;
  dayIndex: number;
  /**
   * "Neu ordnen" on the running day (reise-planen-und-unterwegs.md,
   * stage 5): the local minute of now. What is still open starts no
   * earlier than this; what is done stays where it is.
   */
  fromMinutes?: number;
  /**
   * Only these spots blocks, the rest of the day as it is: "Reihenfolge
   * vorschlagen" on one excursion, or on every destination of a chain
   * (`excursion:<id>`). Absent: every block of the day.
   */
  blockIds?: string[];
}

export interface OrderTripDayResponse {
  plan: StoredPlan;
  /** How far the day runs past its window in the new order; zero when it fits. */
  overrunMinutes: number;
  /**
   * The ideas whose removal would make it fit, "Wenn Zeit" before
   * "Will", by OSM reference. Never "Muss", never a booked visit.
   */
  toDrop: string[];
  /**
   * For each of `toDrop`, the other day it would go to — the first
   * with room on which it is open, as "+ Tag n" offers it
   * (`suggest-day.ts`); a null day means no other day is left.
   */
  elsewhere: DaySuggestion[];
}

export const orderTripDay = api(
  { expose: true, method: "POST", path: "/trip-planner/plans/:planId/days/:dayIndex/order", auth: true },
  async (req: OrderTripDayRequest): Promise<OrderTripDayResponse> => {
    const userId = requireUser();
    const { plan, leg, day } = await dayOf(req.planId, req.legIndex ?? 0, req.dayIndex, userId);
    if (!day.detailed) throw APIError.failedPrecondition("dieser Tag ist noch nicht ausgeplant");
    const fromMinutes = validMinute(req.fromMinutes);
    const only = req.blockIds === undefined ? undefined : new Set(req.blockIds);
    if (only) {
      if (only.size === 0) throw APIError.invalidArgument("blockIds must name at least one block");
      for (const id of only) {
        if (!day.blocks.some((b) => b.id === id && b.kind === "spots")) {
          throw APIError.notFound("dieser Tag hat keinen solchen Block für Orte");
        }
      }
    }

    const { blocks, overrunMinutes: overrun, toDrop } = orderBlocks(leg, day, day.blocks, fromMinutes, only);
    await saveMovedDays(plan.id, [{ day, blocks }]);

    const updated = await loadPlan(plan.id, userId);
    if (!updated) throw APIError.internal("plan vanished while ordering a day");
    return { plan: updated, overrunMinutes: overrun, toDrop, elsewhere: elsewhereOf(updated, leg, day, toDrop) };
  },
);

/**
 * The day's spots blocks in their best order, from what is past onward.
 * Shared by "Reihenfolge vorschlagen" and "Tag füllen", which orders the
 * day it fills. Nothing is written. With `only`, the other blocks keep
 * their order.
 *
 * An excursion's spots are ordered from its destination and towards
 * where the group goes after the last of them: the next destination of
 * its chain, or the quarters (Mock 18). That way is never on foot
 * (`dayTripMode`), like the way there.
 */
export function orderBlocks(
  leg: StoredLeg,
  day: StoredDay,
  blocks: readonly CurrentBlock[],
  fromMinutes: number | null,
  only?: ReadonlySet<string>,
): { blocks: CurrentBlock[]; overrunMinutes: number; toDrop: string[] } {
  const date = leg.startDate ? addDays(leg.startDate, day.dayIndex) : null;
  const walk = dayWalkOfStored(leg.anchor, day);
  let position: Coordinate = walk.start;
  let overrun = 0;
  const toDrop: string[] = [];
  const ordered: CurrentBlock[] = blocks.map((block, index) => {
    position = blockStart(block.id, index > 0 ? blocks[index - 1].id : null, position,
                          walk.home ?? walk.end, walk.places);
    const start = position;
    if (block.stops.length > 0) position = leaveFrom(block.stops[block.stops.length - 1]);
    // The frame is the stored block's: an inserted stop does not move it.
    const stored = day.blocks.find((b) => b.id === block.id);
    const frame = block.kind === "spots" && stored ? frameOf(stored, day.fixpoints) : null;
    if (!frame || (only && !only.has(block.id))) return { ...block, stops: [...block.stops] };

    const settled = block.stops.filter((s) => s.status !== "planned");
    const pending = block.stops.filter((s) => s.status === "planned");
    // Food is ordered like any spot (reise-planen-und-unterwegs.md,
    // stage 3); a table booked for eight is a pinned visit and comes
    // in through the tickets as a hard time, like the tower at 14:00.
    const open = pending;
    const breaks = orderBreaksOf(day.breaks, block.id);
    const base = {
      start,
      startMinutes: frame.window.startMinutes,
      endMinutes: frame.window.endMinutes,
      stops: [],
      mode: leg.mode,
      date,
      blocked: frame.blocked,
      end: excursionEnd(block.id, day, walk.home ?? walk.end, leg.mode),
    };
    // Where the line stands once what is past is past.
    const past = lineOf(base, settled.map((s) => orderStopOf(s, frame.tickets)), []);
    const from = settled.length > 0 ? leaveFrom(settled[settled.length - 1]) : start;
    const result = orderDay({
      ...base,
      start: from,
      startMinutes: fromMinutes === null ? past.endMinutes : Math.max(past.endMinutes, fromMinutes),
      stops: open.map((s) => orderStopOf(s, frame.tickets)),
      breaks: breaks.map((b) => ({ ...b, position: Math.max(0, b.position - settled.length) })),
    });
    overrun += result.overrunMinutes;
    toDrop.push(...result.toDrop);
    const byRef = new Map(open.map((s) => [s.osmRef, s]));
    return { ...block, stops: [...settled, ...result.order.map((ref) => byRef.get(ref)!)] };
  });

  recomputeDay(ordered, walk, leg.mode);
  return { blocks: ordered, overrunMinutes: overrun, toDrop };
}

/**
 * Where the group goes after the last spot of an excursion: on to the
 * excursion that goes on from it, else back to the quarters. Undefined
 * for a block at the quarters, whose line ends where it ends.
 */
export function excursionEnd(
  blockId: string,
  day: Pick<StoredDay, "excursions">,
  quarters: Coordinate,
  stayMode: TransportMode,
): { at: Coordinate; mode: TransportMode } | undefined {
  const id = excursionIdOf(blockId);
  if (id === null) return undefined;
  const next = (day.excursions ?? []).find((e) => e.from === id);
  return { at: next ? { lat: next.lat, lon: next.lon } : quarters, mode: dayTripMode(stayMode) };
}

/**
 * Make room in front of a booked visit: while the visit is reached too
 * late in the day's order, the last spot still to come in front of it
 * moves to just behind it. The rest keeps its order — this is not
 * "Reihenfolge vorschlagen", only the spot in the ticket's way steps
 * aside (Anton, 10.11.). Nothing is written; `moved` says whether
 * anything changed.
 */
export function fitAroundTicket(
  leg: StoredLeg,
  day: StoredDay,
  osmRef: string,
): { blocks: CurrentBlock[]; moved: string[] } {
  const date = leg.startDate ? addDays(leg.startDate, day.dayIndex) : null;
  const walk = dayWalkOfStored(leg.anchor, day);
  let position: Coordinate = walk.start;
  const moved: string[] = [];
  const blocks: CurrentBlock[] = day.blocks.map((block, index) => {
    position = blockStart(block.id, index > 0 ? day.blocks[index - 1].id : null, position,
                          walk.home ?? walk.end, walk.places);
    const start = position;
    if (block.stops.length > 0) position = leaveFrom(block.stops[block.stops.length - 1]);
    const frame = block.kind === "spots" ? frameOf(block, day.fixpoints) : null;
    if (!frame || !frame.tickets.has(osmRef) || !block.stops.some((s) => s.osmRef === osmRef)) {
      return { ...block, stops: [...block.stops] };
    }
    const input = {
      start,
      startMinutes: frame.window.startMinutes,
      endMinutes: frame.window.endMinutes,
      stops: [],
      mode: leg.mode,
      date,
      blocked: frame.blocked,
    };
    const breaks = orderBreaksOf(day.breaks, block.id);
    let stops = [...block.stops];
    for (let guard = 0; guard < block.stops.length; guard += 1) {
      const line = lineOf(input, stops.map((s) => orderStopOf(s, frame.tickets)), breaks);
      const entry = line.entries.find((e) => e.ref === osmRef);
      if (!entry || entry.lateMinutes <= 0) break;
      const at = stops.findIndex((s) => s.osmRef === osmRef);
      let before = -1;
      for (let i = at - 1; i >= 0; i -= 1) {
        if (stops[i].status === "planned" && !frame.tickets.has(stops[i].osmRef)) {
          before = i;
          break;
        }
      }
      if (before < 0) break;
      const [stop] = stops.splice(before, 1);
      stops.splice(stops.findIndex((s) => s.osmRef === osmRef) + 1, 0, stop);
      moved.push(stop.osmRef);
    }
    return { ...block, stops };
  });
  if (moved.length > 0) recomputeDay(blocks, walk, leg.mode);
  return { blocks, moved };
}

export interface AddTripBreakRequest {
  planId: number;
  legIndex?: number;
  dayIndex: number;
  /** "Mittag", "Kaffee" — what the break is for. */
  label: string;
  minutes: number;
  /** The spots block; the day's first one when absent. */
  blockId?: string;
  /** Where in the block's line, from zero; past the end or absent means last. */
  position?: number;
}

export interface TripBreakResponse {
  plan: StoredPlan;
}

/** More than this is not a break, it is the afternoon. */
export const MAX_BREAK_MINUTES = 240;

export const addTripBreak = api(
  { expose: true, method: "POST", path: "/trip-planner/plans/:planId/days/:dayIndex/breaks", auth: true },
  async (req: AddTripBreakRequest): Promise<TripBreakResponse> => {
    const userId = requireUser();
    const label = req.label.trim();
    if (label.length === 0 || label.length > 60) throw APIError.invalidArgument("label must be 1 to 60 characters");
    if (!Number.isInteger(req.minutes) || req.minutes < 5 || req.minutes > MAX_BREAK_MINUTES) {
      throw APIError.invalidArgument(`minutes must be a whole number from 5 to ${MAX_BREAK_MINUTES}`);
    }
    const { plan, day } = await dayOf(req.planId, req.legIndex ?? 0, req.dayIndex, userId);
    const block = req.blockId
      ? day.blocks.find((b) => b.id === req.blockId && b.kind === "spots")
      : day.blocks.find((b) => b.kind === "spots");
    if (!block) throw APIError.notFound("dieser Tag hat keinen solchen Block für Orte");

    const existing = day.breaks ?? [];
    const length = block.stops.length + existing.filter((b) => b.blockId === block.id).length;
    const position = Math.min(Math.max(0, req.position ?? length), length);
    // A break put in front of others pushes them one on, like a stop.
    const shifted = existing.map((b) => (b.blockId === block.id && b.position >= position ? { ...b, position: b.position + 1 } : b));
    const added: DayBreak = { id: crypto.randomUUID(), label, minutes: req.minutes, blockId: block.id, position };
    await writeBreaks(plan.id, day.id, [...shifted, added]);
    return { plan: await reload(plan.id, userId) };
  },
);

export interface RemoveTripBreakRequest {
  planId: number;
  legIndex?: Query<number>;
  dayIndex: number;
  breakId: string;
}

export const removeTripBreak = api(
  { expose: true, method: "DELETE", path: "/trip-planner/plans/:planId/days/:dayIndex/breaks/:breakId", auth: true },
  async (req: RemoveTripBreakRequest): Promise<TripBreakResponse> => {
    const userId = requireUser();
    const { plan, day } = await dayOf(req.planId, req.legIndex ?? 0, req.dayIndex, userId);
    const existing = day.breaks ?? [];
    const gone = existing.find((b) => b.id === req.breakId);
    if (!gone) throw APIError.notFound("diese Pause gibt es an diesem Tag nicht");
    const rest = existing
      .filter((b) => b.id !== gone.id)
      .map((b) => (b.blockId === gone.blockId && b.position > gone.position ? { ...b, position: b.position - 1 } : b));
    await writeBreaks(plan.id, day.id, rest);
    return { plan: await reload(plan.id, userId) };
  },
);

async function writeBreaks(planId: number, dayId: number, breaks: readonly DayBreak[]): Promise<void> {
  await db.update(tripPlanDays)
    .set({ breaks: breaks.map(({ id, label, minutes, blockId, position }) => ({ id, label, minutes, blockId, position })) })
    .where(eq(tripPlanDays.id, dayId));
  await db.update(tripPlans).set({ updated_at: new Date().toISOString() }).where(eq(tripPlans.id, planId));
}

async function dayOf(
  planId: number,
  legIndex: number,
  dayIndex: number,
  userId: number,
): Promise<{ plan: StoredPlan; leg: StoredLeg; day: StoredDay }> {
  const plan = await loadPlan(planId, userId);
  if (!plan) throw APIError.notFound("plan not found");
  const leg = plan.legs.find((l) => l.position === legIndex);
  if (!leg) throw APIError.notFound(`leg ${legIndex} not found in this plan`);
  const day = leg.days.find((d) => d.dayIndex === dayIndex);
  if (!day) throw APIError.notFound(`day ${dayIndex} not found in leg ${legIndex}`);
  return { plan, leg, day };
}

async function reload(planId: number, userId: number): Promise<StoredPlan> {
  const plan = await loadPlan(planId, userId);
  if (!plan) throw APIError.internal("plan vanished while changing a break");
  return plan;
}

/** A minute of the day, or null when none was sent. */
function validMinute(value: number | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value >= 24 * 60) {
    throw APIError.invalidArgument("fromMinutes must be a minute of the day");
  }
  return value;
}

/** Another day for each stop that does not fit, from the plan as it now reads. */
function elsewhereOf(plan: StoredPlan, leg: StoredLeg, day: StoredDay, refs: readonly string[]): DaySuggestion[] {
  if (refs.length === 0) return [];
  const now = plan.legs.find((l) => l.id === leg.id) ?? leg;
  const others = now.days.filter((d) => d.dayIndex !== day.dayIndex);
  const stops = new Map(day.blocks.flatMap((b) => b.stops).map((s) => [s.osmRef, s]));
  const today = new Date().toISOString().slice(0, 10);
  return refs.map((osmRef) => {
    const stop = stops.get(osmRef);
    return {
      osmRef,
      ...suggestDay(
        others,
        { dwellMinutes: stop?.dwellMinutes ?? 45, openingHours: stop?.openingHours ?? null },
        { startDate: now.startDate, today },
      ),
    };
  });
}

function requireUser(): number {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "photos.view");
  return parseInt(auth.userID, 10);
}
