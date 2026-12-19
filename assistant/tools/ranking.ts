/**
 * Ranking and grouping, the same in every list tool: `rank_by` names a
 * field of the list, `direction` its order, `group_by` splits the ranked
 * rows into groups and `per_group` keeps the first rows of each. "Das beste
 * Foto je Jahr", "die größte Buchung je Monat" and "das älteste Dokument je
 * Absender" are then one call with four arguments, not a loop the model
 * has to write. A new field is one more entry in the tool's table, never a
 * new parameter.
 *
 * The rows come already ranked (the service sorted them), so a group is the
 * first `per_group` rows that share a key, in rank order; the groups keep
 * the order of their first row.
 */

import { int, str } from "../format";
import type { ValueConflict } from "../types";

export interface RankField {
  /** What the model reads next to the name. */
  description: string;
}

export interface Ranking<F extends string> {
  field: F;
  direction: "asc" | "desc";
}

export interface Grouping<G extends string> {
  by: G;
  /** A second key inside each group ('je Person und Jahr'). */
  thenBy?: G;
  perGroup: number;
  /**
   * A share of each group instead of a count: "die 5 % besten je Album" —
   * each group keeps this percent of its own rows, at least one. Groups
   * differ in size, so a count cannot say it.
   */
  percent?: number;
}

/** How many rows a group of this size keeps under the grouping. */
export function keepOf(grouping: Grouping<string>, size: number): number {
  if (grouping.percent === undefined) return grouping.perGroup;
  return Math.max(1, Math.ceil((size * grouping.percent) / 100));
}

/** The rows a grouped list shows in its table: every pick up to a screenful; the result set keeps them all. */
export function groupRowCap(grouping: Grouping<string>, limit: number, rows: number): number {
  return Math.min(rows, grouping.percent === undefined ? limit * grouping.perGroup : limit * PER_GROUP_MAX);
}

/** The key of a row under a grouping: one key, or both joined. */
export function compositeKey<G extends string>(grouping: Grouping<G>, keyOf: (by: G) => string | undefined): string | undefined {
  const first = keyOf(grouping.by) ?? "(none)";
  if (!grouping.thenBy) return keyOf(grouping.by);
  return `${first} · ${keyOf(grouping.thenBy) ?? "(none)"}`;
}

/** The most rows a group keeps; a report, not a list. */
export const PER_GROUP_MAX = 10;

/** `rank_by` and `direction` for a tool's parameters, from its field table. */
/**
 * The name of the order argument: `direction` unless the tool already uses
 * that word for something else (list_transactions: money in or out).
 */
export const ORDER_KEY = "direction";

export function rankProperties<F extends string>(fields: Record<F, RankField>, fallback: NoInfer<F>, orderKey = ORDER_KEY): Record<string, unknown> {
  const names = Object.keys(fields) as F[];
  return {
    rank_by: {
      type: "string",
      enum: names,
      description: `order (default ${fallback}): ${names.map((n) => `${n} = ${fields[n].description}`).join("; ")}; always with ${orderKey}`,
    },
    [orderKey]: {
      type: "string",
      enum: ["desc", "asc"],
      description: "desc = highest/newest/most first ('die größte', 'die meisten', 'die besten'); asc = lowest/oldest/fewest first ('die kleinste', 'die wenigsten', 'das älteste'). Required with rank_by.",
    },
  };
}

/**
 * The schema's `dependentRequired` for the ranking: `rank_by` needs its
 * order. The loop's argument check refuses the call before the tool runs
 * (`checkArguments`), so the refusal holds in the benchmark too, whose
 * tools never run; `parseRanking` below is the same rule inside the tool.
 */
export function rankRequires(orderKey = ORDER_KEY): Record<string, string[]> {
  return { rank_by: [orderKey] };
}

/**
 * `per_group`, `per_group_percent` and `then_by` only mean something under
 * a `group_by`. Without it the tool dropped them without a word: "die 1 %
 * besten" of one album came back as the default 15 of a ranking, and a
 * program read the album's photo count as the number of picks (2026-12-19).
 * A share of one album is `group_by = "album"` with that album.
 */
export function groupRequires(): Record<string, string[]> {
  return { per_group: ["group_by"], per_group_percent: ["group_by"], then_by: ["group_by"] };
}

/** `group_by` and `per_group` for a tool's parameters, from its group table. */
/** How a list tool's summary names its groups: from the same table as group_by, so a new unit shows in both. */
export function groupSummary<G extends string>(groups: Record<G, string>): string {
  const names = Object.keys(groups);
  return `optionally the first per_group (or per_group_percent, a share) of every ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]} (group_by)`;
}

export function groupProperties<G extends string>(groups: Record<G, string>): Record<string, unknown> {
  const names = Object.keys(groups) as G[];
  return {
    group_by: {
      type: "string",
      enum: names,
      description: `'für jedes/je …': the first per_group rows of every ${names.map((n) => `${n} (${groups[n]})`).join(", ")} in rank_by order`,
    },
    then_by: {
      type: "string",
      enum: names,
      description: "a second group inside each group_by ('je Person und Jahr' = group_by person, then_by year); never the same as group_by",
    },
    per_group: { type: "integer", description: `rows per group, 1 (default) to ${PER_GROUP_MAX}` },
    per_group_percent: { type: "integer", description: "instead of per_group: this percent of each group's own rows, at least 1 per group ('die 5 % besten je Album' = per_group_percent 5); 1 to 100; only with group_by (one album: group_by album)" },
  };
}

