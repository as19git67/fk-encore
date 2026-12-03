/**
 * Visits — HTTP endpoints (§6.4, §7.1).
 *
 * The device decides *that* a visit happened; this decides what to do
 * about it, and the split matters. Detection needs the position, and
 * the position stays on the phone — so what arrives here is an event
 * ("X was at Y from 13:40 to 14:20, because of a dwell and a photo")
 * and never a track.
 *
 * The verdict is recomputed here rather than trusted from the request.
 * Not because a device is hostile, but because the rule — one signal
 * asks, two act (§6.4) — is a product decision, and a product decision
 * that lives in two places drifts. `visits.ts` owns it.
 */

import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { requirePermission } from "../user/auth-handler";
import { dayWalkOfStored } from "./day-walk";
import { insertStop, MoveError, moveStop } from "./move";
import { findInPool, loadPlan, removeFromPool, saveMovedDays, setStopStatus, type StoredPlan } from "./plan-store";
import {
  answerVisit,
  findVisit,
  linkVisit,
  listVisits,
  recordVisit,
  setVisitWeather,
  undoVisit,
  undoVisitsOfStop,
  type StoredVisit,
} from "./visit-store";
import { visitWeather } from "./visit-weather";
import { placeVisitedStop } from "./visit-place";
import { assessVisit, isOnTheWay, type VisitVerdict } from "./visits";

export interface ReportVisitRequest {
  planId: number;
  /** The planned stop this confirms. Omit for an unplanned stay. */
  stopId?: number;
  /** Where it was. Required for an unplanned stay, ignored for a stop. */
  lat?: number;
  lon?: number;
  name?: string;
  osmRef?: string;
  /** ISO timestamps as the device recorded them. */
  arrivedAt: string;
  leftAt?: string;
  /** Minutes spent there, as the device measured them. */
  dwellMinutes?: number;
  /** A photo the POI matcher tied to this spot. */
  hasMatchingPhoto?: boolean;
  /** A receipt or card payment in the window. */
  hasPayment?: boolean;
  /** The traveller said so outright. */
  manual?: boolean;
  /**
   * The device's offset from UTC at the arrival, in minutes. With it, a
   * confirmed visit moves the stop into the block it happened in
   * (§8.5); without it — an older app — the stop is only ticked.
   */
  utcOffsetMinutes?: number;
}

export interface ReportVisitResponse {
  /** none | suggested | confirmed — see visits.ts for what each means. */
  verdict: VisitVerdict;
  /** How long the group had to stay for the dwell to count. */
  thresholdMinutes: number;
  /** Null when the verdict was `none`: nothing worth recording happened. */
  visit: StoredVisit | null;
}

/**
 * Report what the device observed at one spot.
 *
 * Returns the verdict as well as the row, because the app needs to know
 * whether to ask ("wart ihr hier?") or to say quietly that it ticked
 * something off — and that is the same distinction §6.4 draws.
 */
