/**
 * Persistence for plans.
 *
 * The shape mirrors what the solver produces — legs, days, blocks,
 * stops — plus the pool, which is the working set redistribution turns
 * on rather than a bin for leftovers (§5).
 *
 * The **leg** is the level between the trip and the day (§4.2): its own
 * period, anchor, way of getting around and region database, and
 * therefore its own pool. A one-city trip is simply a plan with one
 * leg, which is what every plan written before legs existed became.
 *
 * Everything here is plain reads and writes; all the decisions live in
 * the pure modules next door. That split is deliberate: a plan can be
 * recomputed offline on the device without a database in sight, and the
 * database never has an opinion about what belongs in a block.
 */

import { withIdeaHints } from "./idea-hints";
import { withDayTimes, type DayBreak, type DayWindow } from "./day-times";
import { loadSegmentChoices } from "./segments";
import { isIdeasTrip } from "./ideas-mode";
import { sharedIdeasOf } from "./place-ideas";
import { DEFAULT_PRIORITY, priorityOf } from "./priority";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { visibleToUser } from "./plan-access";
import dbDefault from "../db/database";
import {
  tripPlanBlocks,
  tripPlanDays,
  tripPlanFixpoints,
  tripPlanLegs,
  tripPlanPool,
  tripPlanStops,
  tripPlanVisits,
  tripPlans,
  tripUserHomes,
  tripSpotNotes,
  tripHiddenSpots,
} from "../db/schema";
import { storedExtent } from "./extent";
import { calendarDayCount } from "./leg-dates";
import { spillOver } from "./spill";
import { passedBy } from "./on-the-way";
import type { Candidate, PlannedBlock } from "./solver";
import type { CurrentBlock, CurrentStop, StopStatus } from "./redistribute";
import { placedByOf } from "./placed-by";
import { capacityOf, type StayCapacity } from "./open-capacity";
import { localDateIn, zoneAt } from "./time-zone";
import type { ScoredCandidate } from "./candidates";
import { storedTravelClass, travelLeg, type TransportMode } from "./travel";
import { loadBranches, type StoredBranch } from "./branch-store";
import { imagesFor, type SpotImage } from "./spot-fame";
import { descriptionsFor, type SpotDescription } from "./spot-description";
import { summariesFor } from "./spot-summary";
import { DEFAULT_BUFFER_MINUTES, type Fixpoint, type FixpointKind } from "./fixpoints";
import { storedPinReason, type PinReason } from "./pin-reason";
import { excursionWays, linkSuggestions, type Excursion, type StoredExcursion } from "./excursions";

type Db = typeof dbDefault;

export interface StoredPlan {
  id: number;
  ownerId: number;
  title: string | null;
  constraints: Record<string, unknown>;
  /**
   * Where the trip sets off from and returns to (§22.7), or null while
   * nobody said. The far end of the journey there and the journey home.
   */
  home: PlanHome | null;
  legs: StoredLeg[];
}

export interface PlanHome {
  lat: number;
  lon: number;
  label: string | null;
}

/** stay: a place the group is based at. transit: the journey between two (§22.7). */
export type LegKind = "stay" | "transit";

/** Where a transit leg sets off from — the previous leg's base (§22.7). */
export interface LegOrigin {
  lat: number;
  lon: number;
  label: string | null;
}

export interface StoredLeg {
  id: number;
  position: number;
  title: string | null;
  /** "stay" for every ordinary leg; "transit" for a journey (§22.7). */
  kind: LegKind;
  /** For a transit leg, where it starts; its `anchor` is where it ends. */
  origin: LegOrigin | null;
  /** For a transit leg: when it sets off, on its first day. */
  departMinutes: number | null;
  /** For a transit leg: when it arrives, on its last day. */
  endMinutes: number | null;
  anchor: { lat: number; lon: number };
  /**
   * Set when the anchor is a zone rather than an address (§4.2): the
   * anchor is its centroid and this is how far the real base may sit
   * from it. Null once a hotel is actually booked.
   */
  anchorRadiusM: number | null;
  mode: TransportMode;
  /** What the anchor is called — the hotel, not the city (§4.2). */
  anchorLabel: string | null;
  /**
   * When the group reaches this city, in minutes past midnight, or null
   * when nobody said. The start of the leg's *first* day only.
   */
  arriveMinutes: number | null;
  regionDb: string;
  /**
   * True while this leg has its frame and no spots because its region
   * was not imported yet (§4.3). The worker that fills such legs in
   * once the import lands reads exactly this — see migration 0168.
   */
  awaitingRegion: boolean;
  /**
   * The quarters travel along (§21.3, migration 0223): a port day on a
   * cruise. Its departure is "Alle an Bord" with an hour in hand; a
   * tender port adds the boat ride back on top.
   */
  quartersAboard: boolean;
  tenderPort: boolean;
  /**
   * A stay's notes on the journeys around it (migration 0308): the one
   * that leaves it, and on the first stay the way there from home.
   * Optional so a leg built in a test needs neither.
   */
  departureNote?: string | null;
  arrivalNote?: string | null;
  /** The modes of those journeys while their times are open (migration 0318). */
  departureMode?: TransportMode | null;
  arrivalMode?: TransportMode | null;
  /** ISO date of this leg's first day, or null when the trip has no dates. */
  startDate: string | null;
  /**
   * A stay that keeps its first day whatever changes before it
   * (migration 0319). Optional so a leg built in a test needs none.
   */
  startPinned?: boolean;
  /**
   * What this leg was searched with (migration 0165). Null means the
   * planner default — which is also what legs written before that
   * migration were planned with, so reading null and applying the
   * default reproduces them exactly.
   */
  radiusM: number | null;
  dayStartMinutes: number | null;
  days: StoredDay[];
  /** This leg's pool — redistribution never reaches across legs. */
  pool: StoredCandidate[];
  /**
   * The ideas of the other stays at the same place (`place-ideas.ts`),
   * read on load and never written back: they stay rows of the pool
   * they came from. Absent when there are none.
   */
  sharedIdeas?: StoredCandidate[];
  /**
   * Whether the open spots fit the days still to come (stage 8), on a
   * stay of a trip of ideas; computed on read.
   */
  capacity?: StayCapacity;
}

/**
 * A pool entry as it comes back out of the database.
 *
 * More than the scoring produced, because the two things §9.2 calls
 * decisive about a find — *why* somebody saved it and where from — are
 * written by `addFind` and were being dropped on the way back: the
 * screen that shows the pool could only ever show a score. "Beste
 * Pastéis laut Blog" matters more than the name when you are choosing
 * what to do with an afternoon.
 */
export interface StoredCandidate extends ScoredCandidate {
  /** search | manual — found by the planner, or brought in by a person. */
  origin: string;
  /** Dates of the stay on which its opening hours say closed (ideas plan, stage 3). */
  closedOn?: string[];
  /** "Mo 7.9. 14:00" when a booked visit holds it. */
  ticket?: string | null;
  /**
   * The picture on the card (ranking plan, stage 2). Read from the
   * per-place cache on the way out, like the notes, because a re-plan
   * rewrites the rows and the picture belongs to the place.
   */
  image?: SpotImage | null;
  /** What the place is, with its source (stage 4); null where nothing was found. */
  description?: SpotDescription | null;
  /** One short German sentence about it, made from the description (`spot-summary.ts`). */
  summary?: string | null;
  /** Why it was saved, in the words of whoever saved it (§9.2). */
  note: string | null;
  /** Where it came from, kept as provenance (§9.2). */
  sourceUrl: string | null;
  /**
   * True when no OSM entry could be matched: opening hours, category
   * and dwell time are guesses at best, and the app says so rather than
   * presenting them as data (§10.4).
   */
  unmatched: boolean;
  /** What the group calls it, when they have renamed it (§10.4). */
  title?: string | null;
  /** The name on the sign, when the readable name is not it (§10.4). */
  localName?: string | null;
  /** The Wikipedia article, where OpenStreetMap knows of one. */
  wikipediaUrl?: string | null;
  /** Which way it faces, for the light hint (§7.3). */
  facadeAzimuth?: number | null;
  /** The OSM tag behind the category, for indoor/outdoor (§7.2). */
  kind?: string | null;
}

export interface StoredDay {
  id: number;
  dayIndex: number;
  /**
   * Why this day is empty on purpose (§7.2's buffer day), or null for
   * every ordinary day. A day that is simply empty looks like one the
   * planner failed to fill; only the sentence tells them apart.
   */
  bufferReason?: string | null;
  /**
   * False while the day is still only at trip resolution (§4.3): it has
   * its frame — blocks with budgets, fixpoints — but no stops yet.
   */
  detailed: boolean;
  blocks: StoredBlock[];
  /** The hard times framing this day (§4.4), earliest binding first. */
  fixpoints: StoredFixpoint[];
  /** Breaks on a day of ideas (stage 4): label and minutes, no venue. */
  breaks?: DayBreak[];
  /**
   * A day of ideas on the clock (stage 4), computed on read: the window
   * its spots blocks hold, the ways, visits and breaks planned in it,
   * the minutes spent waiting at doors, what is left, and how far the
   * line runs past the window's end.
   */
  window?: DayWindow;
  plannedMinutes?: number;
  waitMinutes?: number;
  freeMinutes?: number;
  overrunMinutes?: number;
  /**
   * Where this day happens when it is a day trip (§4.5), null when it
   * stays at the quarters — which is every ordinary day.
   */
  anchor: StoredDayAnchor | null;
  /**
   * Day trips with a time window inside this day (`excursions.ts`),
   * earliest first. Each one is planned in the block
   * `excursion:<id>`. Absent on a day without any.
   */
  excursions?: StoredExcursion[];
}

export interface StoredDayAnchor {
  lat: number;
  lon: number;
  label: string | null;
  radiusM: number | null;
  /**
   * Getting there from the quarters, one way, in minutes. Derived from
   * the two anchors and the leg's mode rather than stored — a column
   * could disagree with all three.
   */
  travelMinutes: number;
  /** When the group sets off, or null when nobody said (§4.5). */
  departMinutes: number | null;
  /** When they start back from there. */
  returnMinutes: number | null;
  /**
   * Extra metres the way round the water costs, as the planner found
   * it (§4.5). Null means nobody looked — an older plan, or a region
   * that could not be asked; zero means the way was clear.
   *
   * Stored, unlike `travelMinutes`: that one is derived from two
   * anchors and a mode, all of which are here, while this one is an
   * answer from the region database that a read must not go and fetch
   * again on every plan load.
   */
  waterDetourM: number | null;
  /** What is being gone around, for the sentence the app shows. */
  waterAround: string | null;
}

export interface StoredFixpoint extends Fixpoint {
  rowId: number;
  kind: FixpointKind;
  /** Where it happens, when that is known. */
  lat: number | null;
  lon: number | null;
}

export interface StoredBlock extends CurrentBlock {
  /** Database id, distinct from the template id used by the solver. */
  rowId: number;
  /**
   * The branches this block is split into (§6.5), empty when the group
   * is together — which is the ordinary case and every block until
   * somebody separates. The stops of a split block are also in `stops`,
   * each carrying its branch, so a reader that knows nothing about
   * splits still sees the day.
   */
  branches: StoredBranch[];
  /**
   * Where the block sits on the day's notional clock, in minutes past
   * midnight (§8.3). Null for plans written before the frame time was
   * kept — the time slider then has nothing to show for that day, which
   * is more honest than a guessed hour.
   */
  startMinutes: number | null;
  stops: StoredStop[];
}

