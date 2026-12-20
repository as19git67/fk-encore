/**
 * What a script's `api.<tool>(args)` reaches: the read tools of the user's
 * catalog, run as the user with the same argument check as a call of the
 * model. Write tools are not offered; the only thing a script changes is the
 * chat's collection (`collect`), which a card later writes. Every call that
 * comes back from the runner is checked here again — a runner that broke
 * out of its sandbox can ask for no more than a model's tool call can.
 */

import { checkArguments, normalizeArguments } from "../arguments";
import { collect, collectedCount, type CollectedType } from "../collected";
import type { ToolContext, ToolOutcome, ToolSpec } from "../types";
import type { ScriptCallHandler } from "./runner-client";

export const COLLECT_CALL = "__collect";
export const COLLECTED_CALL = "__collected";
const COLLECT_TYPES: readonly CollectedType[] = ["photo"];
/** Ids one `collect` takes. */
const COLLECT_MAX = 5000;

/** Tools a script may call: the user's read tools, never itself. */
export function scriptTools(tools: ToolSpec[], self: string): ToolSpec[] {
  return tools.filter((t) => t.kind === "read" && t.name !== self);
}

/** What a script gets back from a tool: data, not the table the model reads. */
export function scriptData(outcome: ToolOutcome): Record<string, unknown> {
  const rows = outcome.data ?? outcome.block?.rows ?? [];
  const ids = outcome.ref?.ids ?? [];
  // Two counts with one meaning each: `matched` what the filter found,
  // `picked` what the call kept of it. `total`, the name programs reach for
  // first ("if (!hit.total) continue", "best.total"), is what came back —
  // the picks. As the album's size it reported "die besten 1 %" as every
  // photo of the album (2026-12-19).
  const matched = outcome.matched ?? outcome.rowCount;
  const picked = outcome.ref ? ids.length : rows.length;
  return {
    rows,
    ids,
    matched,
    picked,
    total: picked,
    ...(outcome.matchedCapped ? { matched_at_least: true } : {}),
    ...(outcome.alsoRef ? { [`${outcome.alsoRef.type}_ids`]: outcome.alsoRef.ids } : {}),
    ...(outcome.ref?.truncated ? { truncated: true } : {}),
    // A tool without rows of its own (a sum, a report) is read as text.
    ...(!rows.length && !outcome.ref ? { text: outcome.text } : {}),
  };
}

export interface ScriptBridge {
  handler: ScriptCallHandler;
  names: string[];
  /** Objects put aside in the collection during the run that were not there before. */
  collected(): number;
  /** The calls the run made, for the trace. */
  calls(): ScriptCallTrace[];
}

/** One call a program made: rows it returned, and what tells a miss apart. */
export interface ScriptCallTrace {
  tool: string;
  rows: number;
  error?: string;
  /** The persons the call filtered on, so a wrong id shows as "never matched". */
  personIds?: number[];
  /** The tool's own hint on an empty result (which filter left nothing). */
  hint?: string;
  /** The arguments of a read tool's call, for the trace the benchmark scores. */
  args?: Record<string, unknown>;
}

/**
 * `memory`: the collection lives only for this run (the benchmark, which has
 * no conversation); otherwise it is the chat's, in the database.
 */
export function scriptBridge(tools: ToolSpec[], ctx: ToolContext, self: string, opts: { memory?: boolean } = {}): ScriptBridge {
  const offered = new Map(scriptTools(tools, self).map((t) => [t.name, t]));
  let added = 0;
  const kept = new Set<number>();
  const trace: ScriptCallTrace[] = [];
  const collectType = (v: unknown): CollectedType => {
    if (!COLLECT_TYPES.includes(v as CollectedType)) throw new Error(`collect takes one of: ${COLLECT_TYPES.join(", ")}`);
    return v as CollectedType;
  };
  const handler: ScriptCallHandler = async (name, args) => {
    try {
      if (name === COLLECT_CALL || name === COLLECTED_CALL) {
        if (ctx.conversationId === undefined && !opts.memory) throw new Error("collect needs a saved conversation");
        const type = collectType(args.type);
        if (opts.memory) {
          const ids = name === COLLECT_CALL && Array.isArray(args.ids) ? args.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
          const before = kept.size;
          for (const id of ids) kept.add(id);
          added += kept.size - before;
          trace.push({ tool: name, rows: kept.size - before });
          return name === COLLECT_CALL ? { added: kept.size - before, total: kept.size } : { total: kept.size };
        }
        if (name === COLLECTED_CALL) {
          const total = await collectedCount(ctx.conversationId!, type);
          trace.push({ tool: name, rows: total });
          return { total };
        }
        const raw = args.ids;
        if (!Array.isArray(raw)) throw new Error("collect(type, ids): ids must be an array of ids");
        if (raw.length > COLLECT_MAX) throw new Error(`collect takes at most ${COLLECT_MAX} ids per call`);
        const ids = raw.map(Number);
        if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error("collect(type, ids): every id must be a positive whole number");
        const put = await collect(ctx.conversationId!, type, ids);
        added += put.added;
        trace.push({ tool: name, rows: put.added });
        return put;
      }
      const tool = offered.get(name);
      if (!tool) throw new Error(`${name} is not a read tool here`);
      args = normalizeArguments(tool, args);
      const problems = checkArguments(tool, args);
      if (problems.length) throw new Error(`${name}: ${problems.join("; ")}`);
      const outcome = await tool.run(args, ctx);
      added += outcome.collected ?? 0;
      const personIds = Array.isArray(args.person_ids) ? args.person_ids.map(Number).filter(Number.isFinite) : undefined;
      trace.push({
        tool: name,
        rows: outcome.rowCount,
        args,
        ...(personIds?.length ? { personIds } : {}),
        ...(outcome.rowCount === 0 && outcome.hint ? { hint: outcome.hint } : {}),
      });
      return scriptData(outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      trace.push({ tool: name, rows: 0, error: message });
      throw new Error(message);
    }
  };
  return { handler, names: [...offered.keys()], collected: () => added, calls: () => trace };
}