export const reportVisit = api(
  { expose: true, method: "POST", path: "/trip-planner/plans/:planId/visits", auth: true },
  async (req: ReportVisitRequest): Promise<ReportVisitResponse> => {
    const userId = requireUser();

    const plan = await loadPlan(req.planId, userId);
    if (!plan) throw APIError.notFound("plan not found");

    const offset = validOffset(req.utcOffsetMinutes);
    const arrivedAt = validateTimestamp(req.arrivedAt, "arrivedAt");
    const leftAt = req.leftAt === undefined ? null : validateTimestamp(req.leftAt, "leftAt");
    if (leftAt !== null && leftAt < arrivedAt) {
      throw APIError.invalidArgument("leftAt cannot be before arrivedAt");
    }

    // A reported stop pins the visit to a place the plan already knows;
    // an unplanned stay has to bring its own coordinates.
    const stop = req.stopId === undefined ? null : findStop(plan, req.stopId);
    if (req.stopId !== undefined && !stop) {
      throw APIError.notFound(`stop ${req.stopId} not found in this plan`);
    }

    const lat = stop?.stop.lat ?? req.lat;
    const lon = stop?.stop.lon ?? req.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw APIError.invalidArgument(
        "an unplanned stay needs lat and lon — there is no stop to take them from",
      );
    }

    const assessment = assessVisit(
      {
        dwellMinutes: dwellMinutes(req, arrivedAt, leftAt),
        hasMatchingPhoto: req.hasMatchingPhoto,
        hasPayment: req.hasPayment,
        manual: req.manual,
      },
      {
        plannedDwellMinutes: stop?.stop.dwellMinutes ?? 0,
        onTheWay: stop ? isOnTheWay(stop.dayRefs, stop.stop.osmRef) : false,
      },
    );

    if (assessment.verdict === "none") {
      // Nothing worth recording. Saying so is the answer — writing a row
      // for every geofence crossing would turn the diary into a track.
      return {
        verdict: "none",
        thresholdMinutes: assessment.thresholdMinutes,
        visit: null,
      };
    }

    const visit = await recordVisit({
      planId: req.planId,
      userId,
      stopId: stop?.stop.rowId ?? null,
      osmRef: stop?.stop.osmRef ?? req.osmRef ?? null,
      name: stop?.stop.name ?? req.name ?? null,
      lat: lat as number,
      lon: lon as number,
      arrivedAt: arrivedAt.toISOString(),
      leftAt: leftAt?.toISOString() ?? null,
      sources: assessment.signals,
      confirmed: assessment.verdict === "confirmed",
    });
    await keepWeather(visit);

    // "Zwei Signale setzen den Status stumm" (§6.4) — the second half
    // of that sentence. The diary row alone left the stop "planned",
    // so a visit two signals agreed on still had to be ticked by hand.
    if (assessment.verdict === "confirmed" && stop && visit.confirmed) {
      await tickVisited(req.planId, userId, stop.stop.rowId, arrivedAt, offset);
    }

    return {
      verdict: assessment.verdict,
      thresholdMinutes: assessment.thresholdMinutes,
      visit: await reread(req.planId, userId, visit),
    };
  },
);

export interface ListVisitsResponse {
  visits: StoredVisit[];
}

/** The diary: every visit of a plan, oldest first. */
export const listTripVisits = api(
  { expose: true, method: "GET", path: "/trip-planner/plans/:planId/visits", auth: true },
  async ({ planId }: { planId: number }): Promise<ListVisitsResponse> => {
    const userId = requireUser();
    const visits = await listVisits(planId, userId);
    if (visits === null) throw APIError.notFound("plan not found");
    return { visits };
  },
);

export interface AnswerVisitRequest {
  planId: number;
  visitId: number;
  /** True for "yes, we were there", false for "no". */
  confirmed: boolean;
  /** The device's offset from UTC, as on the report. */
  utcOffsetMinutes?: number;
}

/**
 * Answer "wart ihr hier?".
 *
 * A no is remembered rather than deleted: the same stay would otherwise
 * be re-detected on the next sync and offered again, which is the
 * nagging §6.4 exists to avoid.
 */
export const answerTripVisit = api(
  { expose: true, method: "POST", path: "/trip-planner/plans/:planId/visits/answer", auth: true },
  async (req: AnswerVisitRequest): Promise<{ visit: StoredVisit }> => {
    const userId = requireUser();
    const offset = validOffset(req.utcOffsetMinutes);
    const visit = await answerVisit(req.planId, userId, req.visitId, req.confirmed === true);
    if (!visit) throw APIError.notFound("visit not found");
    // A yes is the tick: the answer was asked for exactly this.
    if (visit.confirmed && visit.stopId !== null) {
      await tickVisited(req.planId, userId, visit.stopId, new Date(visit.arrivedAt), offset);
    }
    return { visit: await reread(req.planId, userId, visit) };
  },
);

export interface UndoVisitResponse {
  plan: StoredPlan;
}

/**
 * Take a check back (reise-planen-und-unterwegs.md, stage 5): "Doch
 * nicht" right after an automatic one, "Nicht besucht" later, or an
 * unplanned stay out of the diary.
 *
 * A check by hand is deleted; one the device made is kept as
 * dismissed, so the same stay is not ticked again on the next sync.
 * The stop goes back to open unless somebody else's visit still holds
 * it.
 */
