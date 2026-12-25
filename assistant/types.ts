/**
 * Shapes shared by the assistant's catalog, tools and agent loop
 * (documentation/plans/ki-assistent.md, stage 2).
 */

import type { BlockChart } from "./charts";

/** The asking user, as the auth handler resolved them. */
export interface AssistantUser {
  userID: string;
  permissions: string[];
}

/** A JSON schema object for a tool's arguments, as the model receives it. */
export interface ValueConflict {
  when: Record<string, string | { sameAs: string }>;
  reason: string;
}

export interface JsonSchema {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  /**
   * Arguments required once another is set (JSON Schema 2019-09): `rank_by`
   * needs its order. Checked by the loop before the tool runs; not sent to
   * the model, whose grammar builder knows only the draft-7 keywords.
   */
  dependentRequired?: Record<string, string[]>;
  /**
   * The reverse: arguments that must not come with another, each with the
   * reason the refusal names (`albums_from_previous_result` with
   * `from_previous_result`). Checked and withheld like `dependentRequired`.
   */
  dependentExcludes?: Record<string, Record<string, string>>;
  /**
   * Values that cannot go together, each with the reason the refusal names:
   * `{ when: { group_by: "person", person_match: "all" } }`, or
   * `{ when: { then_by: { sameAs: "group_by" } } }` for one argument
   * repeating another. Checked and withheld like `dependentRequired`.
   */
  valueConflicts?: ValueConflict[];
  additionalProperties?: boolean;
}

/** Kinds of typed result rows the client renders beside an answer. */
export type BlockKind =
  | "accounts"
  | "transactions"
  | "analysis"
  | "debits"
  | "categories"
  | "documents"
  | "document"
  | "photos"
  | "recaps"
  | "albums"
  | "meters"
  | "readings"
  | "consumption"
  | "home_systems"
  | "home_parts"
  | "trip_plans"
  | "positions"
  | "depot_transactions"
  | "quotes"
  | "news"
  | "comments"
  | "activity"
  | "businesses"
  | "business_assets"
  | "euer"
  | "capital_income"
  | "performance"
  | "proposal"
  | "table";

/**
 * Rows the model saw, for the client. `route` is a list page that shows the
 * same set with the same filters ("In der Liste öffnen").
 */
export interface ResultBlock {
  kind: BlockKind;
  tool: string;
  rows: Record<string, unknown>[];
  /** How many exist, when more than `rows` holds. */
  total?: number;
  route?: string;
  /** A line under the title: the account and its balance of a booking list. */
  subtitle?: string;
  /** The block's heading for a client without a renderer per kind (`present.ts`). */
  title?: string;
  /** A chart of the rows, derived by the server (`charts.ts`); never written by the model. */
  chart?: BlockChart;
  /**
   * Photos and documents: every id the result stands for (`ResultRef.ids`,
   * at most `BLOCK_IDS`), beyond the rows shown, so the client's actions
   * ("Album", "Ablegen") work on the whole result (`withResultIds`).
   */
  ids?: number[];
}

/** The kinds of objects a later tool can take over from an earlier result. */
export type RefType = "photo" | "document" | "transaction" | "album";
/** What a working set (#1534) can hold: an album is a result to go through, never handed over as context. */
export type ContextType = Exclude<RefType, "album">;

/**
 * The ids an earlier result held — all of them, not just the rows shown — so
 * a follow-up ("mach daraus ein Album", "nur die aus München") works on that
 * set instead of searching again (#1530).
 */
export interface ResultRef {
  type: RefType;
  ids: number[];
  /** The set was cut at the tool's read cap: a write must not take it as "all of them". */
  truncated?: boolean;
  /**
   * The set is a selection the tool made (a ranking, a limit, groups,
   * look-alikes left out), not every match of its filter.
   */
  picked?: boolean;
}

/** What a tool hands back. */
export interface ToolOutcome {
  /** Compact text for the model: a capped table with ids and totals. */
  text: string;
  /** One line that replaces `text` once the context runs short. */
  digest: string;
  block?: ResultBlock;
  rowCount: number;
  /**
   * How many rows matched the filter before the call picked (a ranking, a
   * share, look-alikes left out), where that differs from `rowCount`. A
   * program reads it as `matched`, apart from `picked`: one `total` that
   * meant the picks when grouped and every match when not was read as
   * "the best 1 %" and came out larger than the album (2026-12-19).
   */
  matched?: number;
  /** `matched` is a lower bound: the read stopped at its cap. */
  matchedCapped?: boolean;
  /** The set a follow-up may refer to with `from_previous_result`. */
  ref?: ResultRef;
  /**
   * A second set of another type the same call found, for the next call of
   * this turn: a photo list grouped by album also names the albums that had
   * a match, so "only those albums" goes on with albums_from_previous_result.
   */
  alsoRef?: ResultRef;
  /**
   * What to do with this result, after `text`: on no rows, which filter to
   * loosen and what that brings (`tools/hints.ts`). A result without one
   * and without rows gets the loop's general hint.
   */
  hint?: string;
  /**
   * The rows as data for a script (`run_script`): plain objects with the
   * fields a loop needs. Without it a script gets the block's rows.
   */
  data?: Record<string, unknown>[];
  /** How many objects the call put aside in the chat's collection that were not there yet (`collect`). */
  collected?: number;
  /** With `hint` on no rows: the arguments the hint says to drop and keep, for the loop's guard on the next call. */
  loosen?: { drop: string[]; keep: string[]; label: string };
}

