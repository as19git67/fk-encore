/**
 * The itinerary: a trip as one chain of stays and journeys
 * (documentation/plans/reiseverlauf.md, stage 1).
 *
 * Five endpoints used to write the same four columns — `POST /legs`,
 * `PATCH /legs/:i`, `POST /transits`, `PATCH /transits/:i` (all four
 * gone since stage 4) and `PATCH /settings` — and only one of them
 * moved the neighbours along. A city whose length changed left its journey where
 * it was, and the two drifted apart. Here every fact has one owner:
 *
 *   - a **stay** owns its place, its lodging, its length in days and
 *     its mode on site; no date, no time;
 *   - a **journey** owns its departure time, its arrival time, its mode
 *     and the nights on the way; no date;
 *   - the **trip** owns one date, its first day;
 *   - a stay may be **pinned** to its first day (`pinnedStart`): a
 *     booked hotel, a port of call. It stays there whatever changes
 *     before it, and the journey before it takes up the difference;
 *   - a journey may be **pinned** to its departure day as well: a
 *     ticket for a train or a flight. It keeps its day, its times and
 *     its nights; the stay before it ends on that day, and the stays
 *     after it follow from its arrival.
 *
 * Every other date is derived, deterministically, by `deriveFrames`:
 * a stay runs from the cursor over its days, the journey after it
 * leaves on that last day and arrives `nights` days later, and the next
 * stay starts there. The arrival day is shared, as §22.7 has always had
 * it. What the chain is written back as is exactly what the rest of the
 * planner already understands — `startDate` and `days` on the leg, a
 * `departure` fixpoint on the last day, `arriveMinutes` on the first,
 * and a transit leg for a journey that knows both of its times.
 */

import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { and, eq, inArray } from "drizzle-orm";
import db from "../db/database";
import { tripPlanOps, tripPlanPool } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { isJourneyDeparture, journeyDeparture } from "./aboard";
import { addDays, daysBetween, isCalendarDate } from "./leg-dates";
import { requireOrganiser } from "./plan-access";
import {
  insertLeg,
  loadPlan,
  removeLeg,
  replanPlan,
  setJourneyNotes,
  type JourneyNotes,
  setLegPositions,
  setLegsAwaitingRegion,
  updateLegFrames,
  updateLegPlace,
  updateTransitLeg,
  type CreateDayInput,
  type PlanHome,
  type StoredCandidate,
  type StoredLeg,
  type StoredPlan,
} from "./plan-store";
import {
  legRequestFromStored,
  planLegForTrip,
  validateMode,
  type DroppedBlockReport,
  type FixpointRequest,
  type LegRequest,
  type PendingRegionReport,
  type PlanResponse,
} from "./plans";
import { minutesOf } from "./transit-leg";
import { carryStops, type ReturnedIdea } from "./carry-stops";
import { isIdeasTrip } from "./ideas-mode";
import type { TransportMode } from "./travel";
import { zoneAt, zoneShiftMinutes } from "./time-zone";

/** Mirrors `plans.ts`: counted in stays, the journeys are free. */
const MAX_STAYS = 20;
/** Mirrors `plans.ts`: a stay longer than this is two stays. */
const MAX_STAY_DAYS = 14;
/** How long a note on a journey may be: a booking, not a diary. */
const MAX_JOURNEY_NOTE = 500;
/** A journey longer than this is a stay of its own. */
const MAX_JOURNEY_NIGHTS = 6;
/**
 * A ship is the exception: its sea days are its nights on the way
 * (reise-planen-und-unterwegs.md, "Cruises"), and a cruise before its
 * ports are put in is one long ship journey.
 */
const MAX_SHIP_NIGHTS = 30;
/** How many days of a newly added stay are planned down to spots (§4.3). */
const DEFAULT_DETAIL_DAYS = 2;

/**
 * One link of the chain. `kind` says which fields are read: a stay has
 * a place and days, a journey has times and nights. One type for both
 * rather than a union, so the request schema stays a plain object.
 */
export interface ItineraryItem {
  kind: "stay" | "journey";
  /**
   * The leg this item already is, when it is one: a stay keeps its
   * days, pool and votes across a move by keeping its id; a journey
   * keeps its row. Absent for a new item.
   */
  legId?: number;
  /** What to call it — the city, or the journey's own name. */
  title?: string | null;

  // Stay
  /** Where every day starts and ends. With `anchorRadiusM`, its centroid. */
  anchor?: { lat: number; lon: number };
  /** What the base is called — the hotel, not the city (§4.2). */
  anchorLabel?: string | null;
  /** Set while nothing is booked and the base is only a zone (§4.2). */
  anchorRadiusM?: number | null;
  /** How the group gets around on site; for a journey, how it travels. */
  mode?: TransportMode;
  /** How long the stay lasts. The departure day counts: three nights are four days. */
  days?: number;
  /** Search radius around the anchor; absent for the planner default. */
  radiusM?: number | null;
  /** The quarters travel along (§21.3): a cruise, a houseboat. */
  quartersAboard?: boolean;
  tenderPort?: boolean;
  /**
   * The stay's first day as YYYY-MM-DD when it is pinned there: it stays
   * on that day whatever changes before it, and the journey before it
   * gets as many nights as the gap holds. Null or absent: the stay
   * follows the chain. Not read on the first stay, whose first day is the
   * trip's own date, nor while the trip has no date.
   */
  pinnedStart?: string | null;

  // Journey
  /**
   * When it sets off, as "HH:MM"; null or absent while nobody knows.
   * On the last stay this is read too, when no journey leaves it: the
   * day ends with the departure, wherever the group goes from there.
   */
  departAt?: string | null;
  /**
   * When it arrives, as "HH:MM". On the first stay this is read too,
   * when no journey leads into it: how the group reached the first
   * city is not the plan's business, but when they get there is.
   */
  arriveAt?: string | null;
  /** Calendar days between setting off and arriving. Zero by default. */
  nights?: number;
  /** What to keep in mind on the way: the flight number, the seat. */
  note?: string | null;
  // A journey reads `pinnedStart` too: its departure day, when a ticket
  // fixes it. It needs both times, and keeps its nights; the stay
  // before it ends that day (its length follows), and the chain goes on
  // from the arrival. On a trip without a date it gives the trip one.
}

/** An item as the trip reads it back: with the dates the chain gives it. */
export interface ItineraryItemView extends ItineraryItem {
  /** First and last calendar day, or null while the trip has no date. */
  startDate: string | null;
  endDate: string | null;
  /**
   * A stay: the IANA zone at its anchor, which every time on its days is
   * read in. A journey: null. Derived from the coordinates on read.
   */
  timeZone: string | null;
  /**
   * A journey: how far the clock jumps between where it leaves and where
   * it arrives, in minutes ("+8 h" is 480); 0 within one zone, null when
   * either end has no zone. A stay: null.
   */
  zoneShiftMinutes: number | null;
}

export interface ItineraryResponse {
  planId: number;
  /** The one date of the trip: the first item's first day, or null. */
  startDate: string | null;
  /** Where the trip sets off from and returns to, or null while nobody said. */
  home: PlanHome | null;
  items: ItineraryItemView[];
}

export interface GetItineraryRequest {
  planId: number;
}

export const getTripItinerary = api(
  { expose: true, method: "GET", path: "/trip-planner/plans/:planId/itinerary", auth: true },
  async (req: GetItineraryRequest): Promise<ItineraryResponse> => {
    const userId = requireUser();
    const plan = await loadPlan(req.planId, userId);
    if (!plan) throw APIError.notFound("plan not found");
    return itineraryResponse(plan);
  },
);