export const undoTripVisit = api(
  { expose: true, method: "DELETE", path: "/trip-planner/plans/:planId/visits/:visitId", auth: true },
  async ({ planId, visitId }: { planId: number; visitId: number }): Promise<UndoVisitResponse> => {
    const userId = requireUser();
    const plan = await loadPlan(planId, userId);
    if (!plan) throw APIError.notFound("plan not found");
    const visit = await undoVisit(planId, userId, visitId);
    if (!visit) throw APIError.notFound("visit not found");

    if (visit.stopId !== null) {
      const others = (await listVisits(planId, plan.ownerId)) ?? [];
      const held = others.some((v) => v.stopId === visit.stopId && v.confirmed && !v.dismissed);
      if (!held) await setStopStatus(planId, userId, visit.stopId, "planned");
    }
    const updated = await loadPlan(planId, userId);
    if (!updated) throw APIError.notFound("plan not found");
    return { plan: updated };
  },
);

export interface AdoptVisitRequest {
  planId: number;
  visitId: number;
  legIndex: number;
  dayIndex: number;
  /** The spots block it goes into: the day at the quarters or an excursion. */
  blockId: string;
}

/**
 * An unplanned stay of the diary taken onto the day as the done stop it
 * was: "In den Ausflug übernehmen" in the ⋯ of the stay.
 *
 * For a stay the plan never had, and for one whose stop a re-plan lost
 * before visited stops were carried (`carry-stops.ts`): the visit still
 * knows the place, the name and the moment, which is all a done stop
 * needs. It goes after the stops ticked off before it, so the block
 * reads in the order it was lived, and the visit points at it. An idea
 * of the same place leaves the list, as when it is put on a day.
 */
export const adoptTripVisit = api(
  { expose: true, method: "POST", path: "/trip-planner/plans/:planId/visits/:visitId/adopt", auth: true },
  async (req: AdoptVisitRequest): Promise<UndoVisitResponse> => {
    const userId = requireUser();
    const plan = await loadPlan(req.planId, userId);
    if (!plan) throw APIError.notFound("plan not found");
    const visit = await findVisit(plan.id, req.visitId);
    if (!visit || visit.dismissed) throw APIError.notFound("visit not found");
    const leg = plan.legs.find((l) => l.position === req.legIndex);
    if (!leg) throw APIError.notFound(`leg ${req.legIndex} not found in this plan`);
    const day = leg.days.find((d) => d.dayIndex === req.dayIndex);
    if (!day) throw APIError.notFound(`day ${req.dayIndex} not found in this leg`);
    const block = day.blocks.find((b) => b.id === req.blockId);
    if (!block || block.kind !== "spots") throw APIError.invalidArgument("dieser Block nimmt keine Orte auf");
    if (visit.stopId !== null && day.blocks.some((b) => b.stops.some((s) => s.rowId === visit.stopId))) {
      throw APIError.failedPrecondition("dieser Besuch steht schon auf dem Tag");
    }

    const osmRef = visit.osmRef ?? `manual:visit-${visit.id}`;
    const idea = visit.osmRef ? await findInPool(leg.id, visit.osmRef) : undefined;
    const arrived = new Date(visit.arrivedAt);
    const stayed = visit.leftAt
      ? Math.round((new Date(visit.leftAt).getTime() - arrived.getTime()) / 60_000)
      : 0;
    const position = block.stops.reduce(
      (at, stop, index) =>
        stop.status === "done" && (!stop.doneAt || new Date(stop.doneAt).getTime() <= arrived.getTime())
          ? index + 1
          : at,
      0,
    );

    let placed;
    try {
      placed = insertStop({
        blocks: day.blocks,
        stop: {
          osmRef,
          name: idea?.name ?? visit.name ?? "Halt",
          localName: idea?.localName ?? null,
          wikipediaUrl: idea?.wikipediaUrl ?? null,
          facadeAzimuth: idea?.facadeAzimuth ?? null,
          kind: idea?.kind ?? null,
          extent: idea?.extent,
          lat: idea?.lat ?? visit.lat,
          lon: idea?.lon ?? visit.lon,
          category: idea?.category ?? "unknown",
          dwellMinutes: stayed >= 5 ? stayed : (idea?.dwellMinutes ?? 30),
          score: idea?.score ?? 0,
          travelFromPrevious: { minutes: 0, distanceM: 0, travelClass: "short_walk" },
          status: "done",
          doneAt: visit.arrivedAt,
          pinned: true,
          note: idea?.note ?? null,
          sourceUrl: idea?.sourceUrl ?? null,
          origin: idea?.origin ?? "manual",
          priority: idea?.priority,
          openingHours: idea?.openingHours ?? null,
          reasons: idea?.reasons ?? [],
        },
        toBlockId: block.id,
        toPosition: position,
        walk: dayWalkOfStored(leg.anchor, day),
        mode: leg.mode,
      });
    } catch (err) {
      if (err instanceof MoveError) throw APIError.failedPrecondition("dieser Ort steht schon auf dem Tag");
      throw err;
    }
    await saveMovedDays(plan.id, [{ day, blocks: placed.blocks }]);
    if (idea) await removeFromPool(leg.id, osmRef);

    const written = await loadPlan(plan.id, userId);
    if (!written) throw APIError.internal("plan vanished while taking a visit onto the day");
    const stop = written.legs.find((l) => l.id === leg.id)?.days.find((d) => d.dayIndex === day.dayIndex)
      ?.blocks.find((b) => b.id === block.id)?.stops.find((s) => s.osmRef === osmRef);
    if (stop) await linkVisit(plan.id, visit.id, stop.rowId);
    const updated = await loadPlan(plan.id, userId);
    if (!updated) throw APIError.internal("plan vanished while taking a visit onto the day");
    return { plan: updated };
  },
);

