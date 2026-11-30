/**
 * Haus › Anlagen in the assistant (documentation/plans/haus-anlagen.md,
 * stage 5): read the handbook of the house — systems, their guides, items,
 * spare parts, notes and linked readings — and propose the three things a
 * person dictates while standing at a system: a note, a reading, a change of
 * stock. The home service checks `home.view` / `home.manage` and the
 * household visibility per system and part; every write goes through its
 * own endpoint as the user, after "Ausführen".
 */

import { home, meter } from "~encore/clients";
import { HOME_SHARED_WRITE_TOOLS } from "../../home/tools";
import { METER_SHARED_WRITE_TOOLS } from "../../meter/tools";
import type { SharedWriteTool, ToolCaller } from "../../lib/tool-kit";
import { bool, digestOf, int, isoDate, str, table } from "../format";
import type { WriteToolDefinition } from "../proposals";
import type { ToolSpec } from "../types";

const HOME_READ = ["module.home", "home.view"];
const HOME_WRITE = ["module.home", "home.manage"];

/** The guide text the model reads per guide, and over all guides of a system. */
const GUIDE_CHARS = 3000;
const GUIDES_CHARS = 9000;
const NOTES_SHOWN = 10;

interface SystemListItem {
  id: number;
  name: string;
  category: string;
  location: string | null;
  manufacturer: string | null;
  model: string | null;
  guideCount: number;
  itemCount: number;
  noteCount: number;
  lastNoteOn: string | null;
  matches: string[];
}

interface SystemDetail {
  id: number;
  name: string;
  category: string;
  location: string | null;
  manufacturer: string | null;
  model: string | null;
  installedOn: string | null;
  description: string | null;
  archived: boolean;
  guides: { id: number; title: string; body: string }[];
  items: { id: number; label: string; location: string | null; attributes: { key: string; value: string }[]; partId: number | null; partName: string | null }[];
  notes: { id: number; notedOn: string; body: string; authorName: string | null }[];
  parts: { id: number; name: string; partNumber: string | null; storageLocation: string | null; stock: number | null }[];
  meters: { id: number; name: string; kind: string; unit: string; targetMin: number | null; targetMax: number | null; lastReadingValue: number | null; lastReadingAt: string | null; lastReadingOutside: boolean }[] | null;
  documents: { documentId: number; role: string; title: string | null; originalFilename: string; docDate: string | null }[] | null;
}

interface PartListItem {
  id: number;
  name: string;
  manufacturer: string | null;
  partNumber: string | null;
  specification: string | null;
  storageLocation: string | null;
  stock: number | null;
  systems: { id: number; name: string }[];
}

/** A guide as the model reads it: images and media links dropped, cut at `max`. */
export function guideText(body: string, max: number): string {
  const plain = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plain.length > max ? `${plain.slice(0, max).trimEnd()} … (gekürzt)` : plain;
}

function target(min: number | null, max: number | null, unit: string): string {
  if (min !== null && max !== null) return `${min}–${max} ${unit}`;
  if (min !== null) return `ab ${min} ${unit}`;
  if (max !== null) return `bis ${max} ${unit}`;
  return "";
}

