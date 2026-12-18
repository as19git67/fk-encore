/**
 * The limits of one script run. The app sends its own (never above these)
 * and enforces them again on its side; the runner holds them as a ceiling
 * whatever the app sends.
 */
export const CEILING = Object.freeze({
  /**
   * Wall time of a run, waiting for tools included: the hard end. Long,
   * because a loop over hundreds of albums waits on the app most of the
   * time, and waiting costs the runner nothing.
   */
  wallMs: 15 * 60_000,
  /**
   * Time the program itself computes, waiting for tools not counted. This is
   * what a runaway loop burns; it stays short whatever the wall time is.
   */
  computeMs: 20_000,
  /** QuickJS heap of a run. */
  memoryBytes: 64 * 1024 * 1024,
  /** Tool calls of a run. */
  maxCalls: 2000,
  /** Length of the program. */
  maxCodeChars: 8000,
  /** log() lines kept, and characters over all of them. */
  maxLogLines: 200,
  maxLogChars: 8000,
  /** The returned value as JSON; longer is an error, not a cut. */
  maxValueChars: 200_000,
  /** Tool names a run may see. */
  maxTools: 300,
  /** One message on the wire (a tool result). */
  maxLineBytes: 16 * 1024 * 1024,
});

/** The app's limits, each held to the ceiling. */
export function effectiveLimits(asked) {
  const out = {};
  for (const [key, ceiling] of Object.entries(CEILING)) {
    const v = asked && Number.isFinite(asked[key]) && asked[key] > 0 ? Math.floor(asked[key]) : ceiling;
    out[key] = Math.min(v, ceiling);
  }
  return out;
}