/**
 * What a status set by hand means for the diary (stage 5): "Erledigt"
 * is a visit with the source `manual`, at this moment; open again or
 * skipped takes every check of the stop back.
 */
export async function noteStatusByHand(
  plan: StoredPlan,
  userId: number,
  stopId: number,
  status: string,
  now: Date = new Date(),
): Promise<void> {
  if (status !== "done") {
    await undoVisitsOfStop(plan.id, stopId);
    return;
  }
  const found = findStop(plan, stopId);
  if (!found) return;
  // Already ticked by a visit: a second tap adds nothing.
  const visits = (await listVisits(plan.id, plan.ownerId)) ?? [];
  if (visits.some((v) => v.stopId === stopId && v.confirmed && !v.dismissed)) return;
  const visit = await recordVisit({
    planId: plan.id,
    userId,
    stopId,
    osmRef: found.stop.osmRef,
    name: found.stop.name,
    lat: found.stop.lat,
    lon: found.stop.lon,
    arrivedAt: now.toISOString(),
    sources: ["manual"],
    confirmed: true,
  });
  await keepWeather(visit, now);
}

/** The weather of the visit's hour, kept on its row when there is a forecast. */
async function keepWeather(visit: StoredVisit, now: Date = new Date()): Promise<void> {
  if (visit.weather) return;
  const weather = await visitWeather({ lat: visit.lat, lon: visit.lon }, new Date(visit.arrivedAt), now);
  if (!weather) return;
  await setVisitWeather(visit.id, weather);
  visit.weather = weather;
}

/**
 * Tick a stop the device saw visited, at the moment it was visited,
 * and put it in the block that moment falls in (§8.5).
 *
 * The tick carries the arrival rather than "now": the report comes when
 * the group leaves, the answer to "wart ihr hier?" whenever somebody
 * looks at the phone, and neither is when they were there.
 *
 * The move is the drag the travellers could have made themselves, done
 * by `moveStop` so the walks are recomputed the same way. It is left
 * out for the stop a frame placed (§7.3), whose block is at that hour
 * because of it, and for a split block (§6.5), whose stops belong to a
 * branch.
 */