export interface PutItineraryRequest {
  planId: number;
  /** The trip's first day as YYYY-MM-DD, or null to take the dates off. */
  startDate: string | null;
  /** The whole chain, stays and journeys alternating. */
  items: ItineraryItem[];
}

/**
 * Write the whole chain.
 *
 * Nothing is written before everything is planned and every refusal
 * has had its chance: a chain that fails half-way would leave a trip
 * with one city moved and its journey where it was — the very drift
 * this replaces.
 */
export const putTripItinerary = api(
  { expose: true, method: "PUT", path: "/trip-planner/plans/:planId/itinerary", auth: true },
  async (req: PutItineraryRequest): Promise<PlanResponse> => {
    const userId = requireUser();
    const plan = await loadPlan(req.planId, userId);
    if (!plan) throw APIError.notFound("plan not found");
    await requireOrganiser(req.planId, userId, "Den Reiseverlauf");

    const before = itineraryOf(plan);
    refuseMovedCruiseEnd(plan, before, { startDate: req.startDate, items: req.items });
    const { planned, rebuilt } = await applyChain(plan, { startDate: req.startDate, items: req.items });
    // A change that rebuilt days somebody had planned can be taken back
    // (plan, "Decisions taken": shortening a stay is allowed, with an
    // undo). One that only moved dates rebuilt nothing worth keeping.
    // A removed stay takes its ideas with it; they come back with the undo.
    const kept = new Set(req.items.map((item) => item.legId).filter((id) => id !== undefined));
    const removedStay = (leg: StoredLeg) => !kept.has(leg.id);
    const worthKeeping = rebuilt.filter((leg) => hasStops(leg) || (removedStay(leg) && leg.pool.length > 0));
    if (worthKeeping.length > 0) {
      await journalItineraryChange(plan.id, userId, {
        startDate: before.startDate,
        items: before.items,
        days: Object.fromEntries(worthKeeping.map((leg) => [String(leg.id), leg.days.map(dayInputOf)])),
        pools: Object.fromEntries(worthKeeping.filter(removedStay).map((leg) => [String(leg.id), leg.pool.map(ideaInputOf)])),
      }, changeSentence(plan, worthKeeping, req.items));
    }

    const updated = await loadPlan(req.planId, userId);
    if (!updated) throw APIError.internal("plan vanished while it was being written");
    return {
      plan: updated,
      droppedBlocks: planned.dropped,
      pendingRegions: planned.pending,
    };
  },
);

// MARK: - Taking a change back

/** The journal's name for a change of the itinerary (`trip_plan_ops.kind`). */
export const ITINERARY_OP = "itinerary";

/** The journal line an undo of an itinerary change leaves. */
export const ITINERARY_UNDO_OP = "itinerary-undo";

/**
 * What a change of the itinerary replaced, so it can be taken back:
 * the chain as it was, and the days of every stay the change rebuilt,
 * by the leg id those stays had then.
 */
export interface ItinerarySnapshot {
  startDate: string | null;
  items: ItineraryItem[];
  days: Record<string, CreateDayInput[]>;
  /** The ideas of the stays the change removed (older snapshots have none). */
  pools?: Record<string, ReturnedIdea[]>;
}

/**
 * Put the itinerary back the way a snapshot says, days included.
 *
 * The chain is written as any other change is, and then every stay the
 * snapshot knows gets its old days back instead of freshly planned
 * ones: the stops, their order, the fixed times and day trips, so the
 * undo is the trip it was and not a similar one (§6.3). A stay that
 * the change deleted comes back as a new leg with its old days; its
 * votes and notes went with the old row and do not return, which the
 * journal says. A split block comes back together.
 */
export async function restoreItinerary(plan: StoredPlan, snapshot: ItinerarySnapshot): Promise<void> {
  const existing = new Set(plan.legs.map((leg) => leg.id));
  const restore = new Map<ItineraryItem, Restored>();
  const items = snapshot.items.map((item) => {
    const days = item.legId === undefined ? undefined : snapshot.days[String(item.legId)];
    const pool = item.legId === undefined ? [] : snapshot.pools?.[String(item.legId)] ?? [];
    // A leg that no longer exists is a new one now.
    const copy: ItineraryItem = item.legId !== undefined && !existing.has(item.legId)
      ? { ...item, legId: undefined }
      : { ...item };
    if (days && copy.kind === "stay") restore.set(copy, { days, pool });
    return copy;
  });
  await applyChain(plan, { startDate: snapshot.startDate, items }, restore);
}

/** What an undo puts back on one stay: its days, and the ideas of a stay that was removed. */
interface Restored {
  days: CreateDayInput[];
  pool: ReturnedIdea[];
}

/** An idea of a removed stay, as the snapshot keeps it. */
function ideaInputOf(idea: StoredCandidate): ReturnedIdea {
  return {
    osmRef: idea.osmRef,
    name: idea.name,
    localName: idea.localName ?? null,
    wikipediaUrl: idea.wikipediaUrl ?? null,
    facadeAzimuth: idea.facadeAzimuth ?? null,
    kind: idea.kind ?? null,
    extent: idea.extent,
    lat: idea.lat,
    lon: idea.lon,
    category: idea.category,
    dwellMinutes: idea.dwellMinutes,
    score: idea.score,
    reasons: idea.reasons ?? [],
    origin: idea.origin,
    note: idea.note ?? null,
    sourceUrl: idea.sourceUrl ?? null,
    priority: idea.priority,
    openingHours: idea.openingHours ?? null,
  };
}

/** Whether somebody has a planned stop on this leg. */
function hasStops(leg: StoredLeg): boolean {
  return leg.days.some((day) => day.blocks.some((block) => block.stops.length > 0));
}

/** A stored day, as the input that writes it again. */
export function dayInputOf(day: StoredLeg["days"][number]): CreateDayInput {
  return {
    detailed: day.detailed,
    bufferReason: day.bufferReason ?? null,
    anchor: day.anchor
      ? {
        lat: day.anchor.lat,
        lon: day.anchor.lon,
        label: day.anchor.label,
        radiusM: day.anchor.radiusM,
        departMinutes: day.anchor.departMinutes,
        returnMinutes: day.anchor.returnMinutes,
        waterDetourM: day.anchor.waterDetourM,
        waterAround: day.anchor.waterAround ?? null,
      }
      : null,
    ...(day.excursions ? { excursions: day.excursions } : {}),
    fixpoints: day.fixpoints.map((fix) => ({
      id: fix.id,
      label: fix.label,
      kind: fix.kind,
      startMinutes: fix.startMinutes,
      durationMinutes: fix.durationMinutes,
      travelMinutes: fix.travelMinutes,
      bufferMinutes: fix.bufferMinutes,
      blockId: fix.blockId,
      spotRef: fix.spotRef,
      pinReason: fix.pinReason,
      lat: fix.lat,
      lon: fix.lon,
    })),
    blocks: day.blocks.map((block) => ({
      id: block.id,
      label: block.label,
      kind: block.kind,
      budgetMinutes: block.budgetMinutes,
      usedMinutes: block.usedMinutes,
      carriedInMinutes: block.carriedInMinutes,
      startMinutes: block.startMinutes ?? undefined,
      stops: block.stops.map((stop) => ({
        osmRef: stop.osmRef,
        name: stop.name,
        localName: stop.localName ?? null,
        wikipediaUrl: stop.wikipediaUrl ?? null,
        facadeAzimuth: stop.facadeAzimuth ?? null,
        kind: stop.kind ?? null,
        origin: stop.origin,
        extent: stop.extent,
        reasons: stop.reasons ?? [],
        lat: stop.lat,
        lon: stop.lon,
        category: stop.category,
        dwellMinutes: stop.dwellMinutes,
        score: stop.score,
        travelFromPrevious: stop.travelFromPrevious,
        pinned: stop.pinned,
        // What the idea is goes into the snapshot too: an undo that
        // puts the day back must not be the moment a Muss forgets it.
        status: stop.status,
        doneAt: stop.doneAt ?? null,
        note: stop.note ?? null,
        sourceUrl: stop.sourceUrl ?? null,
        priority: stop.priority,
        openingHours: stop.openingHours ?? null,
        placedBy: stop.placedBy,
      })),
    })),
  };
}

