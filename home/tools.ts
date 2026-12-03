/**
 * The write tools of the house handbook that the MCP endpoint and the
 * in-app assistant share (documentation/plans/haus-anlagen.md, "Tools
 * (second set)"): what was missing to move an existing maintenance handbook
 * in — a further guide, the data of a system, a spare part with its systems,
 * items in place, and photos. Each tool resolves names to the one visible
 * object, checks every value in `plan`, and writes in `apply` through the
 * same functions as the web app, as the caller. See `lib/tool-kit.ts`.
 *
 * MCP: `mcp/tools.ts` runs plan and apply at once and logs the change for
 * undo. Assistant: `assistant/tools/home.ts` proposes the plan on a card
 * and applies it after "Ausführen" (photos stay MCP-only: a chat has no
 * image bytes to hand over).
 */

import {
  ToolInputError,
  bool,
  keyValues,
  optionalRef,
  patchText,
  quotedList,
  ref,
  refList,
  required,
  resolveNamed,
  sameValue,
  text,
  day,
  type AppliedWrite,
  type Args,
  type PlannedWrite,
  type SharedWriteTool,
  type ToolCaller,
} from "../lib/tool-kit";
import type { HomeItemAttribute } from "../db/schema";
import {
  MAX_GUIDE_LENGTH,
  createGuide,
  createItem,
  getSystemDetail,
  guideStamp,
  itemState,
  listHandbookEntries,
  listSystems,
  normalizeAttributes,
  setSystemParts,
  todayInHouse,
  updateGuide,
  updateItem,
  updateSystem,
  type HandbookEntry,
  type SystemPatch,
} from "./systems.service";
import {
  getPartDetail,
  listParts,
  normalizeEan,
  normalizeUrl,
  partState,
  partsOfSystem,
  updatePart,
  type HomePartDetail,
  type PartInput,
} from "./parts.service";
import { uploadMedia, uploadPartMedia } from "./media.service";
import { MAX_TEXT } from "./input";
import { fetchSharedFile, PageFetchError } from "../trip-planner/page-fetch";

const HOME_WRITE = ["module.home", "home.view", "home.manage"];

/** Largest photo one call may hand over, decoded. */
export const MAX_TOOL_PHOTO_BYTES = 10 * 1024 * 1024;
export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/tiff"] as const;

const REF = { type: ["string", "integer"] } as const;

// ── Lookups (only what the caller sees) ─────────────────────────────────────

export async function systemRef(caller: ToolCaller, value: unknown) {
  const systems = await listSystems(caller.userId);
  return resolveNamed(
    value,
    systems.map((s) => ({ ...s, aliases: [s.location], label: s.location ? `${s.name} (${s.location})` : s.name })),
    "system",
  );
}

