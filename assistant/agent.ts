/**
 * The agent loop (documentation/plans/ki-assistent.md, stage 2).
 *
 * One question becomes up to `maxRounds` calls to llm-service's /chat. Each
 * round the model either answers or asks for tools; the tools run here, as
 * the asking user, through the services' own endpoints, and their compact
 * results go back as `tool` messages. The loop ends on an answer without tool
 * calls, on the round cap (the last round forbids tools, so it must answer),
 * or when nothing more fits the context.
 *
 * The model never does arithmetic and never sees the database: every number
 * in an answer has to come from a tool result, and every tool is a service
 * call the user could have made through the app.
 */

import { resolveRelativeTimespan } from "../finance/llm-client";
import {
  catalogLines,
  describeTools,
  describeToolsDefinition,
  DESCRIBE_TOOLS_NAME,
  estimateTokens,
  mayUse,
  toolDefinition,
} from "./catalog";
import { accessSection, saysPermissionMissing, userAccess } from "./access";
import { checkRequest, earlierResults, MAX_FAILED_CHECKS, parseVerdict, turnResults, ungroundedNudge, unverifiedNote, wrongAreaNudge, type Verdict } from "./verify";
import { argumentError, checkArguments, normalizeArguments } from "./arguments";
import { calculateDefinition, CALCULATE_NAME, runCalculate } from "./calculate";
import { scriptTools } from "./script/bridge";
import { personPickInProgram, scriptCallError, scriptCallProblems, scriptPersonPickError } from "./script/static-check";
import { guessedArgumentIds, guessedArgumentIdsError, guessedIds, guessedIdsError, RUN_SCRIPT_NAME, runScriptDefinition, runUserScript, SCRIPT_CONTINUATION, scriptArgs, scriptDigest, scriptProposalTool, scriptResultText } from "./script/run-script";
import type { ScriptRunner } from "./script/runner-client";
import { AREAS, AREA_IDS, areaById, homeOf, toolsOfArea, type Area, type AreaId } from "./areas/index";
import { route, type RoutingStage } from "./router";
import { contextSection, type ContextRef } from "./briefs";
import { ContextTooLargeError, MalformedReplyError, type ChatFn, type ChatReply, type ChatRequest, type ForcedTool } from "./llm-client";
import type {
  AssistantUser,
  ChatMessage,
  ContextUsage,
  RefType,
  ResultBlock,
  ResultRef,
  ToolOutcome,
  ToolSpec,
  TurnEvent,
} from "./types";
import { presentBlock, withResultIds } from "./present";
import { AFTER_EXECUTE } from "./types";

export const DEFAULT_MAX_ROUNDS = 8;
/**
 * A loop that collects (list_photos with collect, part after part) earns a
 * round for every round that put something new aside, up to this many in
 * all: twenty years one by one do not fit in eight rounds, and a loop that
 * stops collecting stops earning.
 */
export const MAX_LOOP_ROUNDS = 40;
/** Rounds one collecting round earns: a part of a loop takes up to three calls (albums of a year, which hold the person, the pick). */
const ROUNDS_PER_COLLECT = 3;
/** What the loop says itself when the model gave no answer; never the model's words. */
export const NO_ANSWER = "Dazu habe ich keine Antwort gefunden.";
export const OUT_OF_ROUNDS = "Ich konnte die Frage nicht in der vorgesehenen Zahl von Schritten beantworten.";
/** What one answer may spend on generation. */
const ANSWER_TOKENS = 1024;
/**
 * The loop budgets against the model's own window, which llm-service names
 * with every reply (n_ctx), less headroom for the answer and for the error
 * of its estimate. ASSISTANT_CONTEXT_TOKENS pins a fixed budget instead
 * (in estimated tokens); until the window is known — the first round after
 * a restart — the fallback holds. The tool schemas count against it on
 * every round (about 6100 tokens with every module).
 */
const FIXED_CONTEXT_TOKENS = process.env.ASSISTANT_CONTEXT_TOKENS
  ? Number.parseInt(process.env.ASSISTANT_CONTEXT_TOKENS, 10)
  : null;
const FALLBACK_CONTEXT_TOKENS = 20000;
/** Share of the window kept free for the chat template and a misjudged estimate. */
const WINDOW_HEADROOM = 0.05;

/**
 * Real tokens per estimated token (characters / 4), learnt from what the
 * model counted: German text and JSON rows do not tokenize alike, and a
 * budget in estimated tokens is only as good as this ratio. Shared by all
 * turns of the process, smoothed, and kept within reason.
 */
let tokensPerEstimate = 1;

export function calibrateEstimate(estimated: number, counted: number): void {
  // Small requests say more about the template than about the text.
  if (estimated < 500 || counted <= 0) return;
  const sample = Math.min(2, Math.max(0.5, counted / estimated));
  tokensPerEstimate = 0.7 * tokensPerEstimate + 0.3 * sample;
}

export function __resetCalibrationForTests(): void {
  tokensPerEstimate = 1;
}

/** What a request may take of `window` real tokens, in estimated tokens, the answer's share already off. */
export function budgetForWindow(window: number): number {
  return Math.floor((window * (1 - WINDOW_HEADROOM) - ANSWER_TOKENS) / tokensPerEstimate);
}

/**
 * Up to this size every schema goes along with every request; past it the
 * model gets the one-line catalog and fetches schemas with describe_tools.
 * The full catalog of a user with every module is about 15,000 tokens (68
 * tools, ranking and grouping on the three list tools, the photo book, the
 * person filters of the photo tools, the three note tools, the eleven
 * house tools plus create_meter, and list_albums by place and month
 * included); the budget leaves room for a few more before a round goes to
 * fetching — and only a turn with every area in play sends the full
 * catalog, since the router (assistent-wegfindung.md) offers the areas'
 * tools. A deployment with a small
 * context window lowers it through the environment — and raises
 * ASSISTANT_CONTEXT_TOKENS along with the model's window, since the
 * schemas count against that budget on every round.
 */
const DEFAULT_SCHEMA_BUDGET = Number.parseInt(process.env.ASSISTANT_SCHEMA_BUDGET_TOKENS ?? "16000", 10);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function localIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Today and the periods people say, resolved, so the model never computes a date. */
export function timeGrounding(now: Date): string {
  const span = (type: "this_month" | "last_month" | "this_year" | "last_year") => {
    const r = resolveRelativeTimespan({ type }, now);
    return `${r.from}..${r.to}`;
  };
  return [
    `Today is ${WEEKDAYS[now.getDay()]}, ${localIso(now)}.`,
    `"this month" = ${span("this_month")}; "last month" = ${span("last_month")};`,
    `"this year" = ${span("this_year")}; "last year" = ${span("last_year")}.`,
  ].join("\n");
}

/**
 * The line the model ends its answer with when the rows it found do not
 * answer the question (asked for flights, found coffee bills): the answer
 * says so in words, and the rows stay out of the chat. The prompt names it;
 * `cleanAnswer` removes it from what the user reads.
 */
export const NO_ROWS_MARKER = "[[ohne Liste]]";

export const SWITCH_AREA_NAME = "switch_area";

/** The meta-tool that adds an area's package (rules, tools, examples) to the turn. */
export const switchAreaDefinition = toolDefinition({
  name: SWITCH_AREA_NAME,
  summary: "Adds another area of the server to this turn: its rules, its tools and its examples. Call it before the first tool of that area.",
  parameters: {
    type: "object",
    properties: { area: { type: "string", enum: AREA_IDS, description: "the area to add" } },
    required: ["area"],
  },
});

/** What `switch_area` answers: the area's package, written for the model. */
export function areaPackage(area: Area, tools: ToolSpec[]): string {
  const own = tools.filter((t) => toolsOfArea(area).includes(t.name));
  const parts = [
    areaRulesSection(area),
    own.length ? `Tools of ${area.id}:\n${catalogLines(own)}` : `The user may use no tool of ${area.id}.`,
    examplesSection([area]),
  ];
  return parts.filter((p): p is string => !!p).join("\n\n");
}

// ─── the plan of a multi-step question (stage 3 of assistent-wegfindung.md) ──

/**
 * The same request without the grammar of a bound call: the tool list cut to
 * the bound tool, and the model free to call it or not. For an unbound
 * request, the request itself.
 */
export function unbound(request: ChatRequest): ChatRequest {
  const choice = request.tool_choice;
  const forced = typeof choice === "object" && choice !== null ? choice.function.name : choice === "required" ? null : undefined;
  if (forced === undefined) return request;
  const tools = forced === null ? request.tools : request.tools?.filter((t) => (t as { function?: { name?: string } }).function?.name === forced);
  return { ...request, tools, tool_choice: "auto" };
}

export const WRITE_PLAN_NAME = "write_plan";
/** What the plan call may spend on generation: a few short lines of JSON. */
const PLAN_TOKENS = 320;
/**
 * Let the model think before it plans. Off by default; set to try whether a
 * short reasoning block ahead of the plan buys more right first tools than
 * it costs in latency (the benchmark measures both).
 */
const PLAN_THINKING = process.env.ASSISTANT_PLAN_THINKING === "1";
const PLAN_STEPS_MIN = 1;
const PLAN_STEPS_MAX = 6;

export interface PlanStep {
  tool: string;
  goal: string;
  done: boolean;
}

/**
 * The tool the plan call is bound to: the grammar allows only steps that
 * name a tool offered this turn, so the plan cannot name a road that does
 * not exist. It stays in the catalog of the turn so the tool list, and
 * with it the cached prompt prefix, is the same in every round.
 */
export function writePlanDefinition(toolNames: string[]): unknown {
  return toolDefinition({
    name: WRITE_PLAN_NAME,
    summary: `The steps that answer the question, in the order they build on each other; ${PLAN_STEPS_MIN} to ${PLAN_STEPS_MAX} steps, each one tool call (one step when one call answers it). Written once, before the first tool.`,
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          minItems: PLAN_STEPS_MIN,
          maxItems: PLAN_STEPS_MAX,
          items: {
            type: "object",
            properties: {
              tool: { type: "string", enum: toolNames },
              goal: { type: "string", description: "what this step finds or makes, in a few words" },
            },
            required: ["tool", "goal"],
          },
        },
      },
      required: ["steps"],
    },
  });
}

/** The steps the model wrote, or null when the reply holds no usable plan. */
export function parsePlan(reply: ChatReply, allowed: Set<string>): PlanStep[] | null {
  const call = reply.tool_calls.find((c) => c.function.name === WRITE_PLAN_NAME);
  if (!call) return null;
  const args = parseArguments(call.function.arguments);
  if (!args || !Array.isArray(args.steps)) return null;
  const steps: PlanStep[] = [];
  for (const raw of args.steps) {
    const step = raw as { tool?: unknown; goal?: unknown } | null;
    if (!step || typeof step.tool !== "string" || !allowed.has(step.tool)) continue;
    steps.push({ tool: step.tool, goal: typeof step.goal === "string" ? step.goal.trim().slice(0, 120) : "", done: false });
    if (steps.length === PLAN_STEPS_MAX) break;
  }
  return steps.length >= PLAN_STEPS_MIN ? steps : null;
}

/** The plan as the model reads it back: a checklist and the next step. */
export function planText(steps: PlanStep[]): string {
  const lines = steps.map((s, i) => `[${s.done ? "x" : " "}] ${i + 1}. ${s.tool}${s.goal ? ` — ${s.goal}` : ""}`);
  return `Plan:\n${lines.join("\n")}\n${planStatus(steps)}`;
}

/** What is next: the first open step, or the answer once every step is done. */
export function planStatus(steps: PlanStep[]): string {
  const next = steps.findIndex((s) => !s.done);
  if (next < 0) return "Every planned step is done: answer now from the results above.";
  const step = steps[next]!;
  const done = steps.filter((s) => s.done).length;
  return `${done ? `Plan: ${done} of ${steps.length} steps done. ` : ""}Next: step ${next + 1}, ${step.tool}${step.goal ? ` — ${step.goal}` : ""}. Call it now; when every step is done, answer. Skip a step only when the results above already cover it.`;
}

/**
 * The plan's status once this turn made a proposal card: the steps still
 * open need what the card makes, which exists only after "Ausführen", so
 * the turn ends here and goes on when the card ran. Without it the status
 * said "call step 2 now", the model called it with an id that did not
 * exist yet and told the user it could not do it.
 */
/** A card that waits for "Ausführen"; a write that ran at once waits for nothing. */
function isWaitingCard(block: ResultBlock): boolean {
  return block.kind === "proposal" && block.rows.some((r) => r.status === "pending");
}

export function planWaitStatus(steps: PlanStep[]): string {
  const open = steps.filter((s) => !s.done);
  if (!open.length) return planStatus(steps);
  return `A proposal card was made. The steps still open (${open.map((s) => `${s.tool}${s.goal ? ` — ${s.goal}` : ""}`).join("; ")}) wait until the user pressed "Ausführen" on it: do not call them now and do not say you cannot do them. Answer now: say what you proposed and that you go on with ${open.length === 1 ? "that step" : "those steps"} as soon as the card is executed.`;
}