/**
 * `rank_by` without its order is refused: the GPU runs of 2026-10-27/28
 * never set `asc` for "die wenigsten" on their own, and a wrong default
 * answers the opposite question with a confident row. The error names
 * both values, and the corrected call comes a round later.
 */
export function parseRanking<F extends string>(args: Record<string, unknown>, fields: Record<F, RankField>, fallback: NoInfer<F>, orderKey = ORDER_KEY): Ranking<F> {
  const s = str(args.rank_by);
  const field = s && Object.prototype.hasOwnProperty.call(fields, s) ? (s as F) : fallback;
  const order = str(args[orderKey]);
  if (s && !order) {
    throw new Error(`rank_by ${s} needs ${orderKey}: "desc" for the largest, most or newest first, "asc" for the smallest, fewest or oldest first`);
  }
  return { field, direction: order === "asc" ? "asc" : "desc" };
}

/**
 * then_by repeating group_by, refused before the run: the tool would drop
 * the second level without a word (GPU run of 2026-12-15, "je Person und
 * Jahr" sent as group_by year, then_by year).
 */
export function groupConflicts(): ValueConflict[] {
  return [{
    when: { then_by: { sameAs: "group_by" } },
    reason: "then_by is a second, different group inside each group_by ('je Person und Jahr' = group_by person, then_by year); leave then_by out for one level, or name the other unit",
  }];
}

export function parseGrouping<G extends string>(args: Record<string, unknown>, groups: Record<G, string>): Grouping<G> | undefined {
  const s = str(args.group_by);
  if (!s || !Object.prototype.hasOwnProperty.call(groups, s)) return undefined;
  const t = str(args.then_by);
  const thenBy = t && t !== s && Object.prototype.hasOwnProperty.call(groups, t) ? (t as G) : undefined;
  const percent = int(args.per_group_percent, { min: 1, max: 100 });
  return {
    by: s as G,
    ...(thenBy ? { thenBy } : {}),
    perGroup: int(args.per_group, { min: 1, max: PER_GROUP_MAX }) ?? 1,
    ...(percent !== undefined ? { percent } : {}),
  };
}

export interface Group<T> {
  key: string;
  rows: T[];
  /** How many rows had this key before the group kept its first ones. */
  size: number;
}

/**
 * The first rows of every key, in the order the rows came; a row without a
 * key (no date, no sender) lands under `(none)`. `keep` is a count, or how
 * many a group of a given size keeps (a share: `keepOf`).
 */
export function groupRows<T>(rows: T[], keyOf: (row: T) => string | undefined, keep: number | ((size: number) => number)): Group<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row) ?? "(none)";
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()].map(([key, all]) => ({
    key,
    rows: all.slice(0, Math.max(1, typeof keep === "number" ? keep : keep(all.length))),
    size: all.length,
  }));
}

/** The date units every list tool can group by. */
export type DateUnit = "year" | "quarter" | "month" | "week" | "day";

/** Group keys from a date: YYYY, YYYY-Qn, YYYY-MM, YYYY-Www (ISO week) or YYYY-MM-DD. */
export function dateKey(date: string | null | undefined, unit: DateUnit): string | undefined {
  if (!date || date.length < 7) return undefined;
  if (unit === "year") return date.slice(0, 4);
  if (unit === "month") return date.slice(0, 7);
  if (unit === "quarter") {
    const month = Number(date.slice(5, 7));
    return Number.isFinite(month) && month >= 1 ? `${date.slice(0, 4)}-Q${Math.ceil(month / 3)}` : undefined;
  }
  if (date.length < 10 || !/^\d{4}-\d{2}-\d{2}/.test(date)) return undefined;
  if (unit === "day") return date.slice(0, 10);
  // ISO week: the week with the year's first Thursday is week 1; the key carries the week's own year.
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const DATE_UNITS = new Set<string>(["year", "quarter", "month", "week", "day"]);
export function isDateUnit(by: string): by is DateUnit {
  return DATE_UNITS.has(by);
}

/** The sentence a table note carries about the order and the grouping. */
export function rankNote(ranking: Ranking<string>, grouping: Grouping<string> | undefined, groupCount: number): string {
  const order = `${ranking.field} ${ranking.direction === "asc" ? "ascending (lowest or oldest first)" : "descending (highest or newest first)"}`;
  if (!grouping) return `ordered by ${order}`;
  const of = grouping.thenBy ? `${grouping.by} and ${grouping.thenBy}` : grouping.by;
  const first = grouping.percent !== undefined
    ? `the first ${grouping.percent} % of the rows (at least one)`
    : grouping.perGroup === 1 ? "the first row" : `the first ${grouping.perGroup} rows`;
  return `ordered by ${order}, ${first} of each ${of} (${groupCount} groups); the group column says which`;
}