export async function partRef(caller: ToolCaller, value: unknown) {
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

/** A guide, item or note, narrowed to one system when the caller names it. */
async function entryRef(caller: ToolCaller, kind: "guide" | "item" | "note", value: unknown, systemId?: number) {
  const entries = (await listHandbookEntries(caller.userId, kind)).filter((e) => systemId === undefined || e.systemId === systemId);
  return resolveNamed(
    value,
    entries.map((e: HandbookEntry) => ({
      ...e,
      name: kind === "note" ? e.name.slice(0, 200) : e.name,
      aliases: [e.location, e.systemName, e.systemLocation, e.notedOn],
      label: [
        kind === "note" ? `${e.notedOn} ${e.name.slice(0, 40)}` : e.name,
        e.location ? `(${e.location})` : null,
        `– ${e.systemLocation ? `${e.systemName} (${e.systemLocation})` : e.systemName}`,
      ].filter(Boolean).join(" "),
    })),
    kind,
  );
}

const fold = (s: string) => s.toLocaleLowerCase("de-DE").trim();

function sentenceOf(changes: string[]): string {
  return changes.join(", ");
}

function shown(value: unknown): string {
  return value === null || value === undefined || value === "" ? "leer" : `„${String(value).length > 60 ? `${String(value).slice(0, 60)}…` : String(value)}“`;
}

// ── create_guide ────────────────────────────────────────────────────────────

export const createGuideTool: SharedWriteTool = {
  name: "create_guide",
  title: "Weitere Anleitung",
  description:
    "Adds another guide to a system, with a title and optionally its Markdown. Refused when the system has a guide of that title already: append_to_guide adds to it.",
  summary: "Propose a further guide (title, optional Markdown text) on a house system; to add to an existing guide use the guide tools of the page.",
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      system: { ...REF, description: "name or id of the system" },
      title: { type: "string", description: "title of the guide, e.g. \"Filter wechseln\"" },
      markdown: { type: "string", description: `the guide in Markdown, at most ${MAX_GUIDE_LENGTH} characters` },
    },
    required: ["system", "title"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const title = required(args, "title", 200);
    const markdown = text(args, "markdown", MAX_GUIDE_LENGTH) ?? "";
    const d = await getSystemDetail(caller.userId, s.id);
    const same = d.guides.find((g) => fold(g.title) === fold(title));
    if (same) {
      throw new ToolInputError(`„${s.name}“ has a guide „${same.title}“ already (id ${same.id}); add to it with append_to_guide. Nothing was written.`);
    }
    return {
      summary: `Anleitung „${title}“ an „${s.name}“ anlegen${markdown ? ` (${markdown.length} Zeichen)` : ""}.`,
      input: { system_id: s.id, system_name: s.name, title, markdown },
    };
  },
  async apply(caller, input) {
    const systemId = Number(input.system_id);
    const title = String(input.title);
    const { id } = await createGuide(caller.userId, systemId, { title, body: String(input.markdown ?? ""), via: caller.via });
    const stamp = await guideStamp(id);
    return {
      text: `Anleitung „${title}“ an „${String(input.system_name)}“ angelegt.`,
      data: { systemId, guideId: id, title },
      route: `/haus/anlagen/${systemId}`,
      change: { kind: "guide", targetId: id, previous: null, result: { systemId, updatedAt: stamp!.updatedAt } },
    };
  },
};

// ── update_home_system ──────────────────────────────────────────────────────

const SYSTEM_FIELDS = [
  { arg: "name", key: "name", label: "Name", max: 200 },
  { arg: "manufacturer", key: "manufacturer", label: "Hersteller", max: 200 },
  { arg: "model", key: "model", label: "Modell", max: 200 },
  { arg: "location", key: "location", label: "Ort", max: 500 },
  { arg: "installed_on", key: "installedOn", label: "Eingebaut am", max: 10 },
  { arg: "description", key: "description", label: "Beschreibung", max: MAX_TEXT },
] as const;

type SystemFields = Record<(typeof SYSTEM_FIELDS)[number]["key"], string | null>;

async function systemFields(userId: number, id: number): Promise<SystemFields & { name: string }> {
  const d = await getSystemDetail(userId, id);
  return {
    name: d.name,
    manufacturer: d.manufacturer,
    model: d.model,
    location: d.location,
    installedOn: d.installedOn,
    description: d.description,
  };
}