/** The journal line: which stays lost or changed their planned days. */
function changeSentence(plan: StoredPlan, rebuilt: readonly StoredLeg[], items: readonly ItineraryItem[]): string {
  const names = rebuilt.map((leg) => leg.title ?? `Aufenthalt ${leg.position + 1}`);
  const shortened = rebuilt.filter((leg) => {
    const now = items.find((item) => item.legId === leg.id);
    return now === undefined || (now.days ?? leg.days.length) < leg.days.length;
  });
  const list = names.length === 1 ? `„${names[0]}"` : names.map((n) => `„${n}"`).join(", ");
  if (shortened.length > 0) return `Reiseverlauf geändert, ${list} neu geplant (kürzer oder entfernt)`;
  return `Reiseverlauf geändert, ${list} neu geplant`;
}

async function journalItineraryChange(
  planId: number,
  userId: number,
  snapshot: ItinerarySnapshot,
  sentence: string,
): Promise<void> {
  await db.insert(tripPlanOps).values({
    plan_id: planId,
    client_op_id: `itinerary-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    kind: ITINERARY_OP,
    payload: { sentence },
    previous: snapshot,
    actor_id: userId,
  });
}

/**
 * Write a chain: derive the frames, plan what changed, write it. With
 * `restore`, the stays it names keep those days instead of new ones.
 * Returns the stays whose days were rebuilt or deleted, as they were.
 */
async function applyChain(
  plan: StoredPlan,
  chain: { startDate: string | null; items: readonly ItineraryItem[] },
  restore?: ReadonlyMap<ItineraryItem, Restored>,
): Promise<{ planned: Planned; rebuilt: StoredLeg[] }> {
  const frames = deriveFrames(chain, { home: plan.home !== null, homeLabel: plan.home?.label ?? "Zuhause" });
  const notes = journeyNotes(chain.items);
  const slots = resolveSlots(plan, frames);
  // The days to put back, by frame. Not by `frame.item`: a frame holds
  // a copy of its item (with its pin), so a lookup by the item the
  // snapshot named never matched, and an undo planned the stays afresh —
  // a removed stay came back without a single spot. There is one frame
  // per item, in order.
  const restoreOf = (frame: ItineraryFrame): Restored | undefined =>
    restore?.get(chain.items[frames.indexOf(frame)]);
  if (restore) {
    for (const slot of slots.slots) {
      const days = restoreOf(slot.frame);
      if (!days) continue;
      if (slot.existing && !slot.replan) refuseSettled(slot.existing, "zurückgesetzt");
      slot.replan = true;
    }
  }
  const planned = await planSlots(plan, slots);
  // On a trip of ideas every stop is somebody's choice: a stay planned
  // again keeps them on their days (`carry-stops.ts`).
  if (isIdeasTrip(plan.constraints)) {
    for (const [index, slot] of slots.slots.entries()) {
      const result = planned.legs.get(index);
      if (!result || !slot.replan || !slot.existing || restoreOf(slot.frame) !== undefined) continue;
      const carried = carryStops(slot.existing, result.leg.days, {
        anchor: result.leg.anchor,
        mode: result.leg.mode ?? slot.existing.mode,
      });
      result.leg = { ...result.leg, days: carried.days, pool: [...result.leg.pool, ...carried.back] };
    }
  }
  if (restore) {
    for (const [index, slot] of slots.slots.entries()) {
      const restoring = restoreOf(slot.frame);
      const result = planned.legs.get(index);
      if (!restoring || !result) continue;
      const days = restoring.days;
      // What was planned on the stay since that change stays planned:
      // the snapshot is the frame of then, not the spots of then. A spot
      // on a day now goes back onto its day as it is now (and not a
      // second time from the snapshot); one whose day the undo takes
      // away goes to the ideas (`carry-stops.ts`).
      const restored = slot.existing && isIdeasTrip(plan.constraints)
        ? carryStops(slot.existing, withoutStopsOf(days, slot.existing), {
          anchor: result.leg.anchor,
          mode: result.leg.mode ?? slot.existing.mode,
        })
        : { days, back: restoring.pool };
      const kept = new Set(restored.days.flatMap((day) => day.blocks.flatMap((block) => block.stops.map((stop) => stop.osmRef))));
      const pool = [...result.leg.pool, ...restored.back];
      result.leg = {
        ...result.leg,
        days: restored.days,
        pool: pool.filter((candidate, i) =>
          !kept.has(candidate.osmRef) && pool.findIndex((c) => c.osmRef === candidate.osmRef) === i),
      };
    }
  }
  await writeSlots(plan, slots, planned);
  await setJourneyNotes(plan.id, notes);
  if (restore) await dropPlannedFromManualPool(plan);

  const rebuilt = [
    ...slots.slots.filter((slot) => slot.replan && slot.existing?.kind === "stay").map((slot) => slot.existing as StoredLeg),
    ...slots.removed.filter((leg) => leg.kind === "stay"),
  ];
  return { planned, rebuilt };
}

/**
 * The snapshot's days without the spots that are on a day of the stay
 * now: those come back from the stay as it is, with their tick and
 * their notes, where they are now.
 */
export function withoutStopsOf(days: readonly CreateDayInput[], now: Pick<StoredLeg, "days">): CreateDayInput[] {
  const planned = new Set(now.days.flatMap((day) => day.blocks.flatMap((block) => block.stops.map((stop) => stop.osmRef))));
  return days.map((day) => ({
    ...day,
    blocks: day.blocks.map((block) => ({ ...block, stops: block.stops.filter((stop) => !planned.has(stop.osmRef)) })),
  }));
}

/**
 * A find somebody added by hand survives every re-plan in the pool;
 * once its old day is back, it is on the day and must not also wait in
 * the pool.
 */
async function dropPlannedFromManualPool(before: StoredPlan): Promise<void> {
  const plan = await loadPlan(before.id, before.ownerId);
  if (!plan) return;
  for (const leg of plan.legs) {
    const onDays = new Set(leg.days.flatMap((day) => day.blocks.flatMap((block) => block.stops.map((stop) => stop.osmRef))));
    const doubled = leg.pool.filter((candidate) => onDays.has(candidate.osmRef)).map((candidate) => candidate.osmRef);
    if (doubled.length === 0) continue;
    await db.delete(tripPlanPool).where(and(eq(tripPlanPool.leg_id, leg.id), inArray(tripPlanPool.osm_ref, doubled)));
  }
}

// MARK: - Reading the chain

/**
 * The stored legs, read back as the chain.
 *
 * A transit leg is a journey with both times. Two stays with nothing
 * between them get an implicit journey: its arrival is the next stay's
 * `arriveMinutes`, its departure the fixpoint `journeyDeparture` wrote
 * on the previous stay's last day, and its nights are the calendar gap
 * between the two — so a trip written before the chain existed reads
 * back with exactly the dates it has.
 */
export function itineraryOf(plan: Pick<StoredPlan, "legs" | "home">): {
  startDate: string | null;
  items: ItineraryItem[];
} {
  const legs = [...plan.legs].sort((a, b) => a.position - b.position);
  const items: ItineraryItem[] = [];
  let previousStay: StoredLeg | null = null;
  let pendingJourney: StoredLeg | null = null;

  for (const leg of legs) {
    if (leg.kind === "transit") {
      pendingJourney = leg;
      continue;
    }
    if (pendingJourney) {
      items.push(withNote(journeyFromTransit(pendingJourney), previousStay?.departureNote ?? leg.arrivalNote));
    } else if (previousStay) {
      items.push(withMode(withNote(implicitJourney(previousStay, leg), previousStay.departureNote), previousStay.departureMode));
    } else if (plan.home && (leg.arrivalNote || leg.arrivalMode)) {
      // The way there from home with its times open has no row; with a
      // note or a mode it is still a journey somebody said something on.
      items.push(withMode(withNote({
        kind: "journey",
        departAt: null,
        arriveAt: leg.arriveMinutes === null ? null : formatMinutes(leg.arriveMinutes),
        nights: 0,
      }, leg.arrivalNote), leg.arrivalMode));
    }
    items.push({
      kind: "stay",
      legId: leg.id,
      title: leg.title,
      anchor: leg.anchor,
      anchorLabel: leg.anchorLabel,
      anchorRadiusM: leg.anchorRadiusM,
      mode: leg.mode,
      days: Math.max(1, leg.days.length),
      radiusM: leg.radiusM,
      quartersAboard: leg.quartersAboard,
      tenderPort: leg.tenderPort,
      pinnedStart: previousStay && leg.startPinned && leg.startDate ? leg.startDate : null,
      // The first stay keeps its own arrival only while no journey
      // leads into it; afterwards the journey owns that time.
      arriveAt: items.length === 0 && leg.arriveMinutes !== null ? formatMinutes(leg.arriveMinutes) : undefined,
    });
    previousStay = leg;
    pendingJourney = null;
  }
  if (pendingJourney) {
    items.push(withNote(journeyFromTransit(pendingJourney), previousStay?.departureNote));
  } else if (plan.home && previousStay && (previousStay.departureNote || previousStay.departureMode)) {
    const departure = journeyDepartureOf(previousStay);
    items.push(withMode(withNote({
      kind: "journey",
      departAt: departure === null ? null : formatMinutes(departure.startMinutes),
      arriveAt: null,
      nights: 0,
    }, previousStay.departureNote), previousStay.departureMode));
  } else if (!plan.home && previousStay) {
    // Without home the last stay owns its departure: the day ends there.
    const departure = journeyDepartureOf(previousStay);
    const last = items[items.length - 1];
    if (departure !== null && last?.kind === "stay") last.departAt = formatMinutes(departure.startMinutes);
  }

  return { startDate: legs[0]?.startDate ?? null, items };
}

function withNote(item: ItineraryItem, note: string | null | undefined): ItineraryItem {
  return note ? { ...item, note } : item;
}

function withMode(item: ItineraryItem, mode: TransportMode | null | undefined): ItineraryItem {
  return mode ? { ...item, mode } : item;
}

/**
 * The notes and modes of the chain's journeys, one entry per stay in
 * order: the journey that leaves the stay, and on the first stay the
 * way there from home (`setJourneyNotes`). The mode is kept here as
 * well because a journey with its times open has no row of its own.
 */
export function journeyNotes(items: readonly ItineraryItem[]): JourneyNotes[] {
  const notes: JourneyNotes[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind !== "stay") continue;
    const before = items[index - 1];
    const after = items[index + 1];
    const first = notes.length === 0;
    notes.push({
      departure: after ? noteOf(after.note, index + 1) : null,
      arrival: first && before ? noteOf(before.note, index - 1) : null,
      departureMode: after?.mode == null ? null : validateMode(after.mode),
      arrivalMode: first && before?.mode != null ? validateMode(before.mode) : null,
    });
  }
  return notes;
}

function noteOf(value: string | null | undefined, index: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw APIError.invalidArgument(`items[${index}].note must be text`);
  const note = value.trim();
  if (note.length > MAX_JOURNEY_NOTE) {
    throw APIError.invalidArgument(`items[${index}].note: höchstens ${MAX_JOURNEY_NOTE} Zeichen`);
  }
  return note || null;
}

function journeyFromTransit(leg: StoredLeg): ItineraryItem {
  return {
    kind: "journey",
    legId: leg.id,
    title: leg.title,
    departAt: leg.departMinutes === null ? null : formatMinutes(leg.departMinutes),
    arriveAt: leg.endMinutes === null ? null : formatMinutes(leg.endMinutes),
    nights: Math.max(0, leg.days.length - 1),
    mode: leg.mode,
    pinnedStart: leg.startPinned && leg.startDate ? leg.startDate : null,
  };
}

function implicitJourney(previous: StoredLeg, next: StoredLeg): ItineraryItem {
  const departure = journeyDepartureOf(previous);
  const nights = previous.startDate && next.startDate
    ? Math.max(0, daysBetween(addDays(previous.startDate, Math.max(1, previous.days.length) - 1), next.startDate))
    : 0;
  return {
    kind: "journey",
    departAt: departure === null ? null : formatMinutes(departure.startMinutes),
    arriveAt: next.arriveMinutes === null ? null : formatMinutes(next.arriveMinutes),
    nights,
  };
}

/** The departure a journey wrote on this stay's last day, if any. */
function journeyDepartureOf(leg: StoredLeg): { startMinutes: number; label: string } | null {
  const lastDay = leg.days.find((d) => d.dayIndex === leg.days.length - 1);
  const fix = lastDay?.fixpoints.find((f) => isJourneyDeparture(f, leg.anchor));
  return fix ? { startMinutes: fix.startMinutes, label: fix.label } : null;
}

export function itineraryResponse(plan: StoredPlan): ItineraryResponse {
  const chain = itineraryOf(plan);
  const frames = deriveFrames(chain, { home: plan.home !== null, homeLabel: plan.home?.label ?? "Zuhause" });
  const zones = chain.items.map((item) => (item.kind === "stay" ? zoneAt(item.anchor) : null));
  const homeZone = zoneAt(plan.home);
  return {
    planId: plan.id,
    startDate: chain.startDate,
    home: plan.home,
    items: chain.items.map((item, index) => {
      const frame = frames[index];
      let zoneShift: number | null = null;
      if (frame.kind === "journey") {
        const from = frame.from === null ? homeZone : zones[frame.from];
        const to = frame.to === null ? homeZone : zones[frame.to];
        zoneShift = zoneShiftMinutes(from, to, frame.endDate);
      }
      return {
        ...frame.item,
        startDate: frame.startDate,
        endDate: frame.endDate,
        timeZone: zones[index],
        zoneShiftMinutes: zoneShift,
      };
    }),
  };
}

// MARK: - Deriving the frames

/** A stay, with everything the chain decides for it. */
export interface StayFrame {
  kind: "stay";
  item: ItineraryItem;
  startDate: string | null;
  endDate: string | null;
  days: number;
  /** When the group gets there: the journey before, or the stay's own. */
  arriveMinutes: number | null;
  /**
   * The departure on its last day, when the journey after knows it, or
   * the last stay's own; `nextTitle` is null when no journey follows.
   */
  departure: { at: string; nextTitle: string | null } | null;
  /** Its first day is pinned (`pinnedStart`) and was kept. */
  pinned: boolean;
}

/** A journey, with everything the chain decides for it. */
export interface JourneyFrame {
  kind: "journey";
  item: ItineraryItem;
  startDate: string | null;
  endDate: string | null;
  /** nights + 1: the days the transit leg spans. */
  days: number;
  departMinutes: number | null;
  endMinutes: number | null;
  /** Both times known: this journey is a transit leg of its own. */
  timed: boolean;
  /** Its departure day is pinned (`pinnedStart`), by a ticket. */
  pinned: boolean;
  /** Index of the stay it leaves, or null for home. */
  from: number | null;
  /** Index of the stay it reaches, or null for home. */
  to: number | null;
}

export type ItineraryFrame = StayFrame | JourneyFrame;

/**
 * What the chain says about every item: pure, and the same answer for
 * the same chain every time. Refuses a chain that is not one — two
 * stays side by side, a journey from nowhere, a stay without days.
 */
export function deriveFrames(
  chain: { startDate: string | null; items: readonly ItineraryItem[] },
  options: { home: boolean; homeLabel: string },
): ItineraryFrame[] {
  const items = chain.items;
  if (chain.startDate !== null && !isCalendarDate(chain.startDate)) {
    throw APIError.invalidArgument(`startDate must be YYYY-MM-DD, got '${chain.startDate}'`);
  }
  if (!items.some((i) => i.kind === "stay")) {
    throw APIError.invalidArgument("eine Reise hat mindestens einen Aufenthalt");
  }
  for (const [index, item] of items.entries()) {
    if (item.kind !== "stay" && item.kind !== "journey") {
      throw APIError.invalidArgument(`items[${index}].kind must be stay or journey`);
    }
    const previous = items[index - 1];
    if (previous && previous.kind === item.kind) {
      throw APIError.invalidArgument(
        item.kind === "stay"
          ? `items[${index}]: zwischen zwei Aufenthalten steht eine Weiterreise`
          : `items[${index}]: zwei Weiterreisen hintereinander — dazwischen fehlt der Aufenthalt`,
      );
    }
  }
  if ((items[0].kind === "journey" || items[items.length - 1].kind === "journey") && !options.home) {
    throw APIError.invalidArgument(
      "für die Anreise und die Heimreise muss die Reise wissen, wo Zuhause ist",
    );
  }

  const frames: ItineraryFrame[] = [];
  const firstStay = items.findIndex((i) => i.kind === "stay");
  // A ticket on a trip without a date gives the trip its date.
  let cursor = chain.startDate ?? startFromJourneyPin(items);
  for (const [index, item] of items.entries()) {
    if (item.kind === "stay") {
      const days = validateStayDays(item.days, index);
      if (!item.anchor) throw APIError.invalidArgument(`items[${index}]: ein Aufenthalt braucht einen Ort`);
      const before = items[index - 1];
      const after = items[index + 1];
      const pin = index === firstStay ? null : pinnedStartOf(item, index);
      const pinned = pin !== null && cursor !== null && before?.kind === "journey";
      const ticketBefore = frames.at(-1)?.kind === "journey" && (frames.at(-1) as JourneyFrame).pinned;
      if (pinned && ticketBefore) {
        // A ticket brings the group on its own day; a pinned stay
        // after it has to be that day, the journey cannot stretch.
        if (pin !== cursor) {
          throw APIError.failedPrecondition(
            `„${stayTitle(item, index, options.homeLabel)}" ist auf den ${germanDate(pin)} festgelegt, `
              + `${journeyName(items, index - 1, options.homeLabel)} hat aber einen festen Termin und kommt am `
              + `${germanDate(cursor as string)} an. Einen der beiden Termine lösen.`,
          );
        }
      } else if (pinned) {
        cursor = settleBeforePin(frames, items, index, pin, options.homeLabel);
      }
      const arriveMinutes = before
        ? timeOf(before.arriveAt, `items[${index - 1}].arriveAt`)
        : timeOf(item.arriveAt, `items[${index}].arriveAt`);
      // The last stay keeps its own departure only while no journey
      // leaves it; with home the way home owns that time.
      const departAt = after
        ? timeOf(after.departAt, `items[${index + 1}].departAt`)
        : timeOf(item.departAt, `items[${index}].departAt`);
      const endDate = cursor ? addDays(cursor, days - 1) : null;
      frames.push({
        kind: "stay",
        // A port between two ship journeys sleeps aboard whether or not
        // anybody said so: there is no hotel between two nights at sea.
        item: {
          ...item,
          ...(betweenShips(before, after) ? { quartersAboard: true } : {}),
          pinnedStart: pinned ? pin : null,
        },
        startDate: cursor,
        endDate,
        days,
        arriveMinutes,
        departure: departAt === null
          ? null
          : after
            ? { at: formatMinutes(departAt), nextTitle: stayTitle(items[index + 2], index + 2, options.homeLabel) }
            : { at: formatMinutes(departAt), nextTitle: null },
        pinned,
      });
      cursor = endDate;
    } else {
      const nights = validateNights(item.nights, index, item.mode);
      const departMinutes = timeOf(item.departAt, `items[${index}].departAt`);
      const endMinutes = timeOf(item.arriveAt, `items[${index}].arriveAt`);
      if (nights === 0 && departMinutes !== null && endMinutes !== null && endMinutes <= departMinutes) {
        throw APIError.invalidArgument(`items[${index}]: die Ankunft muss nach der Abfahrt liegen`);
      }
      const pin = journeyPinOf(item, index);
      if (pin !== null) {
        if (departMinutes === null || endMinutes === null) {
          throw APIError.invalidArgument(`items[${index}]: ein fester Termin braucht Abfahrt und Ankunft`);
        }
        cursor = frames.at(-1)?.kind === "stay"
          ? settleBeforeJourneyPin(frames, items, index, pin, options.homeLabel)
          : pin;
      }
      const endDate = cursor ? addDays(cursor, nights) : null;
      frames.push({
        kind: "journey",
        item: { ...item, pinnedStart: pin },
        startDate: cursor,
        endDate,
        days: nights + 1,
        departMinutes,
        endMinutes,
        timed: departMinutes !== null && endMinutes !== null,
        pinned: pin !== null,
        from: index === 0 ? null : index - 1,
        to: index === items.length - 1 ? null : index + 1,
      });
      cursor = endDate;
    }
  }
  return frames;
}

