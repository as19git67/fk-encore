/**
 * Ideas belong to the place: a trip that comes back to a town shows the
 * town's ideas at every stay there (`place-ideas.ts`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { osmRegionImports, tripPlans, users } from "../db/schema";
import { clearRouterCache } from "../osm-admin/region-router";
import { resetGeoClient, setGeoClient } from "../osm-admin/geo-client";
import { InMemoryGeoClient } from "../osm-admin/geo-client.test-helper";
import { createTripPlan, getTripPlan } from "./plans";
import { addFind } from "./add-find";
import { dropFromPool, placeFromPool } from "./pool";
import { setIdeaPriority } from "./idea-priority";
import { samePlace, sharedIdeasOf, type PlaceLeg } from "./place-ideas";
import type { StoredPlan } from "./plan-store";

const TOWN = { lat: 48.37, lon: 10.9 };
const VILLAGE = { lat: 48.4, lon: 11.4 };
const MUSEUM = { lat: TOWN.lat + 0.004, lon: TOWN.lon };
const TOWER = { lat: TOWN.lat - 0.004, lon: TOWN.lon };

function leg(id: number, title: string | null, anchor: { lat: number; lon: number }, kind: "stay" | "transit" = "stay"): PlaceLeg {
  return { id, position: id, kind, title, anchor };
}

describe("the same place", () => {
  it("is a base within two kilometres, or one of the same name in the same town", () => {
    expect(samePlace(leg(1, "A", TOWN), leg(2, "B", { lat: TOWN.lat + 0.01, lon: TOWN.lon }))).toBe(true);
    expect(samePlace(leg(1, "Musterstadt", TOWN), leg(2, " musterstadt ", { lat: TOWN.lat + 0.1, lon: TOWN.lon }))).toBe(true);
    expect(samePlace(leg(1, "Musterstadt", TOWN), leg(2, "Beispieldorf", VILLAGE))).toBe(false);
    expect(samePlace(leg(1, "Musterstadt", TOWN), leg(2, "Musterstadt", VILLAGE))).toBe(false);
    expect(samePlace(leg(1, null, TOWN), leg(2, null, { lat: TOWN.lat + 0.1, lon: TOWN.lon }))).toBe(false);
  });

  it("is never a journey", () => {
    expect(samePlace(leg(1, "Musterstadt", TOWN), leg(2, "Musterstadt", TOWN, "transit"))).toBe(false);
  });

  it("shares the other stays' ideas once each, never one the stay holds itself", () => {
    const legs = [leg(1, "A", TOWN), leg(2, "B", VILLAGE), leg(3, "C", TOWN), leg(4, "D", TOWN)];
    const pools = new Map<number, Array<{ osmRef: string }>>([
      [1, [{ osmRef: "n:1" }, { osmRef: "n:2" }]],
      [2, [{ osmRef: "n:9" }]],
      [3, [{ osmRef: "n:2" }]],
      [4, [{ osmRef: "n:1" }, { osmRef: "n:3" }]],
    ]);
    const poolOf = (l: PlaceLeg) => pools.get(l.id) ?? [];
    expect(sharedIdeasOf(legs, legs[2], poolOf).map((c) => c.osmRef)).toEqual(["n:1", "n:3"]);
    expect(sharedIdeasOf(legs, legs[1], poolOf)).toEqual([]);
  });
});

beforeEach(async () => {
  await db.delete(tripPlans);
  await db.delete(osmRegionImports);
  clearRouterCache();
  const [user] = await db
    .insert(users)
    .values({ email: `place-ideas-${crypto.randomUUID()}@test.invalid`, name: "Planner", password_hash: "x" })
    .returning({ id: users.id });
  vi.mocked(getAuthData).mockReturnValue({ userID: String(user.id), permissions: ["photos.view"] });
  await db.insert(osmRegionImports).values({
    slug: "europe/west", geofabrik_url: "https://example.com/x.pbf", postgres_db: "nom_west",
    bbox_min_lat: 48.2, bbox_min_lon: 10.5, bbox_max_lat: 48.6, bbox_max_lon: 11.6, status: "ready_running",
  });
  setGeoClient(new InMemoryGeoClient());
  return () => resetGeoClient();
});

/** Musterstadt, Beispieldorf, then Musterstadt again; two ideas added on the first stay. */
async function returningTrip(): Promise<{ plan: StoredPlan; first: number; again: number }> {
  const { plan } = await createTripPlan({
    startEmpty: true,
    legs: [
      { title: "Musterstadt", anchor: TOWN, days: 2, radiusM: 4_000, startDate: "2026-09-05" },
      { title: "Beispieldorf", anchor: VILLAGE, days: 2, radiusM: 4_000 },
      { title: "Musterstadt", anchor: TOWN, days: 2, radiusM: 4_000 },
    ],
  });
  const stays = plan.legs.filter((l) => l.kind === "stay");
  const first = stays[0].position;
  const again = stays[2].position;
  await addFind({ planId: plan.id, legIndex: first, ...MUSEUM, name: "Beispielmuseum", dwellMinutes: 60 });
  await addFind({ planId: plan.id, legIndex: first, ...TOWER, name: "Beispielturm", dwellMinutes: 30 });
  return { plan: (await getTripPlan({ planId: plan.id })).plan, first, again };
}