export const updateHomeSystemTool: SharedWriteTool = {
  name: "update_home_system",
  title: "Anlage ändern",
  description:
    "Changes the data of a system: only the fields given change; an empty text clears a field (not the name). installed_on is YYYY-MM-DD, not in the future.",
  summary: "Propose changing the data of a house system (name, manufacturer, model, location, installed_on, description); only the fields given change.",
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      system: { ...REF, description: "name or id of the system" },
      name: { type: "string" },
      manufacturer: { type: "string" },
      model: { type: "string" },
      location: { type: "string", description: "where it is, e.g. \"Keller, Heizraum\"" },
      installed_on: { type: "string", description: "YYYY-MM-DD" },
      description: { type: "string" },
    },
    required: ["system"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const before = await systemFields(caller.userId, s.id);
    const patch: Partial<SystemFields> = {};
    for (const f of SYSTEM_FIELDS) {
      let value: string | null | undefined;
      if (f.key === "installedOn") {
        if (!(f.arg in args)) continue;
        value = args[f.arg] === null || args[f.arg] === "" ? null : day(args, f.arg, todayInHouse())!;
      } else {
        value = patchText(args, f.arg, f.max);
        if (value === undefined) continue;
      }
      if (f.key === "name" && value === null) throw new ToolInputError("name cannot be cleared.");
      if (value !== before[f.key]) patch[f.key] = value;
    }
    if (Object.keys(patch).length === 0) throw new ToolInputError(`Nothing to change on „${s.name}“: give a field with a new value.`);
    const name = patch.name ?? before.name;
    const location = patch.location !== undefined ? patch.location : before.location;
    const clash = (await listSystems(caller.userId)).find(
      (x) => x.id !== s.id && fold(x.name) === fold(name) && fold(x.location ?? "") === fold(location ?? ""),
    );
    if (clash) throw new ToolInputError(`„${clash.name}“ exists already there (id ${clash.id}). Nothing was written.`);
    const changes = SYSTEM_FIELDS.filter((f) => f.key in patch).map((f) => `${f.label} ${shown(patch[f.key])}`);
    return {
      summary: `Anlage „${s.name}“ ändern: ${sentenceOf(changes)}.`,
      input: { system_id: s.id, system_name: s.name, patch },
    };
  },
  async apply(caller, input) {
    const id = Number(input.system_id);
    const patch = input.patch as Partial<SystemFields>;
    const before = await systemFields(caller.userId, id);
    await updateSystem(caller.userId, id, { ...(patch as SystemPatch), via: caller.via });
    const after = await systemFields(caller.userId, id);
    const changes = SYSTEM_FIELDS.filter((f) => f.key in patch).map((f) => `${f.label} ${shown(after[f.key])}`);
    return {
      text: `Anlage „${after.name}“ geändert: ${sentenceOf(changes)}.`,
      data: { systemId: id, ...after },
      route: `/haus/anlagen/${id}`,
      change: {
        kind: "system",
        targetId: id,
        previous: { fields: pick(before, Object.keys(patch)) },
        result: { fields: pick(after, Object.keys(patch)) },
      },
    };
  },
};

function pick<T extends Record<string, unknown>>(obj: T, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, obj[k] ?? null]));
}

/** The fields of a system as they are now, for undo. */
export async function currentSystemFields(userId: number, id: number, keys: string[]): Promise<Record<string, unknown>> {
  return pick(await systemFields(userId, id), keys);
}

// ── update_part ─────────────────────────────────────────────────────────────

const PART_FIELDS = [
  { arg: "name", key: "name", label: "Name", max: 200 },
  { arg: "manufacturer", key: "manufacturer", label: "Hersteller", max: 200 },
  { arg: "part_number", key: "partNumber", label: "Artikelnummer", max: 200 },
  { arg: "ean", key: "ean", label: "EAN", max: 40 },
  { arg: "specification", key: "specification", label: "Ausführung", max: 2000 },
  { arg: "supplier_url", key: "supplierUrl", label: "Bezugsquelle", max: 2000 },
  { arg: "storage_location", key: "storageLocation", label: "Lagerort", max: 500 },
  { arg: "notes", key: "notes", label: "Notizen", max: MAX_TEXT },
] as const;

type PartFields = Record<(typeof PART_FIELDS)[number]["key"], string | null>;

function partFields(p: HomePartDetail): PartFields & { name: string } {
  return {
    name: p.name,
    manufacturer: p.manufacturer,
    partNumber: p.partNumber,
    ean: p.ean,
    specification: p.specification,
    supplierUrl: p.supplierUrl,
    storageLocation: p.storageLocation,
    notes: p.notes,
  };
}

/** The fields and the fitted systems of a part as they are now, for undo. */
export async function currentPartState(userId: number, id: number, keys: string[]) {
  const p = await getPartDetail(userId, id);
  return { fields: pick(partFields(p), keys), systems: p.systems.map((s) => s.id).sort((a, b) => a - b) };
}

/** Fit a part to a system, or take it off, the way the system page does. */
export async function setPartFitted(userId: number, systemId: number, partId: number, fitted: boolean): Promise<void> {
  const ids = (await partsOfSystem(userId, systemId)).map((p) => p.id).filter((id) => id !== partId);
  await setSystemParts(userId, systemId, fitted ? [...ids, partId] : ids);
}