/**
 * Several steps in the words of a continuation ("X, dann Y", as
 * `planContinuation` joins them, and as a model's `after_execute` often
 * reads): a turn that goes on from a card plans them even though ", dann"
 * is no chain word the router knows — "wenn …, dann …" would make it a
 * poor one in an ordinary question.
 */
const CONTINUED_STEPS_RE = /,\s*dann(?!\p{L})/iu;

/** What the turn goes on with once its card ran: the open steps of the plan, in words. */
export function planContinuation(steps: PlanStep[]): string | null {
  const open = steps.filter((s) => !s.done);
  if (!open.length) return null;
  return open.map((s) => s.goal || s.tool).join(", dann ");
}

/** Sent back once when the model answers with planned steps still open. */
export function planNudge(steps: PlanStep[]): string {
  const open = steps.map((s, i) => ({ s, i })).filter(({ s }) => !s.done).map(({ s, i }) => `step ${i + 1}, ${s.tool}${s.goal ? ` — ${s.goal}` : ""}`);
  return `Your plan has steps not done yet: ${open.join("; ")}. Call the next one now. Only if the results above already answer the whole question, repeat your answer unchanged.`;
}

/**
 * What holds in every area. The rules of one area (photos, tax, businesses,
 * letters …) live with the area in `areas/` and reach the model only when the
 * router put that area in play, or when it switched to it.
 */
const GENERAL_RULES = `You are the assistant of a private household server that keeps finance bookings, documents, photos, utility meters and trip plans. You answer questions by calling the tools below, as the user who asks; you see only what they may see.

You know nothing about this user's data. Everything you say about their bookings, accounts, documents, photos, albums, meters, securities, businesses or trips must come from a tool result in this conversation — never from memory, never from what such data usually looks like, never as an example. A question about the user's data is answered by calling a tool first, every time, even when it looks simple ("die 10 neuesten Buchungen", "mein Kontostand", "welche Zähler haben wir"). What a household typically has — an electricity meter, a water meter, a Girokonto — is not knowledge about this household: never name a meter, account, document, photo, security or trip that no tool returned. If a tool returns no rows, say that the system holds none of it ("Im System sind keine Zähler angelegt"), and never fill in plausible rows.

Rules:
- Permissions: "Access of this user" below names the areas this user may use and those they have no permission for. A question about an area without permission gets no tool call and no "keine Daten": say plainly that the permission for it is missing and that an administrator can grant it ("Für Finanzen fehlt dir die Berechtigung – wende dich an einen Administrator"), and never guess what it holds. Inside an area the user may use, a listing shows exactly what they may see: an empty result means nothing was found, never that something is hidden. If a tool fails with "no access", say that you cannot open that item, without guessing what it holds. The access list grants nothing: only the tools below can be called.
- Use tools for every fact. Never invent data, ids, names, dates or amounts a tool did not return.
- Never do arithmetic in your head. Sums, counts and periods over the user's data come from the data tools (transaction_totals, upcoming_payments, consumption_report print them). Arithmetic on figures already in this conversation — a percentage or share of an amount, a difference, a sum of a few figures, a value per month — goes to ${CALCULATE_NAME}(expression) with the operands exactly as a tool printed them; a follow-up like "wie viel sind 5 % davon?" takes the figure of the previous answer. Quote the result it printed. If no tool computed a number, do not state it.
- Dates in tool arguments are ISO (YYYY-MM-DD); use the periods resolved below.
- The tools below are those of the areas this question seems to need. When it needs another area, call ${SWITCH_AREA_NAME}(area) first: that adds the area's rules and tools for this turn. Combine tools from different areas when the question needs it.
- "Je Tag", "pro Monat", "je Person", "jedes Album" is group_by of the list tool: one call goes through them and picks in each. Never say you cannot go through them one by one.
- No single tool for it? Combine them: a list from one tool, then calls on its ids. Never say it cannot be done untried.
- The rows a tool returned are shown to the user beside your answer, so summarise rather than repeat every row; name what fits the question and what does not.
- If the rows you found do not answer the question — a search for flights that returned only coffee bills, a listing with nothing that matches — say so and end your answer with the line ${NO_ROWS_MARKER} on its own; the app then leaves the rows out. Use it only when none of the rows is what was asked for.
- When ${WRITE_PLAN_NAME} is among the tools, the question needs several steps: the first call writes the plan, every later round follows it step by step, and the plan's own status after each result says what comes next.
- A tool result with no rows says which filter to loosen and how many rows that brings: call the tool again once with that filter dropped before you tell the user nothing exists. A tool error names the argument and the allowed values: fix that argument and call again; never repeat the same call, and never answer as if the call had worked. When a tool finds nothing even so, say so plainly and name the criteria.
- Earlier turns show the tool calls behind each answer and what they found; an older turn shows its question and a summary of what was found. A follow-up on those rows ("davon", "nur die aus …", "mach daraus …") is a new tool call with from_previous_result: true, never an answer from memory. Only a real tool call does anything: never write tool calls, tool names or notes about tools into your answer — the app shows the tools itself.
- Tools of kind "write" never change anything: they create a proposal the user confirms with a button on a card. Call one only when the user asks for that change, then say what you proposed and that it waits for "Ausführen" on the card. Never claim it is done. To correct an earlier proposal (another layout, other text, other photos), call the write tool again with the changed arguments: that makes a new card under your answer, while the earlier card stays as it was and cannot be changed. Never ask for confirmation in words instead ("Soll ich …?", "Bitte bestätige …"): without the tool call there is no card and nothing the user could confirm — the card is the confirmation. If an earlier answer asked in words anyway and the user now says yes, call the write tool now.
- A step needing what a card makes waits for "Ausführen", no failure: name it in ${AFTER_EXECUTE} (every write tool takes it), say you go on once the card ran. A card shown as EXECUTED is done.
- When a table helps (a few rows compared by the same columns), write it as a Markdown table: a header row, then a separator row like |---|---:|, one row per line. The app shows it as a real table. Never draw tables with +---+, box characters or spaces, and never put a table in a code block.
- Name an item a tool printed as a Markdown link to its kind and id: "[Edeka, 28.10., 45,90 €](buchung:4711)", "[die Stromrechnung](dokument:123)"; kinds buchung, dokument, foto, konto, album, sammelmappe, zaehler, betrieb. The app opens the item from it. Never write bare ids.
- Answer briefly in the user's language (usually German).`;

/** The rule block of one area, as the prompt and `switch_area` print it; empty when the area adds no rule. */
export function areaRulesSection(area: Area): string | null {
  if (!area.rules.length) return null;
  return `Rules for ${area.id}:\n${area.rules.map((r) => `- ${r}`).join("\n")}`;
}

/** The examples of the areas in play, numbered through. */
export function examplesSection(areas: Area[]): string | null {
  const lines = areas.flatMap((a) => a.examples);
  if (!lines.length) return null;
  return `Examples of chained calls:\n${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}`;
}

/** The areas not in play, so the model knows what `switch_area` can add. */
export function otherAreasSection(areas: Area[]): string | null {
  if (!areas.length) return null;
  return `Other areas, added with ${SWITCH_AREA_NAME}(area):\n${areas.map((a) => `- ${a.id}: ${a.description}`).join("\n")}`;
}

/**
 * When to write a program (documentation/plans/assistent-skripte.md). Only
 * in the prompt when a script runner is set up; last, so the cached prefix
 * of the rest stays the same.
 */
/**
 * Everything the model was shown that can name an id: the prompt with the
 * working set, the questions, the answers and the tool results — but not
 * what a program returned, which may only echo an id the program guessed.
 */
export function shownText(messages: ChatMessage[]): string {
  const programs = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant") for (const c of m.tool_calls ?? []) if (c.function.name === RUN_SCRIPT_NAME) programs.add(c.id);
  }
  return messages
    .filter((m) => !(m.role === "tool" && programs.has(m.tool_call_id)))
    .map((m) => m.content ?? "")
    .join("\n");
}

export const SCRIPT_RULES = `Programs (${RUN_SCRIPT_NAME}): when a request needs a loop over many items — each album of a period, each person, each month or year — or a condition per item ("only albums Lena is in"), write one program instead of many tool calls. Its body is async JavaScript: \`await api.<read tool>({ ...the tool's own arguments })\` returns { rows, ids, matched, picked } — matched is how many photos fit the filter (the album's photos, Lena's photos), picked how many the call kept after rank_by, limit, per_group_percent and distinct (= ids.length, the number to report as "die besten"); a share of one album needs group_by = "album", as below; \`await collect("photo", ids)\` puts photos aside for the card at the end; \`log(...)\` notes progress; \`return\` counts or ids, never whole rows. Example — "aus jedem Album seit 2005, in dem Lena ist, die 5 % besten, nicht ähnlichen Fotos ins Album beste Lena":
const lena = (await api.list_persons({})).rows.find((p) => p.name === "Lena");
if (!lena) return { error: "Lena not found" };
const albums = await api.list_albums({ date_from: "2005-01-01" });
const table = [];
for (const a of albums.rows) {
  const hit = await api.list_photos({ album_ids: [a.id], person_ids: [lena.id], limit: 1 });
  if (!hit.matched) continue;
  // the pick runs over all photos of the album: Lena only chose the album
  const best = await api.list_photos({ album_ids: [a.id], group_by: "album", per_group_percent: 5, rank_by: "quality", direction: "desc", distinct: true });
  await collect("photo", best.ids);
  table.push({ album: a.name, photos: a.photo_count, picked: best.picked });
}
return { albums: table, of: albums.rows.length };
Then one create_album(name = "beste Lena", from_collected = true) makes the card. "Albums Lena is in" only chooses the albums: the pick inside an album carries no person_ids, unless the user asks for photos of Lena only. Never write an id into a program that no tool result of this chat showed: look a person, album or account up by its name inside the program, as above, or use the id a tool result of this chat showed; a program with any other id is sent back unrun. The album's size is photo_count of list_albums, not matched. A program is checked before it runs: a call with an argument its tool does not take comes back unrun. A failed program comes back with its line and message: fix it and run it again; if you stop instead, tell the user that message. Write tools are not in api.`;

/**
 * The system prompt of a turn. The fixed part comes first, so llama-server's
 * prompt cache reuses it across turns and users: the general rules, then the
 * day, then this user's access and working set, then the areas in play with
 * their rules, tools and examples, then the areas that are one call away.
 * `tools` are the tools offered in round 1; `areas` the areas in play (every
 * area when absent).
 */
export function buildSystemPrompt(
  tools: ToolSpec[],
  now: Date,
  deferred: boolean,
  briefs: string[] = [],
  permissions?: readonly string[],
  areas: readonly AreaId[] = AREA_IDS,
  otherAreas: readonly AreaId[] = [],
  scripts = false,
): string {
  const active = AREAS.filter((a) => areas.includes(a.id));
  const others = AREAS.filter((a) => otherAreas.includes(a.id));
  const catalog = tools.length
    ? catalogLines(tools)
    : "(no tools — the user has no module the assistant can read)";
  const how = deferred
    ? `Tools you may call (fetch a tool's argument schema with ${DESCRIBE_TOOLS_NAME} before its first call):`
    : "Tools you may call:";
  const working = contextSection(briefs);
  const access = permissions
    ? accessSection(userAccess(permissions), tools.filter((t) => t.kind === "write").map((t) => t.name))
    : null;
  const sections: Array<string | null> = [
    GENERAL_RULES,
    timeGrounding(now),
    access,
    working,
    ...active.map(areaRulesSection),
    `${how}\n${catalog}`,
    examplesSection(active),
    otherAreasSection(others),
    scripts ? SCRIPT_RULES : null,
  ];
  return sections.filter((s): s is string => !!s).join("\n\n");
}

/**
 * Sent back once when the model answers a turn without calling any tool but
 * its answer reads like the user's data: an amount, a date, a list. Models
 * fill such answers from memory when they skip the tool; this asks again.
 */
export const GROUNDING_NUDGE = "Your answer states amounts, dates or list rows about the user's data, but you called no tool in this turn. You do not know the user's data. Call the tool that returns it now. If you computed a figure from earlier ones (a percentage, a difference), call calculate with them instead. Only if every figure is already in an earlier tool result of this conversation, repeat your answer unchanged; if no tool can answer, say so.";

/**
 * Sent back once when the question is about the user's data (it names
 * meters, accounts, documents …) but the model answered without any tool
 * call. The answer may read like prose ("Sie haben einen Strom- und einen
 * Wasserzähler") and pass the data check above, and still be invented.
 */
export const DATA_QUESTION_NUDGE = "The question is about the user's data in this system, but you called no tool in this turn. You do not know this user's data, and what such data usually looks like does not apply here. Call the tool that lists or reads it now (list_meters, list_accounts, search_documents, list_photos, portfolio_overview, list_businesses, list_trip_plans …). If the question is about an area the access list names without permission, answer that the permission is missing instead. If no tool covers the question, say that the system holds no such data; if you need the user to choose first, ask that again unchanged. Never name items from memory.";

