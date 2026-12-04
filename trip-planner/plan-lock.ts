/**
 * One change to a trip at a time.
 *
 * Every write to a trip reads the plan, works out the new days and pool,
 * and writes them back whole: a placement rewrites the day's stops and
 * deletes the idea's pool row, a re-plan after a fixed time rewrites the
 * days of every stay, "Löschen" rewrites the day and the stay's pool. Two
 * of these at once each start from the plan as it was, and the second
 * write takes back the first — a spot placed while the re-plan after a
 * new fixed time was still running (seconds on a long trip), or by the
 * other traveller on the same day, was gone from the day *and* from the
 * ideas, because the placement had already taken it out of the pool.
 *
 * So the writes of one trip queue up here. The service middleware takes
 * the lock for every changing request with a `planId` (`plan-write-lock.ts`),
 * the background jobs that write days take it themselves. Re-entrant
 * within one call: an undo that runs another endpoint's handler (a plain
 * function call in the same service) already holds it.
 *
 * In process, because the app runs as one process; a second instance
 * would need a lock in the database instead.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import log from "encore.dev/log";

/**
 * How long a write waits for the one before it. A write that hangs (a
 * router that never answers) must not lock the trip for good: after this
 * the next one goes ahead and says so in the log.
 */
export const PLAN_LOCK_WAIT_MS = 90_000;

const tails = new Map<number, Promise<void>>();
const held = new AsyncLocalStorage<ReadonlySet<number>>();

/** Run `fn` as the only write to this trip; nested calls for the same trip run straight away. */
export async function withPlanLock<T>(
  planId: number,
  fn: () => Promise<T>,
  waitMs: number = PLAN_LOCK_WAIT_MS,
): Promise<T> {
  const mine = held.getStore();
  if (mine?.has(planId)) return await fn();

  const before = tails.get(planId) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  const tail = before.then(() => done);
  tails.set(planId, tail);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = await Promise.race([
    before.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), waitMs); }),
  ]);
  if (timer) clearTimeout(timer);
  if (!waited) log.warn("trip write went ahead after waiting for the one before it", { planId, waitMs });

  try {
    return await held.run(new Set([...(mine ?? []), planId]), fn);
  } finally {
    release();
    if (tails.get(planId) === tail) tails.delete(planId);
  }
}

/** Whether a write to this trip is running or waiting (for tests). */
export function planLockBusy(planId: number): boolean {
  return tails.has(planId);
}