export const updatePartTool: SharedWriteTool = {
  name: "update_part",
  title: "Ersatzteil ändern",
  description:
    "Changes a spare part: only the fields given change, an empty text clears a field (not the name). systems_add / systems_remove fit it to systems or take it off them. The stock has its own tool (update_part_stock).",
  summary: "Propose changing a spare part (name, manufacturer, part_number, ean, specification, supplier_url, storage_location, notes) and which systems it fits (systems_add, systems_remove).",
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      part: { ...REF, description: "name, part number or id of the part" },
      name: { type: "string" },
      manufacturer: { type: "string" },
      part_number: { type: "string" },
      ean: { type: "string", description: "8 to 14 digits" },
      specification: { type: "string", description: "size, thread, type" },
      supplier_url: { type: "string", description: "http(s) address where to buy it" },
      storage_location: { type: "string", description: "where it is kept" },
      notes: { type: "string" },
      systems_add: { type: "array", items: REF, description: "names or ids of systems it fits" },
      systems_remove: { type: "array", items: REF, description: "names or ids of systems it no longer fits" },
    },
    required: ["part"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const p = await partRef(caller, ref(args, "part"));
    const detail = await getPartDetail(caller.userId, p.id);
    const before = partFields(detail);
    const patch: Partial<PartFields> = {};
    for (const f of PART_FIELDS) {
      const value = patchText(args, f.arg, f.max);
      if (value === undefined) continue;
      if (f.key === "name" && value === null) throw new ToolInputError("name cannot be cleared.");
      // The module's own rules, checked before anything is written.
      const normalized = f.key === "ean" ? normalizeEan(value) : f.key === "supplierUrl" ? normalizeUrl(value) : value;
      if (normalized !== before[f.key]) patch[f.key] = normalized;
    }
    // All names first, so an unclear one writes nothing at all.
    const fitted = new Set(detail.systems.map((s) => s.id));
    const adds = await Promise.all(refList(args, "systems_add").map((r) => systemRef(caller, r)));
    const removes = await Promise.all(refList(args, "systems_remove").map((r) => systemRef(caller, r)));
    for (const s of removes) {
      if (!fitted.has(s.id)) throw new ToolInputError(`„${p.name}“ is not fitted to „${s.name}“. Nothing was written.`);
    }
    const add = adds.filter((s) => !fitted.has(s.id));
    if (patch.name) {
      const clash = (await listParts(caller.userId)).find((x) => x.id !== p.id && fold(x.name) === fold(patch.name!));
      if (clash) throw new ToolInputError(`„${clash.name}“ is in the catalog already (id ${clash.id}). Nothing was written.`);
    }
    if (Object.keys(patch).length === 0 && add.length === 0 && removes.length === 0) {
      throw new ToolInputError(`Nothing to change on „${p.name}“: give a field with a new value or systems to add or remove.`);
    }
    const changes = PART_FIELDS.filter((f) => f.key in patch).map((f) => `${f.label} ${shown(patch[f.key])}`);
    if (add.length) changes.push(`passt zu ${quotedList(add.map((s) => s.name))}`);
    if (removes.length) changes.push(`nicht mehr zu ${quotedList(removes.map((s) => s.name))}`);
    return {
      summary: `Ersatzteil „${p.name}“ ändern: ${sentenceOf(changes)}.`,
      input: {
        part_id: p.id,
        part_name: p.name,
        patch,
        systems_add: add.map((s) => s.id),
        systems_remove: removes.map((s) => s.id),
      },
    };
  },
  async apply(caller, input) {
    const id = Number(input.part_id);
    const patch = input.patch as Partial<PartFields>;
    const keys = Object.keys(patch);
    const before = await currentPartState(caller.userId, id, keys);
    await updatePart(caller.userId, id, { ...(patch as Partial<PartInput>), via: caller.via });
    for (const s of (input.systems_add as number[]) ?? []) await setPartFitted(caller.userId, s, id, true);
    for (const s of (input.systems_remove as number[]) ?? []) await setPartFitted(caller.userId, s, id, false);
    const detail = await getPartDetail(caller.userId, id);
    const after = { fields: pick(partFields(detail), keys), systems: detail.systems.map((s) => s.id).sort((a, b) => a - b) };
    const changes = PART_FIELDS.filter((f) => f.key in patch).map((f) => `${f.label} ${shown(after.fields[f.key])}`);
    if ((input.systems_add as number[])?.length || (input.systems_remove as number[])?.length) {
      changes.push(detail.systems.length ? `passt zu ${quotedList(detail.systems.map((s) => s.name))}` : "zu keiner Anlage zugeordnet");
    }
    const stamp = await partState(id);
    return {
      text: `Ersatzteil „${detail.name}“ geändert: ${sentenceOf(changes)}.`,
      data: { partId: id, name: detail.name, ...after.fields, systems: detail.systems.map((s) => s.name) },
      route: `/haus/ersatzteile/${id}`,
      change: {
        kind: "part",
        targetId: id,
        previous: before,
        result: { ...after, updatedAt: stamp!.updated_at },
      },
    };
  },
};