export const listHomeSystems: ToolSpec = {
  name: "list_home_systems",
  kind: "read",
  summary:
    "Technical systems of the house (Haus › Anlagen: heating, water softener, ventilation, …) with id, category, location and counts of guides, items and notes. q searches names and also guides, items, notes and parts (the column `found_in` says where). Read one with home_system_detail.",
  permissions: HOME_READ,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      q: { type: "string", description: "search term, e.g. \"Perlator\" or \"Enthärtung\"" },
      category: { type: "string", enum: ["heating", "water", "ventilation", "sanitary", "electrical", "garden", "building", "other"] },
      archived: { type: "boolean", description: "true lists only archived systems" },
    },
  },
  async run(args) {
    const res = (await home.listHomeSystems({
      q: str(args.q),
      category: str(args.category),
      archived: bool(args.archived) ?? false,
    })) as unknown as { systems: SystemListItem[] };
    const rows = res.systems;
    return {
      text: table(
        ["id", "name", "category", "location", "manufacturer", "model", "guides", "items", "notes", "last_note", "found_in"],
        rows.map((s) => [s.id, s.name, s.category, s.location, s.manufacturer, s.model, s.guideCount, s.itemCount, s.noteCount, s.lastNoteOn, s.matches.join(", ")]),
        {
          cap: 40,
          note: rows.length
            ? undefined
            : str(args.q)
              ? "No system matches the search. Try a shorter term or list_home_systems without q."
              : "No system is recorded yet; the user adds them under Haus › Anlagen. Say so — never name systems a house usually has.",
        },
      ),
      digest: digestOf("list_home_systems", rows.length, rows.map((s) => s.id)),
      rowCount: rows.length,
      block: {
        kind: "home_systems",
        tool: "list_home_systems",
        rows: rows.map((s) => ({
          id: s.id,
          name: s.name,
          subtitle: [s.location, [s.manufacturer, s.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") || null,
          route: `/haus/anlagen/${s.id}`,
        })),
        route: "/haus/anlagen",
      },
    };
  },
};

export const homeSystemDetail: ToolSpec = {
  name: "home_system_detail",
  kind: "read",
  summary:
    "One house system with its guides (instructions as text), items in place with their attributes (thread, wrench size), fitting spare parts with stock, the newest notes, and its meters and readings with target range. Answer how-to questions from the guides here; quote what they say, never add steps.",
  permissions: HOME_READ,
  source: "hand",
  parameters: {
    type: "object",
    properties: { system_id: { type: "integer", description: "id from list_home_systems" } },
    required: ["system_id"],
  },
  async run(args) {
    const id = int(args.system_id);
    if (id === undefined) throw new Error("system_id is required");
    const s = (await home.getHomeSystem({ id })) as unknown as SystemDetail;
    const lines: string[] = [];
    lines.push(`System ${s.id}: ${s.name} (${s.category})${s.archived ? " — archived" : ""}`);
    const facts = [
      s.location && `location: ${s.location}`,
      (s.manufacturer || s.model) && `make: ${[s.manufacturer, s.model].filter(Boolean).join(" ")}`,
      s.installedOn && `installed: ${s.installedOn}`,
    ].filter(Boolean);
    if (facts.length) lines.push(facts.join("; "));
    if (s.description) lines.push(`description: ${guideText(s.description, 600)}`);

    lines.push("", `Guides (${s.guides.length}):`);
    let budget = GUIDES_CHARS;
    for (const g of s.guides) {
      if (budget <= 0) {
        lines.push(`- ${g.title} (text not shown; the system page has it)`);
        continue;
      }
      const text = guideText(g.body, Math.min(GUIDE_CHARS, budget));
      budget -= text.length;
      lines.push(`## ${g.title}`, text || "(empty)");
    }
    if (!s.guides.length) lines.push("none");

    lines.push("", table(
      ["item_id", "item", "location", "attributes", "part"],
      s.items.map((i) => [i.id, i.label, i.location, i.attributes.map((a) => `${a.key}: ${a.value}`).join("; "), i.partName]),
      { cap: 40 },
    ));
    lines.push("", table(
      ["part_id", "part", "part_number", "storage", "stock"],
      s.parts.map((p) => [p.id, p.name, p.partNumber, p.storageLocation, p.stock === null ? "not counted" : p.stock]),
      { cap: 40 },
    ));
    lines.push("", table(
      ["note_id", "date", "note", "by"],
      s.notes.slice(0, NOTES_SHOWN).map((n) => [n.id, n.notedOn, guideText(n.body, 400), n.authorName]),
      { total: s.notes.length, cap: NOTES_SHOWN },
    ));
    if (s.meters) {
      lines.push("", table(
        ["meter_id", "meter", "kind", "last_value", "last_read", "target", "outside_target"],
        s.meters.map((m) => [m.id, m.name, m.kind, m.lastReadingValue === null ? null : `${m.lastReadingValue} ${m.unit}`, m.lastReadingAt?.slice(0, 10), target(m.targetMin, m.targetMax, m.unit), m.kind === "level" ? (m.lastReadingOutside ? "yes" : "no") : ""]),
        { cap: 20, note: s.meters.length ? "Older readings: latest_readings(meter_id)." : undefined },
      ));
    }
    if (s.documents?.length) {
      lines.push("", table(
        ["document_id", "role", "title", "date"],
        s.documents.map((d) => [d.documentId, d.role, d.title ?? d.originalFilename, d.docDate]),
        { cap: 20 },
      ));
    }
    return {
      text: lines.join("\n"),
      digest: `[earlier result of home_system_detail: system ${s.id} „${s.name}“]`,
      rowCount: 1,
      block: {
        kind: "home_systems",
        tool: "home_system_detail",
        rows: [{
          id: s.id,
          name: s.name,
          subtitle: [s.location, `${s.guides.length} Anleitungen`, `${s.notes.length} Notizen`].filter(Boolean).join(" · "),
          route: `/haus/anlagen/${s.id}`,
        }],
      },
    };
  },
};

export const findHomePart: ToolSpec = {
  name: "find_home_part",
  kind: "read",
  summary:
    "Spare parts of the house (Haus › Ersatzteile) with storage location, stock and the systems they fit. q searches name, manufacturer, part number and specification; empty=true lists only parts with none left (what to reorder).",
  permissions: HOME_READ,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      q: { type: "string", description: "search term, e.g. \"Filter\" or a part number" },
      empty: { type: "boolean", description: "only parts with none left" },
      system_id: { type: "integer", description: "only parts that fit this system" },
    },
  },
  async run(args) {
    const res = (await home.listHomeParts({
      q: str(args.q),
      empty: bool(args.empty) ?? false,
      systemId: int(args.system_id),
    })) as unknown as { parts: PartListItem[] };
    const rows = res.parts;
    return {
      text: table(
        ["id", "part", "manufacturer", "part_number", "specification", "storage", "stock", "fits"],
        rows.map((p) => [p.id, p.name, p.manufacturer, p.partNumber, p.specification, p.storageLocation, p.stock === null ? "not counted" : p.stock, p.systems.map((x) => x.name).join(", ")]),
        {
          cap: 40,
          note: rows.length
            ? undefined
            : bool(args.empty)
              ? "No part has run out (or none is counted)."
              : "No spare part matches. Try a shorter term, or find_home_part without q.",
        },
      ),
      digest: digestOf("find_home_part", rows.length, rows.map((p) => p.id)),
      rowCount: rows.length,
      block: {
        kind: "home_parts",
        tool: "find_home_part",
        rows: rows.map((p) => ({
          id: p.id,
          name: p.name,
          subtitle: [p.storageLocation, p.stock === null ? null : `Bestand ${p.stock}`].filter(Boolean).join(" · ") || null,
          route: `/haus/ersatzteile/${p.id}`,
        })),
        route: bool(args.empty) ? "/haus/ersatzteile?empty=true" : "/haus/ersatzteile",
      },
    };
  },
};

