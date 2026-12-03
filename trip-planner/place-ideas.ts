/**
 * Ideas belong to the place, not to one stay there.
 *
 * A trip may come back to the same place: Lisbon at the start and again
 * for the last two nights before the flight. The ideas live in the pool
 * of the stay they were added on, and until now only that stay showed
 * them, so the second stay started empty and nothing from the first
 * could be put on one of its days.
 *
 * Nothing is copied. Each idea stays one row in the pool of the stay it
 * was added on; every other stay at the same place reads it as
 * `sharedIdeas`, and whatever acts on an idea (placing it on a day,
 * dropping it, its priority, its category, "Tag füllen") finds the row
 * in whichever of those stays holds it. Placing it on a day of either
 * stay takes it out of the pool, and so out of both lists.
 */

import { haversineMeters } from "./travel";

/** Two bases this close are the same place, whatever they are called. */
export const SAME_PLACE_M = 2_000;

/**
 * Two bases with the same name this close are the same place too: the
 * same town with another hotel the second time.
 */
export const SAME_NAMED_PLACE_M = 30_000;

export interface PlaceLeg {
  id: number;
  position: number;
  kind: "stay" | "transit";
  title: string | null;
  anchor: { lat: number; lon: number };
}

function nameOf(leg: PlaceLeg): string | null {
  const name = leg.title?.trim().toLocaleLowerCase("de");
  return name ? name : null;
}

/** Are two stays at the same place? Journeys never are. */
export function samePlace(a: PlaceLeg, b: PlaceLeg): boolean {
  if (a.kind !== "stay" || b.kind !== "stay") return false;
  const distance = haversineMeters(a.anchor, b.anchor);
  if (distance <= SAME_PLACE_M) return true;
  const name = nameOf(a);
  return name !== null && name === nameOf(b) && distance <= SAME_NAMED_PLACE_M;
}

/**
 * The stays whose ideas this leg shows: itself first, then every other
 * stay at the same place in the order of the trip.
 */
export function ideaLegs<L extends PlaceLeg>(legs: readonly L[], leg: L): L[] {
  return [leg, ...legs.filter((other) => other.id !== leg.id && samePlace(leg, other))];
}

/** The ids of those stays, for a query on the pool. */
export function ideaLegIds<L extends PlaceLeg>(legs: readonly L[], leg: L): number[] {
  return ideaLegs(legs, leg).map((l) => l.id);
}

/**
 * The ideas of the other stays at the same place, once each and never
 * one this leg already holds itself.
 */
export function sharedIdeasOf<L extends PlaceLeg, C extends { osmRef: string }>(
  legs: readonly L[],
  leg: L,
  poolOf: (leg: L) => readonly C[],
): C[] {
  const seen = new Set(poolOf(leg).map((c) => c.osmRef));
  const out: C[] = [];
  for (const other of ideaLegs(legs, leg).slice(1)) {
    for (const idea of poolOf(other)) {
      if (seen.has(idea.osmRef)) continue;
      seen.add(idea.osmRef);
      out.push(idea);
    }
  }
  return out;
}

/**
 * The stay whose pool holds this idea: the leg itself when it does,
 * else the first other stay at the same place that does.
 */
export function ideaHolder<L extends PlaceLeg & { pool: readonly { osmRef: string }[] }>(
  legs: readonly L[],
  leg: L,
  osmRef: string,
): L | undefined {
  return ideaLegs(legs, leg).find((l) => l.pool.some((c) => c.osmRef === osmRef));
}

/** Every idea a stay shows: its own, then those it shares. */
export function ideasOfLeg<C>(leg: { pool: readonly C[]; sharedIdeas?: readonly C[] }): C[] {
  return [...leg.pool, ...(leg.sharedIdeas ?? [])];
}