// ── add_item / update_item ──────────────────────────────────────────────────

const ATTRIBUTES_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: { key: { type: "string" }, value: { type: "string" } },
    required: ["key", "value"],
  },
} as const;

function attributesText(list: HomeItemAttribute[]): string {
  return list.map((a) => `${a.key}: ${a.value}`).join("; ");
}

export const addItemTool: SharedWriteTool = {
  name: "add_item",
  title: "Einzelteil vor Ort",
  description:
    "Adds an item in place to a system — one unit as it is installed, e.g. the aerator of one tap, with attributes such as thread and wrench size — optionally with the spare part it takes.",
  summary: "Propose an item in place on a house system (label, location, attributes as [{key, value}], optional spare part it takes).",
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      system: { ...REF, description: "name or id of the system" },
      label: { type: "string", description: "what it is, e.g. \"Perlator\"" },
      location: { type: "string", description: "where exactly, e.g. \"Bad oben, Waschbecken\"" },
      attributes: { ...ATTRIBUTES_SCHEMA, description: "e.g. [{\"key\": \"Gewinde\", \"value\": \"M24x1\"}, {\"key\": \"Schlüsselweite\", \"value\": \"22\"}]" },
      part: { ...REF, description: "name, part number or id of the spare part it takes" },
    },
    required: ["system", "label"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const s = await systemRef(caller, ref(args, "system"));
    const label = required(args, "label", 200);
    const location = text(args, "location", 500) ?? null;
    const attributes = normalizeAttributes((keyValues(args, "attributes") ?? []).filter((a) => a.value !== ""));
    const partArg = optionalRef(args, "part");
    const part = partArg === undefined ? null : await partRef(caller, partArg);
    const d = await getSystemDetail(caller.userId, s.id);
    const same = d.items.find((i) => fold(i.label) === fold(label) && fold(i.location ?? "") === fold(location ?? ""));
    if (same) {
      throw new ToolInputError(`„${s.name}“ has „${label}“${location ? ` (${location})` : ""} already (id ${same.id}); change it with update_item. Nothing was written.`);
    }
    const facts = [attributes.length ? attributesText(attributes) : null, part ? `Ersatzteil „${part.name}“` : null].filter(Boolean);
    return {
      summary: `Einzelteil „${label}“${location ? ` (${location})` : ""} an „${s.name}“ anlegen${facts.length ? `: ${facts.join(", ")}` : ""}.`,
      input: { system_id: s.id, system_name: s.name, label, location, attributes, part_id: part?.id ?? null },
    };
  },
  async apply(caller, input) {
    const systemId = Number(input.system_id);
    const label = String(input.label);
    const location = (input.location as string | null) ?? null;
    const { id } = await createItem(caller.userId, systemId, {
      label,
      location,
      attributes: input.attributes as HomeItemAttribute[],
      partId: (input.part_id as number | null) ?? null,
      via: caller.via,
    });
    const state = await itemState(id);
    return {
      text: `Einzelteil „${label}“${location ? ` (${location})` : ""} an „${String(input.system_name)}“ angelegt.`,
      data: { systemId, itemId: id, label, location, attributes: state!.attributes, partId: state!.partId },
      route: `/haus/anlagen/${systemId}`,
      change: { kind: "item", targetId: id, previous: null, result: { systemId, updatedAt: state!.updatedAt } },
    };
  },
};

