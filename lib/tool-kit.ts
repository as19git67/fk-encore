/**
 * What a write tool of the house handbook is, shared by the MCP endpoint and
 * the in-app assistant (documentation/plans/haus-anlagen.md, "Tools (second
 * set)"). A tool is defined once, next to its module (`home/tools.ts`,
 * `meter/tools.ts`), and runs in two steps:
 *
 *   plan(caller, args)  — resolves names to the one visible object each and
 *                         checks every value; writes nothing. The assistant
 *                         shows the result on a proposal card.
 *   apply(caller, input) — writes through the module's own functions as the
 *                         caller and says what changed, with the state
 *                         before, so MCP can log it for undo.
 *
 * MCP runs both at once and logs the change; the assistant runs `apply`
 * after "Ausführen". Names, not ids: a name holds only when exactly one
 * visible object answers to it, otherwise the candidates come back as an
 * error and nothing is written.
 */

import type { McpScope, McpTargetKind } from "../db/schema";

/** An error the client reads to the user; nothing was written. */
export class ToolInputError extends Error {}

/** Who calls: the user, their permissions, and the client writing (null = the app). */
export interface ToolCaller {
  userId: number;
  permissions: readonly string[];
  /** Shown as "via <name>" on what it writes; null for the app's own assistant. */
  via: string | null;
}

/** What a write changed, as the undo log keeps it. */
export interface ToolChange {
  kind: McpTargetKind;
  targetId: number;
  /** The state before; null when the write created the target. */
  previous: Record<string, unknown> | null;
  /** The state left behind, to see later whether somebody changed it since. */
  result: Record<string, unknown>;
}

export interface PlannedWrite {
  /** One German sentence: what will be written. */
  summary: string;
  /** Exactly what `apply` takes: ids resolved, values checked. */
  input: Record<string, unknown>;
  /** A hint for the assistant beyond the summary. */
  note?: string;
}

export interface AppliedWrite {
  /** One German sentence to read back. */
  text: string;
  /** Short JSON for the client. */
  data: Record<string, unknown>;
  /** Where the user sees it in the app. */
  route: string;
  change: ToolChange;
}

export interface SharedWriteTool {
  name: string;
  title: string;
  /** For the MCP client (English). */
  description: string;
  /** The assistant's catalog line, when it differs from the description. */
  summary?: string;
  /** The MCP scope that unlocks it. */
  scope: McpScope;
  /** What the user needs in the app, checked on every call. */
  permissions: string[];
  inputSchema: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties?: boolean };
  plan(caller: ToolCaller, args: Record<string, unknown>): Promise<PlannedWrite>;
  apply(caller: ToolCaller, input: Record<string, unknown>): Promise<AppliedWrite>;
}

// ── Names ───────────────────────────────────────────────────────────────────

export interface Named {
  id: number;
  name: string;
  /** Other words the object answers to (its location). */
  aliases?: (string | null | undefined)[];
  /** How a candidate is listed, e.g. "Enthärtungsanlage (Keller)". */
  label?: string;
}

function fold(s: string): string {
  return s
    .toLocaleLowerCase("de-DE")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The one object `ref` means among `objects`. Tried in order, the first
 * step with any hit decides: the id, the whole name, the name with its
 * location ("Perlatoren Bad"), then every word of `ref` in name or aliases.
 */
export function resolveNamed<T extends Named>(ref: unknown, objects: T[], kind: string): T {
  if (typeof ref === "number" || (typeof ref === "string" && /^\d+$/.test(ref.trim()))) {
    const id = Number(ref);
    const hit = objects.find((o) => o.id === id);
    if (hit) return hit;
    if (typeof ref === "number") throw new ToolInputError(`No ${kind} with id ${id} (not found).`);
  }
  if (typeof ref !== "string" || !ref.trim()) throw new ToolInputError(`Say which ${kind}.`);
  const want = fold(ref);
  const steps: ((o: T) => boolean)[] = [
    (o) => fold(o.name) === want,
    (o) => (o.aliases ?? []).some((a) => a && fold(`${o.name} ${a}`) === want),
    (o) => {
      const hay = fold([o.name, ...(o.aliases ?? [])].filter(Boolean).join(" "));
      const words = want.split(" ").filter(Boolean);
      // A word may sit inside a longer one: "Therme" finds "Brennwerttherme".
      return words.length > 0 && words.every((w) => hay.split(" ").some((h) => h.includes(w)));
    },
  ];
  for (const step of steps) {
    const hits = objects.filter(step);
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) {
      const names = hits.slice(0, 8).map((o) => `${o.label ?? o.name} (id ${o.id})`).join("; ");
      throw new ToolInputError(
        `“${ref}” fits ${hits.length} ${kind}s: ${names}. Ask the user which one is meant and call again with its id. Nothing was written.`,
      );
    }
  }
  const known = objects.slice(0, 12).map((o) => o.label ?? o.name).join("; ");
  throw new ToolInputError(
    objects.length
      ? `No ${kind} answers to “${ref}” (not found). Known: ${known}.`
      : `There is no ${kind} yet (not found).`,
  );
}