async function tickVisited(
  planId: number,
  userId: number,
  stopId: number,
  arrivedAt: Date,
  utcOffsetMinutes: number | undefined,
): Promise<void> {
  await setStopStatus(planId, userId, stopId, "done", undefined, arrivedAt);
  if (utcOffsetMinutes === undefined) return;

  const plan = await loadPlan(planId, userId);
  if (!plan) return;
  for (const leg of plan.legs) {
    const sourceDay = leg.days.find((d) => d.blocks.some((b) => b.stops.some((s) => s.rowId === stopId)));
    if (!sourceDay) continue;
    const sourceBlock = sourceDay.blocks.find((b) => b.stops.some((s) => s.rowId === stopId))!;
    const osmRef = sourceBlock.stops.find((s) => s.rowId === stopId)!.osmRef;
    if (sourceBlock.branches.length > 0) return;
    if (sourceDay.fixpoints.some((f) => f.spotRef === osmRef)) return;

    const placement = placeVisitedStop({
      days: leg.days,
      startDate: leg.startDate,
      osmRef,
      arrivedAt: arrivedAt.toISOString(),
      utcOffsetMinutes,
    });
    if (!placement) return;
    const targetDay = leg.days.find((d) => d.dayIndex === placement.dayIndex)!;

    let moved;
    try {
      moved = moveStop({
        fromBlocks: sourceDay.blocks,
        toBlocks: sourceDay.id === targetDay.id ? sourceDay.blocks : targetDay.blocks,
        osmRef,
        toBlockId: placement.blockId,
        toPosition: placement.position,
        walk: dayWalkOfStored(leg.anchor, sourceDay),
        toWalk: dayWalkOfStored(leg.anchor, targetDay),
        mode: leg.mode,
      });
    } catch (err) {
      // The tick stands; only the move did not work out.
      if (err instanceof MoveError) return;
      throw err;
    }

    const days = sourceDay.id === targetDay.id
      ? [{ day: sourceDay, blocks: moved.fromBlocks }]
      : [{ day: sourceDay, blocks: moved.fromBlocks }, { day: targetDay, blocks: moved.toBlocks }];
    // The rewrite gives the stops new rows; the save keeps the
    // diary's links to them.
    await saveMovedDays(plan.id, days);
    return;
  }
}

/** The visit as it now reads, after a move may have relinked it. */
async function reread(planId: number, userId: number, visit: StoredVisit): Promise<StoredVisit> {
  const visits = await listVisits(planId, userId);
  return visits?.find((v) => v.id === visit.id) ?? visit;
}

function validOffset(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < -720 || value > 840) {
    throw APIError.invalidArgument("utcOffsetMinutes must be between -720 and 840");
  }
  return value;
}

/**
 * Prefer what the device measured; fall back to the two timestamps.
 * A stay still open has no duration yet, which is not zero — the group
 * is standing there right now.
 */
function dwellMinutes(
  req: ReportVisitRequest,
  arrivedAt: Date,
  leftAt: Date | null,
): number | undefined {
  if (typeof req.dwellMinutes === "number" && Number.isFinite(req.dwellMinutes)) {
    return Math.max(0, req.dwellMinutes);
  }
  if (!leftAt) return undefined;
  return Math.round((leftAt.getTime() - arrivedAt.getTime()) / 60_000);
}

/** The stop, plus the day's walking order, which the threshold needs. */
function findStop(
  plan: StoredPlan | null,
  stopId: number,
): { stop: { rowId: number; osmRef: string; name: string | null; lat: number; lon: number; dwellMinutes: number }; dayRefs: string[] } | null {
  for (const leg of plan?.legs ?? []) {
    for (const day of leg.days) {
      const refs = day.blocks.flatMap((b) => b.stops.map((s) => s.osmRef));
      for (const block of day.blocks) {
        const stop = block.stops.find((s) => s.rowId === stopId);
        if (stop) return { stop, dayRefs: refs };
      }
    }
  }
  return null;
}

function requireUser(): number {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "photos.view");
  return parseInt(auth.userID, 10);
}

function validateTimestamp(value: string, label: string): Date {
  const date = typeof value === "string" ? new Date(value) : new Date(NaN);
  if (Number.isNaN(date.getTime())) {
    throw APIError.invalidArgument(`${label} must be an ISO timestamp, got '${value}'`);
  }
  return date;
}
