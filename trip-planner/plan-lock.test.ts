import { describe, expect, it } from "vitest";
import { planLockBusy, withPlanLock } from "./plan-lock";
import { lockedPlanId } from "./plan-write-lock";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("one write to a trip at a time", () => {
  it("runs the writes of one trip one after another, in the order they came", async () => {
    const seen: string[] = [];
    const write = (name: string) => withPlanLock(7, async () => {
      seen.push(`${name} reads`);
      await tick();
      seen.push(`${name} writes`);
    });
    await Promise.all([write("place"), write("re-plan"), write("order")]);
    expect(seen).toEqual([
      "place reads", "place writes",
      "re-plan reads", "re-plan writes",
      "order reads", "order writes",
    ]);
    expect(planLockBusy(7)).toBe(false);
  });

  it("lets two trips write at the same time", async () => {
    const seen: string[] = [];
    await Promise.all([1, 2].map((planId) => withPlanLock(planId, async () => {
      seen.push(`${planId} in`);
      await tick();
      seen.push(`${planId} out`);
    })));
    expect(seen.slice(0, 2).sort()).toEqual(["1 in", "2 in"]);
  });

  it("is re-entrant, and a failed write lets the next one in", async () => {
    const nested = await withPlanLock(3, () => withPlanLock(3, async () => "inner"));
    expect(nested).toBe("inner");
    await expect(withPlanLock(3, async () => { throw new Error("kaputt"); })).rejects.toThrow("kaputt");
    expect(await withPlanLock(3, async () => "next")).toBe("next");
    expect(planLockBusy(3)).toBe(false);
  });

  it("goes ahead after waiting too long for a write that hangs", async () => {
    let release!: () => void;
    const hanging = withPlanLock(4, () => new Promise<void>((resolve) => { release = resolve; }));
    await tick();
    expect(await withPlanLock(4, async () => "went ahead", 20)).toBe("went ahead");
    release();
    await hanging;
  });
});

describe("which requests take the lock", () => {
  it("is every change with a plan id, and no read", () => {
    expect(lockedPlanId({ method: "POST", endpoint: "placeFromPool", pathParams: { planId: "12" } })).toBe(12);
    expect(lockedPlanId({ method: "PUT", endpoint: "putTripItinerary", pathParams: { planId: 12 } })).toBe(12);
    expect(lockedPlanId({ method: "GET", endpoint: "getTripPlan", pathParams: { planId: "12" } })).toBeNull();
    expect(lockedPlanId({ method: "POST", endpoint: "tripHighlights", pathParams: { planId: "12" } })).toBeNull();
    expect(lockedPlanId({ method: "POST", endpoint: "createTripPlan", pathParams: {} })).toBeNull();
  });
});
