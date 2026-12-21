/**
 * A program read before it runs — or before its card asks the user to
 * approve it. Every `api.<tool>({ … })` with an object literal is held
 * against that tool's schema: unknown tools, unknown argument names and
 * arguments that need another one the literal does not hold.
 *
 * 2026-12-20: a program called `list_photos({ album_id: … })` and asked for
 * a share per album without group_by. It went on a card, the user approved
 * it, it failed on its first call, and the second program on the next card
 * kept both slips. Read here, the model hears about them in the same turn,
 * before any card, and the user only ever approves a program whose calls
 * fit. Only the names are read: values are expressions the program computes.
 */

import { nearestName, pluralOf } from "../arguments";
import type { ToolSpec } from "../types";

/** One `api.<tool>(…)` of a program. */
export interface ScriptCall {
  tool: string;
  line: number;
  /** The keys of the object literal with their source text; null when the argument is no literal. */
  keys: Map<string, string> | null;
  /** The literal spreads another object (`...base`): its keys are not known here. */
  spread: boolean;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** Skips a string or template literal starting at `i`; returns the index after it. */
function skipString(code: string, i: number): number {
  const quote = code[i];
  for (let j = i + 1; j < code.length; j++) {
    if (code[j] === "\\") { j++; continue; }
    if (code[j] === quote) return j + 1;
  }
  return code.length;
}

/** The index after the bracket matching the one at `start`, or -1. */
function closing(code: string, start: number): number {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(code, i) - 1; continue; }
    if (c === "/" && code[i + 1] === "/") { const nl = code.indexOf("\n", i); i = nl < 0 ? code.length : nl; continue; }
    if (c === "/" && code[i + 1] === "*") { const end = code.indexOf("*/", i + 2); i = end < 0 ? code.length : end + 1; continue; }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** The top-level parts of an object literal's body, split at commas. */
function parts(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(body, i) - 1; continue; }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) { out.push(body.slice(from, i)); from = i + 1; }
  }
  out.push(body.slice(from));
  return out.map((p) => p.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim()).filter(Boolean);
}

/** Every `api.<tool>(…)` call of the program. */
export function scriptCalls(code: string): ScriptCall[] {
  const calls: ScriptCall[] = [];
  const re = /\bapi\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  for (const m of code.matchAll(re)) {
    const line = code.slice(0, m.index).split("\n").length;
    let i = m.index! + m[0].length;
    while (/\s/.test(code[i] ?? "")) i++;
    if (code[i] !== "{") {
      calls.push({ tool: m[1], line, keys: code[i] === ")" ? new Map() : null, spread: false });
      continue;
    }
    const end = closing(code, i);
    if (end < 0) { calls.push({ tool: m[1], line, keys: null, spread: false }); continue; }
    const keys = new Map<string, string>();
    let spread = false;
    for (const part of parts(code.slice(i + 1, end - 1))) {
      if (part.startsWith("...")) { spread = true; continue; }
      const named = /^(?:([A-Za-z_$][\w$]*)|"([^"]*)"|'([^']*)')\s*:([\s\S]*)$/.exec(part);
      if (named) { keys.set(named[1] ?? named[2] ?? named[3], named[4].trim()); continue; }
      // `{ person_ids }`: shorthand for a variable of the same name.
      if (IDENT.test(part)) keys.set(part, part);
      else spread = true; // a computed key: not known here
    }
    calls.push({ tool: m[1], line, keys, spread });
  }
  return calls;
}

/** A literal array with exactly one element: `[a.id]`. */
function oneElement(source: string): boolean {
  const s = source.trim();
  if (!s.startsWith("[") || closing(s, 0) !== s.length) return false;
  return parts(s.slice(1, -1)).length === 1;
}

/** What is wrong with one call's names, as the bridge would refuse it. */
function callProblems(call: ScriptCall, tool: ToolSpec): string[] {
  if (!call.keys) return [];
  const schema = tool.parameters;
  const properties = schema.properties ?? {};
  const known = Object.keys(properties);
  const present = new Set(call.keys.keys());
  const problems: string[] = [];
  for (const name of present) {
    if (name in properties) continue;
    const plural = pluralOf(name, properties);
    if (plural) { present.add(plural); continue; } // made whole when it runs
    const meant = nearestName(name, known);
    problems.push(`unknown argument ${name}${meant ? `; did you mean ${meant}?` : known.length ? `; the arguments are ${known.join(", ")}` : "; it takes no arguments"}`);
  }
  if (call.spread) return problems;
  for (const name of schema.required ?? []) {
    if (!present.has(name)) problems.push(`${name} is required`);
  }
  // One id in an `<unit>_ids` list groups by that unit when it runs (normalizeArguments).
  const units = Array.isArray(properties.group_by?.enum) ? (properties.group_by!.enum as unknown[]).map(String) : [];
  const impliedGroup = units.some((unit) => {
    const one = call.keys!.get(`${unit}_ids`);
    return (one !== undefined && oneElement(one)) || call.keys!.has(`${unit}_id`);
  });
  for (const [name, deps] of Object.entries(schema.dependentRequired ?? {})) {
    if (!present.has(name)) continue;
    for (const dep of deps) {
      if (present.has(dep) || (dep === "group_by" && impliedGroup)) continue;
      const prop = properties[dep];
      const values = Array.isArray(prop?.enum) ? ` — one of ${(prop!.enum as unknown[]).map(String).join(", ")}` : "";
      problems.push(`${dep} is required with ${name}${values}`);
    }
  }
  return problems;
}