// ── Arguments ───────────────────────────────────────────────────────────────

export type Args = Record<string, unknown>;

export function text(args: Args, key: string, max = 500): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new ToolInputError(`${key} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new ToolInputError(`${key} is longer than ${max} characters.`);
  return t || undefined;
}

export function required(args: Args, key: string, max = 500): string {
  const t = text(args, key, max);
  if (!t) throw new ToolInputError(`${key} is required.`);
  return t;
}

/**
 * A field of a change: undefined when left out, null when sent empty (the
 * user clears it), else the trimmed text.
 */
export function patchText(args: Args, key: string, max = 500): string | null | undefined {
  if (!(key in args)) return undefined;
  const v = args[key];
  if (v === null) return null;
  if (typeof v !== "string") throw new ToolInputError(`${key} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new ToolInputError(`${key} is longer than ${max} characters.`);
  return t || null;
}

/** A reference: a name or an id. */
export function ref(args: Args, key: string): string | number {
  const v = args[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && v.trim()) return v.trim();
  throw new ToolInputError(`${key} is required: a name or an id.`);
}

/** An optional reference; undefined when left out. */
export function optionalRef(args: Args, key: string): string | number | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  return ref(args, key);
}

/** A list of references; empty when left out. */
export function refList(args: Args, key: string): (string | number)[] {
  const v = args[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new ToolInputError(`${key} must be a list of names or ids.`);
  return v.map((x, i) => {
    if (typeof x === "number" && Number.isInteger(x)) return x;
    if (typeof x === "string" && x.trim()) return x.trim();
    throw new ToolInputError(`${key}[${i}] must be a name or an id.`);
  });
}

export function integer(args: Args, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new ToolInputError(`${key} must be a whole number.`);
  return v;
}

export function decimal(args: Args, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v.replace(",", ".")) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolInputError(`${key} must be a number.`);
  return n;
}

export function bool(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  throw new ToolInputError(`${key} must be true or false.`);
}

/** `YYYY-MM-DD`, a real calendar day, not after `today`. */
export function day(args: Args, key: string, today: string): string | undefined {
  const t = text(args, key, 10);
  if (!t) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== t) {
    throw new ToolInputError(`${key} must be a date as YYYY-MM-DD.`);
  }
  if (t > today) throw new ToolInputError(`${key} lies in the future.`);
  return t;
}

export interface KeyValue {
  key: string;
  value: string;
}

/** `[{key, value}]`; an empty value is kept (it clears the key in an update). */
export function keyValues(args: Args, key: string): KeyValue[] | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new ToolInputError(`${key} must be a list of {key, value}.`);
  return v.map((pair, i) => {
    if (!pair || typeof pair !== "object" || Array.isArray(pair)) {
      throw new ToolInputError(`${key}[${i}] must be {key, value}.`);
    }
    const k = (pair as Record<string, unknown>).key;
    const val = (pair as Record<string, unknown>).value;
    if (typeof k !== "string" || !k.trim()) throw new ToolInputError(`${key}[${i}].key must be text.`);
    if (val !== undefined && val !== null && typeof val !== "string" && typeof val !== "number") {
      throw new ToolInputError(`${key}[${i}].value must be text.`);
    }
    return { key: k.trim(), value: val === undefined || val === null ? "" : String(val).trim() };
  });
}

/** The caller holds every one of these permissions, else a readable refusal. */
export function needPermissions(caller: ToolCaller, permissions: string[], what: string): void {
  const missing = permissions.filter((p) => !caller.permissions.includes(p));
  if (missing.length) throw new ToolInputError(`${what} needs the permission ${missing.join(", ")} in the app. Nothing was written.`);
}

// ── Sentences ───────────────────────────────────────────────────────────────

export function deDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

export function deNumber(n: number, decimals = 3): string {
  return n.toLocaleString("de-DE", { maximumFractionDigits: decimals });
}

/** „A“, „B“ und „C“ */
export function quotedList(names: string[]): string {
  const q = names.map((n) => `„${n}“`);
  return q.length <= 1 ? (q[0] ?? "") : `${q.slice(0, -1).join(", ")} und ${q[q.length - 1]}`;
}

/** Same JSON value (key order of objects ignored). */
export function sameValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]))
        : v === undefined
          ? null
          : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}