function legAt(plan: StoredPlan, position: number) {
  return plan.legs.find((l) => l.position === position)!;
}

describe("a stay at a place the trip comes back to", () => {
  it("shows the ideas of the first stay there, and the stay between does not", async () => {
    const { plan, first, again } = await returningTrip();
    expect(legAt(plan, first).pool.map((c) => c.name).sort()).toEqual(["Beispielmuseum", "Beispielturm"]);
    expect(legAt(plan, again).pool).toEqual([]);
    expect(legAt(plan, again).sharedIdeas?.map((c) => c.name).sort()).toEqual(["Beispielmuseum", "Beispielturm"]);
    const between = plan.legs.find((l) => l.kind === "stay" && l.title === "Beispieldorf")!;
    expect(between.sharedIdeas).toBeUndefined();
  });

  it("puts one of them on its own day, and the idea leaves both lists", async () => {
    const { plan, first, again } = await returningTrip();
    const idea = legAt(plan, again).sharedIdeas!.find((c) => c.name === "Beispielmuseum")!;
    const { plan: placed } = await placeFromPool({ planId: plan.id, legIndex: again, dayIndex: 1, osmRef: idea.osmRef });

    const stops = legAt(placed, again).days[1].blocks.flatMap((b) => b.stops);
    expect(stops.map((s) => s.osmRef)).toContain(idea.osmRef);
    expect(legAt(placed, first).pool.map((c) => c.osmRef)).not.toContain(idea.osmRef);
    expect(legAt(placed, again).sharedIdeas?.map((c) => c.osmRef)).not.toContain(idea.osmRef);
  });

  it("sets a priority on and drops an idea of the other stay", async () => {
    const { plan, first, again } = await returningTrip();
    const [museum, tower] = ["Beispielmuseum", "Beispielturm"]
      .map((name) => legAt(plan, again).sharedIdeas!.find((c) => c.name === name)!);

    const { plan: raised } = await setIdeaPriority({ planId: plan.id, legIndex: again, osmRef: museum.osmRef, priority: "must" });
    expect(legAt(raised, first).pool.find((c) => c.osmRef === museum.osmRef)?.priority).toBe("must");
    expect(legAt(raised, again).sharedIdeas?.find((c) => c.osmRef === museum.osmRef)?.priority).toBe("must");

    const { plan: dropped } = await dropFromPool({ planId: plan.id, legIndex: again, osmRef: tower.osmRef });
    expect(legAt(dropped, first).pool.map((c) => c.osmRef)).not.toContain(tower.osmRef);
  });
});
