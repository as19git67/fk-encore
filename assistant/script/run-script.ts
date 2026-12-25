/**
 * `run_script`: the model writes a short program over the read tools and it
 * runs in the script runner (documentation/plans/assistent-skripte.md). For
 * a task with a loop over many items — every album of twenty years, every
 * person, every month — one program replaces dozens of tool rounds and the
 * guards that tried to make one call do it all.
 *
 * With the user's setting "Programme vor dem Ausführen zeigen" the call
 * becomes a card instead: it shows the program, and only "Ausführen" runs it
 * (`scriptProposalDefinition`); the app then asks the assistant to go on,
 * like after any card.
 */

import { toolDefinition } from "../catalog";
import { collectedCount } from "../collected";
import { str } from "../format";
import { writeTool, type ActionResult, type PreparedAction, type ScriptPreview, type WriteToolDefinition } from "../proposals";
import type { ToolContext, ToolSpec } from "../types";
import { scriptBridge, type ScriptCallTrace } from "./bridge";
import { configuredRunner, type ScriptOutcome, type ScriptRunner } from "./runner-client";

export const RUN_SCRIPT_NAME = "run_script";
export const MAX_SCRIPT_CHARS = 8000;
const MAX_PURPOSE_CHARS = 200;
/** What the model reads of the returned value and of the log. */
const VALUE_CHARS = 6000;
const LOG_LINES = 40;
const LOG_CHARS = 3000;

const PARAMETERS = {
  type: "object" as const,
  properties: {
    code: {
      type: "string",
      maxLength: MAX_SCRIPT_CHARS,
      description: "JavaScript, the body of an async function. `await api.<read tool>(args)` → { rows, ids, matched, picked } (matched: how many fit the filter; picked: how many the call kept, = ids.length); `await collect(\"photo\", ids)`; `log(...)`; `return` a small value (counts, ids). rows carry quality and aesthetics (0–1). A cap over all ('höchstens N insgesamt'): gather the rows of every pick, sort by the ranked field, collect the first N ids once at the end.",
    },
    purpose: { type: "string", maxLength: MAX_PURPOSE_CHARS, description: "what the program does, one short German sentence for the user" },
  },
  required: ["code", "purpose"],
};

export const runScriptSpec = {
  name: RUN_SCRIPT_NAME,
  summary: "Runs a short program over the read tools in a sandbox: for loops over many items (every album, person, month, year) that one tool call cannot do. Each api.<tool>(args) takes the tool's own arguments. Puts photos aside with collect(\"photo\", ids) instead of writing; afterwards one write call with from_collected = true makes the card. No write tools, no network.",
  parameters: PARAMETERS,
};

export const runScriptDefinition = toolDefinition(runScriptSpec);

export interface ScriptArgs { code: string; purpose: string }

/** The arguments, or the error the model reads. */
export function scriptArgs(args: Record<string, unknown>): ScriptArgs | string {
  const code = typeof args.code === "string" ? args.code : "";
  if (!code.trim()) return "error: run_script needs the program in code";
  if (code.length > MAX_SCRIPT_CHARS) return `error: the program is longer than ${MAX_SCRIPT_CHARS} characters; loop instead of spelling out each step`;
  const purpose = (str(args.purpose) ?? "Programm ausführen").slice(0, MAX_PURPOSE_CHARS);
  return { code, purpose };
}

/**
 * The ids a program writes as numbers (`person_ids: [41]`, `const maxId = 41`,
 * `a.id === 52`) that no text the model was shown holds: a person, album or
 * account id it made up (feedback-15: an id from memory matched nothing and
 * the program collected nothing). An id an earlier tool result named is fine;
 * one the user typed or the working set holds is too, since `seen` holds them.
 */
