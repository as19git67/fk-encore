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

import { catalogFor, toolDefinition } from "../catalog";
import { collectedCount } from "../collected";
import { str } from "../format";
import { writeTool, type ActionResult, type PreparedAction, type ScriptPreview, type WriteToolDefinition } from "../proposals";
import type { ToolContext, ToolSpec } from "../types";
import { scriptBridge } from "./bridge";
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
      description: "JavaScript, the body of an async function. `await api.<read tool>(args)` → { rows, ids, total }; `await collect(\"photo\", ids)`; `log(...)`; `return` a small value (counts, ids).",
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

export interface ScriptRunReport {
  outcome: ScriptOutcome;
  /** Objects newly put aside, and the collection's size afterwards. */
  collected: number;
  collectionTotal: number | null;
  ms: number;
  trace: Array<{ tool: string; rows: number; error?: string }>;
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
  return { outcome, collected, collectionTotal, ms: Date.now() - started, trace: bridge.calls() };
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
  return `The program ran: ${calls}, ${(report.ms / 1000).toFixed(1)} s.\nReturned: ${cut(outcome.value, VALUE_CHARS, "return counts or ids, not whole rows")}${logText(outcome.logs)}${collected}`;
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
      note: "The card shows the program; it runs only after \"Ausführen\". Pass the rest of the request as after_execute.",
    };
  },
  async execute(raw, ctx): Promise<ActionResult> {
    const args = scriptArgs(raw);
    if (typeof args === "string") throw new Error(args.replace(/^error: /, ""));
    const runner = configuredRunner();
    if (!runner) throw new Error("Auf diesem System ist kein Skript-Runner eingerichtet.");
    const report = await runUserScript(args, { runner, tools: catalogFor(ctx.user), ctx });
    if (!report.outcome.ok) {
      const where = report.outcome.line ? ` (Zeile ${report.outcome.line})` : "";
      throw new Error(`Das Programm ist gescheitert${where}: ${report.outcome.error}`);
    }
    return {
      summary: `Programm lief: ${report.outcome.calls} Werkzeugaufrufe${report.collected ? `, ${report.collected} Fotos beiseitegelegt` : ""}`,
      details: {
        returned: cut(report.outcome.value, 2000, "cut"),
        ...(report.outcome.logs.length ? { log: report.outcome.logs.slice(0, 20) } : {}),
        ...(report.collected ? { collected: report.collected, collection_total: report.collectionTotal } : {}),
      },
    };
  },
  script(args): ScriptPreview {
    return { code: String(args.code ?? ""), purpose: String(args.purpose ?? "") };
  },
};

/** The card's tool: `run` stores the proposal (and registers how its card shows the program). */
export const scriptProposalTool = writeTool(scriptProposalDefinition);