/** The fields of an item that a change touches, as stored. */
export function itemFields(state: NonNullable<Awaited<ReturnType<typeof itemState>>>) {
  return { label: state.label, location: state.location, attributes: state.attributes, partId: state.partId };
}

export const updateItemTool: SharedWriteTool = {
  name: "update_item",
  title: "Einzelteil ändern",
  description:
    "Changes an item in place. Only the fields given change. attributes are merged by key: a value replaces the attribute of that key, an empty value removes it. part sets the spare part it takes; an empty text removes it. system narrows the search when the item's name is on several systems.",
  summary: "Propose changing an item in place (label, location, attributes merged by key, spare part); system narrows the item's name.",
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      item: { ...REF, description: "label or id of the item" },
      system: { ...REF, description: "name or id of its system, when the label is on several" },
      label: { type: "string" },
      location: { type: "string" },
      attributes: { ...ATTRIBUTES_SCHEMA, description: "attributes to set; an empty value removes that key" },
      part: { ...REF, description: "name, part number or id of the spare part it takes; \"\" removes it" },
    },
    required: ["item"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const systemArg = optionalRef(args, "system");
    const system = systemArg === undefined ? undefined : await systemRef(caller, systemArg);
    const item = await entryRef(caller, "item", ref(args, "item"), system?.id);
    const state = (await itemState(item.id))!;
    const before = itemFields(state);
    const patch: { label?: string; location?: string | null; attributes?: HomeItemAttribute[]; partId?: number | null } = {};
    const label = patchText(args, "label", 200);
    if (label === null) throw new ToolInputError("label cannot be cleared.");
    if (label !== undefined && label !== before.label) patch.label = label;
    const location = patchText(args, "location", 500);
    if (location !== undefined && location !== before.location) patch.location = location;
    const given = keyValues(args, "attributes");
    if (given) {
      const merged = before.attributes.map((a) => ({ ...a }));
      for (const g of given) {
        const at = merged.findIndex((a) => fold(a.key) === fold(g.key));
        if (g.value === "") {
          if (at >= 0) merged.splice(at, 1);
        } else if (at >= 0) merged[at] = { key: merged[at]!.key, value: g.value };
        else merged.push({ key: g.key, value: g.value });
      }
      const normalized = normalizeAttributes(merged);
      if (!sameValue(normalized, before.attributes)) patch.attributes = normalized;
    }
    let partName: string | null = null;
    if ("part" in args) {
      const partArg = optionalRef(args, "part");
      const part = partArg === undefined ? null : await partRef(caller, partArg);
      partName = part?.name ?? null;
      if ((part?.id ?? null) !== before.partId) patch.partId = part?.id ?? null;
    }
    if (Object.keys(patch).length === 0) throw new ToolInputError(`Nothing to change on „${item.name}“: give a field with a new value.`);
    const changes: string[] = [];
    if (patch.label !== undefined) changes.push(`Bezeichnung „${patch.label}“`);
    if (patch.location !== undefined) changes.push(`Ort ${shown(patch.location)}`);
    if (patch.attributes !== undefined) changes.push(`Angaben ${patch.attributes.length ? attributesText(patch.attributes) : "leer"}`);
    if (patch.partId !== undefined) changes.push(patch.partId === null ? "ohne Ersatzteil" : `Ersatzteil „${partName}“`);
    return {
      summary: `Einzelteil „${item.name}“ von „${item.systemName}“ ändern: ${sentenceOf(changes)}.`,
      input: { item_id: item.id, system_id: item.systemId, system_name: item.systemName, label: item.name, patch },
    };
  },
  async apply(caller, input) {
    const id = Number(input.item_id);
    const systemId = Number(input.system_id);
    const patch = input.patch as Record<string, unknown>;
    const before = await itemState(id);
    if (!before || before.systemId !== systemId) throw new ToolInputError("The item is gone. Nothing was written.");
    await updateItem(caller.userId, systemId, id, { ...patch, via: caller.via });
    const after = (await itemState(id))!;
    const keys = Object.keys(patch);
    return {
      text: `Einzelteil „${after.label}“ von „${String(input.system_name)}“ geändert.`,
      data: { itemId: id, systemId, ...itemFields(after) },
      route: `/haus/anlagen/${systemId}`,
      change: {
        kind: "item",
        targetId: id,
        previous: { fields: pick(itemFields(before), keys) },
        result: { systemId, fields: pick(itemFields(after), keys), updatedAt: after.updatedAt },
      },
    };
  },
};

