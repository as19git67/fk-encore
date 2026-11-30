/**
 * The tools an AI client calls over /mcp (Haus › Anlagen, stage 6; the tables
 * "Tools (first set)" and "Tools (second set)" in
 * documentation/plans/haus-anlagen.md). The second set is defined once next
 * to its module (`home/tools.ts`, `meter/tools.ts`) and shared with the
 * assistant; `fromShared` runs it here and logs the change. Every tool
 * runs as the token's user through the same module functions as the web app
 * — visibility, validation and monotony of counters included — never SQL of
 * its own. Each write is logged in `mcp_changes` with the state before, and
 * marks what it wrote with the client's name.
 *
 * Results are short: one German sentence a voice client can read back, plus
 * the data as JSON.
 */

import { and, eq } from "drizzle-orm";
import db from "../db/database";
import { dbFirst } from "../db/adapter";
import { homeParts, homeSystemGuides, homeSystemNotes, homeSystems, meterReadings } from "../db/schema";
import {
  HOME_SYSTEM_CATEGORIES,
  createGuide,
  createNote,
  createSystem,
  getSystemDetail,
  listSystems,
  todayInHouse,
  updateGuide,
  type HomeSystemListItem,
} from "../home/systems.service";
import { adjustStock, createPart, getPartDetail, linkPart, listParts, updatePart } from "../home/parts.service";
import { listMeters } from "../meter/meter.service";
import { addReading } from "../meter/readings.service";
import { HOME_MCP_WRITE_TOOLS } from "../home/tools";
import { METER_SHARED_WRITE_TOOLS } from "../meter/tools";
import type { SharedWriteTool } from "../lib/tool-kit";
import { recordChange } from "./changes.service";
import { McpToolError, resolveNamed } from "./resolve";
import { scopeUsable, type McpScope } from "./scopes";
import type { McpCaller } from "./tokens.service";

/** Longest Markdown one call may append to a guide. */
export const MAX_APPEND_CHARS = 20_000;
/** Longest note. */
export const MAX_NOTE_CHARS = 5_000;

export interface ToolResult {
  /** One sentence for the user, in German. */
  text: string;
  data: unknown;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  /** Writes something (rate limit, change log). */
  writes: boolean;
  inputSchema: Record<string, unknown>;
  run(caller: McpCaller, args: Record<string, unknown>): Promise<ToolResult>;
}

/** The token carries the scope and the user still has what it needs. */
export function mayUse(caller: McpCaller, tool: McpTool): boolean {
  return caller.scopes.includes(tool.scope) && scopeUsable(tool.scope, caller.permissions);
}

// ── Arguments ───────────────────────────────────────────────────────────────