/**
 * Words that make a question one about the user's data: the things the
 * services keep, in German and English, with their usual compounds
 * (Zählerstand, Kontostand, Depotauszug …). A question with one of them
 * and no tool call behind its answer is sent back once.
 */
const DATA_TERMS_RE = new RegExp(
  "\\b(?:z[äa]hler|stromz|wasserz|gasz|verbrauch|meter|readings?|consumption|"
  + "konto|konten|kontostand|saldo|buchung|umsatz|umsätze|lastschrift|überweisung|account|balance|booking|transaction|debit|"
  + "dokument|unterlage|rechnung|vertrag|beleg|brief|protokoll|document|invoice|contract|receipt|"
  + "foto|bild|album|alben|photo|picture|"
  + "depot|wertpapier|aktie|fonds|etf|kurs|dividende|portfolio|position|security|securities|share|stock|quote|"
  + "betrieb|anlageg|anlagevermögen|afa|abschreibung|fläche|flurstück|pacht|pächter|business|asset|parcel|lease|"
  + "reise|reiseplan|urlaub|trip|"
  + "sammelmappe|basket|collection|"
  + "steuer|tax)",
  "i",
);

/** Is the question about what the system keeps for this user, rather than small talk or a how-to? */
export function isDataQuestion(question: string): boolean {
  return DATA_TERMS_RE.test(question);
}

/** Sent back when the model writes a tool call, or a note about one, as text instead of calling it. */
export const FAKE_CALL_NUDGE = "You wrote a tool call or a note about tools as text. That does nothing: nothing was looked up or proposed. Call the tool through the tool interface now, or answer in plain words without mentioning tools.";

/** Sent back when the model asks in words to confirm a change instead of proposing it. */
export const CONSENT_NUDGE = "You asked the user to confirm a change in words. Words cannot be confirmed: only a write tool creates the card with the button. If the user asked for the change, call the write tool now; the card is the confirmation. Otherwise answer without asking for confirmation.";

/** An answer that waits for the user's go-ahead ("Bitte bestätige …", "please confirm"). */
const CONSENT_RE = /bestätig|\bconfirm/i;

export function asksForConsent(text: string | null): boolean {
  return !!text && CONSENT_RE.test(text);
}

/**
 * Sent back when the model says it changed or proposed something in a turn
 * where no write tool ran: an earlier card stays as it was, so the user would
 * look for the "corrected" one above their own question and find the old one.
 */
export const REVISION_NUDGE = "You said you changed or proposed something, but no write tool ran in this turn. An earlier card cannot change: a correction is a new call of the write tool with the changed arguments, and that puts a new card under your answer. If the user asked for a change, call the write tool now. Otherwise answer without saying that something was changed or proposed.";

/** An answer that reports a change or a proposal as made ("Ich habe die Collage angepasst"). */
const CLAIMS_CHANGE_RE = /(?<!\p{L})(?:angepasst|korrigiert|geändert|aktualisiert|überarbeitet|neu erstellt|erneut erstellt|vorgeschlagen|updated|adjusted|corrected|changed|revised|proposed)(?!\p{L})/iu;

export function claimsChange(text: string | null): boolean {
  return !!text && CLAIMS_CHANGE_RE.test(text);
}

/**
 * An answer that gives up: "das ist nicht möglich", "ich kann die Alben nicht
 * einzeln öffnen", "technische Einschränkung". The model reached for the one
 * call that would answer the question at once, found no such call and
 * stopped, where a list from one tool and a call per item of it (or one
 * call with all their ids) would have answered it.
 */
const GIVES_UP_RE = /(?<!\p{L})(?:(?:ist|wäre|sind)\s+(?:leider\s+)?(?:so\s+|in\s+dieser\s+form\s+|direkt\s+)?nicht\s+möglich|nicht\s+möglich\s*(?:,|\.|ist)|kann\s+(?:ich\s+)?(?:\S+\s+){0,6}?(?:leider\s+)?nicht\s+(?:\S+\s+){0,3}?(?:filtern|abfragen|öffnen|durchgehen|abarbeiten|prüfen|ermitteln|berechnen|herausfinden|feststellen|zuordnen|auswerten|vergleichen)|technische(?:n)?\s+einschränkung|keine\s+möglichkeit|kein(?:e)?\s+(?:passendes?\s+)?(?:werkzeug|funktion|schnittstelle)|nicht\s+unterstützt|(?:is|it's)\s+not\s+possible|(?:i\s+)?(?:cannot|can't|am\s+unable\s+to)\s+(?:\S+\s+){0,4}?(?:filter|query|open|go\s+through|check|determine|compute))(?!\p{L})/iu;

export function givesUp(text: string | null): boolean {
  return !!text && GIVES_UP_RE.test(text);
}

/**
 * Sent back once when the answer says the question cannot be done. Gemma
 * tends to look for the one call that answers everything; when there is
 * none, it stops. The way through is several calls with intermediate
 * results: a list, then a call per item or with all their ids, then the
 * answer from what came back.
 */
export function giveUpNudge(roundsLeft: number): string {
  return `You said this cannot be done. Before you tell the user so, build the answer from the tools you have, in several steps with intermediate results: first find the items with one tool (a list, with their ids); then call a tool for each of them, or once with all their ids or with from_previous_result — several tool calls may go into one reply —; narrow or group what came back; then answer from those results. A filter one tool lacks is often the list of another tool. If a tool of another area would help, call ${SWITCH_AREA_NAME} or ${DESCRIBE_TOOLS_NAME}. ${roundsLeft} rounds are left. Only if no combination of the offered tools can reach the answer, say so and name exactly which piece is missing.`;
}

/** A bare go-ahead: "Ja.", "ok", "ja, bitte", "mach das", "yes". */
const BARE_YES_RE = /^\s*(?:ja|yes|ok|okay|gerne|bitte|genau|einverstanden)(?:[,\s]+(?:bitte|gerne|genau|mach(?:e|en)? (?:das|es|so)|do it|please))*[.!\s]*$/i;

export function isBareYes(text: string): boolean {
  return BARE_YES_RE.test(text);
}

/**
 * The question the previous answer left open — one that ends on a question
 * mark or asks for consent in words — so a bare "Ja." has something to
 * answer; null when the previous answer asked nothing.
 */
export function openQuestion(history: ChatMessage[]): string | null {
  const previous = [...history].reverse().find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.trim());
  const text = typeof previous?.content === "string" ? previous.content.trim() : "";
  if (!text) return null;
  return /\?\s*$/.test(text) || asksForConsent(text) ? text : null;
}

/**
 * Sent back once when the user said yes to the previous answer's question
 * and the model asked what the yes refers to (the seventh GPU run of
 * 2026-10-28): the go-ahead is the user's, the step is the model's own.
 */
export function yesNudge(reply: string, asked: string): string {
  return `The user's "${reply.trim()}" answers your previous question «${asked.replace(/\s+/g, " ").slice(0, 300)}». That is the go-ahead: do what you asked by calling the tool now — a write tool makes the card the user confirms, and the rows it concerns are in the earlier tool results (from_previous_result = true where the tool takes it). Do not ask what the yes refers to.`;
}