/**
 * The problems of a program's calls, one line each, or none. `tools` are the
 * tools a program may call (`scriptTools`).
 */
export function scriptCallProblems(code: string, tools: ToolSpec[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const out: string[] = [];
  for (const call of scriptCalls(code)) {
    const tool = byName.get(call.tool);
    if (!tool) {
      const meant = nearestName(call.tool, [...byName.keys()]);
      out.push(`line ${call.line}: api.${call.tool} is not a read tool here${meant ? `; did you mean api.${meant}?` : ""}`);
      continue;
    }
    const problems = callProblems(call, tool);
    if (problems.length) out.push(`line ${call.line}: api.${call.tool}: ${problems.join("; ")}`);
  }
  return [...new Set(out)];
}

/**
 * How a program picks among the photos of the person who should only choose
 * the albums ("Albums Lena is in → the best of each album"), or null:
 *
 * - `kept`: it finds the albums with person_ids and then picks inside each
 *   album with the same person_ids (2026-12-20, as in the single calls of
 *   `personPickGuard`).
 * - `merged`: it never chooses the albums at all. It walks an album list and
 *   ranks inside each album with person_ids in the same call (2026-12-21):
 *   the albums are not narrowed to those with the person, they only lose
 *   every photo without her.
 *
 * Both are refused once: the user may want photos showing that person.
 */
export function personPickInProgram(code: string): "kept" | "merged" | null {
  const calls = scriptCalls(code);
  const photos = calls.filter((c) => c.tool === "list_photos" && c.keys);
  const has = (c: ScriptCall, ...keys: string[]) => keys.some((k) => c.keys!.has(k));
  const ranks = (c: ScriptCall) => has(c, "rank_by", "per_group_percent", "per_group", "distinct");
  const inAlbums = (c: ScriptCall) => has(c, "album_ids", "album_id", "albums_from_previous_result") || c.keys!.get("group_by")?.replace(/["'`]/g, "") === "album";
  const withPerson = photos.filter((c) => has(c, "person_ids", "person_id"));
  const choosers = withPerson.filter((c) => !ranks(c) && has(c, "album_ids", "album_id"));
  const pickers = withPerson.filter((c) => ranks(c) && (inAlbums(c) || has(c, "group_by")));
  if (!pickers.length) return null;
  if (choosers.length) return "kept";
  const walksAlbums = calls.some((c) => c.tool === "list_albums");
  return walksAlbums && pickers.some(inAlbums) ? "merged" : null;
}

/** True when a program picks among the choosing person's photos either way. */
export function picksWithChoosingPerson(code: string): boolean {
  return personPickInProgram(code) !== null;
}

/** What the model reads back for a program whose calls do not fit. */
export function scriptCallError(problems: string[]): string {
  return `error: the program was not run: its calls do not fit the tools.\n${problems.join("\n")}\nUse the tool's own argument names (album_ids: [a.id], person_ids: [p.id]); a share of one album is group_by: "album" with per_group_percent. Fix these calls and call run_script again.`;
}

/** What the model reads back, once, for a program that picks among the choosing person's photos. */
export const SCRIPT_PERSON_PICK_ERROR = "error: the program was not run: it finds the albums with person_ids and then picks the best photos of each album with the same person_ids, so it would pick only among that person's photos. \"Albums Lena is in\" only chooses the albums: the pick inside an album runs over all of its photos, without person_ids. Drop person_ids from the call that ranks and call run_script again. Only if the user asked for photos showing that person, send the program unchanged.";

/**
 * What the model reads back, once, for a program that ranks with the person
 * in the same call that goes through the albums: the albums were never chosen.
 */
export const SCRIPT_PERSON_MERGED_ERROR = "error: the program was not run: it goes through the albums and ranks inside each album with person_ids in the same call, so it picks only among that person's photos and never chooses the albums. \"Albums Lena is in\" takes two calls per album: first list_photos({ album_ids: [a.id], person_ids: [her id], limit: 1 }) and skip the album when matched is 0; then the pick over all of the album's photos, without person_ids (group_by: \"album\", the share or count, rank_by, direction, distinct, and quality_min or aesthetics_min when the user wants only good photos). Fix the program and call run_script again. Only if the user asked for photos showing that person, send the program unchanged.";

/** The error for a person pick of a program, by how it picks. */
export function scriptPersonPickError(kind: "kept" | "merged"): string {
  return kind === "merged" ? SCRIPT_PERSON_MERGED_ERROR : SCRIPT_PERSON_PICK_ERROR;
}
