/**
 * The service middleware that queues the writes of one trip
 * (`plan-lock.ts`): every request that may change a trip — any method
 * but GET, with a `planId` in its path — runs under that trip's lock.
 *
 * Left out are the POSTs that only read and can take a while (a search,
 * the highlights, the weather, a proposal that writes nothing): they
 * must not keep a placement waiting.
 */

import { middleware } from "encore.dev/api";
import { withPlanLock } from "./plan-lock";

/** Endpoints that take a body but write nothing to the trip. */
export const READ_ONLY_POSTS: ReadonlySet<string> = new Set([
  "tripHighlights",
  "searchPlaces",
  "dayLight",
  "dayForecast",
  "weatherProposal",
  "weatherDaySwapProposal",
  "splitSuggestion",
  "suggestPlanDocuments",
  "fillTripDay",
  "fillTripStay",
  "suggestTripDay",
  "suggestTripName",
]);

/** The trip a request may change, or null when it changes none. */
export function lockedPlanId(meta: {
  method: string;
  endpoint: string;
  pathParams: Record<string, unknown> | undefined;
}): number | null {
  if (meta.method === "GET" || meta.method === "HEAD" || meta.method === "OPTIONS") return null;
  if (READ_ONLY_POSTS.has(meta.endpoint)) return null;
  const planId = Number(meta.pathParams?.planId);
  return Number.isInteger(planId) && planId > 0 ? planId : null;
}

export const planWriteLock = middleware({}, async (req, next) => {
  const meta = req.requestMeta;
  if (!meta || meta.type !== "api-call") return await next(req);
  const planId = lockedPlanId({
    method: meta.method,
    endpoint: meta.api.endpoint,
    pathParams: meta.pathParams,
  });
  if (planId === null) return await next(req);
  return await withPlanLock(planId, () => next(req));
});