export const HOME_READ_TOOLS = [listHomeSystems, homeSystemDetail, findHomePart];

function deDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

export const addHomeNote: WriteToolDefinition = {
  name: "add_home_note",
  summary: "Propose a dated note on a house system (\"Salz nachgefüllt\", \"Filter gewechselt\").",
  permissions: HOME_WRITE,
  parameters: {
    type: "object",
    properties: {
      system_id: { type: "integer", description: "id from list_home_systems" },
      body: { type: "string", description: "the note as the user said it" },
      noted_on: { type: "string", description: "YYYY-MM-DD, default today; never in the future" },
    },
    required: ["system_id", "body"],
  },
  async prepare(args, ctx) {
    const id = int(args.system_id);
    if (id === undefined) throw new Error("system_id is required");
    const body = str(args.body);
    if (!body) throw new Error("body is required");
    const notedOn = isoDate(args.noted_on) ?? ctx.today;
    if (notedOn > ctx.today) throw new Error("noted_on lies in the future");
    const system = (await home.getHomeSystem({ id })) as unknown as SystemDetail;
    return {
      summary: `Notiz an „${system.name}“ vom ${deDate(notedOn)}: „${body.slice(0, 80)}${body.length > 80 ? "…" : ""}“`,
      arguments: { system_id: id, system_name: system.name, body, noted_on: notedOn },
      count: 1,
    };
  },
  async execute(args) {
    const id = Number(args.system_id);
    await home.createHomeNote({ id, body: String(args.body), notedOn: String(args.noted_on) });
    return { summary: `Notiz an „${String(args.system_name)}“ gespeichert`, route: `/haus/anlagen/${id}` };
  },
};

interface MeterDetail { id: number; name: string; unit: string; kind: string; decimals: number; targetMin: number | null; targetMax: number | null }

export const recordMeterReading: WriteToolDefinition = {
  name: "record_meter_reading",
  summary: "Propose a new reading of a meter — a counter's value or a level such as water hardness or system pressure — at a time (default now).",
  permissions: ["module.meters", "meters.view", "meters.read_entry"],
  parameters: {
    type: "object",
    properties: {
      meter_id: { type: "integer", description: "id from list_meters or home_system_detail" },
      value: { type: "number", description: "the value as read, in the meter's unit" },
      taken_at: { type: "string", description: "YYYY-MM-DD or an ISO time, default now" },
      note: { type: "string" },
    },
    required: ["meter_id", "value"],
  },
  async prepare(args, ctx) {
    const id = int(args.meter_id);
    if (id === undefined) throw new Error("meter_id is required");
    const value = typeof args.value === "number" ? args.value : Number(args.value);
    if (!Number.isFinite(value)) throw new Error("value must be a number");
    const raw = str(args.taken_at);
    const takenAt = !raw
      ? new Date().toISOString()
      : /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? (raw === ctx.today ? new Date().toISOString() : `${raw}T12:00:00.000Z`)
        : new Date(raw).toISOString();
    if (Number.isNaN(Date.parse(takenAt))) throw new Error("taken_at must be YYYY-MM-DD or an ISO time");
    if (raw && takenAt.slice(0, 10) > ctx.today) throw new Error("taken_at lies in the future");
    const m = (await meter.getMeter({ id })) as unknown as MeterDetail;
    const outside = m.kind === "level"
      && ((m.targetMin !== null && value < m.targetMin) || (m.targetMax !== null && value > m.targetMax));
    const shown = value.toLocaleString("de-DE", { maximumFractionDigits: m.decimals });
    return {
      summary: `${m.kind === "level" ? "Messwert" : "Zählerstand"} ${shown} ${m.unit} für „${m.name}“ am ${deDate(takenAt.slice(0, 10))} erfassen`,
      arguments: { meter_id: id, meter_name: m.name, value, taken_at: takenAt, note: str(args.note) ?? null },
      count: 1,
      note: outside ? `The value lies outside the target range ${target(m.targetMin, m.targetMax, m.unit)}; say so.` : undefined,
    };
  },
  async execute(args) {
    const id = Number(args.meter_id);
    await meter.addReading({ id, value: Number(args.value), takenAt: String(args.taken_at), notes: (args.note as string | null) ?? undefined });
    return { summary: `Wert für „${String(args.meter_name)}“ erfasst`, route: `/zaehler/${id}` };
  },
};