// ── attach_photo ────────────────────────────────────────────────────────────

/** The bytes of a base64 image (a `data:` prefix is allowed), or a readable refusal. */
export function decodePhoto(raw: string): Buffer {
  const b64 = raw.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  const estimate = Math.floor((b64.length * 3) / 4);
  if (estimate > MAX_TOOL_PHOTO_BYTES) {
    throw new ToolInputError(`The photo is larger than ${MAX_TOOL_PHOTO_BYTES / 1024 / 1024} MB; send it smaller. Nothing was written.`);
  }
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ToolInputError("image_base64 is not base64. Nothing was written.");
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length === 0) throw new ToolInputError("image_base64 is empty. Nothing was written.");
  return bytes;
}

/** What the server loads from a source_url: https only, public hosts, size-capped, and it must look like an image. */
export async function loadPhotoFromUrl(
  url: string,
  opts: Parameters<typeof fetchSharedFile>[1] = {},
): Promise<Buffer> {
  let file;
  try {
    file = await fetchSharedFile(url, { accept: "image/*", maxBytes: MAX_TOOL_PHOTO_BYTES, ...opts });
  } catch (err) {
    if (err instanceof PageFetchError) throw new ToolInputError(`source_url: ${err.message}. Nothing was written.`);
    throw err;
  }
  const type = (file.contentType ?? "").split(";")[0].trim().toLowerCase();
  if (type && !type.startsWith("image/") && type !== "application/octet-stream") {
    throw new ToolInputError(`source_url does not point to an image (${type}). Nothing was written.`);
  }
  if (file.bytes.length === 0) throw new ToolInputError("source_url returned an empty file. Nothing was written.");
  return file.bytes;
}

type PhotoTarget = "system" | "guide" | "item" | "part" | "note";