export interface StoredStop extends CurrentStop {
  rowId: number;
  /** Its opening hours say closed on the date of its day (ideas plan, stage 3). */
  closedThatDay?: boolean;
  /** When the visit begins, estimated from the order (stage 4, read only). */
  etaMinutes?: number;
  /** Minutes waited at the door before it, when it opens later or the ticket is for later. */
  waitMinutes?: number;
  /** At this hour it is not open for the whole visit, or the ticket is missed. */
  outsideHours?: boolean;
  /** The mode picked in "Weg" for the way here (stage 6); absent for the stay's own. */
  wayMode?: TransportMode;
  /** What the group calls it, when they have renamed it (§10.4). */
  title?: string | null;
  /** The picture on the card (ranking plan, stage 2), from `trip_spot_fame`. */
  image?: SpotImage | null;
  /** What the place is, with its source (stage 4); null where nothing was found. */
  description?: SpotDescription | null;
  /** One short German sentence about it, made from the description (`spot-summary.ts`). */
  summary?: string | null;
}

/**
 * What a person wrote about one place on one leg (§9.2).
 *
 * Keyed on (leg, osmRef) rather than on the stop row, because the stop
 * row does not survive a re-plan and the sentence somebody wrote about
 * the entrance being round the back does.
 */
export interface SpotNote {
  osmRef: string;
  title: string | null;
  note: string | null;
  url: string | null;
  dwellMinutes: number | null;
  /**
   * "We come here for the light" (§7.3). The planner routes by
   * distance; this is the one thing that lets the sun weigh in, and
   * only for the spot it is set on.
   */
  photoStop: boolean;
}

/** A fixpoint as it arrives, before it has a row. */
export interface CreateFixpointInput extends Fixpoint {
  kind?: FixpointKind;
  lat?: number | null;
  lon?: number | null;
}

/**
 * A block as it goes in, with the hour the frame gave it.
 *
 * `extends` rather than `PlannedBlock & { startMinutes }` for the reason
 * given at `StoredBranchStop` (branch-store.ts): the stops inside carry
 * a field that is an interface or null, and Encore's parser cannot
 * distribute an intersection over that.
 */
export interface CreateBlockInput extends PlannedBlock {
  startMinutes?: number;
}

export interface CreateDayInput {
  blocks: readonly CreateBlockInput[];
  fixpoints?: readonly CreateFixpointInput[];
  /** Defaults to true — a day written with stops is a detailed day. */
  detailed?: boolean;
  /**
   * Why this day was deliberately left empty (§7.2). Absent for every
   * ordinary day, which is nearly all of them.
   */
  bufferReason?: string | null;
  /**
   * Where *this* day happens, when that is not the quarters (§4.5).
   * Absent for every ordinary day, which then inherits the leg's
   * anchor and changes nothing about the arithmetic.
   */
  anchor?: DayAnchor | null;
  /** Breaks on a day of ideas (stage 4), carried through a re-plan. */
  breaks?: readonly DayBreak[];
  /** Day trips with a time window (`excursions.ts`), each a block of the day. */
  excursions?: readonly Excursion[];
}

/** A day trip's destination, as stored beside the day. */
export interface DayAnchor {
  lat: number;
  lon: number;
  label?: string | null;
  /** Null falls back to the leg's radius, which follows the mode. */
  radiusM?: number | null;
  /** When the group sets off, minutes past midnight (§4.5). */
  departMinutes?: number | null;
  /** When they start back from the destination. */
  returnMinutes?: number | null;
  /** What the way round the water costs, once somebody has asked. */
  waterDetourM?: number | null;
  waterAround?: string | null;
}

export interface CreateLegInput {
  title?: string;
  kind?: LegKind;
  origin?: LegOrigin | null;
  departMinutes?: number | null;
  endMinutes?: number | null;
  anchor: { lat: number; lon: number };
  anchorRadiusM?: number | null;
  anchorLabel?: string | null;
  arriveMinutes?: number | null;
  mode?: TransportMode;
  regionDb: string;
  /** Defaults to false — a leg planned against a ready region. */
  awaitingRegion?: boolean;
  quartersAboard?: boolean;
  tenderPort?: boolean;
  startDate?: string | null;
  /**
   * What this leg was searched with, kept so a re-plan can reproduce it
   * (migration 0165). Null or absent means the planner default.
   */
  radiusM?: number | null;
  dayStartMinutes?: number | null;
  days: readonly CreateDayInput[];
  pool: readonly ScoredCandidate[];
}

export interface CreatePlanInput {
  ownerId: number;
  title?: string;
  constraints: Record<string, unknown>;
  legs: readonly CreateLegInput[];
}

export async function createPlan(input: CreatePlanInput, db: Db = dbDefault): Promise<number> {
  const [plan] = await db
    .insert(tripPlans)
    .values({
      owner_id: input.ownerId,
      title: input.title ?? null,
      constraints: input.constraints,
    })
    .returning({ id: tripPlans.id });

  for (const [position, legInput] of input.legs.entries()) {
    await insertLeg(plan.id, position, legInput, db);
  }

  return plan.id;
}

/**
 * Write one leg — its row, its days and its pool.
 *
 * Shared by creating a trip and adding a city to one later (§4.2).
 * Nothing about a leg added on Tuesday should differ from a leg named
 * at the start, and one copy of this is how it stays that way.
 */
export async function insertLeg(
  planId: number,
  position: number,
  legInput: CreateLegInput,
  db: Db = dbDefault,
): Promise<number> {
  const [leg] = await db
    .insert(tripPlanLegs)
    .values({
      plan_id: planId,
      position,
      title: legInput.title ?? null,
      kind: legInput.kind ?? "stay",
      origin_lat: legInput.origin?.lat ?? null,
      origin_lon: legInput.origin?.lon ?? null,
      origin_label: legInput.origin?.label ?? null,
      depart_minutes: legInput.departMinutes ?? null,
      end_minutes: legInput.endMinutes ?? null,
      anchor_lat: legInput.anchor.lat,
      anchor_lon: legInput.anchor.lon,
      anchor_radius_m: legInput.anchorRadiusM ?? null,
      anchor_label: legInput.anchorLabel ?? null,
      arrive_minutes: legInput.arriveMinutes ?? null,
      mode: legInput.mode ?? "foot",
      region_db: legInput.regionDb,
      awaiting_region: legInput.awaitingRegion ?? false,
      quarters_aboard: legInput.quartersAboard ?? false,
      tender_port: legInput.tenderPort ?? false,
      start_date: legInput.startDate ?? null,
      radius_m: legInput.radiusM ?? null,
      day_starts_at: legInput.dayStartMinutes ?? null,
    })
    .returning({ id: tripPlanLegs.id });

  await insertDays(leg.id, legInput.days, db);

  if (legInput.pool.length > 0) {
    await db.insert(tripPlanPool).values(
      legInput.pool.map((c) => ({
        leg_id: leg.id,
        osm_ref: c.osmRef,
        name: c.name,
        local_name: c.localName ?? null,
        wikipedia_url: c.wikipediaUrl ?? null,
        facade_azimuth: c.facadeAzimuth ?? null,
        kind: c.kind ?? null,
        extent: c.extent,
        lat: c.lat,
        lon: c.lon,
        category: c.category,
        dwell_minutes: c.dwellMinutes,
        score: c.score,
        reasons: c.reasons,
        ...curationColumns(c),
        priority: c.priority ?? DEFAULT_PRIORITY,
        opening_hours: c.openingHours ?? null,
      })),
    );
  }
  return leg.id;
}

/**
 * Make room at `position` by pushing every leg from there on one along.
 *
 * Not one statement per leg: in any order there is a moment in which
 * two legs share a number, and `(plan_id, position)` is unique.
 */
export async function shiftLegsFrom(
  planId: number,
  position: number,
  db: Db = dbDefault,
): Promise<void> {
  // Two steps, because the unique index on (plan, position) is checked
  // row by row: moving 1→2 while 2 is still there fails before 2 has
  // moved to 3. Parking the rows on negative numbers first — which no
  // leg ever has — leaves no moment in which two legs share a place.
  // Found by the first insert in front of two legs (§22.7).
  await db
    .update(tripPlanLegs)
    .set({ position: sql`-(${tripPlanLegs.position} + 1)` })
    .where(and(eq(tripPlanLegs.plan_id, planId), gte(tripPlanLegs.position, position)));
  await db
    .update(tripPlanLegs)
    .set({ position: sql`-${tripPlanLegs.position}` })
    .where(and(eq(tripPlanLegs.plan_id, planId), lt(tripPlanLegs.position, 0)));
}

/**
 * Put every remaining leg of a plan on the position the itinerary gives
 * it (documentation/plans/reiseverlauf.md).
 *
 * The caller lists every leg the plan still has; the gaps between the
 * numbers are where new legs are inserted afterwards. Two steps, for
 * the reason `shiftLegsFrom` gives: parking every row on a negative
 * number first leaves no moment in which two legs share a place,
 * whatever order the moves come in.
 */
export async function setLegPositions(
  planId: number,
  positions: ReadonlyArray<{ legId: number; position: number }>,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .update(tripPlanLegs)
    .set({ position: sql`-(${tripPlanLegs.position} + 1)` })
    .where(eq(tripPlanLegs.plan_id, planId));
  for (const { legId, position } of positions) {
    await db
      .update(tripPlanLegs)
      .set({ position })
      .where(and(eq(tripPlanLegs.id, legId), eq(tripPlanLegs.plan_id, planId)));
  }
}

/**
 * Write the notes and modes on the journeys, one entry per stay in the
 * order the stays stand in the chain: the note and mode of the journey
 * that leaves it, and of the way there from home (only the first stay
 * has one).
 *
 * By order rather than by id because a stay the chain just inserted has
 * no id its caller knows.
 */
/** What a stay keeps about the journeys around it (`setJourneyNotes`). */
export interface JourneyNotes {
  departure: string | null;
  arrival: string | null;
  departureMode?: TransportMode | null;
  arrivalMode?: TransportMode | null;
}

export async function setJourneyNotes(
  planId: number,
  notes: ReadonlyArray<JourneyNotes>,
  db: Db = dbDefault,
): Promise<void> {
  const stays = await db
    .select({
      id: tripPlanLegs.id,
      departure: tripPlanLegs.departure_note,
      arrival: tripPlanLegs.arrival_note,
      departureMode: tripPlanLegs.departure_mode,
      arrivalMode: tripPlanLegs.arrival_mode,
    })
    .from(tripPlanLegs)
    .where(and(eq(tripPlanLegs.plan_id, planId), eq(tripPlanLegs.kind, "stay")))
    .orderBy(asc(tripPlanLegs.position));
  for (const [index, stay] of stays.entries()) {
    const wanted = notes[index] ?? { departure: null, arrival: null };
    const departureMode = wanted.departureMode ?? null;
    const arrivalMode = wanted.arrivalMode ?? null;
    if (
      wanted.departure === stay.departure && wanted.arrival === stay.arrival
      && departureMode === stay.departureMode && arrivalMode === stay.arrivalMode
    ) continue;
    await db
      .update(tripPlanLegs)
      .set({
        departure_note: wanted.departure,
        arrival_note: wanted.arrival,
        departure_mode: departureMode,
        arrival_mode: arrivalMode,
      })
      .where(eq(tripPlanLegs.id, stay.id));
  }
}

/**
 * Remove a leg and close the gap it leaves.
 *
 * Days, blocks, stops, fixpoints and the pool go with it by cascade.
 * The renumbering matters more than it looks: `position` is what every
 * endpoint addresses a leg by, so a hole in the sequence would make
 * "leg 2" mean different things before and after.
 */