function text(args: Record<string, unknown>, key: string, max = 500): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new McpToolError(`${key} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new McpToolError(`${key} is longer than ${max} characters.`);
  return t || undefined;
}

function required(args: Record<string, unknown>, key: string, max = 500): string {
  const t = text(args, key, max);
  if (!t) throw new McpToolError(`${key} is required.`);
  return t;
}

function ref(args: Record<string, unknown>, key: string): string | number {
  const v = args[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && v.trim()) return v.trim();
  throw new McpToolError(`${key} is required: a name or an id.`);
}

function integer(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new McpToolError(`${key} must be a whole number.`);
  return v;
}

/** `YYYY-MM-DD`, not after today. */
function day(args: Record<string, unknown>, key: string): string | undefined {
  const t = text(args, key, 10);
  if (!t) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(`${t}T00:00:00Z`))) {
    throw new McpToolError(`${key} must be a date as YYYY-MM-DD.`);
  }
  if (t > todayInHouse()) throw new McpToolError(`${key} lies in the future.`);
  return t;
}

function deDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

function deNumber(n: number, decimals = 3): string {
  return n.toLocaleString("de-DE", { maximumFractionDigits: decimals });
}

// ── Lookups ─────────────────────────────────────────────────────────────────

async function systemsOf(caller: McpCaller): Promise<(HomeSystemListItem & { aliases: (string | null)[]; label: string })[]> {
  const systems = await listSystems(caller.userId);
  return systems.map((s) => ({
    ...s,
    aliases: [s.location],
    label: s.location ? `${s.name} (${s.location})` : s.name,
  }));
}

async function systemRef(caller: McpCaller, value: string | number) {
  return resolveNamed(value, await systemsOf(caller), "system");
}

async function partRef(caller: McpCaller, value: string | number) {
  const parts = await listParts(caller.userId);
  return resolveNamed(
    value,
    parts.map((p) => ({
      ...p,
      aliases: [p.partNumber, p.storageLocation],
      label: p.storageLocation ? `${p.name} (${p.storageLocation})` : p.name,
    })),
    "part",
  );
}

async function systemUpdatedAt(id: number): Promise<string> {
  const row = await dbFirst<{ updated_at: string }>(
    db.select({ updated_at: homeSystems.updated_at }).from(homeSystems).where(eq(homeSystems.id, id)),
  );
  return row!.updated_at;
}

async function partState(id: number): Promise<{ stock: number | null; updatedAt: string }> {
  const row = await dbFirst<{ stock: number | null; updated_at: string }>(
    db.select({ stock: homeParts.stock, updated_at: homeParts.updated_at }).from(homeParts).where(eq(homeParts.id, id)),
  );
  return { stock: row!.stock, updatedAt: row!.updated_at };
}

const CATEGORY_LABELS: Record<string, string> = {
  heating: "Heizung",
  water: "Wasser",
  ventilation: "Lüftung",
  sanitary: "Sanitär",
  electrical: "Elektro",
  garden: "Garten",
  building: "Gebäude",
  other: "Sonstiges",
};

// ── Reading ─────────────────────────────────────────────────────────────────

const listHomeSystems: McpTool = {
  name: "list_home_systems",
  title: "Anlagen des Hauses",
  description:
    "Lists the technical systems of the house (heating, water softener, ventilation, …) with location, category and the meters linked to them. q filters by name and also searches guides, items, notes and parts.",
  scope: "home:read",
  writes: false,
  inputSchema: {
    type: "object",
    properties: {
      q: { type: "string", description: "search term, e.g. \"Perlator\"" },
      category: { type: "string", enum: [...HOME_SYSTEM_CATEGORIES] },
    },
    additionalProperties: false,
  },
  async run(caller, args) {
    const category = text(args, "category", 40);
    if (category && !HOME_SYSTEM_CATEGORIES.includes(category as never)) {
      throw new McpToolError(`category must be one of ${HOME_SYSTEM_CATEGORIES.join(", ")}.`);
    }
    const systems = await listSystems(caller.userId, { q: text(args, "q", 200), category });
    const meters = scopeUsable("meters:read", caller.permissions) && caller.scopes.includes("meters:read")
      ? await listMeters(caller.userId)
      : null;
    const data = systems.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      location: s.location,
      manufacturer: s.manufacturer,
      model: s.model,
      guides: s.guideCount,
      items: s.itemCount,
      notes: s.noteCount,
      lastNoteOn: s.lastNoteOn,
      foundIn: s.matches,
      meters: meters?.filter((m) => m.homeSystemId === s.id).map((m) => ({ id: m.id, name: m.name, unit: m.unit })),
    }));
    return {
      text: data.length
        ? `${data.length} ${data.length === 1 ? "Anlage" : "Anlagen"}: ${data.map((s) => s.name).join(", ")}.`
        : text(args, "q", 200)
          ? "Keine Anlage passt zu der Suche."
          : "Es ist noch keine Anlage erfasst.",
      data,
    };
  },
};

const getHomeSystem: McpTool = {
  name: "get_home_system",
  title: "Eine Anlage mit Anleitungen",
  description:
    "One system with its guides (Markdown), items in place with their attributes (thread, wrench size), fitting spare parts with storage location and stock, the newest notes and, with the meters:read scope, its meters with the last reading. Answer how-to questions from the guides; never add steps.",
  scope: "home:read",
  writes: false,
  inputSchema: {
    type: "object",
    properties: { system: { type: ["string", "integer"], description: "name or id of the system" } },
    required: ["system"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const meters = caller.scopes.includes("meters:read") && scopeUsable("meters:read", caller.permissions);
    const d = await getSystemDetail(caller.userId, s.id, { meters });
    const data = {
      id: d.id,
      name: d.name,
      category: d.category,
      location: d.location,
      manufacturer: d.manufacturer,
      model: d.model,
      installedOn: d.installedOn,
      description: d.description,
      guides: d.guides.map((g) => ({ id: g.id, title: g.title, markdown: g.body.replace(/!\[[^\]]*\]\(media:\d+\)/g, "").trim() })),
      items: d.items.map((i) => ({ label: i.label, location: i.location, attributes: i.attributes, part: i.partName })),
      parts: d.parts.map((p) => ({ id: p.id, name: p.name, partNumber: p.partNumber, storageLocation: p.storageLocation, stock: p.stock })),
      notes: d.notes.slice(0, 10).map((n) => ({ on: n.notedOn, text: n.body, by: n.authorName })),
      meters: d.meters?.map((m) => ({
        id: m.id,
        name: m.name,
        kind: m.kind,
        unit: m.unit,
        targetMin: m.targetMin,
        targetMax: m.targetMax,
        lastValue: m.lastReadingValue,
        lastAt: m.lastReadingAt,
        outsideTarget: m.lastReadingOutside,
      })),
    };
    const facts = [
      d.location,
      CATEGORY_LABELS[d.category],
      `${d.guides.length} ${d.guides.length === 1 ? "Anleitung" : "Anleitungen"}`,
      d.notes[0] ? `letzte Notiz ${deDate(d.notes[0].notedOn)}` : null,
    ].filter(Boolean);
    return { text: `${d.name}: ${facts.join(", ")}.`, data };
  },
};

const searchHome: McpTool = {
  name: "search_home",
  title: "Im Haus suchen",
  description: "Searches systems (with their guides, items and notes) and spare parts for a word, e.g. \"M24\" or \"Filter\".",
  scope: "home:read",
  writes: false,
  inputSchema: {
    type: "object",
    properties: { q: { type: "string", description: "search term" } },
    required: ["q"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const q = required(args, "q", 200);
    const [systems, parts] = await Promise.all([listSystems(caller.userId, { q }), listParts(caller.userId, { q })]);
    const data = {
      systems: systems.map((s) => ({ id: s.id, name: s.name, location: s.location, foundIn: s.matches })),
      parts: parts.map((p) => ({ id: p.id, name: p.name, partNumber: p.partNumber, storageLocation: p.storageLocation, stock: p.stock })),
    };
    const n = systems.length + parts.length;
    return {
      text: n
        ? `„${q}“: ${systems.length} ${systems.length === 1 ? "Anlage" : "Anlagen"}, ${parts.length} ${parts.length === 1 ? "Ersatzteil" : "Ersatzteile"}.`
        : `Nichts zu „${q}“ gefunden.`,
      data,
    };
  },
};

// ── Writing ─────────────────────────────────────────────────────────────────

const addSystemNote: McpTool = {
  name: "add_system_note",
  title: "Notiz an einer Anlage",
  description:
    "Adds a dated note to a system (\"Salz nachgefüllt\", \"Regelventil vom Installateur getauscht\"). date defaults to today and may not lie in the future.",
  scope: "home:write",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      system: { type: ["string", "integer"], description: "name or id of the system" },
      text: { type: "string", description: "the note as the user said it" },
      date: { type: "string", description: "YYYY-MM-DD, default today" },
    },
    required: ["system", "text"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const body = required(args, "text", MAX_NOTE_CHARS);
    const notedOn = day(args, "date") ?? todayInHouse();
    const { id } = await createNote(caller.userId, s.id, { body, notedOn, via: caller.clientName });
    const note = await dbFirst<{ updated_at: string }>(
      db.select({ updated_at: homeSystemNotes.updated_at }).from(homeSystemNotes).where(eq(homeSystemNotes.id, id)),
    );
    const summary = `Notiz an „${s.name}“ vom ${deDate(notedOn)} gespeichert.`;
    await recordChange(caller, {
      tool: "add_system_note",
      kind: "note",
      targetId: id,
      summary,
      previous: null,
      result: { systemId: s.id, updatedAt: note!.updated_at },
    });
    return { text: summary, data: { noteId: id, systemId: s.id, system: s.name, date: notedOn } };
  },
};

function sameUnit(a: string, b: string): boolean {
  const f = (u: string) => u.toLowerCase().replace(/\s+/g, "").replace("°", "");
  return f(a) === f(b);
}

const recordReading: McpTool = {
  name: "record_reading",
  title: "Messwert oder Zählerstand erfassen",
  description:
    "Records a reading on a meter: a counter's value (electricity, water) or a level such as water hardness or system pressure. Goes through the same checks as the app: a counter reading below the previous one is refused with that value; unit, if given, must be the meter's.",
  scope: "meters:read_entry",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      meter: { type: ["string", "integer"], description: "name or id of the meter, e.g. \"Härte nach Enthärtung\"" },
      value: { type: "number" },
      unit: { type: "string", description: "the unit the user said, checked against the meter's" },
      taken_at: { type: "string", description: "YYYY-MM-DD or an ISO time, default now" },
      note: { type: "string" },
    },
    required: ["meter", "value"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const meters = await listMeters(caller.userId);
    // A meter answers to its system's name too ("Enthärtung"), when the
    // user may see the house at all.
    const systems = new Map(
      (caller.permissions.includes("home.view") ? await listSystems(caller.userId) : []).map((s) => [s.id, s.name]),
    );
    const m = resolveNamed(
      ref(args, "meter"),
      meters.map((x) => ({
        ...x,
        aliases: [x.location, x.homeSystemId !== null ? systems.get(x.homeSystemId) : null],
        label: `${x.name} (${x.unit})`,
      })),
      "meter",
    );
    const value = args.value;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new McpToolError("value must be a number.");
    const unit = text(args, "unit", 20);
    if (unit && !sameUnit(unit, m.unit)) {
      throw new McpToolError(`„${m.name}“ is measured in ${m.unit}, not ${unit}. Nothing was written.`);
    }
    const raw = text(args, "taken_at", 40);
    let takenAt: string;
    if (!raw) takenAt = new Date().toISOString();
    else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const d = day(args, "taken_at")!;
      takenAt = d === todayInHouse() ? new Date().toISOString() : `${d}T12:00:00.000Z`;
    } else {
      const t = Date.parse(raw);
      if (Number.isNaN(t)) throw new McpToolError("taken_at must be YYYY-MM-DD or an ISO time.");
      if (t > Date.now() + 60_000) throw new McpToolError("taken_at lies in the future.");
      takenAt = new Date(t).toISOString();
    }
    const { id } = await addReading(caller.userId, m.id, {
      value,
      takenAt,
      notes: text(args, "note", 1000),
      source: "mcp",
      via: caller.clientName,
    });
    const row = await dbFirst<{ value: string; taken_at: string }>(
      db.select({ value: meterReadings.value, taken_at: meterReadings.taken_at }).from(meterReadings).where(eq(meterReadings.id, id)),
    );
    const outside = m.kind === "level"
      && ((m.targetMin !== null && value < m.targetMin) || (m.targetMax !== null && value > m.targetMax));
    const summary = `${deNumber(value, m.decimals)} ${m.unit} für „${m.name}“ am ${deDate(takenAt)} erfasst.`;
    await recordChange(caller, {
      tool: "record_reading",
      kind: "reading",
      targetId: id,
      summary,
      previous: null,
      result: { meterId: m.id, value: row!.value, takenAt: row!.taken_at },
    });
    return {
      text: outside ? `${summary} Der Wert liegt außerhalb des Zielbereichs.` : summary,
      data: { readingId: id, meterId: m.id, meter: m.name, value, unit: m.unit, takenAt, outsideTarget: outside },
    };
  },
};

const updatePartStock: McpTool = {
  name: "update_part_stock",
  title: "Bestand eines Ersatzteils",
  description:
    "Sets or changes the stock of a spare part: stock sets the count (\"two left\" → 2), delta changes it (-1 = one taken out, +5 = five bought). Give one of them.",
  scope: "home:write",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      part: { type: ["string", "integer"], description: "name, part number or id of the part" },
      stock: { type: "integer", minimum: 0 },
      delta: { type: "integer" },
    },
    required: ["part"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const p = await partRef(caller, ref(args, "part"));
    const stock = integer(args, "stock");
    const delta = integer(args, "delta");
    if ((stock === undefined) === (delta === undefined)) throw new McpToolError("Give either stock or delta.");
    const before = await partState(p.id);
    let next: number;
    if (stock !== undefined) {
      await updatePart(caller.userId, p.id, { stock, via: caller.clientName });
      next = stock;
    } else {
      if (before.stock === null) {
        throw new McpToolError(`The stock of „${p.name}“ is not counted yet; set it with stock first.`);
      }
      if (before.stock + delta! < 0) throw new McpToolError(`Only ${before.stock} of „${p.name}“ are in stock.`);
      next = await adjustStock(caller.userId, p.id, delta!);
    }
    const after = await partState(p.id);
    const summary = `Bestand von „${p.name}“: ${before.stock ?? "nicht gezählt"} → ${next}.`;
    await recordChange(caller, {
      tool: "update_part_stock",
      kind: "part",
      targetId: p.id,
      summary,
      previous: { stock: before.stock },
      result: { stock: next, updatedAt: after.updatedAt },
    });
    return {
      text: next === 0 ? `${summary} Es ist keins mehr da.` : summary,
      data: { partId: p.id, part: p.name, before: before.stock, stock: next, storageLocation: p.storageLocation },
    };
  },
};

const addPart: McpTool = {
  name: "add_part",
  title: "Neues Ersatzteil",
  description: "Adds a spare part or consumable to the catalog, optionally fitted to systems.",
  scope: "home:write",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      manufacturer: { type: "string" },
      part_number: { type: "string" },
      specification: { type: "string", description: "size, thread, type" },
      storage_location: { type: "string", description: "where it is kept, e.g. \"Keller, Regal 2\"" },
      stock: { type: "integer", minimum: 0 },
      systems: { type: "array", items: { type: ["string", "integer"] }, description: "names or ids of the systems it fits" },
    },
    required: ["name"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const name = required(args, "name", 200);
    const raw = args.systems ?? [];
    if (!Array.isArray(raw)) throw new McpToolError("systems must be a list.");
    // All names first, so an unclear one writes nothing at all.
    const all = await systemsOf(caller);
    const fits = raw.map((r) => resolveNamed(r, all, "system"));
    const existing = (await listParts(caller.userId)).find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      throw new McpToolError(`„${existing.name}“ is in the catalog already (id ${existing.id}); change its stock with update_part_stock.`);
    }
    const { id } = await createPart(caller.userId, {
      name,
      manufacturer: text(args, "manufacturer", 200),
      partNumber: text(args, "part_number", 200),
      specification: text(args, "specification", 2000),
      storageLocation: text(args, "storage_location", 500),
      stock: integer(args, "stock") ?? null,
      via: caller.clientName,
    });
    for (const s of fits) await linkPart(s.id, id);
    const after = await partState(id);
    const summary = fits.length
      ? `Ersatzteil „${name}“ angelegt, passt zu ${fits.map((s) => `„${s.name}“`).join(", ")}.`
      : `Ersatzteil „${name}“ angelegt.`;
    await recordChange(caller, {
      tool: "add_part",
      kind: "part",
      targetId: id,
      summary,
      previous: null,
      result: { updatedAt: after.updatedAt },
    });
    const part = await getPartDetail(caller.userId, id);
    return { text: summary, data: { partId: id, name: part.name, stock: part.stock, systems: part.systems.map((s) => s.name) } };
  },
};

const appendToGuide: McpTool = {
  name: "append_to_guide",
  title: "An eine Anleitung anhängen",
  description:
    "Appends a section in Markdown to a guide of a system, as a new version that can be undone. guide is its title; it may be left out when the system has one guide. A system without a guide gets its first one, \"Anleitung\". Replacing a whole guide is not offered; create_guide adds a further guide.",
  scope: "home:write",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      system: { type: ["string", "integer"], description: "name or id of the system" },
      guide: { type: ["string", "integer"], description: "title or id of the guide" },
      markdown: { type: "string", description: `the section to append, at most ${MAX_APPEND_CHARS} characters` },
    },
    required: ["system", "markdown"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const markdown = required(args, "markdown", MAX_APPEND_CHARS);
    const d = await getSystemDetail(caller.userId, s.id);
    let guide: (typeof d.guides)[number];
    if (d.guides.length === 0) {
      // Nothing to append to: the section becomes the first guide.
      const { id } = await createGuide(caller.userId, s.id, { title: "Anleitung", body: markdown, via: caller.clientName });
      const row = await dbFirst<{ updated_at: string }>(
        db.select({ updated_at: homeSystemGuides.updated_at }).from(homeSystemGuides).where(eq(homeSystemGuides.id, id)),
      );
      const summary = `Erste Anleitung „Anleitung“ an „${s.name}“ angelegt.`;
      await recordChange(caller, {
        tool: "append_to_guide",
        kind: "guide",
        targetId: id,
        summary,
        previous: null,
        result: { systemId: s.id, updatedAt: row!.updated_at },
      });
      return { text: summary, data: { systemId: s.id, guideId: id, guide: "Anleitung", length: markdown.length } };
    }
    if (args.guide === undefined || args.guide === null) {
      if (d.guides.length !== 1) {
        throw new McpToolError(
          `„${s.name}“ has ${d.guides.length} guides: ${d.guides.map((g) => g.title).join("; ")}. Say which one.`,
        );
      }
      guide = d.guides[0]!;
    } else {
      guide = resolveNamed(ref(args, "guide"), d.guides.map((g) => ({ ...g, name: g.title })), "guide");
    }
    const before = guide.body;
    const body = before.trim() ? `${before.trimEnd()}\n\n${markdown}` : markdown;
    await updateGuide(caller.userId, s.id, guide.id, { body, via: caller.clientName });
    const row = await dbFirst<{ updated_at: string }>(
      db.select({ updated_at: homeSystemGuides.updated_at }).from(homeSystemGuides)
        .where(and(eq(homeSystemGuides.id, guide.id), eq(homeSystemGuides.system_id, s.id))),
    );
    const summary = `Abschnitt an „${guide.title}“ von „${s.name}“ angehängt.`;
    await recordChange(caller, {
      tool: "append_to_guide",
      kind: "guide",
      targetId: guide.id,
      summary,
      previous: { body: before },
      result: { systemId: s.id, updatedAt: row!.updated_at },
    });
    return { text: summary, data: { systemId: s.id, guideId: guide.id, guide: guide.title, length: body.length } };
  },
};

const createHomeSystem: McpTool = {
  name: "create_home_system",
  title: "Neue Anlage",
  description: "Creates a system of the house with its first, empty guide. Refused when a system of that name exists at that location.",
  scope: "home:write",
  writes: true,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      category: { type: "string", enum: [...HOME_SYSTEM_CATEGORIES] },
      location: { type: "string" },
      manufacturer: { type: "string" },
      model: { type: "string" },
    },
    required: ["name", "category"],
    additionalProperties: false,
  },
  async run(caller, args) {
    const name = required(args, "name", 200);
    const category = required(args, "category", 40);
    if (!HOME_SYSTEM_CATEGORIES.includes(category as never)) {
      throw new McpToolError(`category must be one of ${HOME_SYSTEM_CATEGORIES.join(", ")}.`);
    }
    const location = text(args, "location", 500);
    const same = (await listSystems(caller.userId)).find(
      (s) => s.name.toLowerCase() === name.toLowerCase() && (s.location ?? "").toLowerCase() === (location ?? "").toLowerCase(),
    );
    if (same) throw new McpToolError(`„${same.name}“ exists already (id ${same.id}). Nothing was written.`);
    const { id } = await createSystem(caller.userId, {
      name,
      category,
      location,
      manufacturer: text(args, "manufacturer", 200),
      model: text(args, "model", 200),
      via: caller.clientName,
    });
    await createGuide(caller.userId, id, { title: "Anleitung", body: "", via: caller.clientName });
    const summary = `Anlage „${name}“ angelegt${location ? ` (${location})` : ""}.`;
    await recordChange(caller, {
      tool: "create_home_system",
      kind: "system",
      targetId: id,
      summary,
      previous: null,
      result: { updatedAt: await systemUpdatedAt(id) },
    });
    return { text: summary, data: { systemId: id, name, category, location: location ?? null } };
  },
};

/**
 * A tool of the second set: plan (names resolved, values checked), then
 * apply as the token's user, then the change goes into the undo log.
 */
function fromShared(tool: SharedWriteTool): McpTool {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    scope: tool.scope,
    writes: true,
    inputSchema: tool.inputSchema,
    async run(caller, args) {
      const as = { userId: caller.userId, permissions: caller.permissions, via: caller.clientName };
      const planned = await tool.plan(as, args);
      const done = await tool.apply(as, planned.input);
      await recordChange(caller, {
        tool: tool.name,
        kind: done.change.kind,
        targetId: done.change.targetId,
        summary: done.text,
        previous: done.change.previous,
        result: done.change.result,
      });
      return { text: done.text, data: done.data };
    },
  };
}

export const MCP_TOOLS: readonly McpTool[] = [
  listHomeSystems,
  getHomeSystem,
  searchHome,
  addSystemNote,
  recordReading,
  updatePartStock,
  addPart,
  appendToGuide,
  createHomeSystem,
  ...HOME_MCP_WRITE_TOOLS.map(fromShared),
  ...METER_SHARED_WRITE_TOOLS.map(fromShared),
];