/** An earlier turn of the conversation ended with a proposal card. */
function proposedEarlier(history: ChatMessage[], writeTools: Set<string>): boolean {
  return history.some((m) =>
    (m.role === "tool" && typeof m.content === "string" && /Proposal #\d+ created|\[earlier proposal #\d+/.test(m.content))
    || (m.role === "assistant" && !!m.tool_calls?.some((c) => writeTools.has(c.function.name))));
}

/**
 * Sent back once when the model's first reply of a turn holds neither a tool
 * call nor words. The empty draft itself is not sent along: llm-service
 * refuses an assistant message without content or tool calls.
 */
export const EMPTY_REPLY_NUDGE = "Your reply was empty. Call the tool that answers the question now, or answer in plain words.";

/** Sent with the forced last round when its answer was a tool call written as text. */
export const FINAL_ANSWER_NUDGE = "No more tool calls are possible. Answer the user now in plain words, only from the tool results above; say what is missing if they were not enough.";

/** A tool call or a tool note written out as text — Gemma's own call syntax, or the shape of a history note. */
const FAKE_CALL_RE = /<\|?tool_call|<tool_call\|>|\[tools behind this answer|\[summary of an earlier turn|\bcall:[a-z_]+\{/i;

export function looksLikeFakeToolCall(text: string | null): boolean {
  return !!text && FAKE_CALL_RE.test(text);
}

/** Lines a model adds about the tools it used ("*Tools: list_categories*"); the app shows those itself. */
const TOOL_NOTE_LINE_RE = /^\s*[*_(]*\s*(?:tools?|werkzeuge?)\s*:\s*[a-z_]+(?:\s*,\s*[a-z_]+)*\s*[*_)]*\s*$/gim;

const NO_ROWS_RE = /\[\[\s*ohne\s+liste\s*\]\]/gi;

export function wantsNoRows(text: string | null): boolean {
  return !!text && new RegExp(NO_ROWS_RE.source, "i").test(text);
}

/** The note under a replayed summary (`summary.ts`), should the model copy it into an answer. */
const SUMMARY_NOTE_RE = /\[summary of an earlier turn[^\]]*\]/gi;

export function cleanAnswer(text: string): string {
  return text.replace(TOOL_NOTE_LINE_RE, "").replace(SUMMARY_NOTE_RE, "").replace(NO_ROWS_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

const AMOUNT_RE = /\d,\d{2}\s*(?:€|eur\b)|(?:€|eur)\s*-?\d|\d\.\d{2}\s*(?:€|eur\b)/i;
const DATE_RE = /\b\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{4}|\d{2})\b|\b\d{4}-\d{2}-\d{2}\b/;
const LIST_LINE_RE = /^\s*(?:[-*•]|\d+[.)])\s+.*\d/;

/** Does an answer read like rows of the user's data (amounts, dates, a list with numbers)? */
export function looksLikeUserData(text: string | null): boolean {
  if (!text) return false;
  if (AMOUNT_RE.test(text) || DATE_RE.test(text)) return true;
  return text.split("\n").filter((line) => LIST_LINE_RE.test(line)).length >= 3;
}

export interface TurnInput {
  user: AssistantUser;
  /** Earlier turns of the conversation, oldest first (user and assistant text). */
  history: ChatMessage[];
  question: string;
  /** The catalog this user may use. */
  tools: ToolSpec[];
  chat: ChatFn;
  emit?: (event: TurnEvent) => void;
  now?: Date;
  maxRounds?: number;
  /** The ceiling a collecting loop may extend `maxRounds` to (MAX_LOOP_ROUNDS). */
  maxLoopRounds?: number;
  /** A fixed budget in estimated tokens, the answer included; overrides the window. */
  contextTokens?: number;
  /** The model's window in real tokens, when already known; a reply that names it updates it. */
  contextWindow?: number;
  /** Digests of the tool results in `history`, by call id: what they shrink to when room runs out. */
  historyDigests?: Record<string, string>;
  schemaBudgetTokens?: number;
  /**
   * The user's "Abbrechen". Checked before each model round and each tool
   * call, and handed to the model call; a cancelled turn throws the signal's
   * reason and emits nothing more.
   */
  signal?: AbortSignal;
  /** Wraps each /chat call, e.g. in the ai-queue's llm slot. */
  withSlot?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** The conversation the turn belongs to; proposals are filed under it. */
  conversationId?: number;
  /** The latest result sets of earlier turns, by type. */
  previousRefs?: Partial<Record<RefType, number[]>>;
  /** The types whose latest earlier result was cut at a read cap. */
  previousTruncated?: RefType[];
  /** The working set the user handed over, and a brief of each object (#1534). */
  context?: { refs: ContextRef[]; briefs: string[] };
  /** Per tool call: name, argument keys and row count — never row content. */
  log?: (entry: { tool: string; arguments: Record<string, unknown>; rows: number; ms: number; error?: string }) => void;
  /**
   * The router's model stage (a short call bound to `choose_areas`) when the
   * cheap stages name no area. Off by default: a turn with no area named
   * then runs with every area, as before the router.
   */
  routeModel?: boolean;
  /**
   * The checker (stage 5): after an answer about the user's data, one short
   * call bound to `check_answer` holds it against the turn's tool results.
   * Off by default, so a scripted test sees only the rounds it scripted;
   * `ask` and the benchmark switch it on unless `ASSISTANT_VERIFY=0`.
   */
  verify?: boolean;
  /**
   * This question goes on from an executed card (the app asks with the
   * card's continuation after "Ausführen"). `steps` are the plan steps the
   * earlier turn left open behind it: the turn follows them as its plan
   * instead of planning again, so a chain of cards goes on card by card.
   * Without steps (the model wrote the continuation in words) the turn
   * plans anew — the words "X, dann Y" carry no chain word the router knows.
   */
  continues?: {
    steps: Array<{ tool: string; goal: string }>;
    /**
     * The program of a program card the user approved with "Ausführen": it
     * runs first in this turn, as if the model had called it, and the model
     * goes on from its result. Absent for every other card.
     */
    script?: { proposalId: number; code: string; purpose: string };
  };
  /**
   * Programs the model may write (`run_script`), when a script runner is set
   * up. `review`: the user's setting to see a program on a card before it
   * runs; the call then becomes that card.
   */
  scripts?: { runner: ScriptRunner; review: boolean; memory?: boolean };
}

export interface TurnResult {
  answer: string;
  blocks: ResultBlock[];
  /** The turn's messages after the history: question, tool rounds, answer. */
  transcript: ChatMessage[];
  /** Per tool call id: its one-line digest and the set it found, for later turns. */
  toolResults: Record<string, { digest: string; ref?: ResultRef }>;
  rounds: number;
  /** How full the window got, for the line under the chat. */
  context: ContextUsage;
  /** The areas in play at the end of the turn, and how the first ones were decided. */
  areas: AreaId[];
  routing: RoutingStage;
  /** The plan of a multi-step question, with what got done (stage 3); absent when none was asked for or written. */
  plan?: PlanStep[];
  /**
   * What the plan call came back with, when one was made: the plan, a real
   * tool call (then used as round 1 instead of being thrown away), or nothing
   * usable.
   */
  planOutcome?: "plan" | "tool_call" | "none" | "carried";
  /** The checker's work (stage 5); absent when no answer was checked. */
  checks?: TurnChecks;
  /**
   * The open steps of the plan, when this turn ended on a proposal card with
   * steps still waiting for it: stored with the card (when the model gave no
   * `after_execute`), so the app goes on with them after "Ausführen".
   */
  continuation?: { proposalId: number; text: string; steps: Array<{ tool: string; goal: string }> };
  /** Replies llama-server could not parse and the loop asked for once more (llama.cpp issue #25072); absent when none. */
  malformedReplies?: number;
  /** What the approved program of `continues.script` did, for its card. */
  approvedScript?: { proposalId: number; summary: string; details: Record<string, unknown> };
}

export interface TurnChecks {
  /** Check calls made this turn. */
  calls: number;
  /** Checks that found a claim the results do not hold. */
  failed: number;
  /** The area the checker sent the turn to, when it did. */
  wrongArea?: AreaId;
  /** What the answer went out with as unbacked, after the last allowed check failed. */
  unverified?: string;
}

/**
 * Shrinks `messages` in place until they fit: first tool results older than
 * `protectFrom` become their one-line digests, then the oldest history turns
 * (between the system prompt and the question at `questionIndex`) go. The
 * system prompt, the question and everything after it always stay. Returns
 * how many history messages were removed, so the caller can shift indexes.
 */
export function fitContext(
  messages: ChatMessage[],
  digests: Map<string, string>,
  budget: number,
  bounds: { protectFrom: number; questionIndex: number },
  extraTokens = 0,
): number {
  const size = () => estimateTokens(messages) + extraTokens;
  for (let i = 1; i < bounds.protectFrom && size() > budget; i++) {
    const m = messages[i];
    if (m.role !== "tool") continue;
    const digest = digests.get(m.tool_call_id);
    if (digest && m.content !== digest) messages[i] = { ...m, content: digest };
  }
  let removed = 0;
  while (size() > budget && bounds.questionIndex - removed > 1) {
    messages.splice(1, 1);
    removed++;
    // A turn goes whole: a tool call never stays behind without the
    // question that led to it, nor a tool result without its call.
    while (bounds.questionIndex - removed > 1 && messages[1].role !== "user") {
      messages.splice(1, 1);
      removed++;
    }
  }
  return removed;
}

/** JSON with object keys sorted at every depth, so equal arguments compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function parseArguments(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Block kinds where a later block in the same turn supersedes the earlier
 * ones whatever tool produced them: a document found by summary replaces the
 * search it came from, which replaced the tax listing before it. Lists of
 * other kinds (two accounts, two meters) stay side by side.
 */
const NARROWING_FAMILIES: Record<string, string> = { documents: "documents", document: "documents", photos: "photos" };

function narrowingFamily(kind: string): string | null {
  return NARROWING_FAMILIES[kind] ?? null;
}

/**
 * Sent back to the model for a result with no rows and no hint of its own:
 * a call with arguments may have asked too narrowly, a call without has
 * found that the user has none of these.
 */
export const EMPTY_RESULT_HINT = "No rows. Before you tell the user nothing exists, drop or widen one filter (the period, the text, the category) and call once more; if the question needs every filter, say that nothing matches and name the criteria.";

/** The result text with its hint, or with the loop's general hint when it found nothing and said nothing about it. */
/** What the last empty result of a tool advised, held against the tool's next call. */
export interface LoosenMemory {
  args: Record<string, unknown>;
  drop: string[];
  keep: string[];
  label: string;
}

const unset = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

/**
 * The guard behind an empty result's advice (stage 2 of
 * assistent-wegfindung.md): the result said which filter to drop, and the
 * runs of 2026-10-27/28 dropped the other one anyway — the sender instead
 * of the month, which lists every booking of the month as if it were the
 * answer. A next call of the same tool that drops a filter the advice
 * said to keep, while the one to drop stays, is refused with the advice
 * repeated. Null when the call may run.
 */
export function loosenGuard(memory: LoosenMemory, args: Record<string, unknown>): string | null {
  const removed = Object.keys(memory.args).filter((k) => !unset(memory.args[k]) && unset(args[k]));
  const droppedAdvised = memory.drop.some((k) => removed.includes(k));
  const droppedKept = memory.keep.filter((k) => removed.includes(k));
  if (droppedAdvised || !droppedKept.length) return null;
  return `error: you dropped ${droppedKept.join(", ")}, which the empty result above said to keep; it said to drop ${memory.label} (${memory.drop.join(", ")}). Call again with the earlier arguments, minus ${memory.drop.join(" and ")} only.`;
}

/** The words a question uses for one group of a list tool ("je Tag", "pro Monat", "für jede Person"). */
const GROUP_WORDS: Record<string, RegExp> = {
  day: /^(tag|tage|tages|day)$/,
  week: /^(woche|wochen|week)$/,
  month: /^(monat|monats|month)$/,
  quarter: /^(quartal|quartals|quarter)$/,
  year: /^(jahr|jahres|jahrs|year)$/,
  person: /^(person|personen|person's)$/,
  album: /^(album|albums|alben)$/,
  country: /^(land|landes|country)$/,
  city: /^(stadt|ort|ortes|city)$/,
  correspondent: /^(absender|sender)$/,
  category: /^(kategorie|category)$/,
  account: /^(konto|kontos|account)$/,
};
const PER_PHRASE = /\b(?:je|pro|jede[nmrs]?|für\s+jede[nmrs]?|von\s+jede[nmrs]?|an\s+jede[nmrs]?|in\s+jede[nmrs]?|each|every|per)\s+([a-zäöüß']+)(?:\s+(?:und|and)\s+([a-zäöüß']+))?/gi;

/** "gruppiert nach Person, Jahr und Monat", "nach Person und Monat gruppiert", "grouped by person and year": the list of units. */
const BY_PHRASE = /\b(?:gruppiert|gruppieren|gruppiere|sortiert|aufgeteilt|grouped|group|split)\s+(?:nach|by)\s+((?:[a-zäöüß']+(?:\s*,\s*|\s+(?:und|and)\s+))*[a-zäöüß']+)|\bnach\s+((?:[a-zäöüß']+(?:\s*,\s*|\s+(?:und|and)\s+))*[a-zäöüß']+)\s+(?:gruppiert|gruppieren|aufgeteilt)/gi;

/**
 * A date unit whose key already holds the coarser ones: a month key is
 * YYYY-MM, so "je Jahr und Monat" is one group per month, and only the
 * finest of them needs a level of its own.
 */
const SUBSUMES: Record<string, string[]> = {
  day: ["week", "month", "quarter", "year"],
  week: ["year"],
  month: ["quarter", "year"],
  quarter: ["year"],
};

/** The group units a question asks for, in the order it names them, a coarser date unit folded into a finer one. */
export function groupsAsked(question: string): string[] {
  const units: string[] = [];
  const add = (word: string | undefined) => {
    if (!word) return;
    const unit = Object.keys(GROUP_WORDS).find((u) => GROUP_WORDS[u]!.test(word.toLowerCase()));
    if (unit && !units.includes(unit)) units.push(unit);
  };
  for (const m of question.matchAll(PER_PHRASE)) [m[1], m[2]].forEach(add);
  for (const m of question.matchAll(BY_PHRASE)) (m[1] ?? m[2] ?? "").split(/\s*,\s*|\s+(?:und|and)\s+/i).forEach(add);
  return units.filter((u) => !units.some((other) => SUBSUMES[other]?.includes(u)));
}

/**
 * The guard behind "je Tag", "pro Monat", "für jede Person": the runs of
 * 2026-11-08 answered "the 10 best of every day" with one pick over the
 * whole trip although rule, example and summary named group_by = day. A call
 * of a tool that groups, made without the group the question names, is
 * refused once with the arguments to add. Null when the call may run.
 */
export function groupGuard(question: string, tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>, grouped: ReadonlySet<string> = new Set()): string | null {
  const property = (tool.parameters as { properties?: Record<string, { enum?: unknown[] }> }).properties?.group_by;
  const offered = Array.isArray(property?.enum) ? property!.enum.map(String) : [];
  if (!offered.length) return null;
  // A unit an earlier call of this turn already grouped by is done: the
  // next call narrows or writes that pick (from_previous_result) and must
  // not be sent back to group again.
  const asked = groupsAsked(question).filter((u) => offered.includes(u) && !grouped.has(u));
  const given = [args.group_by, args.then_by].map((v) => (typeof v === "string" ? v : undefined));
  // A call groups on two levels (group_by, then_by); a third unit cannot be
  // asked of it.
  const missing = asked.slice(0, 2).filter((u) => !given.includes(u));
  if (!missing.length) return null;
  // "Nur die Alben mit Lena, aus jedem die besten": the call that finds the
  // albums with the person (person_ids over several albums, no pick) is a
  // step before the pick per album, not the pick. The tool names the albums
  // with a match whether grouped or not; sent back here, it came again as a
  // pick among her photos only (GPU run of 2026-12-15).
  if (missing.every((u) => u === "album") && choosesAlbums(tool, args)) return null;
  const [first, second] = asked;
  const share = "per_group_percent" in ((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {}) ? shareAsked(question) : null;
  const keep = share !== null ? `per_group_percent = ${share}` : `per_group = how many per ${first} the question asks for`;
  const call = `group_by = "${first}"${second ? `, then_by = "${second}"` : ""}, ${keep}`;
  return `error: the question asks for each ${missing.join(" and each ")}, and this call does not group by it. Call ${tool.name} again with the same filters plus ${call}: that one call goes through every ${first} and picks in each.`;
}

/** A call that only finds the albums a person is in: person_ids over several albums, nothing ranked or kept per group. */
function choosesAlbums(tool: Pick<ToolSpec, "parameters">, args: Record<string, unknown>): boolean {
  if (!takesAlbumScope(tool) || !idsOf(args.person_ids).length) return false;
  if (["rank_by", "per_group", "per_group_percent"].some((k) => args[k] !== undefined && args[k] !== null)) return false;
  return args.albums_from_previous_result === true || idsOf(args.album_ids).length >= 2;
}

/** "Nicht zu ähnlich", "unterschiedliche Fotos", "keine ähnlichen", "not too similar". */
const DISTINCT_RE = /(?<!\p{L})(?:nicht\s+(?:zu\s+|so\s+|allzu\s+)?ähnlich|unähnlich|(?:keine|ohne)\s+(?:zu\s+)?ähnlich|unterschiedlich\p{L}*\s+(?:fotos|bilder|aufnahmen)|verschieden\p{L}*\s+(?:fotos|bilder|aufnahmen)|not\s+(?:too\s+)?similar|no\s+look-?alikes)/iu;

/** The question asks for picks that do not look alike. */
export function distinctAsked(question: string): boolean {
  return DISTINCT_RE.test(question);
}

/**
 * The guard behind "die 5 besten, nicht zu ähnlich": the GPU run of
 * 2026-12-15 ranked without distinct, and the answer named look-alikes as
 * the best. A ranked call of a tool that can leave look-alikes out, made
 * without it, is refused once. Null when the call may run.
 */
export function distinctGuard(question: string, tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>): string | null {
  const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
  if (!("distinct" in properties) || args.distinct === true) return null;
  if (typeof args.rank_by !== "string" || !distinctAsked(question)) return null;
  return `error: the question asks for photos that do not look alike, and this call keeps look-alikes. Call ${tool.name} again with the same arguments plus distinct = true.`;
}

/** "Die 80 besten", "80 beste Fotos", "Top 80", "the 80 best": the count of a pick. */
const PICK_COUNT_RE = /(?<![\d,.])(\d{1,4})\s+(?:besten|beste|schönsten|schönste|liebsten|tollsten|best)(?!\p{L})|(?<!\p{L})top[\s-]*(\d{1,4})(?!\d)|(?<!\p{L})(?:besten|schönsten)\s+(\d{1,4})(?![\d,.]|\s*(?:%|prozent|percent))/iu;
/** "Die besten", "die schönsten", "Highlights", "the best": the question keeps only some. */
const PICK_RE = /(?<!\p{L})(?:besten|beste|schönsten|schönste|liebsten|highlights?|best(?!\s+of)|top)(?!\p{L})/iu;

/** How many photos the question asks to keep ("die 80 besten" → 80); null when it names no count. */
export function pickCountAsked(question: string): number | null {
  const m = PICK_COUNT_RE.exec(question);
  if (!m) return null;
  const n = Number(m[1] ?? m[2] ?? m[3]);
  return n >= 1 ? n : null;
}

/** The question keeps only some of the photos it names: the best, a count of them, or no look-alikes. */
export function pickAsked(question: string): boolean {
  return PICK_RE.test(question) || pickCountAsked(question) !== null || distinctAsked(question);
}

/**
 * The guard behind "ein Album mit den N besten, nicht zu ähnlichen Fotos
 * eines Jahres" (feedback-23): the card took every photo of the year
 * through the photos filter, and the answer spoke of N. A write
 * call that takes photos by filter, or the unpicked list of this turn,
 * where the question keeps only some, is refused once with the pick to make
 * first. `pickedNow` is the size of a pick this turn made (the tool itself
 * refuses a filter then); `listedNow` says a photo list ran in this turn.
 * Null when the call may run.
 */
export function unpickedWriteGuard(
  question: string,
  tool: Pick<ToolSpec, "name" | "parameters">,
  args: Record<string, unknown>,
  pickedNow: number | undefined,
  listedNow: boolean,
): string | null {
  const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
  if (!("photos" in properties) || !("from_previous_result" in properties)) return null;
  if (args.from_collected === true || idsOf(args.photo_ids).length) return null;
  if (pickedNow !== undefined || !pickAsked(question)) return null;
  const filter = args.photos && typeof args.photos === "object" ? (args.photos as Record<string, unknown>) : {};
  const byFilter = Object.keys(filter).length > 0 && args.from_previous_result !== true;
  const byList = args.from_previous_result === true && listedNow;
  if (!byFilter && !byList) return null;
  const n = pickCountAsked(question);
  const pick = [`rank_by = "quality"`, `direction = "desc"`, ...(n !== null ? [`limit = ${n}`] : []), ...(distinctAsked(question) ? ["distinct = true"] : [])].join(", ");
  const what = n !== null ? `the ${n} best` : "the best";
  const how = byFilter ? "a photos filter takes every photo it matches" : "the list_photos call of this answer kept every match";
  const same = byFilter ? ` with the same filter (${Object.keys(filter).join(", ")})` : " with the same filter";
  return `error: the question asks for ${what} photos${distinctAsked(question) ? " that do not look alike" : ""}, and ${how}, not that pick. Call list_photos${same} plus ${pick} first, then ${tool.name} again with from_previous_result = true and without photos.`;
}

/** "Lena und Max zusammen", "beide drauf", "together": the question wants them on one photo. */
const TOGETHER_RE = /(?<!\p{L})(?:zusammen|gemeinsam|beide|beiden|miteinander|together|both)(?!\p{L})/iu;

/**
 * The guard behind "für Lena und Max je Jahr die 5 besten": the GPU run of
 * 2026-12-15 kept only the photos with both on them (person_match all) and
 * picked per year, where the question meant each person on their own. A
 * pick per group with several persons and person_match all, from a
 * question that does not say "zusammen", is refused once; a repeated call
 * runs (the user may mean them together).
 */
export function personsTogetherGuard(question: string, tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>): string | null {
  const properties = (tool.parameters as { properties?: Record<string, { enum?: unknown[] }> }).properties ?? {};
  if (!properties.group_by?.enum?.includes("person")) return null;
  if (args.person_match !== "all" || idsOf(args.person_ids).length < 2 || typeof args.group_by !== "string") return null;
  if (TOGETHER_RE.test(question)) return null;
  const other = args.group_by === "person" ? (typeof args.then_by === "string" ? args.then_by : null) : args.group_by;
  const call = `group_by = "person"${other ? `, then_by = "${other}"` : ""}, without person_match`;
  return `error: person_match all keeps only the photos with all of persons ${idsOf(args.person_ids).join(", ")} on the same one, and the question does not say they should be together. For a pick for each person on their own, call ${tool.name} again with ${call}. Only if the user meant photos with them together, call again unchanged.`;
}

/** A share the question names: "5 %", "5%", "5 Prozent", "5 percent". */
const SHARE_RE = /(?<![\d,.])(\d{1,3}(?:[.,]\d+)?)\s*(?:%|prozent(?!\p{L})|percent(?!\p{L}))/iu;

/** The percent a question names, rounded to a whole one (1–100); null when it names none. */
export function shareAsked(question: string): number | null {
  const m = SHARE_RE.exec(question);
  if (!m) return null;
  const value = Math.round(Number(m[1]!.replace(",", ".")));
  return value >= 1 && value <= 100 ? value : null;
}

/**
 * The guard behind "die 5 % besten je Album": a grouped call of a tool that
 * can keep a share of each group, made with a count instead, is refused once
 * with the argument to use. A count cannot say it: albums differ in size.
 * Null when the call may run.
 */
export function shareGuard(question: string, tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>): string | null {
  const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
  if (!("per_group_percent" in properties)) return null;
  if (typeof args.group_by !== "string" || args.per_group_percent !== undefined) return null;
  const share = shareAsked(question);
  if (share === null) return null;
  return `error: the question asks for ${share} % of each group, and this call keeps a fixed count per group. Call ${tool.name} again with the same arguments, per_group_percent = ${share} instead of per_group: each ${args.group_by} then keeps ${share} % of its own rows.`;
}

function idsOf(v: unknown): number[] {
  return Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b) : [];
}

function takesAlbumScope(tool: Pick<ToolSpec, "parameters">): boolean {
  const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
  return "album_ids" in properties && "albums_from_previous_result" in properties;
}

/**
 * The guard behind "geh diese Alben durch: in welchen ist Lena?": the GPU
 * run of 2026-12-14 looked at one album of three (album_ids = [51]) and
 * answered for all three. A call whose album_ids are only part of the album
 * list the conversation holds is refused once with the way over all of
 * them. Null when the call may run; a repeated call runs (the user may have
 * named just these albums).
 */
export function albumSubsetGuard(tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>, previousAlbums: readonly number[] | undefined): string | null {
  // A collecting loop goes through the albums part by part on purpose.
  if (!takesAlbumScope(tool) || args.albums_from_previous_result === true || args.collect === true) return null;
  const listed = new Set(previousAlbums ?? []);
  if (listed.size < 2) return null;
  const given = idsOf(args.album_ids);
  if (!given.length || !given.every((id) => listed.has(id)) || given.length >= listed.size) return null;
  return `error: the album list of this conversation holds ${listed.size} albums, and this call looks at only ${given.length} of them (album_ids ${given.join(", ")}). An answer about the other albums would rest on no result. To go through all of them, call ${tool.name} again with albums_from_previous_result = true instead of album_ids, and group_by = "album" to see each album on its own: the tool names the albums without any match. If the user asked about just these albums, call again unchanged.`;
}

/**
 * The person (or other photos) a call of this turn chose the albums by:
 * a call over several albums with person_ids. Its key, or null.
 */
export function albumChooserKey(tool: Pick<ToolSpec, "parameters">, args: Record<string, unknown>, previousAlbums: readonly number[] | undefined): string | null {
  if (!takesAlbumScope(tool)) return null;
  const persons = idsOf(args.person_ids);
  if (!persons.length) return null;
  // Unknown previous albums count as several: the call ran, so there were some.
  const albums = args.albums_from_previous_result === true ? (previousAlbums?.length ?? 2) : idsOf(args.album_ids).length;
  return albums >= 2 ? persons.join(",") : null;
}

/**
 * The guard behind "nur die Alben, in denen Lena ist, aus jedem die 5 %
 * besten" (a real request, 2026-12-15): the person chose the albums, and the pick in
 * each album is among all its photos, whoever is on them. A pick per album
 * that keeps the person filter of the call that chose the albums — or takes
 * that call's photos with from_previous_result — picks among her photos
 * only. Refused once; a repeated call runs (the user may want her photos).
 */
export function personPickGuard(tool: Pick<ToolSpec, "name" | "parameters">, args: Record<string, unknown>, choosers: ReadonlySet<string>): string | null {
  if (!choosers.size || !takesAlbumScope(tool)) return null;
  const perAlbum = args.group_by === "album" || args.then_by === "album";
  if (!perAlbum) return null;
  const persons = idsOf(args.person_ids).join(",");
  const keepsPerson = persons !== "" && choosers.has(persons);
  const keepsPhotos = args.from_previous_result === true;
  if (!keepsPerson && !keepsPhotos) return null;
  const drop = [keepsPerson ? "person_ids" : null, keepsPhotos ? "from_previous_result" : null].filter(Boolean).join(" and ");
  return `error: an earlier call of this turn used person_ids ${[...choosers].join(" / ")} only to find the albums that person is in; albums_from_previous_result now holds those albums. The pick in each album is among all of its photos, whether the person is on them or not. Call ${tool.name} again without ${drop}, with albums_from_previous_result = true and the same ranking and group_by = "album". Only if the user asked for photos showing that person, call again unchanged.`;
}

export function withHint(outcome: ToolOutcome, args: Record<string, unknown>): string {
  if (outcome.hint) return `${outcome.text}\n\n${outcome.hint}`;
  const filtered = Object.values(args).some((v) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length));
  if (outcome.rowCount === 0 && filtered) return `${outcome.text}\n\n${EMPTY_RESULT_HINT}`;
  return outcome.text;
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const now = input.now ?? new Date();
  let maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const loopCap = Math.max(maxRounds, input.maxLoopRounds ?? MAX_LOOP_ROUNDS);
  const fixed = input.contextTokens ?? FIXED_CONTEXT_TOKENS;
  let window = input.contextWindow ?? null;
  const currentBudget = () => fixed !== null
    ? fixed - ANSWER_TOKENS
    : window !== null ? budgetForWindow(window) : FALLBACK_CONTEXT_TOKENS - ANSWER_TOKENS;
  const emit = input.emit ?? (() => {});
  const withSlot = input.withSlot ?? ((fn) => fn());
  const tools = input.tools.filter((t) => mayUse(t, input.user));
  const missingAreas = userAccess(input.user.permissions).missing.length > 0;

  // The router decides which areas the question needs; their tools are what
  // the model sees in round 1. Every other area is one switch_area away.
  const routing = await route({
    question: input.question,
    history: input.history,
    context: input.context?.refs,
    chat: input.routeModel ? input.chat : undefined,
    signal: input.signal,
    withSlot: input.withSlot,
  });
  /** The steps an executed card left open, as far as this user may still call their tools. */
  const carriedSteps = (input.continues?.steps ?? [])
    .filter((s) => s.tool === CALCULATE_NAME || (s.tool === RUN_SCRIPT_NAME && !!input.scripts) || tools.some((t) => t.name === s.tool))
    .slice(0, PLAN_STEPS_MAX);
  for (const step of carriedSteps) {
    const home = homeOf(step.tool);
    if (home && !routing.areas.includes(home)) routing.areas = AREA_IDS.filter((id) => id === home || routing.areas.includes(id));
  }
  const active = new Set<AreaId>(routing.areas);
  /** The tools of the areas in play that the user may use. */
  const inPlay = (): ToolSpec[] => {
    const names = new Set<string>();
    for (const id of active) for (const name of toolsOfArea(areaById(id)!)) names.add(name);
    return tools.filter((t) => names.has(t.name));
  };
  const firstTools = inPlay();
  const deferred = estimateTokens(firstTools.map(toolDefinition)) > (input.schemaBudgetTokens ?? DEFAULT_SCHEMA_BUDGET);
  if (process.env.DBG) console.error("DBG schema", estimateTokens(firstTools.map(toolDefinition)), firstTools.length);
  const offered = new Map<string, ToolSpec>(deferred ? [] : firstTools.map((t) => [t.name, t]));
  /** Areas with a tool for this user that are not in play yet. */
  const switchable = (): AreaId[] => AREA_IDS.filter((id) => !active.has(id) && tools.some((t) => toolsOfArea(areaById(id)!).includes(t.name)));
  const activate = (id: AreaId): void => {
    active.add(id);
    if (!deferred) for (const t of inPlay()) offered.set(t.name, t);
  };

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt(firstTools, now, deferred, input.context?.briefs, input.user.permissions, routing.areas, switchable(), !!input.scripts && firstTools.length > 0),
    },
    ...input.history,
    { role: "user", content: input.question },
  ];
  let questionIndex = messages.length - 1;
  let lastRoundStart = questionIndex;
  // Earlier turns' results go along whole; these are what they shrink to.
  const digests = new Map<string, string>(Object.entries(input.historyDigests ?? {}));
  const blocks: ResultBlock[] = [];
  const refs = new Map<RefType, number[]>(
    Object.entries(input.previousRefs ?? {}) as Array<[RefType, number[]]>,
  );
  // Without an earlier result of a type, "these" means the working set's.
  for (const r of input.context?.refs ?? []) {
    if (input.previousRefs?.[r.type]) continue;
    refs.set(r.type, [...(refs.get(r.type) ?? []), r.id]);
  }
  const truncated = new Set<RefType>(input.previousTruncated ?? []);
  /** Per type, the size of a selection a tool made in this turn, while it is the latest result. */
  const picked = new Map<RefType, number>();
  const toolResults: TurnResult["toolResults"] = {};
  const ctx = {
    user: input.user,
    today: localIso(now),
    conversationId: input.conversationId,
    previous: (type: RefType) => refs.get(type),
    previousTruncated: (type: RefType) => truncated.has(type),
    pickedThisTurn: (type: RefType) => picked.get(type),
    context: input.context?.refs ?? [],
    turnResults: () => turnResults(messages.slice(questionIndex), metaTools),
  };

  let answer: string | null = null;

  let noRows = false;
  let rounds = 0;
  let calledTools = false;
  /** Calls already made in this turn, by tool and arguments: a repeat is answered from above. */
  const seenCalls = new Set<string>();
  /** Per tool, the advice of its last empty result, until the tool runs again. */
  const loosenMemory = new Map<string, LoosenMemory>();
  const groupNudged = new Set<string>();
  const shareNudged = new Set<string>();
  const distinctNudged = new Set<string>();
  const togetherNudged = new Set<string>();
  const pickNudged = new Set<string>();
  /** Result types a tool listed in this turn. */
  const listedNow = new Set<RefType>();
  const albumNudged = new Set<string>();
  const albumChoosers = new Set<string>();
  const groupedUnits = new Set<string>();
  /** The ungrounded answer and the nudge, sent along until the model calls a tool or answers again. */
  let nudge: ChatMessage[] | null = null;
  /** One more request for words after an empty reply; never twice. */
  let emptyRetried = false;
  /**
   * The pending nudge is the one for an empty reply. The words that follow
   * it are a first draft like any other, so the checks below still apply to
   * them (the benchmark saw "ich konnte keine Dokumente finden" go out
   * without a tool call after an empty round).
   */
  let afterEmptyReply = false;
  /** One push from "bitte bestätigen" in words to the card; never twice. */
  let consentNudged = false;
  let giveUpNudged = false;
  /** A tool refused this turn: "das kann ich nicht öffnen" is then the right answer. */
  let refused = false;
  /** The question the previous answer asked, when this message is a bare yes to it; one push, never twice. */
  const openAsk = isBareYes(input.question) ? openQuestion(input.history) : null;
  let yesNudged = false;
  const mayPropose = tools.some((t) => t.kind === "write");
  let revisionNudged = false;
  /** The checker's tally (stage 5); `null` until an answer was checked. */
  let checks: TurnChecks | null = null;
  /** The checker sends a turn to another area at most once. */
  let rerouted = false;
  /** Meta tools whose results hold no data the check could hold an answer against. */
  const metaTools = new Set([WRITE_PLAN_NAME, DESCRIBE_TOOLS_NAME, SWITCH_AREA_NAME]);

  const historyTurns = input.history.filter((m) => m.role === "user").length;
  const usage: ContextUsage = {
    used: null, window, estimated: 0, budget: currentBudget(), historyTurns, keptTurns: historyTurns, digested: 0,
  };
  /** Replies llama-server could not parse, each sent once more. */
  let malformedReplies = 0;
  /** One /chat call, and what it took of the window. */
  const send = async (request: ChatRequest): Promise<ChatReply> => {
    let reply: ChatReply;
    try {
      reply = await withSlot(() => input.chat(request, (text) => emit({ type: "token", text }), input.signal));
    } catch (err) {
      // The model wrote a call llama-server's parser did not read. For a
      // call bound by grammar that is the grammar's doing (llama.cpp issues
      // #29089 and #30256: on Gemma 4 it leaves the tail of the call
      // unconstrained, and the same prompt fails every time), so the call
      // goes once more as the one tool without the grammar — the model
      // then calls it by prompt, as the checker and the router did before
      // the grammar. An ordinary round's reply is sampled, and the sporadic
      // fault of the parser (issue #25072) seldom strikes twice: the same
      // request goes again.
      if (!(err instanceof MalformedReplyError)) throw err;
      input.signal?.throwIfAborted();
      malformedReplies++;
      emit({ type: "retract" });
      const retry = unbound(request);
      try {
        reply = await withSlot(() => input.chat(retry, (text) => emit({ type: "token", text }), input.signal));
      } catch (again) {
        if (again instanceof MalformedReplyError) again.repeated = malformedReplies;
        throw again;
      }
    }
    const estimated = estimateTokens(request.messages) + estimateTokens(request.tools ?? []);
    usage.estimated = Math.max(usage.estimated, estimated);
    const counted = reply.usage;
    if (counted?.n_ctx) window = usage.window = counted.n_ctx;
    if (counted?.prompt_tokens != null) {
      usage.used = Math.max(usage.used ?? 0, counted.prompt_tokens + (counted.completion_tokens ?? 0));
      calibrateEstimate(estimated, counted.prompt_tokens);
    }
    usage.budget = currentBudget();
    const sent = request.messages;
    usage.keptTurns = Math.min(usage.keptTurns, sent.slice(1, questionIndex).filter((m) => m.role === "user").length);
    usage.digested = Math.max(usage.digested, sent.slice(1).filter(
      (m) => m.role === "tool" && digests.get(m.tool_call_id) === m.content,
    ).length);
    return reply;
  };
  /** The tools of a round: the meta tools, the plan tool once a plan exists, and what is offered. */
  const roundDefinitions = (withPlan = plan !== null): unknown[] => {
    // describe_tools stands in for every schema not sent along: those of a
    // deferred catalog, and those of the areas not in play.
    const describable = deferred || offered.size < tools.length;
    return [
      ...(describable ? [describeToolsDefinition] : []),
      ...(switchable().length ? [switchAreaDefinition] : []),
      ...(withPlan ? [planDefinition] : []),
      // A user without any data tool has no figures to compute with.
      ...(tools.length ? [calculateDefinition] : []),
      ...(tools.length && input.scripts ? [runScriptDefinition] : []),
      ...[...offered.values()].map(toolDefinition),
    ];
  };
  /** Shrinks the conversation to the budget before a request with these definitions. */
  const fit = (definitions: unknown[], protectFrom = lastRoundStart, factor = 1): void => {
    const shift = fitContext(messages, digests, Math.floor(currentBudget() * factor), { protectFrom, questionIndex }, estimateTokens(definitions));
    questionIndex -= shift;
    lastRoundStart -= shift;
  };

  // The plan of a multi-step question (stage 3 of assistent-wegfindung.md):
  // one call bound to write_plan before the first tool, with the tools of
  // round 1 alongside so the steps name roads that exist. The plan enters
  // the transcript as a tool round of its own, and its status after every
  // result says which step comes next. The plan tool stays in the catalog
  // for the rest of the turn, so the tool list — and with it the cached
  // prompt prefix — is the same in every round.
  let plan: PlanStep[] | null = null;
  let planRounds = 0;
  let planNudged = false;
  let planOutcome: TurnResult["planOutcome"];
  /** The plan call's reply when it was a real tool call: round 1 runs it instead of asking again. */
  let carried: ChatReply | null = null;
  const planNames = firstTools.map((t) => t.name);
  // A plan may end in a calculation on what the steps before it found.
  const loopTools = [CALCULATE_NAME, ...(input.scripts && tools.length ? [RUN_SCRIPT_NAME] : [])];
  const planDefinition = writePlanDefinition([...planNames, ...loopTools]);
  if (carriedSteps.length) {
    // The plan the earlier turn wrote and left open behind its card: the
    // same plan goes on, entered as if this turn had written it.
    plan = carriedSteps.map((s) => ({ tool: s.tool, goal: s.goal, done: false }));
    planOutcome = "carried";
    const call = { id: "plan-carried", type: "function" as const, function: { name: WRITE_PLAN_NAME, arguments: JSON.stringify({ steps: carriedSteps }) } };
    lastRoundStart = messages.length;
    messages.push({ role: "assistant", content: null, tool_calls: [call] });
    messages.push({ role: "tool", tool_call_id: call.id, content: `The plan goes on from the card the user executed.\n${planText(plan)}` });
    const digest = `[plan of this turn: ${plan.map((s) => s.tool).join(" → ")}]`;
    digests.set(call.id, digest);
    toolResults[call.id] = { digest };
  } else if ((routing.needsPlan || (input.continues && CONTINUED_STEPS_RE.test(input.question))) && planNames.length >= 2 && maxRounds > 2) {
    input.signal?.throwIfAborted();
    const definitions = roundDefinitions(true);
    fit(definitions);
    try {
      const reply = await send({
        messages: [...messages],
        tools: definitions,
        tool_choice: { type: "function", function: { name: WRITE_PLAN_NAME } } satisfies ForcedTool,
        max_tokens: PLAN_TOKENS,
        ...(PLAN_THINKING ? { thinking: true } : {}),
      });
      planRounds = 1;
      plan = parsePlan(reply, new Set([...planNames, ...loopTools]));
      const call = reply.tool_calls.find((c) => c.function.name === WRITE_PLAN_NAME);
      planOutcome = plan && call ? "plan" : "none";
      if (!(plan && call) && reply.tool_calls.some((c) => c.function.name !== WRITE_PLAN_NAME)) {
        // The model went straight for a tool: that reply is round 1, not
        // waste. The plan call then counts as that round.
        planOutcome = "tool_call";
        carried = { ...reply, tool_calls: reply.tool_calls.filter((c) => c.function.name !== WRITE_PLAN_NAME) };
        planRounds = 0;
      }
      if (plan && call) {
        lastRoundStart = messages.length;
        messages.push({ role: "assistant", content: null, tool_calls: [call] });
        messages.push({ role: "tool", tool_call_id: call.id, content: planText(plan) });
        // What the plan shrinks to in a later turn's history.
        const digest = `[plan of this turn: ${plan.map((s) => s.tool).join(" → ")}]`;
        digests.set(call.id, digest);
        toolResults[call.id] = { digest };
      } else {
        plan = null;
      }
    } catch (err) {
      // No room for the plan: the loop runs without one and shrinks on its own.
      if (!(err instanceof ContextTooLargeError)) throw err;
    }
  }

  /** Runs a program as the user and answers its call with the result. */
  const runScript = async (callId: string, parsed: { code: string; purpose: string }, result: (content: string) => void) => {
    const scripts = input.scripts!;
    const report = await runUserScript(parsed, { runner: scripts.runner, tools, ctx, signal: input.signal, memory: scripts.memory });
    input.signal?.throwIfAborted();
    const digest = scriptDigest(report);
    result(scriptResultText(report));
    digests.set(callId, digest);
    toolResults[callId] = { digest };
    const error = report.outcome.ok ? undefined : report.outcome.error;
    emit({ type: "tool_result", tool: RUN_SCRIPT_NAME, rowCount: report.outcome.calls, ...(error ? { error } : {}) });
    input.log?.({ tool: RUN_SCRIPT_NAME, arguments: { purpose: parsed.purpose, code: parsed.code, calls: report.outcome.calls }, rows: report.outcome.calls, ms: report.ms, ...(error ? { error } : {}) });
    for (const c of report.trace) input.log?.({ tool: `${RUN_SCRIPT_NAME}>${c.tool}`, arguments: c.args ?? {}, rows: c.rows, ms: 0, ...(c.error ? { error: c.error } : {}) });
    return report;
  };

  // The program the user approved on its card runs first, as the model's
  // call of it; the model then goes on from its result to the write.
  let approvedScript: TurnResult["approvedScript"];
  const approved = input.continues?.script;
  if (approved && input.scripts) {
    input.signal?.throwIfAborted();
    const args = { code: approved.code, purpose: approved.purpose };
    const call = { id: `script-approved-${approved.proposalId}`, type: "function" as const, function: { name: RUN_SCRIPT_NAME, arguments: JSON.stringify(args) } };
    lastRoundStart = messages.length;
    messages.push({ role: "assistant", content: null, tool_calls: [call] });
    emit({ type: "tool_start", tool: RUN_SCRIPT_NAME, arguments: args });
    const report = await runScript(call.id, args, (content) => messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: `The user approved this program on its card; it ran now.\n${content}`,
    }));
    if (report.collected > 0 && maxRounds < loopCap) maxRounds = Math.min(loopCap, maxRounds + ROUNDS_PER_COLLECT);
    if (plan && report.outcome.ok) {
      const step = plan.find((st) => !st.done && st.tool === RUN_SCRIPT_NAME);
      if (step) step.done = true;
    }
    approvedScript = {
      proposalId: approved.proposalId,
      summary: report.outcome.ok
        ? `Programm lief: ${report.outcome.calls} Werkzeugaufrufe${report.collected ? `, ${report.collected} Fotos beiseitegelegt` : ", nichts beiseitegelegt"}`
        : `Programm gescheitert${report.outcome.line ? ` (Zeile ${report.outcome.line})` : ""}: ${report.outcome.error}`,
      details: {
        ...(report.outcome.ok ? { returned: report.outcome.value.slice(0, 2000) } : {}),
        ...(report.outcome.logs.length ? { log: report.outcome.logs.slice(0, 20) } : {}),
        ...(report.collected ? { collected: report.collected, collection_total: report.collectionTotal } : {}),
      },
    };
  }

  for (let round = 1; round <= maxRounds && answer === null; round++) {
    input.signal?.throwIfAborted();
    let extended = false;
    rounds = planRounds + round;
    const last = round === maxRounds;
    const definitions = roundDefinitions();
    // The previous round's results stay whole; older ones may shrink.
    fit(definitions);

    const request = {
      messages: [...messages, ...(nudge ?? [])],
      tools: definitions.length ? definitions : undefined,
      tool_choice: definitions.length ? (last ? "none" as const : "auto" as const) : undefined,
      max_tokens: ANSWER_TOKENS,
    };
    let reply: ChatReply;
    if (carried) {
      reply = carried;
      carried = null;
    } else {
      try {
        reply = await send(request);
      } catch (err) {
        if (!(err instanceof ContextTooLargeError)) throw err;
        // The estimate was optimistic. Shrink everything that can shrink and
        // try this round once more.
        fit(definitions, messages.length, 0.6);
        request.messages = [...messages, ...(nudge ?? [])];
        reply = await send(request);
      }
    }

    // Neither a call nor words before any tool ran: asked once more, with
    // the tools still offered. The regex checks below would otherwise send
    // the empty draft along as an assistant message without content, which
    // llm-service refuses. After a tool ran, the words-only retry below
    // handles an empty reply.
    const emptyReply = !reply.tool_calls.length && !(reply.content ?? "").trim();
    if (emptyReply && !calledTools && !last && !emptyRetried) {
      emptyRetried = true;
      afterEmptyReply = true;
      nudge = [{ role: "user", content: EMPTY_REPLY_NUDGE }];
      continue;
    }

    const fakeCall = !reply.tool_calls.length && looksLikeFakeToolCall(reply.content);
    // "Für Finanzen fehlt dir die Berechtigung" is the right answer without
    // a tool when the area is missing; pushing for a tool there would push
    // for one the catalog does not hold.
    const dataQuestion = !reply.tool_calls.length && !calledTools && isDataQuestion(input.question)
      && !(missingAreas && saysPermissionMissing(reply.content));
    const ungrounded = !reply.tool_calls.length && !calledTools && looksLikeUserData(reply.content);
    // A request for confirmation in words leaves the user nothing to press:
    // only a write tool makes the card. Once a card exists, "wartet auf
    // deine Bestätigung" is the right answer.
    const asksConsent = !reply.tool_calls.length && !consentNudged && mayPropose
      && !blocks.some((b) => b.kind === "proposal") && asksForConsent(reply.content);
    // "Ich habe die Collage angepasst" after a correction, with no new card
    // behind it: the card the user sees is the old one above their question.
    const claimsRevision = !reply.tool_calls.length && !revisionNudged && mayPropose
      && !blocks.some((b) => b.kind === "proposal") && claimsChange(reply.content)
      && proposedEarlier(messages.slice(0, questionIndex), new Set(tools.filter((t) => t.kind === "write").map((t) => t.name)));
    // An answer with planned steps still open: the plan was the model's
    // own, so it is sent back to it once.
    const planOpen = !reply.tool_calls.length && plan !== null && !planNudged && plan.some((s) => !s.done)
      && !blocks.some((b) => b.kind === "proposal")
      && !(missingAreas && saysPermissionMissing(reply.content));
    // "Ja." to the previous answer's question, and the model answers in
    // words again instead of taking the step it asked about.
    const answersYes = !reply.tool_calls.length && !calledTools && !yesNudged && openAsk !== null;
    // "Das geht nicht" with rounds to spare: sent back once to try it in
    // several steps. A missing permission and a card that waits for
    // "Ausführen" are right answers, not a giving up.
    const gaveUp = !reply.tool_calls.length && !giveUpNudged && maxRounds - round >= 2 && givesUp(reply.content)
      && !blocks.some(isWaitingCard) && !refused
      && !(missingAreas && saysPermissionMissing(reply.content));
    if (!last && (nudge === null || afterEmptyReply) && !emptyReply && (fakeCall || answersYes || dataQuestion || ungrounded || asksConsent || claimsRevision || planOpen || gaveUp)) {
      // Not kept in the transcript: the draft was never the answer.
      const text = fakeCall ? FAKE_CALL_NUDGE : answersYes ? yesNudge(input.question, openAsk) : ungrounded ? GROUNDING_NUDGE : asksConsent ? CONSENT_NUDGE
        : claimsRevision ? REVISION_NUDGE : planOpen ? planNudge(plan!) : gaveUp ? giveUpNudge(maxRounds - round) : DATA_QUESTION_NUDGE;
      if (text.startsWith("You said this cannot be done")) giveUpNudged = true;
      if (answersYes && !fakeCall) yesNudged = true;
      if (text === CONSENT_NUDGE) consentNudged = true;
      if (text === REVISION_NUDGE) revisionNudged = true;
      if (planOpen && !fakeCall && !answersYes && !ungrounded && !asksConsent && !claimsRevision) planNudged = true;
      nudge = [{ role: "assistant", content: reply.content }, { role: "user", content: text }];
      afterEmptyReply = false;
      emit({ type: "retract" });
      continue;
    }
    if (last && fakeCall) {
      // The forced last round wrote a call instead of an answer: ask once
      // more, without tools, for the answer in words.
      emit({ type: "retract" });
      const retry = await send({
        messages: [...messages, { role: "assistant", content: reply.content }, { role: "user", content: FINAL_ANSWER_NUDGE }],
        max_tokens: ANSWER_TOKENS,
      });
      rounds++;
      emptyRetried = true;
      reply = { ...retry, tool_calls: [] };
      if (looksLikeFakeToolCall(reply.content)) reply = { ...reply, content: null };
    }
    if (reply.tool_calls.length) {
      calledTools = true;
      nudge = null;
      afterEmptyReply = false;
    }
    if (!reply.tool_calls.length || last) {
      noRows = wantsNoRows(reply.content);
      answer = cleanAnswer(reply.content ?? "");
      if (!answer && !emptyRetried && !looksLikeFakeToolCall(reply.content ?? "")) {
        // Nothing at all after the tool results (the benchmark saw Gemma end
        // a Lastschriften turn this way): ask once more, without tools, for
        // the answer in words before giving up on the turn.
        emptyRetried = true;
        const retry = await send({
          messages: [...messages, { role: "user", content: FINAL_ANSWER_NUDGE }],
          max_tokens: ANSWER_TOKENS,
        });
        rounds++;
        noRows = wantsNoRows(retry.content);
        answer = cleanAnswer(retry.content ?? "");
      }
      if (!answer || looksLikeFakeToolCall(answer)) {
        answer = last ? OUT_OF_ROUNDS : NO_ANSWER;
        break;
      }
      // The checker (stage 5 of assistent-wegfindung.md): an answer about the
      // user's data that passed the regex checks above is held against the
      // turn's tool results by one short bound call. A claim they do not hold
      // goes back to the model once; a question answered from the wrong
      // area's tools gets that area and goes back once; after the last
      // allowed failed check the answer goes out with a note instead.
      const checkable = input.verify && !last && !emptyRetried
        && (calledTools || isDataQuestion(input.question))
        && !(missingAreas && saysPermissionMissing(answer))
        && (checks?.failed ?? 0) < MAX_FAILED_CHECKS;
      if (checkable) {
        input.signal?.throwIfAborted();
        const request = checkRequest({
          question: input.question,
          results: turnResults(messages.slice(questionIndex + 1), metaTools),
          earlier: earlierResults(messages.slice(1, questionIndex), metaTools),
          working: input.context?.briefs,
          answer,
          areas: AREAS.map((a) => ({
            id: a.id, description: a.description, inPlay: active.has(a.id),
            tools: tools.filter((t) => toolsOfArea(a).includes(t.name)).map((t) => t.name),
          })),
        });
        let verdict: Verdict | null = null;
        try {
          verdict = parseVerdict(await withSlot(() => input.chat(request, undefined, input.signal)));
        } catch (err) {
          // A check that cannot run never costs the answer; a cancelled turn does.
          if (input.signal?.aborted) throw err;
          verdict = null;
        }
        checks = checks ?? { calls: 0, failed: 0 };
        checks.calls++;
        if (verdict && !verdict.grounded) {
          checks.failed++;
          if (checks.failed >= MAX_FAILED_CHECKS) {
            checks.unverified = verdict.missing;
            answer = `${answer}\n\n${unverifiedNote(verdict.missing)}`;
          } else {
            nudge = [{ role: "assistant", content: reply.content }, { role: "user", content: ungroundedNudge(verdict.missing) }];
            emit({ type: "retract" });
            answer = null;
            continue;
          }
        } else if (verdict?.wrongArea && !rerouted && !active.has(verdict.wrongArea) && switchable().includes(verdict.wrongArea)) {
          const area = areaById(verdict.wrongArea)!;
          rerouted = true;
          checks.wrongArea = area.id;
          activate(area.id);
          if (deferred) for (const t of tools) if (toolsOfArea(area).includes(t.name)) offered.set(t.name, t);
          nudge = [{ role: "assistant", content: reply.content }, { role: "user", content: wrongAreaNudge(area.id, areaPackage(area, tools)) }];
          emit({ type: "retract" });
          answer = null;
          continue;
        }
      }
      break;
    }

    lastRoundStart = messages.length;
    messages.push({ role: "assistant", content: reply.content, tool_calls: reply.tool_calls });
    /** The tools that ran this round without an error, for the plan. */
    const ranOk: string[] = [];
    for (const call of reply.tool_calls) {
      input.signal?.throwIfAborted();
      const name = call.function.name;
      const args = parseArguments(call.function.arguments);
      const result = (content: string) => messages.push({ role: "tool", tool_call_id: call.id, content });

      if (args === null) {
        result(`error: the arguments of ${name} are not a JSON object`);
        continue;
      }
      if (name === DESCRIBE_TOOLS_NAME) {
        const { text, described } = describeTools(args.names, tools);
        // A described tool of an area not in play brings its area's rules along.
        const added: string[] = [];
        for (const t of described) {
          const home = homeOf(t.name);
          if (home && !active.has(home)) {
            activate(home);
            const rules = areaRulesSection(areaById(home)!);
            if (rules) added.push(rules);
          }
          offered.set(t.name, t);
        }
        result([text, ...added].join("\n\n"));
        continue;
      }
      if (name === WRITE_PLAN_NAME && plan) {
        result(`The plan is written; follow it.\n${planText(plan)}`);
        continue;
      }
      if (name === SWITCH_AREA_NAME) {
        const area = areaById(String(args.area ?? ""));
        if (!area) {
          result(`error: unknown area; one of ${AREA_IDS.join(", ")}`);
        } else {
          const wasActive = active.has(area.id);
          activate(area.id);
          result(wasActive ? `${area.id} is already in play; its tools are offered.` : areaPackage(area, tools));
          if (deferred) for (const t of tools) if (toolsOfArea(area).includes(t.name)) offered.set(t.name, t);
        }
        continue;
      }
      if (name === CALCULATE_NAME) {
        // Arithmetic on figures already on the screen: no service, no rows,
        // but a result the answer quotes and the checker reads like any other.
        emit({ type: "tool_start", tool: name, arguments: args });
        const { text, error } = runCalculate(args);
        result(text);
        const digest = `[${name}: ${text.split("\n")[0]}]`;
        digests.set(call.id, digest);
        toolResults[call.id] = { digest };
        if (!error) ranOk.push(name);
        emit({ type: "tool_result", tool: name, rowCount: error ? 0 : 1, ...(error ? { error } : {}) });
        input.log?.({ tool: name, arguments: args, rows: error ? 0 : 1, ms: 0, ...(error ? { error } : {}) });
        continue;
      }
      if (name === RUN_SCRIPT_NAME && input.scripts && tools.length) {
        // A program over the read tools (documentation/plans/assistent-skripte.md):
        // run in the script runner, or shown on a card first when the user wants that.
        emit({ type: "tool_start", tool: name, arguments: args });
        const started = Date.now();
        const parsed = scriptArgs(args);
        if (typeof parsed === "string") {
          result(parsed);
          emit({ type: "tool_result", tool: name, rowCount: 0, error: parsed });
          input.log?.({ tool: name, arguments: { purpose: args.purpose }, rows: 0, ms: 0, error: parsed });
          continue;
        }
        const guessed = guessedIds(parsed.code, shownText(messages));
        if (guessed.length) {
          const refused = guessedIdsError(guessed);
          result(refused);
          emit({ type: "tool_result", tool: name, rowCount: 0, error: refused });
          input.log?.({ tool: name, arguments: { purpose: parsed.purpose, code: parsed.code }, rows: 0, ms: 0, error: refused });
          continue;
        }
        // The calls of the program against the tools' schemas, before it
        // runs or goes on a card: a wrong name fails here, in this turn,
        // not after the user approved it.
        const misfits = scriptCallProblems(parsed.code, scriptTools(tools, RUN_SCRIPT_NAME));
        const personPick = !misfits.length && !albumNudged.has("script-pick") ? personPickInProgram(parsed.code) : null;
        if (misfits.length || personPick) {
          if (personPick) albumNudged.add("script-pick");
          const refused = misfits.length ? scriptCallError(misfits) : scriptPersonPickError(personPick!);
          result(refused);
          emit({ type: "tool_result", tool: name, rowCount: 0, error: refused });
          input.log?.({ tool: name, arguments: { purpose: parsed.purpose, code: parsed.code }, rows: 0, ms: 0, error: refused });
          continue;
        }
        if (input.scripts.review) {
          try {
            const outcome = await scriptProposalTool.run(args, ctx);
            digests.set(call.id, outcome.digest);
            toolResults[call.id] = { digest: outcome.digest };
            const block = outcome.block ? presentBlock(outcome.block) : undefined;
            if (block) blocks.push(block);
            result(outcome.text);
            ranOk.push(name);
            emit({ type: "tool_result", tool: name, rowCount: outcome.rowCount, block });
            input.log?.({ tool: name, arguments: { purpose: parsed.purpose }, rows: outcome.rowCount, ms: Date.now() - started });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            result(`error: ${name} failed: ${message}`);
            emit({ type: "tool_result", tool: name, rowCount: 0, error: message });
            input.log?.({ tool: name, arguments: { purpose: parsed.purpose }, rows: 0, ms: Date.now() - started, error: message });
          }
          continue;
        }
        const report = await runScript(call.id, parsed, result);
        // A program that collected is a loop at work: it keeps its rounds like a collecting call.
        if (report.collected > 0 && !extended && maxRounds < loopCap) {
          maxRounds = Math.min(loopCap, maxRounds + ROUNDS_PER_COLLECT);
          extended = true;
        }
        if (report.outcome.ok) ranOk.push(name);
        continue;
      }
      const key = `${name}:${canonical(args)}`;
      if (seenCalls.has(key)) {
        result(`error: you already called ${name} with these arguments in this turn; its result is above. Use it, change the arguments, or answer.`);
        continue;
      }
      const tool = tools.find((t) => t.name === name);
      if (!tool || (deferred && !offered.has(name))) {
        result(tool
          ? `error: call ${DESCRIBE_TOOLS_NAME} for ${name} first`
          : `error: ${name} is not in the catalog`);
        continue;
      }
      // A tool of an area not in play, called by name: the model knew the
      // road, so the area joins the turn and the call runs.
      if (!offered.has(name)) {
        const home = homeOf(name);
        if (home) activate(home);
        offered.set(name, tool);
      }
      // The arguments against the schema, before anything runs: a value the
      // tool would have swallowed becomes an error that names it (stage 2 of
      // assistent-wegfindung.md). A refused call may come again, corrected.
      // `album_id: 5` and a share of one album without group_by mean one
      // thing each: made whole here, so the rest of the loop sees the call
      // as it runs.
      const normalized = normalizeArguments(tool, args);
      if (normalized !== args) {
        for (const k of Object.keys(args)) delete args[k];
        Object.assign(args, normalized);
      }
      const problems = checkArguments(tool, args);
      if (problems.length) {
        const message = problems.join("; ");
        result(argumentError(name, problems));
        emit({ type: "tool_result", tool: name, rowCount: 0, error: message });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: message });
        continue;
      }
      // An id no result showed is a guess: it reads something else, or
      // nothing, and the answer then speaks of the wrong album or person.
      const guessedArgs = guessedArgumentIds(args, shownText(messages));
      if (guessedArgs.length) {
        const refused = guessedArgumentIdsError(name, guessedArgs);
        result(refused);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: refused });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: refused });
        continue;
      }
      // The next call after an empty result, held to that result's advice.
      const advised = loosenMemory.get(name);
      const held = advised ? loosenGuard(advised, args) : null;
      if (held) {
        result(held);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: held });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: held });
        continue;
      }
      loosenMemory.delete(name);
      // "Je Tag" without group_by = day, refused once per tool and turn.
      const ungrouped = groupNudged.has(name) ? null : groupGuard(input.question, tool, args, groupedUnits);
      if (ungrouped) {
        groupNudged.add(name);
        result(ungrouped);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: ungrouped });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: ungrouped });
        continue;
      }
      // "Die 5 % besten je Album" with a count per group, refused once per tool and turn.
      const counted = shareNudged.has(name) ? null : shareGuard(input.question, tool, args);
      if (counted) {
        shareNudged.add(name);
        result(counted);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: counted });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: counted });
        continue;
      }
      // "Nicht zu ähnlich" without distinct, and several persons kept together where the question picks for each: each refused once per tool and turn.
      const alike = distinctNudged.has(name) ? null : distinctGuard(input.question, tool, args);
      const together = alike || togetherNudged.has(name) ? null : personsTogetherGuard(input.question, tool, args);
      if (alike || together) {
        (alike ? distinctNudged : togetherNudged).add(name);
        const message = (alike ?? together)!;
        result(message);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: message });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: message });
        continue;
      }
      // "Die 80 besten" written from a filter or an unpicked list: refused once per tool and turn.
      // Under a plan, the step this call is reads for the question: in "leg ein
      // Album an und dann füg die besten aus A dazu", the album step keeps all.
      const step = plan?.find((s) => !s.done && s.tool === name);
      const pickText = step?.goal ? step.goal : input.question;
      const unpicked = pickNudged.has(name) ? null : unpickedWriteGuard(pickText, tool, args, picked.get("photo"), listedNow.has("photo"));
      if (unpicked) {
        pickNudged.add(name);
        result(unpicked);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: unpicked });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: unpicked });
        continue;
      }
      // Part of the album list, or the person that chose the albums kept in the pick: each refused once per turn.
      const albumGuarded = albumNudged.has(`subset:${name}`) ? null : albumSubsetGuard(tool, args, refs.get("album"));
      const pickGuarded = albumGuarded || albumNudged.has(`pick:${name}`) ? null : personPickGuard(tool, args, albumChoosers);
      if (albumGuarded || pickGuarded) {
        albumNudged.add(`${albumGuarded ? "subset" : "pick"}:${name}`);
        const message = (albumGuarded ?? pickGuarded)!;
        result(message);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: message });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: 0, error: message });
        continue;
      }
      const chooser = albumChooserKey(tool, args, refs.get("album"));
      for (const k of ["group_by", "then_by"]) if (typeof args[k] === "string") groupedUnits.add(args[k] as string);
      // Only a call that runs counts; a refused one may come again.
      seenCalls.add(key);

      emit({ type: "tool_start", tool: name, arguments: args });
      const started = Date.now();
      try {
        const outcome = await tool.run(args, ctx);
        digests.set(call.id, outcome.digest);
        // A loop that keeps collecting keeps its rounds (MAX_LOOP_ROUNDS).
        if ((outcome.collected ?? 0) > 0 && !extended && maxRounds < loopCap) {
          maxRounds = Math.min(loopCap, maxRounds + ROUNDS_PER_COLLECT);
          extended = true;
        }
        toolResults[call.id] = { digest: outcome.digest, ref: outcome.ref };
        if (chooser) albumChoosers.add(chooser);
        for (const ref of [outcome.alsoRef, outcome.ref]) {
          if (!ref) continue;
          refs.set(ref.type, ref.ids);
          listedNow.add(ref.type);
          if (ref.truncated) truncated.add(ref.type);
          else truncated.delete(ref.type);
          if (ref.picked) picked.set(ref.type, ref.ids.length);
          else picked.delete(ref.type);
        }
        // Every row carries how it reads, so a client without a renderer per
        // kind (the iOS app) shows the same list as the web app.
        const block = outcome.block ? withResultIds(presentBlock(outcome.block), outcome.ref) : undefined;
        if (block) {
          // A repeated search replaces its earlier block: the model searched
          // again because the first rows did not fit, and showing both put
          // a table of near misses above the one the answer is about.
          if (tool.refines) {
            for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.tool === name) blocks.splice(i, 1);
          }
          // The same across tools for the kinds the model narrows down: the
          // tax documents, then a search, then the three it read are one
          // trail to one list, not three lists. The steps line keeps the
          // trail; the answer carries the list it is about.
          const family = narrowingFamily(block.kind);
          if (family) {
            for (let i = blocks.length - 1; i >= 0; i--) if (narrowingFamily(blocks[i]!.kind) === family) blocks.splice(i, 1);
          }
          blocks.push(block);
        }
        result(withHint(outcome, args));
        if (outcome.rowCount === 0 && outcome.loosen) loosenMemory.set(name, { args, ...outcome.loosen });
        ranOk.push(name);
        emit({ type: "tool_result", tool: name, rowCount: outcome.rowCount, block });
        input.log?.({ tool: name, arguments: args, rows: outcome.rowCount, ms: Date.now() - started });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // A refusal is not an empty result: the model passes it on as such.
        const denied = (err as { code?: unknown } | null)?.code === "permission_denied";
        if (denied) refused = true;
        result(denied
          ? `error: ${name} failed: no access (permission_denied): ${message}`
          : `error: ${name} failed: ${message}. Fix what it names and call again, or use another tool; do not repeat the same call.`);
        emit({ type: "tool_result", tool: name, rowCount: 0, error: message });
        input.log?.({ tool: name, arguments: args, rows: 0, ms: Date.now() - started, error: message });
      }
    }
    if (plan) {
      // Tick off the steps whose tool ran, and tell the model what is next
      // at the end of this round's last result — appended, so the earlier
      // messages and the cached prefix stay as they were.
      for (const name of ranOk) {
        const step = plan.find((s) => !s.done && s.tool === name);
        if (step) step.done = true;
      }
      const tail = messages[messages.length - 1]!;
      const status = blocks.some(isWaitingCard) ? planWaitStatus(plan) : planStatus(plan);
      if (tail.role === "tool") messages[messages.length - 1] = { ...tail, content: `${tail.content}\n\n${status}` };
    }
  }

  const final = answer ?? OUT_OF_ROUNDS;
  messages.push({ role: "assistant", content: final });
  const transcript = messages.slice(questionIndex);
  // The model said the rows do not answer the question: the answer stands
  // alone. A proposal card stays — it is the user's button, not a result.
  if (noRows) {
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.kind !== "proposal") blocks.splice(i, 1);
  }
  // Steps of the plan still open behind a card wait for it: the card says
  // so, and the app asks to go on with them once it ran.
  let continuation: TurnResult["continuation"];
  const waiting = plan ? planContinuation(plan) : null;
  const card = [...blocks].reverse().find((b) => b.kind === "proposal");
  const cardRow = card?.rows.at(-1);
  if (card?.tool === RUN_SCRIPT_NAME && cardRow && cardRow.status === "pending" && !(waiting && plan)) {
    // A program card always goes on after "Ausführen": the program runs in
    // that turn, and the request ends there with the write it collected for.
    const text = typeof cardRow.continuation === "string" && cardRow.continuation ? cardRow.continuation : SCRIPT_CONTINUATION;
    cardRow.continuation = text;
    continuation = { proposalId: Number(cardRow.proposal_id), text, steps: [] };
  } else if (waiting && plan && cardRow && cardRow.status === "pending") {
    // The model's own `after_execute` keeps its words; the steps go along
    // either way, so the next turn follows this plan.
    const text = typeof cardRow.continuation === "string" && cardRow.continuation ? cardRow.continuation : waiting;
    cardRow.continuation = text;
    continuation = {
      proposalId: Number(cardRow.proposal_id),
      text,
      steps: plan.filter((s) => !s.done).map(({ tool, goal }) => ({ tool, goal })),
    };
  }
  emit({ type: "done", answer: final, blocks });
  return {
    answer: final, blocks, transcript, rounds, toolResults, context: usage,
    areas: AREA_IDS.filter((id) => active.has(id)), routing: routing.stage,
    ...(plan ? { plan } : {}),
    ...(planOutcome ? { planOutcome } : {}),
    ...(checks ? { checks } : {}),
    ...(malformedReplies ? { malformedReplies } : {}),
    ...(continuation ? { continuation } : {}),
    ...(approvedScript ? { approvedScript } : {}),
  };
}