export async function removeLeg(
  planId: number,
  legId: number,
  db: Db = dbDefault,
): Promise<boolean> {
  const [gone] = await db
    .delete(tripPlanLegs)
    .where(and(eq(tripPlanLegs.id, legId), eq(tripPlanLegs.plan_id, planId)))
    .returning({ position: tripPlanLegs.position });
  if (!gone) return false;
  // Two steps, for the reason `shiftLegsFrom` gives: moving 3→2 while
  // 2 has not yet become 1 is a moment in which two legs share a place.
  await db
    .update(tripPlanLegs)
    .set({ position: sql`-${tripPlanLegs.position}` })
    .where(and(eq(tripPlanLegs.plan_id, planId), gt(tripPlanLegs.position, gone.position)));
  await db
    .update(tripPlanLegs)
    .set({ position: sql`-${tripPlanLegs.position} - 1` })
    .where(and(eq(tripPlanLegs.plan_id, planId), lt(tripPlanLegs.position, 0)));
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
  return true;
}

/**
 * Which legs are still waiting for their region, and which plan each
 * belongs to (§4.3).
 *
 * The whole query the fill-in worker needs, and deliberately the whole
 * of it: a plan with nothing waiting must cost nothing to skip, because
 * this runs on a timer for ever and finds nothing almost every time.
 */
export async function legsAwaitingRegion(
  db: Db = dbDefault,
): Promise<Array<{ planId: number; legId: number; regionDb: string }>> {
  const rows = await db
    .select({
      planId: tripPlanLegs.plan_id,
      legId: tripPlanLegs.id,
      regionDb: tripPlanLegs.region_db,
    })
    .from(tripPlanLegs)
    .where(eq(tripPlanLegs.awaiting_region, true));
  return rows;
}

/**
 * Record, or clear, that a leg is waiting for its map.
 *
 * Written per leg rather than per plan because the two states genuinely
 * coexist: a trip through three cities may be waiting for the third
 * one's region while the first two are planned down to their spots.
 */
export async function setLegsAwaitingRegion(
  updates: ReadonlyArray<{ legId: number; awaiting: boolean }>,
  db: Db = dbDefault,
): Promise<void> {
  for (const update of updates) {
    await db
      .update(tripPlanLegs)
      .set({ awaiting_region: update.awaiting })
      .where(eq(tripPlanLegs.id, update.legId));
  }
}

/** The owner of a plan, for a worker that runs without a user. */
export async function planOwner(
  planId: number,
  db: Db = dbDefault,
): Promise<number | null> {
  const [row] = await db
    .select({ ownerId: tripPlans.owner_id })
    .from(tripPlans)
    .where(eq(tripPlans.id, planId))
    .limit(1);
  return row?.ownerId ?? null;
}

/** What a leg edit may move. Every field is optional. */
export interface LegPlaceUpdate {
  title?: string | null;
  anchorLabel?: string | null;
  arriveMinutes?: number | null;
  anchor?: { lat: number; lon: number };
  anchorRadiusM?: number | null;
  radiusM?: number | null;
  regionDb?: string;
  dayStartMinutes?: number | null;
  quartersAboard?: boolean;
  tenderPort?: boolean;
}

/**
 * Move a leg's place: where it is based, what it is called, how far the
 * planner may look.
 *
 * Separate from `updateLegFrames` (the mode and the dates) because the
 * two have different consequences — an anchor is what every day of the
 * leg starts and ends at, so moving it needs the days planned again,
 * and a date does not.
 */
export async function updateLegPlace(
  planId: number,
  legId: number,
  update: LegPlaceUpdate,
  db: Db = dbDefault,
): Promise<void> {
  const values: Record<string, unknown> = {};
  if (update.title !== undefined) values.title = update.title;
  if (update.anchor !== undefined) {
    values.anchor_lat = update.anchor.lat;
    values.anchor_lon = update.anchor.lon;
  }
  if (update.anchorLabel !== undefined) values.anchor_label = update.anchorLabel;
  if (update.arriveMinutes !== undefined) values.arrive_minutes = update.arriveMinutes;
  if (update.anchorRadiusM !== undefined) values.anchor_radius_m = update.anchorRadiusM;
  if (update.radiusM !== undefined) values.radius_m = update.radiusM;
  if (update.regionDb !== undefined) values.region_db = update.regionDb;
  if (update.dayStartMinutes !== undefined) values.day_starts_at = update.dayStartMinutes;
  if (update.quartersAboard !== undefined) values.quarters_aboard = update.quartersAboard;
  if (update.tenderPort !== undefined) values.tender_port = update.tenderPort;
  if (Object.keys(values).length === 0) return;
  await db
    .update(tripPlanLegs)
    .set(values)
    .where(and(eq(tripPlanLegs.id, legId), eq(tripPlanLegs.plan_id, planId)));
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
}

/** What changing a journey writes on its own row (§22.7). */
export interface TransitLegUpdate {
  title: string;
  mode: TransportMode;
  origin: LegOrigin;
  anchor: { lat: number; lon: number };
  anchorLabel: string | null;
  startDate: string;
  departMinutes: number;
  endMinutes: number;
}

/**
 * The frame of a journey that is being changed in place: its two ends,
 * its two moments, how it travels. Its days are written by the re-plan
 * like any other leg's.
 */
export async function updateTransitLeg(
  planId: number,
  legId: number,
  update: TransitLegUpdate,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .update(tripPlanLegs)
    .set({
      title: update.title,
      mode: update.mode,
      origin_lat: update.origin.lat,
      origin_lon: update.origin.lon,
      origin_label: update.origin.label,
      anchor_lat: update.anchor.lat,
      anchor_lon: update.anchor.lon,
      anchor_label: update.anchorLabel,
      start_date: update.startDate,
      depart_minutes: update.departMinutes,
      end_minutes: update.endMinutes,
    })
    .where(and(eq(tripPlanLegs.id, legId), eq(tripPlanLegs.plan_id, planId), eq(tripPlanLegs.kind, "transit")));
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
}

/**
 * Write a leg's days, with their fixpoints, blocks and stops.
 *
 * Shared by creating a plan and re-planning one: the two write exactly
 * the same rows, and a second copy of this loop is a second place for
 * a column to be forgotten.
 */
async function insertDays(
  legId: number,
  days: readonly CreateDayInput[],
  db: Db,
): Promise<void> {
  for (const [dayIndex, dayInput] of days.entries()) {
    const [day] = await db
      .insert(tripPlanDays)
      .values({
        leg_id: legId,
        day_index: dayIndex,
        detailed: dayInput.detailed ?? true,
        buffer_reason: dayInput.bufferReason ?? null,
        breaks: (dayInput.breaks ?? []).map(({ id, label, minutes, blockId, position }) => ({ id, label, minutes, blockId, position })),
        excursions: (dayInput.excursions ?? []).map(({ id, lat, lon, label, radiusM, departMinutes, returnMinutes, from }) =>
          ({ id, lat, lon, label, radiusM, departMinutes, returnMinutes, ...(from ? { from } : {}) })),
        anchor_lat: dayInput.anchor?.lat ?? null,
        anchor_lon: dayInput.anchor?.lon ?? null,
        anchor_label: dayInput.anchor?.label ?? null,
        anchor_radius_m: dayInput.anchor?.radiusM ?? null,
        anchor_depart_minutes: dayInput.anchor?.departMinutes ?? null,
        anchor_water_detour_m: dayInput.anchor?.waterDetourM ?? null,
        anchor_water_around: dayInput.anchor?.waterAround ?? null,
        anchor_return_minutes: dayInput.anchor?.returnMinutes ?? null,
      })
      .returning({ id: tripPlanDays.id });

    for (const fix of dayInput.fixpoints ?? []) {
      await db.insert(tripPlanFixpoints).values({
        day_id: day.id,
        kind: fix.kind ?? "appointment",
        label: fix.label,
        start_minutes: fix.startMinutes,
        duration_minutes: fix.durationMinutes ?? 0,
        travel_minutes: fix.travelMinutes ?? 0,
        buffer_minutes: fix.bufferMinutes ?? DEFAULT_BUFFER_MINUTES,
        lat: fix.lat ?? null,
        lon: fix.lon ?? null,
        block_id: fix.blockId ?? null,
        spot_ref: fix.spotRef ?? null,
        pin_reason: fix.spotRef ? (fix.pinReason ?? null) : null,
      });
    }

    for (const [blockPosition, block] of dayInput.blocks.entries()) {
      const [row] = await db
        .insert(tripPlanBlocks)
        .values({
          day_id: day.id,
          position: blockPosition,
          template_id: block.id,
          label: block.label,
          kind: block.kind,
          budget_minutes: block.budgetMinutes,
          start_minutes: block.startMinutes ?? null,
        })
        .returning({ id: tripPlanBlocks.id });

      for (const [stopPosition, stop] of block.stops.entries()) {
        await db.insert(tripPlanStops).values({
          block_id: row.id,
          position: stopPosition,
          osm_ref: stop.osmRef,
          name: stop.name,
          lat: stop.lat,
          lon: stop.lon,
          category: stop.category,
          dwell_minutes: stop.dwellMinutes,
          travel_minutes: stop.travelFromPrevious.minutes,
          travel_distance_m: stop.travelFromPrevious.distanceM,
          local_name: stop.localName ?? null,
          wikipedia_url: stop.wikipediaUrl ?? null,
          facade_azimuth: stop.facadeAzimuth ?? null,
          kind: stop.kind ?? null,
          extent: stop.extent,
          // Provenance travels with the spot (§9.2): the pool row that
          // knew it is deleted the moment it lands on a day.
          origin: stop.origin ?? "search",
          reasons: stop.reasons ?? [],
          // A stop the frame placed stays where it is (§7.3); the
          // solver's own choices are free to move.
          pinned: stop.pinned ?? false,
          // A stop carried through a re-plan keeps its tick, and when
          // (`carry-stops.ts`); a fresh one is planned.
          status: (stop as { status?: StopStatus }).status ?? "planned",
          done_at: (stop as { doneAt?: string | null }).doneAt ?? null,
          // A stop carried through a re-plan keeps why it was saved
          // (ideas plan, stage 1, `carry-stops.ts`).
          note: (stop as { note?: string | null }).note ?? null,
          source_url: (stop as { sourceUrl?: string | null }).sourceUrl ?? null,
          priority: stop.priority ?? DEFAULT_PRIORITY,
          opening_hours: stop.openingHours ?? null,
          placed_by: placedByOf((stop as { placedBy?: string }).placedBy),
        });
      }
    }
  }
}

/** One row of the plan list: enough to choose, not the whole plan. */
export interface PlanSummary {
  id: number;
  title: string | null;
  /** The legs in order, so a list row can read "Beispielstadt → Musterstadt". */
  legTitles: (string | null)[];
  /** Days across the whole trip. */
  dayCount: number;
  /** The first leg's start date, when the trip has dates at all. */
  startDate: string | null;
  updatedAt: string;
  /**
   * Whether the caller created this trip (§6.2). The list needs it to
   * offer "löschen" to the organiser and "verlassen" to everybody else,
   * rather than a delete swipe the server then refuses.
   */
  youOrganise: boolean;
}

/**
 * The user's plans, newest first.
 *
 * Deliberately a summary rather than a list of full plans: a
 * twenty-day trip carries hundreds of stops, and a chooser needs a
 * name, a length and a date.
 */