export interface ToolContext {
  user: AssistantUser;
  /** Today on the server's calendar, YYYY-MM-DD. */
  today: string;
  /** The conversation a proposal belongs to. */
  conversationId?: number;
  /** The latest result of this type in the conversation, this turn included. */
  previous?: (type: RefType) => number[] | undefined;
  /** Whether that latest result was cut at the tool's read cap. */
  previousTruncated?: (type: RefType) => boolean;
  /**
   * How many objects of `type` a tool picked earlier in this turn (see
   * `ResultRef.picked`), while that pick is still the latest result of its
   * type; undefined otherwise.
   */
  pickedThisTurn?: (type: RefType) => number | undefined;
  /** The working set the user handed over for this conversation (#1534). */
  context?: Array<{ type: ContextType; id: number }>;
  /** The tool results of this turn so far, with the call behind each: what a letter can be held against. */
  turnResults?: () => Array<{ tool: string; arguments: string; content: string }>;
}

export type ToolKind = "read" | "write";

export interface ToolSpec {
  name: string;
  kind: ToolKind;
  /** One sentence for the catalog line, written for the model. */
  summary: string;
  /** Every one of these is needed to see or run the tool. */
  permissions: string[];
  parameters: JsonSchema;
  /** Where the entry came from: written by hand or generated from the spec. */
  source: "hand" | "openapi";
  /**
   * A second call in the same turn is a correction of the first, not an
   * addition: its block replaces the earlier one beside the answer. True for
   * searches — a model that searches again did not like what it found — and
   * false for lists, where two calls (two accounts, two meters) are two
   * results.
   */
  refines?: boolean;
  /** A write that runs at once instead of making a card to confirm (a note); the user can take it back. */
  immediate?: boolean;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>;
}

/** One message in the OpenAI shape llm-service's /chat takes. */
export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/**
 * How full the model's window was during a turn, shown under the chat. Real
 * token counts come from llm-service; `estimated` and `budget` are the loop's
 * own reckoning (characters / 4), by which it decides what to shorten.
 */
export interface ContextUsage {
  /** Tokens of the turn's largest request, prompt plus answer, as the model counted them. */
  used: number | null;
  /** The model's context window. */
  window: number | null;
  /** The loop's estimate of the same request. */
  estimated: number;
  /** What the loop lets a request take before it shortens (estimated tokens). */
  budget: number;
  /** Earlier questions replayed into this turn, and how many of them were still in the request that had the fewest. */
  historyTurns: number;
  keptTurns: number;
  /** Older tool results of this turn shrunk to their digests to make room. */
  digested: number;
  /** Earlier questions in the conversation, answered or not. Set by the service. */
  earlierTurns?: number;
  /** Earlier turns that went along as question and summary instead of their tool rounds (stage 4). Set by the service. */
  summarizedTurns?: number;
}

/** What the agent reports while it works, in order. */
export type TurnEvent =
  | { type: "token"; text: string }
  /** The text streamed so far is withdrawn; a new answer follows. */
  | { type: "retract" }
  | { type: "tool_start"; tool: string; arguments: Record<string, unknown> }
  | { type: "tool_result"; tool: string; rowCount: number; block?: ResultBlock; error?: string }
  /**
   * The answer. The agent loop sends it without the rest; the endpoint sends
   * it again once the answer is stored, with the stored message's id.
   */
  | { type: "done"; answer: string; blocks: ResultBlock[]; messageId?: number; rounds?: number; contextUsage?: ContextUsage }
  /** `code` is the APIError code the turn failed with, e.g. `unavailable`. */
  | { type: "error"; message: string; code?: string }
  /** The user stopped the turn; nothing of it is kept. */
  | { type: "cancelled" };

/** The argument every write tool takes besides its own: the step that waits for the card (`proposals.ts`). */
export const AFTER_EXECUTE = "after_execute";