function pinnedStartOf(item: ItineraryItem, index: number): string | null {
  const pin = item.pinnedStart;
  if (pin === undefined || pin === null) return null;
  if (!isCalendarDate(pin)) {
    throw APIError.invalidArgument(`items[${index}].pinnedStart must be YYYY-MM-DD, got '${pin}'`);
  }
  return pin;
}

function journeyPinOf(item: ItineraryItem, index: number): string | null {
  const pin = item.pinnedStart;
  if (pin === undefined || pin === null) return null;
  if (!isCalendarDate(pin)) {
    throw APIError.invalidArgument(`items[${index}].pinnedStart must be YYYY-MM-DD, got '${pin}'`);
  }
  return pin;
}

/**
 * The trip's first day, counted back from the first journey with a
 * ticket, for a trip that has no date yet; null without one.
 */
function startFromJourneyPin(items: readonly ItineraryItem[]): string | null {
  let offset = 0;
  for (const [index, item] of items.entries()) {
    if (item.kind === "journey") {
      const pin = journeyPinOf(item, index);
      if (pin !== null) return addDays(pin, -offset);
      offset += Math.max(0, item.nights ?? 0);
    } else {
      offset += Math.max(1, item.days ?? 1) - 1;
    }
  }
  return null;
}

/**
 * A journey with a ticket keeps its departure day: the stay before it —
 * already derived, the last frame — ends that day, and its length
 * follows. A ticket before the stay has begun, or one that would make
 * the stay longer than a stay may be, is refused with what to do about
 * it. Answers the departure day, where the journey starts.
 */