export async function listPlans(
  ownerId: number,
  db: Db = dbDefault,
): Promise<PlanSummary[]> {
  const planRows = await db
    .select()
    .from(tripPlans)
    // Trips you created and trips you were invited to (§6.2).
    .where(visibleToUser(ownerId))
    .orderBy(desc(tripPlans.updated_at));
  if (planRows.length === 0) return [];

  const planIds = planRows.map((p) => p.id);
  const legRows = await db
    .select()
    .from(tripPlanLegs)
    .where(inArray(tripPlanLegs.plan_id, planIds))
    .orderBy(asc(tripPlanLegs.plan_id), asc(tripPlanLegs.position));

  const legIds = legRows.map((l) => l.id);
  const dayRows = legIds.length
    ? await db.select({ leg_id: tripPlanDays.leg_id }).from(tripPlanDays).where(inArray(tripPlanDays.leg_id, legIds))
    : [];

  const daysByLeg = new Map<number, number>();
  for (const row of dayRows) {
    daysByLeg.set(row.leg_id, (daysByLeg.get(row.leg_id) ?? 0) + 1);
  }

  const legsByPlan = new Map<number, typeof legRows>();
  for (const leg of legRows) {
    const list = legsByPlan.get(leg.plan_id) ?? [];
    list.push(leg);
    legsByPlan.set(leg.plan_id, list);
  }

  return planRows.map((plan) => {
    const legs = legsByPlan.get(plan.id) ?? [];
    return {
      id: plan.id,
      title: plan.title,
      // The places, not the journeys between them (§22.7).
      legTitles: legs.filter((l) => l.kind !== "transit").map((l) => l.title),
      dayCount: calendarDayCount(legs.map((l) => ({
        startDate: l.start_date,
        days: daysByLeg.get(l.id) ?? 0,
      }))),
      startDate: legs[0]?.start_date ?? null,
      updatedAt: plan.updated_at,
      youOrganise: plan.owner_id === ownerId,
    };
  });
}

/**
 * Mark one stop done or skipped.
 *
 * Deliberately its own write rather than a redistribution: ticking a
 * spot off is not a request to replan the day, and making it one would
 * rearrange the afternoon under the traveller's thumb (§5, §8.5). The
 * status is what a later redistribution reads as "past".
 *
 * Scoped by plan and owner in one statement, so a stop id from another
 * user's plan simply matches nothing.
 */
export async function setStopStatus(
  planId: number,
  ownerId: number,
  stopId: number,
  status: StopStatus,
  db: Db = dbDefault,
  /**
   * When it happened, for a tick the device observed (§6.4): the
   * arrival at the place. Omitted for a tap, which is stamped now —
   * unless the stop was already done, in which case the earlier moment
   * stands: ticking twice does not make a visit later.
   */
  doneAt?: Date,
): Promise<boolean> {
  const owned = await stopBelongsToPlan(planId, ownerId, stopId, db);
  if (!owned) return false;

  const done_at =
    status !== "done"
      ? null
      : doneAt
        ? doneAt.toISOString()
        : sql`coalesce(${tripPlanStops.done_at}, now())`;
  await db.update(tripPlanStops).set({ status, done_at }).where(eq(tripPlanStops.id, stopId));
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
  return true;
}

/**
 * Pin a stop, or release it (§8.4). A pinned stop is a fixed point:
 * redistribution keeps it where it is, whatever else moves (§5).
 */
export async function setStopPinned(
  planId: number,
  ownerId: number,
  stopId: number,
  pinned: boolean,
  db: Db = dbDefault,
): Promise<boolean> {
  const owned = await stopBelongsToPlan(planId, ownerId, stopId, db);
  if (!owned) return false;
  await db.update(tripPlanStops).set({ pinned }).where(eq(tripPlanStops.id, stopId));
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
  return true;
}

/**
 * One statement rather than a load-then-check, so a stop id from
 * another user's plan simply matches nothing.
 */