interface PartDetail { id: number; name: string; stock: number | null; storageLocation: string | null }

export const adjustHomePartStock: WriteToolDefinition = {
  name: "adjust_part_stock",
  summary: "Propose changing the stock of a spare part: delta -1 = one taken out, +5 = five put back or bought.",
  permissions: HOME_WRITE,
  parameters: {
    type: "object",
    properties: {
      part_id: { type: "integer", description: "id from find_home_part" },
      delta: { type: "integer", description: "negative takes out, positive adds; not 0" },
    },
    required: ["part_id", "delta"],
  },
  async prepare(args) {
    const id = int(args.part_id);
    if (id === undefined) throw new Error("part_id is required");
    const delta = int(args.delta);
    if (delta === undefined || delta === 0) throw new Error("delta must be a whole number other than 0");
    const part = (await home.getHomePart({ id })) as unknown as PartDetail;
    if (part.stock === null) throw new Error(`the stock of „${part.name}“ is not counted; the user sets a number on the part page first`);
    const next = part.stock + delta;
    if (next < 0) throw new Error(`only ${part.stock} of „${part.name}“ are in stock`);
    return {
      summary: delta < 0
        ? `${-delta} × „${part.name}“ entnehmen (Bestand ${part.stock} → ${next})`
        : `${delta} × „${part.name}“ zum Bestand hinzufügen (${part.stock} → ${next})`,
      arguments: { part_id: id, part_name: part.name, delta, expected_stock: next },
      count: Math.abs(delta),
      note: next === 0 ? "None will be left afterwards; mention it." : undefined,
    };
  },
  async execute(args) {
    const id = Number(args.part_id);
    const res = (await home.adjustHomePartStock({ id, delta: Number(args.delta) })) as unknown as { stock: number };
    return { summary: `Bestand von „${String(args.part_name)}“ ist jetzt ${res.stock}`, route: `/haus/ersatzteile/${id}` };
  },
};

/**
 * The schema as the model reads it: a reference that takes a name or an id
 * is a string here (the grammar of the local model wants one type); a
 * number in it still resolves as an id.
 */
function proposalSchema(schema: SharedWriteTool["inputSchema"]): WriteToolDefinition["parameters"] {
  const one = (p: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...p };
    if (Array.isArray(out.type)) out.type = "string";
    if (out.items && typeof out.items === "object") out.items = one(out.items as Record<string, unknown>);
    return out;
  };
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, one(v)])),
    required: schema.required,
  };
}

function callerOf(user: { userID: string; permissions: string[] }): ToolCaller {
  return { userId: Number(user.userID), permissions: user.permissions, via: null };
}

/**
 * A write tool shared with the MCP endpoint (home/tools.ts, meter/tools.ts),
 * as a proposal: the plan (names resolved, values checked) is the card, and
 * "Ausführen" applies exactly that as the user.
 */
export function proposalOf(tool: SharedWriteTool): WriteToolDefinition {
  return {
    name: tool.name,
    summary: tool.summary ?? tool.description,
    permissions: tool.permissions,
    parameters: proposalSchema(tool.inputSchema),
    async prepare(args, ctx) {
      const planned = await tool.plan(callerOf(ctx.user), args);
      return { summary: planned.summary, arguments: planned.input, count: 1, note: planned.note };
    },
    async execute(args, ctx) {
      const done = await tool.apply(callerOf(ctx.user), args);
      return { summary: done.text, route: done.route };
    },
  };
}

export const HOME_WRITE_DEFINITIONS: WriteToolDefinition[] = [
  addHomeNote,
  recordMeterReading,
  adjustHomePartStock,
  ...[...HOME_SHARED_WRITE_TOOLS, ...METER_SHARED_WRITE_TOOLS].map(proposalOf),
];