function settleBeforeJourneyPin(
  frames: ItineraryFrame[],
  items: readonly ItineraryItem[],
  index: number,
  pin: string,
  homeLabel: string,
): string {
  const stay = frames[frames.length - 1] as StayFrame;
  if (stay.startDate === null) return pin;
  const days = daysBetween(stay.startDate, pin) + 1;
  const name = stayTitle(items[index - 1], index - 1, homeLabel);
  const journey = journeyName(items, index, homeLabel);
  if (days < 1) {
    throw APIError.failedPrecondition(
      `${capitalised(journey)} hat einen festen Termin am ${germanDate(pin)}, aber „${name}" beginnt erst am `
        + `${germanDate(stay.startDate)}. Davor kürzen, „${name}" lösen oder den Termin ändern.`,
    );
  }
  if (days > MAX_STAY_DAYS) {
    throw APIError.failedPrecondition(
      `${capitalised(journey)} hat einen festen Termin am ${germanDate(pin)}; „${name}" müsste dafür ${days} Tage `
        + `dauern, ein Aufenthalt hat höchstens ${MAX_STAY_DAYS}. Einen Aufenthalt einfügen oder den Termin ändern.`,
    );
  }
  frames[frames.length - 1] = { ...stay, days, endDate: pin, item: { ...stay.item, days } };
  return pin;
}