async function stopBelongsToPlan(
  planId: number,
  ownerId: number,
  stopId: number,
  db: Db,
): Promise<boolean> {
  const [row] = await db
    .select({ id: tripPlanStops.id })
    .from(tripPlanStops)
    .innerJoin(tripPlanBlocks, eq(tripPlanBlocks.id, tripPlanStops.block_id))
    .innerJoin(tripPlanDays, eq(tripPlanDays.id, tripPlanBlocks.day_id))
    .innerJoin(tripPlanLegs, eq(tripPlanLegs.id, tripPlanDays.leg_id))
    .innerJoin(tripPlans, eq(tripPlans.id, tripPlanLegs.plan_id))
    .where(
      and(
        eq(tripPlanStops.id, stopId),
        eq(tripPlans.id, planId),
        visibleToUser(ownerId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Which visits point at these stop rows, by place (§6.4).
 *
 * Every save of a day rewrites its stop rows, and a visit's link to
 * its stop is a row id the rewrite deletes — the foreign key sets it to
 * null. A "wart ihr hier?" that lost its stop is no longer asked, and a
 * yes to it ticks nothing. Read before the rewrite, `relinkVisits`
 * points each visit at the row that holds its place afterwards.
 */
async function visitLinksOf(
  stopIds: readonly number[],
  db: Db,
): Promise<{ visitId: number; osmRef: string }[]> {
  if (stopIds.length === 0) return [];
  const rows = await db
    .select({ visitId: tripPlanVisits.id, osmRef: tripPlanStops.osm_ref })
    .from(tripPlanVisits)
    .innerJoin(tripPlanStops, eq(tripPlanStops.id, tripPlanVisits.stop_id))
    .where(inArray(tripPlanVisits.stop_id, [...stopIds]));
  return rows;
}

async function relinkVisits(
  links: readonly { visitId: number; osmRef: string }[],
  idByRef: ReadonlyMap<string, number>,
  db: Db,
): Promise<void> {
  for (const link of links) {
    const stopId = idByRef.get(link.osmRef);
    if (stopId === undefined) continue;
    await db.update(tripPlanVisits).set({ stop_id: stopId }).where(eq(tripPlanVisits.id, link.visitId));
  }
}

/**
 * Which visits point at a stop of this leg, by day and place. A re-plan
 * rewrites every day of the leg, and the same place may stand on two
 * days, so the day is part of the key.
 */
async function legVisitLinks(
  legId: number,
  db: Db,
): Promise<{ visitId: number; dayIndex: number; osmRef: string }[]> {
  return await db
    .select({ visitId: tripPlanVisits.id, dayIndex: tripPlanDays.day_index, osmRef: tripPlanStops.osm_ref })
    .from(tripPlanVisits)
    .innerJoin(tripPlanStops, eq(tripPlanStops.id, tripPlanVisits.stop_id))
    .innerJoin(tripPlanBlocks, eq(tripPlanBlocks.id, tripPlanStops.block_id))
    .innerJoin(tripPlanDays, eq(tripPlanDays.id, tripPlanBlocks.day_id))
    .where(eq(tripPlanDays.leg_id, legId));
}

/** Point each visit at the row holding its place on its day, after the rewrite. */
async function relinkLegVisits(
  legId: number,
  links: readonly { visitId: number; dayIndex: number; osmRef: string }[],
  db: Db,
): Promise<void> {
  if (links.length === 0) return;
  const rows = await db
    .select({ id: tripPlanStops.id, dayIndex: tripPlanDays.day_index, osmRef: tripPlanStops.osm_ref })
    .from(tripPlanStops)
    .innerJoin(tripPlanBlocks, eq(tripPlanBlocks.id, tripPlanStops.block_id))
    .innerJoin(tripPlanDays, eq(tripPlanDays.id, tripPlanBlocks.day_id))
    .where(eq(tripPlanDays.leg_id, legId));
  const idOf = new Map(rows.map((r) => [`${r.dayIndex}|${r.osmRef}`, r.id]));
  for (const link of links) {
    const stopId = idOf.get(`${link.dayIndex}|${link.osmRef}`);
    if (stopId === undefined) continue;
    await db.update(tripPlanVisits).set({ stop_id: stopId }).where(eq(tripPlanVisits.id, link.visitId));
  }
}

/**
 * Write back the days a move touched (§8.4).
 *
 * Both days are rewritten wholesale for the same reason a
 * redistribution is: a day holds a handful of rows, and a rewrite
 * cannot leave the positions inconsistent the way a partial update can.
 * The pool is untouched — a move rearranges what is planned, it does
 * not plan or unplan anything.
 */
export async function saveMovedDays(
  planId: number,
  days: ReadonlyArray<{ day: StoredDay; blocks: readonly CurrentBlock[] }>,
  db: Db = dbDefault,
): Promise<void> {
  const links = await visitLinksOf(
    days.flatMap(({ day }) => day.blocks.flatMap((b) => b.stops.map((s) => s.rowId))),
    db,
  );
  const idByRef = new Map<string, number>();
  for (const { day, blocks } of days) {
    const byTemplateId = new Map(day.blocks.map((b) => [b.id, b]));
    for (const block of blocks) {
      const stored = byTemplateId.get(block.id);
      if (!stored) continue;
      await db.delete(tripPlanStops).where(eq(tripPlanStops.block_id, stored.rowId));
      for (const [position, stop] of block.stops.entries()) {
        const [row] = await db.insert(tripPlanStops).values({
          block_id: stored.rowId,
          position,
          osm_ref: stop.osmRef,
          name: stop.name,
          lat: stop.lat,
          lon: stop.lon,
          category: stop.category,
          dwell_minutes: stop.dwellMinutes,
          travel_minutes: stop.travelFromPrevious.minutes,
          travel_distance_m: stop.travelFromPrevious.distanceM,
          status: stop.status,
          pinned: stop.pinned,
          done_at: stop.doneAt ?? null,
          note: stop.note ?? null,
          source_url: stop.sourceUrl ?? null,
          priority: stop.priority ?? DEFAULT_PRIORITY,
          opening_hours: stop.openingHours ?? null,
          local_name: stop.localName ?? null,
          wikipedia_url: stop.wikipediaUrl ?? null,
          facade_azimuth: stop.facadeAzimuth ?? null,
          kind: stop.kind ?? null,
          extent: stop.extent,
          // Provenance travels with the spot (§9.2): the pool row that
          // knew it is deleted the moment it lands on a day.
          origin: stop.origin ?? "search",
          reasons: stop.reasons ?? [],
          placed_by: placedByOf(stop.placedBy),
        }).returning({ id: tripPlanStops.id });
        idByRef.set(stop.osmRef, row.id);
      }
    }
  }
  await relinkVisits(links, idByRef, db);

  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
}

export async function loadPlan(
  planId: number,
  ownerId: number,
  db: Db = dbDefault,
): Promise<StoredPlan | null> {
  const [plan] = await db
    .select()
    .from(tripPlans)
    .where(and(eq(tripPlans.id, planId), visibleToUser(ownerId)))
    .limit(1);
  if (!plan) return null;

  const legRows = await db
    .select()
    .from(tripPlanLegs)
    .where(eq(tripPlanLegs.plan_id, planId))
    .orderBy(asc(tripPlanLegs.position));

  const legIds = legRows.map((l) => l.id);
  const dayRows = legIds.length
    ? await db
        .select()
        .from(tripPlanDays)
        .where(inArray(tripPlanDays.leg_id, legIds))
        .orderBy(asc(tripPlanDays.leg_id), asc(tripPlanDays.day_index))
    : [];

  const dayIds = dayRows.map((d) => d.id);
  const blockRows = dayIds.length
    ? await db
        .select()
        .from(tripPlanBlocks)
        .where(inArray(tripPlanBlocks.day_id, dayIds))
        .orderBy(asc(tripPlanBlocks.day_id), asc(tripPlanBlocks.position))
    : [];

  const blockIds = blockRows.map((b) => b.id);
  const stopRows = blockIds.length
    ? await db
        .select()
        .from(tripPlanStops)
        .where(inArray(tripPlanStops.block_id, blockIds))
        .orderBy(asc(tripPlanStops.block_id), asc(tripPlanStops.position))
    : [];

  const poolRows = legIds.length
    ? await db.select().from(tripPlanPool).where(inArray(tripPlanPool.leg_id, legIds))
    : [];
  const segments = await loadSegmentChoices(planId, db);

  // What people wrote about individual places on these legs (§9.2).
  // Applied on the way out rather than stored on the rows, because a
  // re-plan rewrites the rows and would take the sentences with them.
  const noteRows = legIds.length
    ? await db.select().from(tripSpotNotes).where(inArray(tripSpotNotes.leg_id, legIds))
    : [];
  const notesByLeg = new Map<number, Map<string, SpotNote>>();
  for (const row of noteRows) {
    const byRef = notesByLeg.get(row.leg_id) ?? new Map<string, SpotNote>();
    byRef.set(row.osm_ref, {
      osmRef: row.osm_ref,
      title: row.title,
      note: row.note,
      url: row.url,
      dwellMinutes: row.dwell_minutes,
      photoStop: row.photo_stop,
    });
    notesByLeg.set(row.leg_id, byRef);
  }

  const fixpointRows = dayIds.length
    ? await db
        .select()
        .from(tripPlanFixpoints)
        .where(inArray(tripPlanFixpoints.day_id, dayIds))
        .orderBy(asc(tripPlanFixpoints.day_id), asc(tripPlanFixpoints.start_minutes))
    : [];

  const fixpointsByDay = new Map<number, StoredFixpoint[]>();
  for (const row of fixpointRows) {
    const list = fixpointsByDay.get(row.day_id) ?? [];
    list.push({
      rowId: row.id,
      // The solver keys fixpoints by id; the row id is the only handle
      // that is stable across a reload.
      id: String(row.id),
      kind: row.kind as FixpointKind,
      label: row.label,
      startMinutes: row.start_minutes,
      durationMinutes: row.duration_minutes,
      travelMinutes: row.travel_minutes,
      bufferMinutes: row.buffer_minutes,
      lat: row.lat,
      lon: row.lon,
      blockId: row.block_id,
      spotRef: row.spot_ref,
      pinReason: row.spot_ref ? storedPinReason(row.pin_reason) : null,
    });
    fixpointsByDay.set(row.day_id, list);
  }

  // The travel class is derived rather than stored, and the mode it
  // depends on lives on the leg — so map each block back to its leg
  // before rebuilding a stop.
  const legByDay = new Map(dayRows.map((d) => [d.id, d.leg_id]));
  const legByBlock = new Map(blockRows.map((b) => [b.id, legByDay.get(b.day_id)!]));
  const modeByLeg = new Map(legRows.map((l) => [l.id, l.mode as TransportMode]));

  // The pictures, per place and on the way out (stage 2): one query
  // for every spot of the plan, planned or in a pool.
  const images = await imagesFor([...stopRows.map((r) => r.osm_ref), ...poolRows.map((r) => r.osm_ref)]);
  // What each place is, with its source (stage 4).
  const descriptions = await descriptionsFor([...stopRows.map((r) => r.osm_ref), ...poolRows.map((r) => r.osm_ref)]);
  const summaries = await summariesFor([...stopRows.map((r) => r.osm_ref), ...poolRows.map((r) => r.osm_ref)]);

  const stopsByBlock = new Map<number, StoredStop[]>();
  for (const row of stopRows) {
    const legId = legByBlock.get(row.block_id)!;
    const mode = modeByLeg.get(legId) ?? "foot";
    const written = notesByLeg.get(legId)?.get(row.osm_ref);
    const list = stopsByBlock.get(row.block_id) ?? [];
    list.push({
      rowId: row.id,
      osmRef: row.osm_ref,
      name: row.name,
      localName: row.local_name,
      wikipediaUrl: row.wikipedia_url,
      facadeAzimuth: row.facade_azimuth,
      kind: row.kind,
      extent: storedExtent(row.extent),
      lat: row.lat,
      lon: row.lon,
      category: row.category,
      dwellMinutes: written?.dwellMinutes ?? row.dwell_minutes,
      photoStop: written?.photoStop ?? false,
      origin: row.origin,
      score: 0,
      travelFromPrevious: {
        minutes: row.travel_minutes,
        distanceM: row.travel_distance_m,
        travelClass: storedTravelClass(row.travel_minutes, row.travel_distance_m, mode),
      },
      status: row.status as StopStatus,
      pinned: row.pinned,
      doneAt: row.done_at === null ? null : new Date(row.done_at).toISOString(),
      reasons: (row.reasons ?? []) as string[],
      // What a person wrote wins over what the find brought with it:
      // the note on the row is provenance from whoever saved the place,
      // and an edit is somebody saying that is not what matters now.
      note: written?.note ?? row.note,
      sourceUrl: written?.url ?? row.source_url,
      title: written?.title ?? null,
      priority: priorityOf(row.priority),
      openingHours: row.opening_hours,
      placedBy: placedByOf(row.placed_by),
      image: images.get(row.osm_ref) ?? null,
      description: descriptions.get(row.osm_ref) ?? null,
      summary: summaries.get(row.osm_ref) ?? null,
    });
    stopsByBlock.set(row.block_id, list);
  }

  // Which blocks are split, and into what (§6.5). Read here so a client
  // sees the branches on the block they belong to rather than having to
  // ask a second time — and so a block that is *not* split reads
  // exactly as it always did, with an empty list.
  const branchesByBlock = await loadBranches(blockIds, db);

  const blocksByDay = new Map<number, StoredBlock[]>();
  for (const row of blockRows) {
    const stops = stopsByBlock.get(row.id) ?? [];
    const list = blocksByDay.get(row.day_id) ?? [];
    list.push({
      rowId: row.id,
      id: row.template_id,
      label: row.label,
      kind: row.kind as CurrentBlock["kind"],
      budgetMinutes: row.budget_minutes,
      startMinutes: row.start_minutes,
      usedMinutes: stops
        .filter((s) => s.status === "planned")
        .reduce((sum, s) => sum + s.dwellMinutes + s.travelFromPrevious.minutes, 0),
      stops,
      branches: branchesByBlock.get(row.id) ?? [],
    });
    blocksByDay.set(row.day_id, list);
  }

  // How far each block of a day has slipped, when somebody planned a
  // stop longer than the block it sits in (§4.7). Derived rather than
  // stored: it follows from the budgets and what is in them, and a
  // stored copy would drift the moment a stop moved.
  for (const blocks of blocksByDay.values()) {
    const spill = spillOver(blocks);
    blocks.forEach((block, index) => {
      block.carriedInMinutes = spill.blocks[index].carriedInMinutes;
    });
  }

  const daysByLeg = new Map<number, StoredDay[]>();
  for (const row of dayRows) {
    const list = daysByLeg.get(row.leg_id) ?? [];
    list.push({
      id: row.id,
      dayIndex: row.day_index,
      detailed: row.detailed,
      bufferReason: row.buffer_reason,
      blocks: blocksByDay.get(row.id) ?? [],
      fixpoints: fixpointsByDay.get(row.id) ?? [],
      ...(row.breaks.length > 0 ? { breaks: row.breaks } : {}),
      ...(row.excursions.length > 0
        ? {
          excursions: [...row.excursions]
            .sort((a, b) => a.departMinutes - b.departMinutes)
            // Filled in once the leg's anchor and mode are known.
            .map((e) => ({ ...e, travelMinutes: 0, backMinutes: 0 })),
        }
        : {}),
      // Both or neither: half a coordinate is not a place with a gap
      // in it, and a day trip to one would be planned off the coast of
      // Africa.
      anchor: row.anchor_lat === null || row.anchor_lon === null
        ? null
        : {
          lat: row.anchor_lat,
          lon: row.anchor_lon,
          label: row.anchor_label,
          radiusM: row.anchor_radius_m,
          departMinutes: row.anchor_depart_minutes,
          returnMinutes: row.anchor_return_minutes,
          waterDetourM: row.anchor_water_detour_m,
          waterAround: row.anchor_water_around,
          // Filled in once the leg's anchor and mode are known.
          travelMinutes: 0,
        },
    });
    daysByLeg.set(row.leg_id, list);
  }

  const poolByLeg = new Map<number, StoredCandidate[]>();
  for (const row of poolRows) {
    const written = notesByLeg.get(row.leg_id)?.get(row.osm_ref);
    const list = poolByLeg.get(row.leg_id) ?? [];
    list.push({
      osmRef: row.osm_ref,
      name: row.name,
      localName: row.local_name,
      wikipediaUrl: row.wikipedia_url,
      facadeAzimuth: row.facade_azimuth,
      kind: row.kind,
      extent: storedExtent(row.extent),
      lat: row.lat,
      lon: row.lon,
      category: row.category,
      dwellMinutes: written?.dwellMinutes ?? row.dwell_minutes,
      photoStop: written?.photoStop ?? false,
      score: row.score,
      reasons: (row.reasons ?? []) as string[],
      origin: row.origin,
      note: written?.note ?? row.note,
      sourceUrl: written?.url ?? row.source_url,
      title: written?.title ?? null,
      priority: priorityOf(row.priority),
      openingHours: row.opening_hours,
      unmatched: row.unmatched,
      image: images.get(row.osm_ref) ?? null,
      description: descriptions.get(row.osm_ref) ?? null,
      summary: summaries.get(row.osm_ref) ?? null,
    });
    poolByLeg.set(row.leg_id, list);
  }

  const legs = legRows.map((l) => ({
      id: l.id,
      position: l.position,
      title: l.title,
      kind: (l.kind === "transit" ? "transit" : "stay") as LegKind,
      origin: l.origin_lat === null || l.origin_lon === null
        ? null
        : { lat: l.origin_lat, lon: l.origin_lon, label: l.origin_label },
      departMinutes: l.depart_minutes,
      endMinutes: l.end_minutes,
      anchor: { lat: l.anchor_lat, lon: l.anchor_lon },
      anchorRadiusM: l.anchor_radius_m,
      mode: l.mode as TransportMode,
      anchorLabel: l.anchor_label,
      arriveMinutes: l.arrive_minutes,
      regionDb: l.region_db,
      awaitingRegion: l.awaiting_region,
      quartersAboard: l.quarters_aboard,
      tenderPort: l.tender_port,
      departureNote: l.departure_note,
      arrivalNote: l.arrival_note,
      departureMode: l.departure_mode as TransportMode | null,
      arrivalMode: l.arrival_mode as TransportMode | null,
      startDate: l.start_date,
      startPinned: l.start_pinned,
      radiusM: l.radius_m,
      dayStartMinutes: l.day_starts_at,
      // The drive is filled in here rather than stored: it follows from
      // the two anchors and the mode, and a column could disagree with
      // all three. The app needs it for one sentence — "Pisa · 1 h 10
      // hin und zurück" — and computing it a second time in Swift would
      // be a second travel model (§4.5).
      ...withIdeaHints(
        withDayTimes(
          withPassed(
            withTravel(daysByLeg.get(l.id) ?? [],
                       { lat: l.anchor_lat, lon: l.anchor_lon },
                       l.mode as TransportMode),
            poolByLeg.get(l.id) ?? [],
          ),
          {
            ideas: isIdeasTrip(plan.constraints as Record<string, unknown>),
            startDate: l.start_date,
            anchor: { lat: l.anchor_lat, lon: l.anchor_lon },
            mode: l.mode as TransportMode,
            segments,
          },
        ),
        poolByLeg.get(l.id) ?? [],
        l.start_date,
      ),
    }));
  const ideas = isIdeasTrip(plan.constraints as Record<string, unknown>);

  return {
    id: plan.id,
    ownerId: plan.owner_id,
    title: plan.title,
    constraints: (plan.constraints ?? {}) as Record<string, unknown>,
    home: plan.home_lat === null || plan.home_lon === null
      ? null
      : { lat: plan.home_lat, lon: plan.home_lon, label: plan.home_label },
    legs: legs
      .map((leg) => withSharedIdeas(leg, legs, (other) => poolByLeg.get(other.id) ?? []))
      .map((leg) => withCapacity(leg, ideas)),
  };
}

/**
 * The ideas of the other stays at the same place (`place-ideas.ts`),
 * with this stay's own dates for "closed on" and tickets.
 */
function withSharedIdeas<L extends StoredLeg>(
  leg: L,
  legs: readonly L[],
  poolOf: (leg: L) => StoredCandidate[],
): L {
  const shared = sharedIdeasOf(legs, leg, poolOf);
  if (shared.length === 0) return leg;
  return { ...leg, sharedIdeas: withIdeaHints(leg.days, shared, leg.startDate).pool };
}

/**
 * The capacity line of a stay on a trip of ideas (stage 8): its open
 * spots against the free time of the days still to come. A journey and
 * an older trip of searched days have none.
 */
function withCapacity<L extends StoredLeg>(leg: L, ideas: boolean, now: Date = new Date()): L {
  if (!ideas || leg.kind !== "stay") return leg;
  return {
    ...leg,
    capacity: capacityOf({
      days: leg.days,
      open: [...leg.pool, ...(leg.sharedIdeas ?? [])],
      startDate: leg.startDate,
      today: localDateIn(zoneAt(leg.anchor), now),
    }),
  };
}

/**
 * Replace one day's blocks and its leg's pool with the result of a
 * redistribution. Stops are rewritten wholesale rather than diffed:
 * a day holds a handful of rows, and a rewrite cannot leave the
 * positions inconsistent the way a partial update can.
 *
 * Scoped to the leg, because that is where redistribution is scoped:
 * what falls out in Tokyo does not slide to Osaka (§4.2).
 */
export async function saveRedistribution(
  planId: number,
  legId: number,
  day: StoredDay,
  blocks: readonly CurrentBlock[],
  pool: readonly Candidate[],
  db: Db = dbDefault,
): Promise<void> {
  await rewriteDay(planId, legId, day, blocks, pool, db);
}

/**
 * Fill in a day that was only at trip resolution: same write as a
 * redistribution, plus the flag that says the day now has stops (§4.3).
 */
export async function saveDayDetail(
  planId: number,
  legId: number,
  day: StoredDay,
  blocks: readonly CurrentBlock[],
  pool: readonly Candidate[],
  db: Db = dbDefault,
): Promise<void> {
  await rewriteDay(planId, legId, day, blocks, pool, db);
  await db.update(tripPlanDays).set({ detailed: true }).where(eq(tripPlanDays.id, day.id));
}

/** Open a framed day for stops without putting any in (ideas plan, stage 1). */
export async function markDayDetailed(dayId: number, db: Db = dbDefault): Promise<void> {
  await db.update(tripPlanDays).set({ detailed: true }).where(eq(tripPlanDays.id, dayId));
}

async function rewriteDay(
  planId: number,
  legId: number,
  day: StoredDay,
  blocks: readonly CurrentBlock[],
  pool: readonly Candidate[],
  db: Db,
): Promise<void> {
  const byTemplateId = new Map(day.blocks.map((b) => [b.id, b]));
  const links = await visitLinksOf(day.blocks.flatMap((b) => b.stops.map((s) => s.rowId)), db);
  const idByRef = new Map<string, number>();

  for (const block of blocks) {
    const stored = byTemplateId.get(block.id);
    if (!stored) continue;
    await db.delete(tripPlanStops).where(eq(tripPlanStops.block_id, stored.rowId));
    for (const [position, stop] of block.stops.entries()) {
      const [row] = await db.insert(tripPlanStops).values({
        block_id: stored.rowId,
        position,
        osm_ref: stop.osmRef,
        name: stop.name,
        lat: stop.lat,
        lon: stop.lon,
        category: stop.category,
        dwell_minutes: stop.dwellMinutes,
        travel_minutes: stop.travelFromPrevious.minutes,
        travel_distance_m: stop.travelFromPrevious.distanceM,
        status: stop.status,
        pinned: stop.pinned,
        done_at: stop.doneAt ?? null,
        local_name: stop.localName ?? null,
        wikipedia_url: stop.wikipediaUrl ?? null,
        facade_azimuth: stop.facadeAzimuth ?? null,
        kind: stop.kind ?? null,
        extent: stop.extent,
        origin: stop.origin ?? "search",
        reasons: stop.reasons ?? [],
        // What the idea is travels with every rewrite of its day, not
        // only with a move: a stop taken off the day next to it must not
        // be the moment this one forgets it was a Muss.
        note: stop.note ?? null,
        source_url: stop.sourceUrl ?? null,
        priority: stop.priority ?? DEFAULT_PRIORITY,
        opening_hours: stop.openingHours ?? null,
        placed_by: placedByOf(stop.placedBy),
      }).returning({ id: tripPlanStops.id });
      idByRef.set(stop.osmRef, row.id);
    }
  }
  await relinkVisits(links, idByRef, db);

  // What the pool already knew about these places, before the rewrite
  // takes it away.
  //
  // The pool is replaced wholesale because the redistribution decides
  // what is in it, and that is right. What is *not* right is losing
  // where an entry came from on the way: a find somebody brought in by
  // hand (§9.2) came back as an ordinary search result, which meant the
  // next settings change deleted it — `replanPlan` keeps exactly the
  // rows whose origin is not "search" — and the app offered "hide" for
  // a spot that was never the machine's suggestion. The note and the
  // link the find arrived with went the same way.
  const previous = await db
    .select()
    .from(tripPlanPool)
    .where(eq(tripPlanPool.leg_id, legId));
  const knownByRef = new Map(previous.map((row) => [row.osm_ref, row]));

  await db.delete(tripPlanPool).where(eq(tripPlanPool.leg_id, legId));
  if (pool.length > 0) {
    await db.insert(tripPlanPool).values(
      pool.map((c) => {
        const known = knownByRef.get(c.osmRef);
        return {
          leg_id: legId,
          osm_ref: c.osmRef,
          name: c.name,
          local_name: c.localName ?? null,
          wikipedia_url: c.wikipediaUrl ?? null,
          facade_azimuth: c.facadeAzimuth ?? null,
          kind: c.kind ?? null,
          extent: c.extent,
          lat: c.lat,
          lon: c.lon,
          category: c.category,
          dwell_minutes: c.dwellMinutes,
          score: c.score,
          // "Why here?" survives too (§8.3): a candidate carries its
          // reasons through the redistribution, and one that does not
          // keeps what the pool row said before.
          reasons: c.reasons ?? ((known?.reasons ?? []) as string[]),
          ...curationColumns(c, known),
          // Provenance survives the rewrite, because it is not the
          // redistribution's to decide (§9.2).
          origin: known?.origin ?? c.origin ?? "search",
          note: known?.note ?? (c as { note?: string | null }).note ?? null,
          source_url: known?.source_url ?? (c as { sourceUrl?: string | null }).sourceUrl ?? null,
          priority: known?.priority ?? c.priority ?? DEFAULT_PRIORITY,
          opening_hours: known?.opening_hours ?? c.openingHours ?? null,
          unmatched: known?.unmatched ?? false,
        };
      }),
    );
  }

  await db.update(tripPlans).set({ updated_at: new Date().toISOString() }).where(eq(tripPlans.id, planId));
}

/**
 * Re-plan a trip in place: new days, new pool, same legs.
 *
 * The legs keep their rows on purpose. They carry the frame the
 * traveller set — anchor, dates, mode, search radius — which a settings
 * change does not touch, and they are what the manual pool entries hang
 * off. Deleting and re-creating them would throw away everybody's own
 * finds (§9.2) to change the pace, which is not a trade anyone offered.
 *
 * For the same reason the pool is replaced only where it came from the
 * search: rows whose `origin` is not `search` were put there by a
 * person and survive.
 */
export async function replanPlan(
  planId: number,
  constraints: Record<string, unknown>,
  perLeg: ReadonlyArray<{ legId: number; days: readonly CreateDayInput[]; pool: readonly ScoredCandidate[] }>,
  db: Db = dbDefault,
): Promise<void> {
  await db.update(tripPlans).set({ constraints }).where(eq(tripPlans.id, planId));

  for (const leg of perLeg) {
    // The days are written anew, and with them every stop row a visit
    // points at (§6.4): read the links first, point them at the rows
    // that hold the same place on the same day afterwards.
    const links = await legVisitLinks(leg.legId, db);
    await db.delete(tripPlanDays).where(eq(tripPlanDays.leg_id, leg.legId));
    await insertDays(leg.legId, leg.days, db);
    await relinkLegVisits(leg.legId, links, db);

    await db
      .delete(tripPlanPool)
      .where(and(eq(tripPlanPool.leg_id, leg.legId), eq(tripPlanPool.origin, "search")));

    // What a person put there survives, and (leg_id, osm_ref) is
    // unique — so a search result for a place somebody already added by
    // hand is dropped rather than inserted on top of their note.
    const kept = await db
      .select({ osmRef: tripPlanPool.osm_ref })
      .from(tripPlanPool)
      .where(eq(tripPlanPool.leg_id, leg.legId));
    const keptRefs = new Set(kept.map((r) => r.osmRef));
    const fresh = leg.pool.filter((c) => !keptRefs.has(c.osmRef));

    if (fresh.length > 0) {
      await db.insert(tripPlanPool).values(
        fresh.map((c) => ({
          leg_id: leg.legId,
          osm_ref: c.osmRef,
          name: c.name,
          local_name: c.localName ?? null,
          wikipedia_url: c.wikipediaUrl ?? null,
          facade_azimuth: c.facadeAzimuth ?? null,
          kind: c.kind ?? null,
          extent: c.extent,
          lat: c.lat,
          lon: c.lon,
          category: c.category,
          dwell_minutes: c.dwellMinutes,
          score: c.score,
          reasons: c.reasons,
          ...curationColumns(c),
          // A stop that lost its day on a trip of ideas comes back as
          // the idea it was (`carry-stops.ts`).
          origin: (c as { origin?: string }).origin ?? "search",
          note: (c as { note?: string | null }).note ?? null,
          source_url: (c as { sourceUrl?: string | null }).sourceUrl ?? null,
          priority: c.priority ?? DEFAULT_PRIORITY,
          opening_hours: c.openingHours ?? null,
        })),
      );
    }
  }
}

/**
 * What a pool row remembers for the local model's order (stage 3): the
 * scoring's own score, and where the model put it. A candidate that
 * did not come out of the scoring (a stop sent back, an entry carried
 * through a redistribution) keeps what its row said before.
 */
function curationColumns(
  candidate: object,
  known?: { search_score: number | null; curated_score: number | null; curated_reason: string | null },
): { search_score: number | null; curated_score: number | null; curated_reason: string | null } {
  const c = candidate as Partial<Pick<ScoredCandidate, "searchScore" | "curatedScore" | "curatedReason">>;
  if (c.searchScore !== undefined) {
    return {
      search_score: c.searchScore,
      curated_score: c.curatedScore ?? null,
      curated_reason: c.curatedReason ?? null,
    };
  }
  return {
    search_score: known?.search_score ?? null,
    curated_score: known?.curated_score ?? null,
    curated_reason: known?.curated_reason ?? null,
  };
}

/**
 * Rename a trip. Separate from re-planning: a name changes nothing.
 *
 * Owner-scoped rather than participant-scoped — the name is part of the
 * frame, which §6.2 reserves for the organiser. The caller has already
 * been through `requireOrganiser`; this is the second lock on the same
 * door, because a store function that trusts its caller is one refactor
 * away from being called by somebody who did not check.
 */
/** Say where the trip sets off from and returns to, or forget it (§22.7). */
/** Where this person lives, or null while nobody said (§22.7). */
export async function loadUserHome(userId: number, db: Db = dbDefault): Promise<PlanHome | null> {
  const row = await db.query.tripUserHomes.findFirst({ where: eq(tripUserHomes.user_id, userId) });
  return row ? { lat: row.lat, lon: row.lon, label: row.label } : null;
}

/** Remember, or forget, where this person lives. */
export async function setUserHome(userId: number, home: PlanHome | null, db: Db = dbDefault): Promise<void> {
  if (!home) {
    await db.delete(tripUserHomes).where(eq(tripUserHomes.user_id, userId));
    return;
  }
  await db
    .insert(tripUserHomes)
    .values({ user_id: userId, lat: home.lat, lon: home.lon, label: home.label })
    .onConflictDoUpdate({
      target: tripUserHomes.user_id,
      set: { lat: home.lat, lon: home.lon, label: home.label, updated_at: new Date().toISOString() },
    });
}

export async function setPlanHome(
  planId: number,
  home: PlanHome | null,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .update(tripPlans)
    .set({
      home_lat: home?.lat ?? null,
      home_lon: home?.lon ?? null,
      home_label: home?.label ?? null,
      updated_at: new Date().toISOString(),
    })
    .where(eq(tripPlans.id, planId));
}

export async function renamePlan(
  planId: number,
  ownerId: number,
  title: string | null,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .update(tripPlans)
    .set({ title })
    .where(and(eq(tripPlans.id, planId), eq(tripPlans.owner_id, ownerId)));
}

/**
 * What one leg's frame says, as far as a settings change may move it.
 *
 * Not a general leg editor: only the two things the settings screen
 * offers. The anchor, the days and the search radius are the frame the
 * traveller set when the trip was made, and moving them is a different
 * gesture with different consequences.
 */
export interface LegFrameUpdate {
  legId: number;
  mode?: TransportMode;
  /** ISO date, or null to take the dates off the trip again. */
  startDate?: string | null;
  /** Whether a stay keeps its first day, or a journey with a ticket its departure day (migration 0319). */
  startPinned?: boolean;
}

/**
 * Move the frame of one or more legs.
 *
 * Written as one statement per leg rather than a single bulk update
 * because the two fields are independent: a request that only sets the
 * dates must not reset a leg's mode to the default, and drizzle's
 * `set` writes exactly the keys it is given.
 */
export async function updateLegFrames(
  planId: number,
  updates: readonly LegFrameUpdate[],
  db: Db = dbDefault,
): Promise<void> {
  for (const update of updates) {
    const values: { mode?: string; start_date?: string | null; start_pinned?: boolean } = {};
    if (update.mode !== undefined) values.mode = update.mode;
    if (update.startDate !== undefined) values.start_date = update.startDate;
    if (update.startPinned !== undefined) values.start_pinned = update.startPinned;
    if (Object.keys(values).length === 0) continue;
    await db
      .update(tripPlanLegs)
      .set(values)
      .where(and(eq(tripPlanLegs.id, update.legId), eq(tripPlanLegs.plan_id, planId)));
  }
  await db
    .update(tripPlans)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(tripPlans.id, planId));
}

/**
 * Delete a trip and everything hanging off it.
 *
 * Every child table cascades from `trip_plans`, so one delete is the
 * whole thing — legs, days, blocks, stops, fixpoints, pool and the
 * share rows. Spelled out here rather than left implicit because a
 * missing `onDelete: "cascade"` on a table added later would turn this
 * into a foreign-key error at exactly the wrong moment.
 *
 * Answers false when the plan is not there, so the caller can say "not
 * found" rather than reporting a success that deleted nothing.
 */
export async function deletePlan(planId: number, db: Db = dbDefault): Promise<boolean> {
  const deleted = await db
    .delete(tripPlans)
    .where(eq(tripPlans.id, planId))
    .returning({ id: tripPlans.id });
  return deleted.length > 0;
}

/**
 * Drop one candidate from a leg's pool (§5).
 *
 * A plain delete: the pool is a suggestion list, and a suggestion
 * somebody has rejected has no business coming back on the next
 * re-plan. It will though, if it is still what the region search finds
 * — which is honest, since the leg really does still have that museum
 * in it, and the alternative is a hidden list of banished spots nobody
 * can see or undo.
 */
export async function removeFromPool(
  legId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<boolean> {
  const deleted = await db
    .delete(tripPlanPool)
    .where(and(eq(tripPlanPool.leg_id, legId), eq(tripPlanPool.osm_ref, osmRef)))
    .returning({ id: tripPlanPool.id });
  return deleted.length > 0;
}

/**
 * Write one hard time onto a day (§4.4).
 *
 * The frame, not the content: what this changes is how many minutes the
 * blocks of that day have, and that recomputation belongs to the
 * planner — so this writes the row and nothing else. The caller re-plans
 * afterwards, which reads the fixpoints back and re-frames the day.
 */
/**
 * Send one day somewhere else, or call it home (§4.5).
 *
 * Null clears all four columns together: a day trip with a label and no
 * coordinate would be a destination nobody can plan around.
 */
function withExcursionTravel(
  day: StoredDay,
  legAnchor: { lat: number; lon: number },
  mode: TransportMode,
): StoredDay {
  if (!day.excursions) return day;
  const ways = excursionWays(day.excursions, legAnchor, mode);
  // Something planned at the quarters between two excursions needs the
  // way back; only then is going straight on no suggestion.
  const suggestions = linkSuggestions(day.excursions, legAnchor, mode, (id) =>
    day.blocks.some((b) => b.id === `day@${id}` && b.stops.some((s) => s.status === "planned")));
  return {
    ...day,
    excursions: day.excursions.map((e) => {
      const suggestion = suggestions.get(e.id);
      return {
        ...e,
        travelMinutes: ways.there(e),
        backMinutes: ways.back(e),
        ...(suggestion ? { linkSuggestion: suggestion } : {}),
      };
    }),
  };
}

/** The days of one leg, each day trip carrying what the drive costs. */
function withTravel(
  days: StoredDay[],
  legAnchor: { lat: number; lon: number },
  mode: TransportMode,
): StoredDay[] {
  return days.map((day) => withExcursionTravel(day, legAnchor, mode)).map((day) =>
    day.anchor === null
      ? day
      : {
        ...day,
        anchor: {
          ...day.anchor,
          // The way round whatever the planner found in the water, so
          // the card and the day it describes carry the same number
          // (§4.5). Null — nobody looked — costs nothing, which is
          // what every plan made before this existed assumed.
          travelMinutes: travelLeg(
            legAnchor, day.anchor, mode, day.anchor.waterDetourM ?? 0,
          ).minutes,
        },
      });
}

/**
 * What each route on these days walks past (§4.7).
 *
 * Derived here rather than stored on the stop, for the reason the
 * travel time above is: it follows from the route's two ends and the
 * pool beside it, and a stored copy would drift the moment somebody
 * added a find along the way. The planner leaves these candidates in
 * the pool on purpose — they are passed, not turned down — so they are
 * still here to be named.
 */
function withPassed(days: StoredDay[], pool: readonly StoredCandidate[]): StoredDay[] {
  if (pool.length === 0) return days;
  return days.map((day) => ({
    ...day,
    blocks: day.blocks.map((block) => ({
      ...block,
      stops: block.stops.map((stop) => {
        if (!stop.extent?.end) return stop;
        const passed = passedBy(stop, pool);
        return passed.length === 0
          ? stop
          : {
            ...stop,
            passes: passed.map((p) => {
              const entry = pool.find((c) => c.osmRef === p.osmRef);
              return { osmRef: p.osmRef, name: entry?.title ?? entry?.name ?? null };
            }),
          };
      }),
    })),
  }));
}

export async function setDayAnchor(
  dayId: number,
  anchor: DayAnchor | null,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .update(tripPlanDays)
    .set({
      anchor_lat: anchor?.lat ?? null,
      anchor_lon: anchor?.lon ?? null,
      anchor_label: anchor?.label ?? null,
      anchor_radius_m: anchor?.radiusM ?? null,
      anchor_depart_minutes: anchor?.departMinutes ?? null,
      anchor_water_detour_m: anchor?.waterDetourM ?? null,
      anchor_water_around: anchor?.waterAround ?? null,
      anchor_return_minutes: anchor?.returnMinutes ?? null,
    })
    .where(eq(tripPlanDays.id, dayId));
}

export async function addFixpoint(
  dayId: number,
  fix: CreateFixpointInput,
  db: Db = dbDefault,
): Promise<number> {
  const [row] = await db
    .insert(tripPlanFixpoints)
    .values({
      day_id: dayId,
      kind: fix.kind ?? "appointment",
      label: fix.label,
      start_minutes: fix.startMinutes,
      duration_minutes: fix.durationMinutes ?? 0,
      travel_minutes: fix.travelMinutes ?? 0,
      buffer_minutes: fix.bufferMinutes ?? DEFAULT_BUFFER_MINUTES,
      lat: fix.lat ?? null,
      lon: fix.lon ?? null,
      block_id: fix.blockId ?? null,
      spot_ref: fix.spotRef ?? null,
      pin_reason: fix.spotRef ? (fix.pinReason ?? null) : null,
    })
    .returning({ id: tripPlanFixpoints.id });
  return row.id;
}

/** The frame of one block on one day, if it has one (§7.3). */
export async function removeFixpointsFramingBlock(
  dayId: number,
  blockId: string,
  db: Db = dbDefault,
): Promise<number> {
  const gone = await db
    .delete(tripPlanFixpoints)
    .where(and(eq(tripPlanFixpoints.day_id, dayId), eq(tripPlanFixpoints.block_id, blockId)))
    .returning({ id: tripPlanFixpoints.id });
  return gone.length;
}

/**
 * Take away the frames bound to one spot on one day (§7.3).
 *
 * The block a frame placed exists for its spot; a spot that leaves the
 * trip — hidden, put back in the pool — leaves the frame describing an
 * evening for nothing. Returns how many went, so the caller knows
 * whether the day has to be framed again.
 */
export async function removeFixpointsBoundTo(
  dayId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<number> {
  const gone = await db
    .delete(tripPlanFixpoints)
    .where(and(
      eq(tripPlanFixpoints.day_id, dayId),
      eq(tripPlanFixpoints.spot_ref, osmRef),
      isNotNull(tripPlanFixpoints.block_id),
    ))
    .returning({ id: tripPlanFixpoints.id });
  // A booked visit is different: the ticket is still booked whether or
  // not the trip wants the spot, so the appointment stays and only
  // forgets the spot it was for.
  const unbound = await db
    .update(tripPlanFixpoints)
    .set({ spot_ref: null, pin_reason: null })
    .where(and(
      eq(tripPlanFixpoints.day_id, dayId),
      eq(tripPlanFixpoints.spot_ref, osmRef),
      isNull(tripPlanFixpoints.block_id),
    ))
    .returning({ id: tripPlanFixpoints.id });
  return gone.length + unbound.length;
}

/**
 * Take a hard time off a day again. Answers false when it belongs to
 * another plan — one statement rather than a load-then-check, so a
 * fixpoint id from somebody else's trip simply matches nothing.
 */
export async function removeFixpoint(
  planId: number,
  ownerId: number,
  fixpointId: number,
  db: Db = dbDefault,
): Promise<boolean> {
  const [owned] = await db
    .select({ id: tripPlanFixpoints.id })
    .from(tripPlanFixpoints)
    .innerJoin(tripPlanDays, eq(tripPlanFixpoints.day_id, tripPlanDays.id))
    .innerJoin(tripPlanLegs, eq(tripPlanDays.leg_id, tripPlanLegs.id))
    .innerJoin(tripPlans, eq(tripPlanLegs.plan_id, tripPlans.id))
    .where(and(
      eq(tripPlanFixpoints.id, fixpointId),
      eq(tripPlans.id, planId),
      visibleToUser(ownerId),
    ))
    .limit(1);
  if (!owned) return false;

  await db.delete(tripPlanFixpoints).where(eq(tripPlanFixpoints.id, fixpointId));
  return true;
}

/**
 * Tie an appointment to a spot of the trip, or untie it (§4.4).
 *
 * Only an ordinary appointment: a frame belongs to its block and a
 * departure has no spot to visit. Answers false when the fixpoint is not
 * one of this plan's appointments — the caller says which.
 */
export async function setFixpointSpot(
  planId: number,
  ownerId: number,
  fixpointId: number,
  spotRef: string | null,
  db: Db = dbDefault,
  pinReason?: PinReason | null,
): Promise<boolean> {
  const [owned] = await db
    .select({ id: tripPlanFixpoints.id })
    .from(tripPlanFixpoints)
    .innerJoin(tripPlanDays, eq(tripPlanFixpoints.day_id, tripPlanDays.id))
    .innerJoin(tripPlanLegs, eq(tripPlanDays.leg_id, tripPlanLegs.id))
    .innerJoin(tripPlans, eq(tripPlanLegs.plan_id, tripPlans.id))
    .where(and(
      eq(tripPlanFixpoints.id, fixpointId),
      eq(tripPlans.id, planId),
      eq(tripPlanFixpoints.kind, "appointment"),
      isNull(tripPlanFixpoints.block_id),
      visibleToUser(ownerId),
    ))
    .limit(1);
  if (!owned) return false;

  // Untied, the reason goes with the spot: a plain appointment has
  // nothing to be pinned for.
  await db.update(tripPlanFixpoints)
    .set({
      spot_ref: spotRef,
      ...(spotRef === null ? { pin_reason: null } : pinReason !== undefined ? { pin_reason: pinReason } : {}),
    })
    .where(eq(tripPlanFixpoints.id, fixpointId));
  return true;
}

/**
 * Say why a booked visit has its time, or take the reason off. Only a
 * booked visit (an appointment tied to a spot, not a frame): answers
 * false otherwise. The time stays as it is, so nothing is re-planned.
 */
export async function setFixpointPinReason(
  planId: number,
  ownerId: number,
  fixpointId: number,
  pinReason: PinReason | null,
  db: Db = dbDefault,
): Promise<boolean> {
  const [owned] = await db
    .select({ id: tripPlanFixpoints.id })
    .from(tripPlanFixpoints)
    .innerJoin(tripPlanDays, eq(tripPlanFixpoints.day_id, tripPlanDays.id))
    .innerJoin(tripPlanLegs, eq(tripPlanDays.leg_id, tripPlanLegs.id))
    .innerJoin(tripPlans, eq(tripPlanLegs.plan_id, tripPlans.id))
    .where(and(
      eq(tripPlanFixpoints.id, fixpointId),
      eq(tripPlans.id, planId),
      eq(tripPlanFixpoints.kind, "appointment"),
      isNull(tripPlanFixpoints.block_id),
      isNotNull(tripPlanFixpoints.spot_ref),
      visibleToUser(ownerId),
    ))
    .limit(1);
  if (!owned) return false;
  await db.update(tripPlanFixpoints).set({ pin_reason: pinReason }).where(eq(tripPlanFixpoints.id, fixpointId));
  return true;
}

/** A spot this trip has turned down (§5). */
export interface HiddenSpot {
  osmRef: string;
  /** What it was called when it was hidden — the list has to name it. */
  name: string | null;
  hiddenAt: string;
}

/**
 * Remember a "no" for the whole trip.
 *
 * The row itself belongs to the region database and comes back from
 * every search, so the only thing that can be kept is the answer
 * (§20.5 sketches the same mechanism for the idea pool). Per trip
 * rather than per leg: a place the family turned down in Lisbon is not
 * wanted on the second Lisbon day either.
 */
export async function hideSpot(
  planId: number,
  osmRef: string,
  name: string | null,
  userId: number,
  db: Db = dbDefault,
): Promise<void> {
  await db
    .insert(tripHiddenSpots)
    .values({ plan_id: planId, osm_ref: osmRef, name, hidden_by: userId })
    // Hiding twice is not an error, and the second answer is the same
    // as the first.
    .onConflictDoUpdate({
      target: [tripHiddenSpots.plan_id, tripHiddenSpots.osm_ref],
      set: { name, hidden_by: userId, hidden_at: new Date().toISOString() },
    });
}

/** Take the "no" back. Answers false when there was none. */
export async function unhideSpot(
  planId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<boolean> {
  const deleted = await db
    .delete(tripHiddenSpots)
    .where(and(eq(tripHiddenSpots.plan_id, planId), eq(tripHiddenSpots.osm_ref, osmRef)))
    .returning({ id: tripHiddenSpots.id });
  return deleted.length > 0;
}

/** What this trip has turned down, newest first. */
export async function listHiddenSpots(
  planId: number,
  db: Db = dbDefault,
): Promise<HiddenSpot[]> {
  const rows = await db
    .select()
    .from(tripHiddenSpots)
    .where(eq(tripHiddenSpots.plan_id, planId))
    .orderBy(desc(tripHiddenSpots.hidden_at));
  return rows.map((row) => ({
    osmRef: row.osm_ref,
    name: row.name,
    hiddenAt: row.hidden_at,
  }));
}

/**
 * The references the planner must not propose again for this trip.
 *
 * Read once per planning run and handed to the candidate scoring, so a
 * hidden spot never even becomes a candidate — filtering later would
 * leave it in the reasons, in the counts and in the pool.
 */
export async function hiddenRefs(
  planId: number,
  db: Db = dbDefault,
): Promise<Set<string>> {
  const rows = await db
    .select({ osmRef: tripHiddenSpots.osm_ref })
    .from(tripHiddenSpots)
    .where(eq(tripHiddenSpots.plan_id, planId));
  return new Set(rows.map((r) => r.osmRef));
}

/**
 * Take a spot out of every pool and every day of a trip.
 *
 * The counterpart to hiding: the answer is remembered, and what is
 * already on the plan goes with it. Days that lost a stop are handed
 * back so the caller can rewalk them — the walk either side of the gap
 * has changed, and a day that still describes the old one is wrong in
 * a way nobody would notice until they stood there (§8.4).
 */
export async function purgeSpot(
  planId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<{ removedFromPool: boolean; dayIds: number[] }> {
  const legs = await db
    .select({ id: tripPlanLegs.id })
    .from(tripPlanLegs)
    .where(eq(tripPlanLegs.plan_id, planId));
  const legIds = legs.map((l) => l.id);
  if (legIds.length === 0) return { removedFromPool: false, dayIds: [] };

  const removed = await db
    .delete(tripPlanPool)
    .where(and(inArray(tripPlanPool.leg_id, legIds), eq(tripPlanPool.osm_ref, osmRef)))
    .returning({ id: tripPlanPool.id });

  const days = await db
    .select({ id: tripPlanDays.id })
    .from(tripPlanDays)
    .where(inArray(tripPlanDays.leg_id, legIds));
  const dayIds = days.map((d) => d.id);
  if (dayIds.length === 0) return { removedFromPool: removed.length > 0, dayIds: [] };

  const blocks = await db
    .select({ id: tripPlanBlocks.id, dayId: tripPlanBlocks.day_id })
    .from(tripPlanBlocks)
    .where(inArray(tripPlanBlocks.day_id, dayIds));
  const dayByBlock = new Map(blocks.map((b) => [b.id, b.dayId]));

  const deletedStops = await db
    .delete(tripPlanStops)
    .where(and(
      inArray(tripPlanStops.block_id, [...dayByBlock.keys()]),
      eq(tripPlanStops.osm_ref, osmRef),
    ))
    .returning({ blockId: tripPlanStops.block_id });

  const touched = new Set<number>();
  for (const stop of deletedStops) {
    const dayId = dayByBlock.get(stop.blockId);
    if (dayId !== undefined) touched.add(dayId);
  }
  return { removedFromPool: removed.length > 0, dayIds: [...touched] };
}

/**
 * Write what a person has to say about one place on one leg (§9.2).
 *
 * An upsert on (leg, osmRef): the pair is what a person means, and
 * they mean the same place whether it currently sits in the pool, on a
 * day, or nowhere at all. A row whose fields are all empty is deleted
 * rather than kept, so "clear the note" leaves no trace behind and the
 * spot goes back to showing what the find brought with it.
 */
export async function saveSpotNote(
  legId: number,
  osmRef: string,
  fields: {
    title: string | null;
    note: string | null;
    url: string | null;
    dwellMinutes: number | null;
    photoStop: boolean;
  },
  userId: number,
  db: Db = dbDefault,
): Promise<void> {
  // A row that says nothing is deleted — and a photo stop says
  // something, so an otherwise empty row with the flag set stays.
  const empty = fields.title === null && fields.note === null && fields.url === null
    && fields.dwellMinutes === null && !fields.photoStop;
  if (empty) {
    await db
      .delete(tripSpotNotes)
      .where(and(eq(tripSpotNotes.leg_id, legId), eq(tripSpotNotes.osm_ref, osmRef)));
    return;
  }

  await db
    .insert(tripSpotNotes)
    .values({
      leg_id: legId,
      osm_ref: osmRef,
      title: fields.title,
      note: fields.note,
      url: fields.url,
      dwell_minutes: fields.dwellMinutes,
      photo_stop: fields.photoStop,
      updated_by: userId,
    })
    .onConflictDoUpdate({
      target: [tripSpotNotes.leg_id, tripSpotNotes.osm_ref],
      set: {
        title: fields.title,
        note: fields.note,
        url: fields.url,
        dwell_minutes: fields.dwellMinutes,
        photo_stop: fields.photoStop,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      },
    });
}

/** What is written about one place on one leg, or undefined. */
export async function findSpotNote(
  legId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<SpotNote | undefined> {
  const [row] = await db
    .select()
    .from(tripSpotNotes)
    .where(and(eq(tripSpotNotes.leg_id, legId), eq(tripSpotNotes.osm_ref, osmRef)))
    .limit(1);
  if (!row) return undefined;
  return {
    osmRef: row.osm_ref,
    title: row.title,
    note: row.note,
    url: row.url,
    dwellMinutes: row.dwell_minutes,
    photoStop: row.photo_stop,
  };
}

/** One pool entry, or undefined. */
export async function findInPool(
  legId: number,
  osmRef: string,
  db: Db = dbDefault,
): Promise<StoredCandidate | undefined> {
  const [row] = await db
    .select()
    .from(tripPlanPool)
    .where(and(eq(tripPlanPool.leg_id, legId), eq(tripPlanPool.osm_ref, osmRef)))
    .limit(1);
  if (!row) return undefined;
  return {
    osmRef: row.osm_ref,
    name: row.name,
    localName: row.local_name,
    wikipediaUrl: row.wikipedia_url,
    facadeAzimuth: row.facade_azimuth,
    kind: row.kind,
    extent: storedExtent(row.extent),
    lat: row.lat,
    lon: row.lon,
    category: row.category,
    dwellMinutes: row.dwell_minutes,
    score: row.score,
    reasons: (row.reasons ?? []) as string[],
    origin: row.origin,
    note: row.note,
    sourceUrl: row.source_url,
    priority: priorityOf(row.priority),
    openingHours: row.opening_hours,
    unmatched: row.unmatched,
  };
}