export function guessedIds(code: string, seen: string): number[] {
  const found = new Set<number>();
  const add = (n: string) => {
    const id = Number(n);
    if (Number.isInteger(id) && id > 0) found.add(id);
  };
  const LIST = /\b(?:\w*_ids|\w*Ids)\s*[:=]\s*\[([\d\s,]+)\]/g;
  const ONE = /(?:\b(?:\w*_id|\w*Id|id)\s*(?::|=(?!=))|\b(?:\w*_id|\w*Id|id)\s*[!=]==?)\s*(\d+)\b/g;
  for (const m of code.matchAll(LIST)) for (const n of m[1].split(",")) if (n.trim()) add(n.trim());
  for (const m of code.matchAll(ONE)) add(m[1]);
  // A number held in a variable first: `const max = 41; … person_ids: [max]`.
  const USED = /\b(?:\w*_ids|\w*Ids)\s*:\s*\[([\w\s,]+)\]|\b(?:\w*_id|\w*Id)\s*:\s*([A-Za-z_$][\w$]*)/g;
  for (const m of code.matchAll(USED)) {
    const names = (m[1] ?? m[2] ?? "").split(",").map((n) => n.trim()).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
    for (const name of names) {
      const held = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*(\\d+)\\s*[;\\n]`).exec(code);
      if (held) add(held[1]);
    }
  }
  return [...found].filter((id) => !shows(seen, id)).sort((a, b) => a - b);
}

/** Whether a text the model was shown holds the number as a whole number. */
function shows(seen: string, id: number): boolean {
  return new RegExp(`(?<![\\d.])${id}(?!\\d|\\.\\d)`).test(seen);
}

/**
 * The ids a tool call passes (`album_ids: [52]`, `person_id: 41`, also inside
 * a filter object) that no text the model was shown holds: the same guess as
 * in a program, made in a plain call (feedback-22: an album id from nowhere
 * read an album that was not the one asked for, and nothing came back).
 */
export function guessedArgumentIds(args: Record<string, unknown>, seen: string): number[] {
  const found = new Set<number>();
  const visit = (value: unknown, key: string) => {
    if (Array.isArray(value)) {
      if (/_ids$/.test(key)) for (const v of value) if (Number.isInteger(v) && (v as number) > 0) found.add(v as number);
      return;
    }
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) visit(v, k);
      return;
    }
    if (/_id$/.test(key) && Number.isInteger(value) && (value as number) > 0) found.add(value as number);
  };
  visit(args, "");
  return [...found].filter((id) => !shows(seen, id)).sort((a, b) => a - b);
}

/** What the model reads back when a call names ids nobody showed it. */
export function guessedArgumentIdsError(tool: string, ids: number[]): string {
  return `error: ${tool} was not run: it names ${ids.length === 1 ? "the id" : "the ids"} ${ids.join(", ")}, which no tool result of this chat showed. Never guess an id: look the person, album or account up first (list_persons, list_albums …) and use the id that result shows; when the lookup finds nothing, try another way to find it (list_albums by place or month) or say so.`;
}

/** What the model reads back when its program names ids nobody showed it. */
export function guessedIdsError(ids: number[]): string {
  return `error: the program was not run: it names ${ids.length === 1 ? "the id" : "the ids"} ${ids.join(", ")}, which no tool result of this chat showed. Never guess an id: look the person, album or account up by its name inside the program (api.list_persons, api.list_albums …) and use the id it returns, or call that tool first.`;
}

export interface ScriptRunReport {
  outcome: ScriptOutcome;
  /** Objects newly put aside, and the collection's size afterwards. */
  collected: number;
  collectionTotal: number | null;
  ms: number;
  trace: ScriptCallTrace[];
  /** Whether the program means to put something aside (it calls `collect`). */
  collects: boolean;
}

/** Runs the program as the user: the user's read tools, the chat's collection. */
export async function runUserScript(
  args: ScriptArgs,
  deps: { runner: ScriptRunner; tools: ToolSpec[]; ctx: ToolContext; signal?: AbortSignal; memory?: boolean },
): Promise<ScriptRunReport> {
  const bridge = scriptBridge(deps.tools, deps.ctx, RUN_SCRIPT_NAME, { memory: deps.memory });
  const started = Date.now();
  const outcome = await deps.runner({ code: args.code, tools: bridge.names, handler: bridge.handler, signal: deps.signal });
  const collected = bridge.collected();
  const collectionTotal = collected > 0 && deps.ctx.conversationId !== undefined && !deps.memory
    ? await collectedCount(deps.ctx.conversationId, "photo")
    : collected > 0 ? collected : null;
  return { outcome, collected, collectionTotal, ms: Date.now() - started, trace: bridge.calls(), collects: /\bcollect\s*\(/.test(args.code) };
}

function cut(text: string, max: number, why: string): string {
  return text.length > max ? `${text.slice(0, max)}… (cut; ${why})` : text;
}

function logText(logs: string[]): string {
  if (!logs.length) return "";
  const shown = logs.slice(0, LOG_LINES).join("\n");
  return `\nLog:\n${cut(shown, LOG_CHARS, "log less")}${logs.length > LOG_LINES ? `\n… ${logs.length - LOG_LINES} more lines` : ""}`;
}

/** The tool result the model reads. */
export function scriptResultText(report: ScriptRunReport): string {
  const { outcome } = report;
  const calls = `${outcome.calls} tool call${outcome.calls === 1 ? "" : "s"}`;
  const collected = report.collected > 0
    ? `\nCollected: ${report.collected} new photos; the collection of this chat now holds ${report.collectionTotal ?? "?"}. End with one write call with from_collected = true.`
    : "";
  if (!outcome.ok) {
    const where = outcome.line ? ` at line ${outcome.line}` : "";
    return `error: the program failed${where}: ${outcome.error} (${calls} ran before). Fix the program and run it again, or answer with what you have.${logText(outcome.logs)}${collected}`;
  }
  return `The program ran: ${calls}, ${(report.ms / 1000).toFixed(1)} s.\nReturned: ${cut(outcome.value, VALUE_CHARS, "return counts or ids, not whole rows")}${logText(outcome.logs)}${callSummary(report.trace)}${collected}${nothingCollected(report)}`;
}

/** Per tool: how often it ran and how many of those calls found something. */
export function callSummary(trace: ScriptCallTrace[]): string {
  const byTool = new Map<string, { calls: number; found: number; rows: number }>();
  for (const t of trace) {
    if (t.tool.startsWith("__")) continue;
    const s = byTool.get(t.tool) ?? { calls: 0, found: 0, rows: 0 };
    s.calls++;
    if (t.rows > 0) s.found++;
    s.rows += t.rows;
    byTool.set(t.tool, s);
  }
  if (!byTool.size) return "";
  const parts = [...byTool].map(([tool, s]) => `${tool} ${s.calls}× (${s.found} with rows, ${s.rows} rows)`);
  return `\nCalls: ${parts.join("; ")}`;
}

/**
 * A program that means to collect but put nothing aside: say why it may
 * have missed, so the next round looks again instead of reporting "done".
 * A person id that no call ever matched is the usual cause — a model that
 * wrote an id from memory instead of looking the name up.
 */
export function nothingCollected(report: ScriptRunReport): string {
  if (!report.outcome.ok || !report.collects || report.collected > 0) return "";
  const lines = ["\nCollected nothing, so there is nothing to write yet."];
  const withPersons = report.trace.filter((t) => t.personIds?.length && !t.error);
  if (withPersons.length && withPersons.every((t) => t.rows === 0)) {
    const ids = [...new Set(withPersons.flatMap((t) => t.personIds ?? []))];
    lines.push(`None of the ${withPersons.length} calls with person_ids [${ids.join(", ")}] returned a photo: the id is likely wrong. Look the person up by name inside the program (api.list_persons) and run it again.`);
  }
  const hints = [...new Set(report.trace.map((t) => t.hint).filter((h): h is string => !!h))].slice(0, 2);
  for (const h of hints) lines.push(`Hint from an empty call: ${h}`);
  lines.push("Either fix the program and run it again, or tell the user what was searched and that nothing matched; never say the photos were added.");
  return lines.join("\n");
}

export function scriptDigest(report: ScriptRunReport): string {
  const head = report.outcome.ok ? `returned ${report.outcome.value.slice(0, 120)}` : `failed: ${report.outcome.error.slice(0, 120)}`;
  return `[run_script: ${report.outcome.calls} calls, ${head}${report.collected ? `, ${report.collected} collected` : ""}]`;
}

/**
 * The card of a program the user wants to see first. Prepared without
 * running anything; "Ausführen" runs it with the user's catalog at that
 * moment, so a permission lost since then is a permission lost.
 */
export const scriptProposalDefinition: WriteToolDefinition = {
  name: RUN_SCRIPT_NAME,
  summary: runScriptSpec.summary,
  permissions: [],
  parameters: PARAMETERS,
  async prepare(raw): Promise<PreparedAction> {
    const args = scriptArgs(raw);
    if (typeof args === "string") throw new Error(args.replace(/^error: /, ""));
    return {
      summary: `Programm ausführen: ${args.purpose}`,
      arguments: { code: args.code, purpose: args.purpose },
      note: "The card shows the program; after \"Ausführen\" it runs at the start of the next turn, which then goes on with the rest of the request. Do not write the rest now.",
    };
  },
  /**
   * "Ausführen" approves the program; it does not run it here. It runs at
   * the start of the turn that goes on from the card (`approvedScript` in
   * agent.ts), inside the streamed turn: a run may take minutes, longer
   * than one HTTP request lives, and the model goes straight on to the
   * write the program collected for.
   */
  async execute(raw): Promise<ActionResult> {
    const args = scriptArgs(raw);
    if (typeof args === "string") throw new Error(args.replace(/^error: /, ""));
    if (!configuredRunner()) throw new Error("Auf diesem System ist kein Skript-Runner eingerichtet.");
    return { summary: "Programm freigegeben, der Assistent führt es jetzt aus" };
  },
  script(args): ScriptPreview {
    return { code: String(args.code ?? ""), purpose: String(args.purpose ?? "") };
  },
};

/**
 * What the assistant goes on with after "Ausführen" on a program card, when
 * the model named nothing: the program runs first, then the request ends.
 */
export const SCRIPT_CONTINUATION = "das freigegebene Programm ausführen und die Aufgabe abschließen";

/** The card's tool: `run` stores the proposal (and registers how its card shows the program). */
export const scriptProposalTool = writeTool(scriptProposalDefinition);