/** "die Anreise", "die Heimreise", "die Weiterreise nach Zweiter Ort". */
function journeyName(items: readonly ItineraryItem[], index: number, homeLabel: string): string {
  if (index === 0) return "die Anreise";
  if (index === items.length - 1) return "die Heimreise";
  return `die Weiterreise nach „${stayTitle(items[index + 1], index + 1, homeLabel)}"`;
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A pinned stay keeps its first day: the journey before it — already
 * derived, the last frame — gets the nights the gap holds. A gap that
 * runs backwards means the stays overlap; one longer than a journey
 * may last means there are days nobody planned. Both are refused with
 * what to do about them, never written. Answers the pinned day, where
 * the chain goes on.
 */
function settleBeforePin(
  frames: ItineraryFrame[],
  items: readonly ItineraryItem[],
  index: number,
  pin: string,
  homeLabel: string,
): string {
  const journey = frames[frames.length - 1] as JourneyFrame;
  const from = journey.startDate as string;
  const nights = daysBetween(from, pin);
  const title = stayTitle(items[index], index, homeLabel);
  const previous = stayTitle(items[index - 2], index - 2, homeLabel);
  if (nights < 0) {
    const over = -nights;
    throw APIError.failedPrecondition(
      `„${title}" ist auf den ${germanDate(pin)} festgelegt, aber „${previous}" endet erst am `
        + `${germanDate(from)} — ${over === 1 ? "ein Tag" : `${over} Tage`} zu viel. `
        + `Davor kürzen oder „${title}" lösen.`,
    );
  }
  const max = journey.item.mode === "ship" ? MAX_SHIP_NIGHTS : MAX_JOURNEY_NIGHTS;
  if (nights > max) {
    throw APIError.failedPrecondition(
      `Zwischen „${previous}" und „${title}" (festgelegt auf den ${germanDate(pin)}) liegen ${nights} Nächte; `
        + `eine Weiterreise trägt höchstens ${max}. Einen Aufenthalt einfügen, „${previous}" verlängern `
        + `oder „${title}" lösen.`,
    );
  }
  if (nights === 0 && journey.departMinutes !== null && journey.endMinutes !== null
    && journey.endMinutes <= journey.departMinutes) {
    throw APIError.invalidArgument(`items[${index - 1}]: die Ankunft muss nach der Abfahrt liegen`);
  }
  frames[frames.length - 1] = { ...journey, item: { ...journey.item, nights }, endDate: pin, days: nights + 1 };
  return pin;
}

/**
 * A port added into a cruise keeps the end of the trip where it was: the
 * ship docks at home on its own date, whatever ports lie between. The
 * nights of the journey it was added into are split between the two
 * halves; a chain whose halves do not add up moves the end, and that is
 * refused with the port named, not written.
 */
export function refuseMovedCruiseEnd(
  plan: Pick<StoredPlan, "home">,
  before: { startDate: string | null; items: readonly ItineraryItem[] },
  after: { startDate: string | null; items: readonly ItineraryItem[] },
): void {
  const items = after.items;
  const added = items.findIndex((item, index) =>
    item.kind === "stay" && item.legId === undefined && betweenShips(items[index - 1], items[index + 1]));
  if (added === -1 || before.items.length === 0) return;
  const options = { home: plan.home !== null, homeLabel: "Zuhause" };
  const oldEnd = deriveFrames(before, options).at(-1)?.endDate ?? null;
  const newEnd = deriveFrames(after, options).at(-1)?.endDate ?? null;
  if (oldEnd === null || newEnd === null || oldEnd === newEnd) return;
  const name = stayTitle(items[added], added, "Zuhause");
  throw APIError.failedPrecondition(
    `„${name}“ verschiebt das Ende der Reise vom ${germanDate(oldEnd)} auf den ${germanDate(newEnd)} — ` +
      "die Nächte der Schiffsfahrt müssen sich auf beide Hälften verteilen",
  );
}

/** "2026-09-09" as "9.9.2026". */
function germanDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d}.${m}.${y}`;
}

/** Both neighbours are journeys by ship: the stay is a port of a cruise. */
export function betweenShips(before: ItineraryItem | undefined, after: ItineraryItem | undefined): boolean {
  return before?.kind === "journey" && after?.kind === "journey" && before.mode === "ship" && after.mode === "ship";
}

function stayTitle(item: ItineraryItem | undefined, index: number, homeLabel: string): string {
  if (!item) return homeLabel;
  return item.title?.trim() || item.anchorLabel?.trim() || `Aufenthalt ${index + 1}`;
}

function validateStayDays(days: number | undefined, index: number): number {
  if (days === undefined || !Number.isInteger(days) || days < 1) {
    throw APIError.invalidArgument(`items[${index}].days must be a whole number of at least 1`);
  }
  if (days > MAX_STAY_DAYS) {
    throw APIError.invalidArgument(`items[${index}].days may be at most ${MAX_STAY_DAYS}`);
  }
  return days;
}

function validateNights(nights: number | undefined, index: number, mode?: string | null): number {
  if (nights === undefined) return 0;
  if (!Number.isInteger(nights) || nights < 0) {
    throw APIError.invalidArgument(`items[${index}].nights must be a whole number of at least 0`);
  }
  const max = mode === "ship" ? MAX_SHIP_NIGHTS : MAX_JOURNEY_NIGHTS;
  if (nights > max) {
    throw APIError.invalidArgument(
      mode === "ship"
        ? `eine Schiffsfahrt hat höchstens ${max} Nächte — mehr ist eine eigene Reise`
        : `eine Weiterreise dauert höchstens ${max + 1} Tage — länger ist es ein eigener Aufenthalt`,
    );
  }
  return nights;
}

function timeOf(text: string | null | undefined, label: string): number | null {
  if (text === null || text === undefined) return null;
  const minutes = minutesOf(text);
  if (minutes === null) throw APIError.invalidArgument(`${label} must be HH:MM, got '${text}'`);
  return minutes;
}

/** Minutes past midnight back to the "HH:MM" the request types use. */
function formatMinutes(minutes: number): string {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// MARK: - Matching the chain to the stored legs

/** One leg the plan will have, in order: a stay, or a journey with both times. */
interface Slot {
  frame: ItineraryFrame;
  /** The row it already is, or null for a new leg. */
  existing: StoredLeg | null;
  /** Whether its days are planned again; a new leg always is. */
  replan: boolean;
  request: LegRequest;
}

interface Resolved {
  slots: Slot[];
  removed: StoredLeg[];
}

function resolveSlots(plan: StoredPlan, frames: readonly ItineraryFrame[]): Resolved {
  const stays = frames.filter((f): f is StayFrame => f.kind === "stay");
  if (stays.length > MAX_STAYS) {
    throw APIError.failedPrecondition(
      `eine Reise hat höchstens ${MAX_STAYS} Aufenthalte — das ist ein Leben, keine Reise`,
    );
  }
  const byId = new Map(plan.legs.map((l) => [l.id, l]));
  const seen = new Set<number>();
  const existingOf = (frame: ItineraryFrame, kind: StoredLeg["kind"]): StoredLeg | null => {
    const id = frame.item.legId;
    if (id === undefined) return null;
    const leg = byId.get(id);
    if (!leg || leg.kind !== kind) {
      throw APIError.invalidArgument(`legId ${id} ist ${kind === "stay" ? "kein Aufenthalt" : "keine Weiterreise"} dieser Reise`);
    }
    if (seen.has(id)) throw APIError.invalidArgument(`legId ${id} kommt zweimal vor`);
    seen.add(id);
    return leg;
  };

  const homeLabel = plan.home?.label ?? "Zuhause";
  const slots: Slot[] = [];
  for (const frame of frames) {
    if (frame.kind === "stay") {
      const existing = existingOf(frame, "stay");
      const request = stayRequest(frame, existing);
      slots.push({ frame, existing, request, replan: existing === null || stayReplans(frame, existing, request) });
    } else {
      // A journey without both of its times writes only onto its
      // neighbours; its row, if it had one, goes.
      const existing = existingOf(frame, "transit");
      if (!frame.timed) continue;
      const request = journeyRequest(frame, frames, plan.home, homeLabel);
      slots.push({ frame, existing, request, replan: existing === null || journeyReplans(frame, existing, request) });
    }
  }
  const removed = plan.legs.filter((l) => !slots.some((s) => s.existing?.id === l.id));

  // Nothing here touches a day somebody has begun (§6.2).
  for (const leg of removed) refuseSettled(leg, "gelöscht");
  for (const slot of slots) {
    if (slot.existing && slot.replan) refuseSettled(slot.existing, "neu geplant");
  }
  return { slots, removed };
}

/** The stay as it will be, in the shape `planLeg` takes. */
function stayRequest(frame: StayFrame, existing: StoredLeg | null): LegRequest {
  const item = frame.item;
  const anchor = item.anchor as { lat: number; lon: number };
  const base: Partial<LegRequest> = existing ? legRequestFromStored(existing) : {};
  const quartersAboard = item.quartersAboard ?? existing?.quartersAboard ?? false;
  const tenderPort = item.tenderPort ?? existing?.tenderPort ?? false;
  const lastDay = frame.days - 1;
  const departure: FixpointRequest[] = frame.departure
    ? [journeyDeparture({ anchor, quartersAboard, tenderPort }, frame.departure.nextTitle, frame.departure.at, lastDay)]
    : [];
  return {
    ...base,
    title: (item.title === undefined ? existing?.title : item.title?.trim() || null) ?? undefined,
    anchor,
    anchorLabel: (item.anchorLabel === undefined ? existing?.anchorLabel : item.anchorLabel?.trim() || null) ?? undefined,
    anchorRadiusM: (item.anchorRadiusM === undefined ? existing?.anchorRadiusM : item.anchorRadiusM) ?? undefined,
    mode: validateMode(item.mode ?? existing?.mode),
    quartersAboard,
    tenderPort,
    days: frame.days,
    radiusM: (item.radiusM === undefined ? existing?.radiusM : item.radiusM) ?? undefined,
    startDate: frame.startDate ?? undefined,
    transfer: frame.arriveMinutes === null ? undefined : { arriveAt: formatMinutes(frame.arriveMinutes) },
    // Fixpoints belong to days a stay still has, and the one departure
    // a journey writes is written again from the chain, never kept.
    fixpoints: [
      ...(base.fixpoints ?? []).filter((f) => f.dayIndex < frame.days && !(existing && isJourneyDeparture(f, existing.anchor))),
      ...departure,
    ],
    dayAnchors: (base.dayAnchors ?? []).filter((a) => a.dayIndex < frame.days),
    excursions: (base.excursions ?? []).filter((e) => e.dayIndex < frame.days),
  };
}

/**
 * Does this change what the stay's days can hold? Moving the anchor,
 * the mode, the length, the radius, the arrival or the departure does;
 * a new date or a new name does not (§4.4).
 */
function stayReplans(frame: StayFrame, existing: StoredLeg, request: LegRequest): boolean {
  const anchor = request.anchor;
  if (anchor.lat !== existing.anchor.lat || anchor.lon !== existing.anchor.lon) return true;
  if ((request.anchorRadiusM ?? null) !== existing.anchorRadiusM) return true;
  if (request.mode !== existing.mode) return true;
  if (frame.days !== existing.days.length) return true;
  if ((request.radiusM ?? null) !== existing.radiusM) return true;
  if (frame.arriveMinutes !== existing.arriveMinutes) return true;
  // The departure is compared by time and by name: "Weiterreise nach"
  // names the stay it goes to, and that stay may be another one now.
  const stored = journeyDepartureOf(existing);
  const wanted = request.fixpoints?.find((f) => f.kind === "departure" && isJourneyDeparture(f, anchor)) ?? null;
  if ((stored?.startMinutes ?? null) !== (wanted ? minutesOf(wanted.at) : null)) return true;
  if ((stored?.label ?? null) !== (wanted?.label ?? null)) return true;
  if ((request.quartersAboard ?? false) !== existing.quartersAboard && frame.departure) return true;
  if ((request.tenderPort ?? false) !== existing.tenderPort && frame.departure) return true;
  return false;
}

/** The journey as a transit leg, between the two anchors it connects. */
function journeyRequest(
  frame: JourneyFrame,
  frames: readonly ItineraryFrame[],
  home: PlanHome | null,
  homeLabel: string,
): LegRequest {
  const previous = frame.from === null ? null : frames[frame.from] as StayFrame;
  const next = frame.to === null ? null : frames[frame.to] as StayFrame;
  if ((!previous || !next) && !home) throw APIError.internal("a journey to or from home needs a home");
  const previousTitle = previous ? stayTitle(previous.item, frame.from as number, homeLabel) : homeLabel;
  const nextTitle = next ? stayTitle(next.item, frame.to as number, homeLabel) : homeLabel;
  const mode = validateMode(frame.item.mode ?? next?.item.mode ?? previous?.item.mode);
  const title = frame.item.title?.trim()
    || (!previous ? `Anreise nach ${nextTitle}`
      : !next ? `Heimreise von ${previousTitle}`
        // The sea between two ports (§21.3): the day happens aboard.
        : mode === "ship" ? `An Bord nach ${nextTitle}`
          : `Weiterreise nach ${nextTitle}`);
  const origin = previous
    ? {
      lat: (previous.item.anchor as { lat: number; lon: number }).lat,
      lon: (previous.item.anchor as { lat: number; lon: number }).lon,
      label: previous.item.anchorLabel?.trim() || previous.item.title?.trim() || null,
    }
    : { lat: (home as PlanHome).lat, lon: (home as PlanHome).lon, label: homeLabel };
  const destination = next
    ? {
      anchor: next.item.anchor as { lat: number; lon: number },
      label: next.item.anchorLabel?.trim() || next.item.title?.trim() || null,
    }
    : { anchor: { lat: (home as PlanHome).lat, lon: (home as PlanHome).lon }, label: homeLabel };
  return {
    kind: "transit",
    title,
    anchor: destination.anchor,
    anchorLabel: destination.label ?? undefined,
    origin,
    mode,
    days: frame.days,
    startDate: frame.startDate ?? undefined,
    transit: {
      departAt: formatMinutes(frame.departMinutes as number),
      arriveAt: formatMinutes(frame.endMinutes as number),
    },
  };
}

function journeyReplans(frame: JourneyFrame, existing: StoredLeg, request: LegRequest): boolean {
  if ((frame.startDate ?? null) !== existing.startDate) return true;
  if (frame.days !== existing.days.length) return true;
  if (frame.departMinutes !== existing.departMinutes || frame.endMinutes !== existing.endMinutes) return true;
  if (request.mode !== existing.mode) return true;
  if ((request.title ?? null) !== existing.title) return true;
  const origin = request.origin as { lat: number; lon: number };
  if (origin.lat !== existing.origin?.lat || origin.lon !== existing.origin?.lon) return true;
  if (request.anchor.lat !== existing.anchor.lat || request.anchor.lon !== existing.anchor.lon) return true;
  return false;
}

function refuseSettled(leg: StoredLeg, verb: string): void {
  const settled = firstSettledStop(leg);
  if (settled) {
    throw APIError.failedPrecondition(
      `„${settled}" auf „${leg.title ?? `Aufenthalt ${leg.position + 1}`}" ist schon abgehakt — `
        + `ein begonnener Aufenthalt wird nicht ${verb}`,
    );
  }
}

function firstSettledStop(leg: StoredLeg): string | null {
  for (const day of leg.days) {
    for (const block of day.blocks) {
      for (const stop of block.stops) {
        if (stop.status !== "planned") return stop.name ?? stop.osmRef;
      }
    }
  }
  return null;
}

// MARK: - Planning and writing

interface Planned {
  /** By slot index; only the slots that are planned again. */
  legs: Map<number, Awaited<ReturnType<typeof planLegForTrip>>>;
  dropped: DroppedBlockReport[];
  pending: PendingRegionReport[];
}

/** Everything planned before anything is written. */
async function planSlots(plan: StoredPlan, resolved: Resolved): Promise<Planned> {
  const planned: Planned = { legs: new Map(), dropped: [], pending: [] };
  for (const [index, slot] of resolved.slots.entries()) {
    if (!slot.replan) continue;
    const detailed = slot.existing ? slot.existing.days.filter((d) => d.detailed).length : 0;
    const result = await planLegForTrip(plan, slot.request, {
      detailDays: slot.frame.kind === "journey"
        ? slot.frame.days
        : slot.existing ? Math.max(1, detailed) : DEFAULT_DETAIL_DAYS,
      firstDayStartMinutes: slot.frame.kind === "stay" ? slot.frame.arriveMinutes : undefined,
    });
    planned.legs.set(index, result);
    for (const d of result.dropped) planned.dropped.push({ ...d, legIndex: index });
    if (result.pending) {
      planned.pending.push({ ...result.pending, legIndex: index, legTitle: slot.request.title ?? null });
    }
  }
  return planned;
}

async function writeSlots(plan: StoredPlan, resolved: Resolved, planned: Planned): Promise<void> {
  for (const leg of resolved.removed) await removeLeg(plan.id, leg.id);

  // Every surviving leg takes its place in the chain; the gaps are
  // where the new ones go.
  await setLegPositions(plan.id, resolved.slots.flatMap((slot, index) =>
    slot.existing ? [{ legId: slot.existing.id, position: index }] : []));

  const awaiting: Array<{ legId: number; awaiting: boolean }> = [];
  for (const [index, slot] of resolved.slots.entries()) {
    const result = planned.legs.get(index);
    if (!slot.existing) {
      if (!result) throw APIError.internal("a new leg was not planned");
      const legId = await insertLeg(plan.id, index, result.leg);
      if (slot.frame.pinned) {
        await updateLegFrames(plan.id, [{ legId, startPinned: true }]);
      }
      continue;
    }
    const legId = slot.existing.id;
    if (slot.frame.kind === "journey") {
      // The ticket is kept whether or not the days are planned again.
      if (slot.existing.startPinned !== slot.frame.pinned) {
        await updateLegFrames(plan.id, [{ legId, startPinned: slot.frame.pinned }]);
      }
      if (!result) continue;
      const request = slot.request;
      await updateTransitLeg(plan.id, legId, {
        title: request.title as string,
        mode: request.mode as TransportMode,
        origin: { ...(request.origin as { lat: number; lon: number }), label: request.origin?.label ?? null },
        anchor: request.anchor,
        anchorLabel: request.anchorLabel ?? null,
        startDate: slot.frame.startDate as string,
        departMinutes: slot.frame.departMinutes as number,
        endMinutes: slot.frame.endMinutes as number,
      });
      await replanPlan(plan.id, plan.constraints, [{
        legId,
        days: [...result.leg.days] as CreateDayInput[],
        pool: [...result.leg.pool],
      }]);
      awaiting.push({ legId, awaiting: result.pending !== null });
      continue;
    }

    // A stay: the frame (date, mode) and the place (name, lodging) are
    // always written; the days only when the chain changed what they
    // can hold.
    await updateLegFrames(plan.id, [{
      legId,
      startDate: slot.frame.startDate,
      mode: slot.request.mode,
      startPinned: slot.frame.pinned,
    }]);
    await updateLegPlace(plan.id, legId, {
      title: slot.request.title ?? null,
      anchorLabel: slot.request.anchorLabel ?? null,
      quartersAboard: slot.request.quartersAboard ?? false,
      tenderPort: slot.request.tenderPort ?? false,
      ...(result
        ? {
          anchor: slot.request.anchor,
          anchorRadiusM: slot.request.anchorRadiusM ?? null,
          arriveMinutes: slot.frame.arriveMinutes,
          radiusM: slot.request.radiusM ?? null,
          regionDb: result.leg.regionDb,
          dayStartMinutes: result.leg.dayStartMinutes,
        }
        : {}),
    });
    if (result) {
      await replanPlan(plan.id, plan.constraints, [{
        legId,
        days: [...result.leg.days] as CreateDayInput[],
        pool: [...result.leg.pool],
      }]);
      awaiting.push({ legId, awaiting: result.pending !== null });
    }
  }
  await setLegsAwaitingRegion(awaiting);
}

function requireUser(): number {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "photos.view");
  return parseInt(auth.userID, 10);
}