export const attachPhotoTool: SharedWriteTool = {
  name: "attach_photo",
  title: "Foto anhängen",
  description:
    `Attaches a photo to a system, a guide, an item, a note or a spare part, the way the app's upload does: shrunk, turned upright, without location or other metadata; at most ${MAX_TOOL_PHOTO_BYTES / 1024 / 1024} MB. With insert_into_guide (target_kind guide) the photo is also appended to the guide as ![caption](media:<id>), as a new version.`,
  scope: "home:write",
  permissions: HOME_WRITE,
  inputSchema: {
    type: "object",
    properties: {
      target_kind: { type: "string", enum: ["system", "guide", "item", "part", "note"] },
      target: { ...REF, description: "name or id of the system, guide title, item label, note text or part" },
      system: { ...REF, description: "the system, when a guide, item or note name is on several" },
      image_base64: { type: "string", description: "the image file, base64; give this or source_url" },
      source_url: { type: "string", description: "https address the server loads the image from instead (public hosts only, same size limit); give this or image_base64" },
      mime_type: { type: "string", enum: [...PHOTO_MIME_TYPES], description: "required with image_base64; with source_url optional" },
      caption: { type: "string" },
      insert_into_guide: { type: "boolean", description: "only with target_kind guide" },
    },
    required: ["target_kind", "target"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const kind = required(args, "target_kind", 10) as PhotoTarget;
    if (!["system", "guide", "item", "part", "note"].includes(kind)) {
      throw new ToolInputError("target_kind must be one of system, guide, item, part, note.");
    }
    const sourceUrl = text(args, "source_url", 2000);
    if (sourceUrl && args.image_base64 !== undefined) {
      throw new ToolInputError("Give either image_base64 or source_url, not both.");
    }
    let raw: string;
    if (sourceUrl) {
      if (args.mime_type !== undefined) {
        const m = String(args.mime_type).toLowerCase();
        if (!(PHOTO_MIME_TYPES as readonly string[]).includes(m)) {
          throw new ToolInputError(`mime_type must be one of ${PHOTO_MIME_TYPES.join(", ")}.`);
        }
      }
      raw = (await loadPhotoFromUrl(sourceUrl)).toString("base64");
    } else {
      const mime = required(args, "mime_type", 40).toLowerCase();
      if (!(PHOTO_MIME_TYPES as readonly string[]).includes(mime)) {
        throw new ToolInputError(`mime_type must be one of ${PHOTO_MIME_TYPES.join(", ")}.`);
      }
      if (typeof args.image_base64 !== "string") throw new ToolInputError("Give image_base64 or source_url.");
      raw = args.image_base64;
      decodePhoto(raw);
    }
    const caption = text(args, "caption", 500) ?? null;
    const insert = bool(args, "insert_into_guide") ?? false;
    if (insert && kind !== "guide") throw new ToolInputError("insert_into_guide works only with target_kind guide.");

    let systemId: number | null = null;
    let targetId: number;
    let where: string;
    if (kind === "part") {
      const p = await partRef(caller, ref(args, "target"));
      targetId = p.id;
      where = `Ersatzteil „${p.name}“`;
    } else if (kind === "system") {
      const s = await systemRef(caller, ref(args, "target"));
      systemId = targetId = s.id;
      where = `Anlage „${s.name}“`;
    } else {
      const systemArg = optionalRef(args, "system");
      const system = systemArg === undefined ? undefined : await systemRef(caller, systemArg);
      const e = await entryRef(caller, kind, ref(args, "target"), system?.id);
      systemId = e.systemId;
      targetId = e.id;
      const what = { guide: "Anleitung", item: "Einzelteil", note: "Notiz" }[kind];
      where = `${what} „${kind === "note" ? e.name.slice(0, 40) : e.name}“ von „${e.systemName}“`;
    }
    return {
      summary: `Foto an ${where} hängen${insert ? " und in die Anleitung einfügen" : ""}.`,
      input: { target_kind: kind, target_id: targetId, system_id: systemId, where, caption, insert, image_base64: raw },
    };
  },
  async apply(caller, input) {
    const kind = input.target_kind as PhotoTarget;
    const targetId = Number(input.target_id);
    const systemId = input.system_id === null ? null : Number(input.system_id);
    const caption = (input.caption as string | null) ?? null;
    const bytes = decodePhoto(String(input.image_base64));
    const media = kind === "part"
      ? await uploadPartMedia(caller.userId, targetId, { caption, bytes, via: caller.via })
      : await uploadMedia(caller.userId, systemId!, { targetKind: kind, targetId, caption, bytes, via: caller.via });
    let previous: Record<string, unknown> | null = null;
    const result: Record<string, unknown> = { systemId, partId: kind === "part" ? targetId : null };
    if (input.insert) {
      const guide = (await guideStamp(targetId))!;
      const alt = (caption ?? "").replace(/[[\]\n]/g, " ").trim();
      const line = `![${alt}](media:${media.id})`;
      const body = guide.body.trim() ? `${guide.body.trimEnd()}\n\n${line}` : line;
      await updateGuide(caller.userId, systemId!, targetId, { body, via: caller.via });
      previous = { guideId: targetId, body: guide.body };
      result.guideId = targetId;
      result.guideUpdatedAt = (await guideStamp(targetId))!.updatedAt;
    }
    const where = String(input.where);
    return {
      text: `Foto an ${where} gehängt${input.insert ? " und in die Anleitung eingefügt" : ""}.`,
      data: { mediaId: media.id, targetKind: kind, targetId, width: media.width, height: media.height, insertedIntoGuide: !!input.insert },
      route: systemId !== null ? `/haus/anlagen/${systemId}` : `/haus/ersatzteile/${targetId}`,
      change: { kind: "media", targetId: media.id, previous, result },
    };
  },
};

/** The tools the assistant proposes (attach_photo stays with MCP: a chat hands over no image bytes). */
export const HOME_SHARED_WRITE_TOOLS: readonly SharedWriteTool[] = [
  createGuideTool,
  updateHomeSystemTool,
  updatePartTool,
  addItemTool,
  updateItemTool,
];

export const HOME_MCP_WRITE_TOOLS: readonly SharedWriteTool[] = [...HOME_SHARED_WRITE_TOOLS, attachPhotoTool];

export type { AppliedWrite, Args, PlannedWrite };
