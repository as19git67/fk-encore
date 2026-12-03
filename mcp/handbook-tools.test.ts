/**
 * The second set of MCP tools (documentation/plans/haus-anlagen.md, "Tools
 * (second set)"): what moving a whole maintenance handbook in needs — a
 * further guide, the data of a system, a spare part with its systems, items
 * in place, a measuring point and photos. Per tool: it works, an unclear
 * name writes nothing, the scope is needed, another household's objects
 * stay not found, and undo puts the state before back. Every system, part,
 * value and photo here is invented; the photos are drawn, not taken.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const PERMS = vi.hoisted(() => new Map<number, string[]>());
vi.mock("~encore/auth", () => ({ getAuthData: vi.fn() }));
vi.mock("~encore/clients", () => ({ home: {}, meter: {} }));
vi.mock("../user/user.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../user/user.service")>()),
  getPermissionsForUser: async (id: number) => PERMS.get(id) ?? [],
}));

import { eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { groupMembers, groups, homeMedia, mcpChanges, meters, users } from "../db/schema";
import {
  createGuide,
  createItem,
  createSystem,
  getSystemDetail,
  listGuideRevisions,
  updateItem,
  updateSystem,
} from "../home/systems.service";
import { createPart, getPartDetail, updatePart } from "../home/parts.service";
import { mediaFilePath } from "../home/media-store";
import { MAX_TOOL_PHOTO_BYTES } from "../home/tools";
import { getMeterDetail } from "../meter/meter.service";
import { addReading } from "../meter/readings.service";
import { setHousehold } from "../meter/household.service";
import { HOME_WRITE_DEFINITIONS } from "../assistant/tools/home";
import { handleBody } from "./protocol";
import { listChanges, undoChange } from "./changes.service";
import { createToken, resolveToken, type McpCaller } from "./tokens.service";

const HOME = ["module.home", "home.view", "home.manage"];
const METERS = ["module.meters", "meters.view", "meters.read_entry", "meters.manage"];
const WRITE = ["home:read", "home:write"];
const userIds: number[] = [];
const groupIds: number[] = [];
let mediaDir: string;

async function user(label: string, permissions: string[]): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `mcp2-${label}-${Date.now()}-${Math.random()}@beispiel.test`, name: `Tester ${label}`, password_hash: "x" })
    .returning({ id: users.id });
  userIds.push(row!.id);
  PERMS.set(row!.id, permissions);
  return row!.id;
}

/** A household of its own for `userId`, as the app sets it up. */
async function household(userId: number): Promise<number> {
  const [row] = await db
    .insert(groups)
    .values({ slug: `mcp2-${Date.now()}-${Math.random()}`, name: "Familie" })
    .returning({ id: groups.id });
  groupIds.push(row!.id);
  await db.insert(groupMembers).values({ group_id: row!.id, user_id: userId, role: "owner" });
  await setHousehold(userId, row!.id);
  return row!.id;
}

async function cleanup(): Promise<void> {
  if (userIds.length) {
    await db.execute(sql`DELETE FROM meters WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
    await db.execute(sql`DELETE FROM home_systems WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
    // A part's photos have no system to go with; they go first, or the nightly sweep of another test finds them.
    await db.execute(sql`DELETE FROM home_media WHERE target_kind = 'part' AND target_id IN (
      SELECT id FROM home_parts WHERE owner_user_id IN (${sql.join(userIds, sql`, `)}))`);
    await db.execute(sql`DELETE FROM home_parts WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
    await db.delete(users).where(inArray(users.id, userIds));
    userIds.length = 0;
  }
  if (groupIds.length) {
    await db.delete(groups).where(inArray(groups.id, groupIds));
    groupIds.length = 0;
  }
}

async function callerWith(userId: number, scopes: string[]): Promise<McpCaller> {
  const { token } = await createToken(userId, { name: "Chat-App", scopes });
  return (await resolveToken(token))!;
}

let nextId = 1;
async function call(caller: McpCaller, name: string, args: Record<string, unknown>) {
  const res = (await handleBody(caller, {
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name, arguments: args },
  })) as { result: { isError: boolean; content: { text: string }[]; structuredContent?: { message: string; data: any } } };
  const { structuredContent: out, content, isError } = res.result;
  return { error: isError, text: out?.message ?? content[0]!.text, data: out?.data };
}

async function changeCount(userId: number): Promise<number> {
  return (await db.select().from(mcpChanges).where(eq(mcpChanges.user_id, userId))).length;
}

async function undoLatest(userId: number): Promise<void> {
  const [change] = await listChanges(userId);
  await undoChange(userId, PERMS.get(userId)!, change!.id);
}

/** A drawn JPEG carrying a camera and a position in its EXIF. */
async function photoWithPosition(): Promise<Buffer> {
  return await sharp({ create: { width: 2400, height: 1600, channels: 3, background: "#6b7d8f" } })
    .jpeg()
    .withExif({
      IFD0: { Make: "Beispielkamera" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "10/1 20/1 30/1", GPSLongitudeRef: "E", GPSLongitude: "1/1 2/1 3/1" },
    })
    .toBuffer();
}

let owner = 0;
let stranger = 0;

beforeEach(async () => {
  await cleanup();
  mediaDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-media-"));
  vi.stubEnv("HOME_MEDIA_DIR", mediaDir);
  owner = await user("owner", [...HOME, ...METERS]);
  stranger = await user("stranger", [...HOME, ...METERS]);
  await household(owner);
  await household(stranger);
});

afterEach(async () => {
  await fs.rm(mediaDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

afterAll(cleanup);

describe("the second set in the tool list", () => {
  it("lists the new tools by scope; create_meter only with meters:manage", async () => {
    const list = async (scopes: string[]) =>
      ((await handleBody(await callerWith(owner, scopes), { jsonrpc: "2.0", id: 1, method: "tools/list" })) as any)
        .result.tools.map((t: { name: string }) => t.name) as string[];
    const home = await list(WRITE);
    for (const name of ["create_guide", "update_home_system", "update_part", "add_item", "update_item", "attach_photo"]) {
      expect(home).toContain(name);
    }
    expect(home).not.toContain("create_meter");
    expect(await list(["meters:manage"])).toEqual(["create_meter"]);
  });

  it("refuses each new home tool without home:write, and writes nothing", async () => {
    await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation" });
    const reader = await callerWith(owner, ["home:read", "meters:read"]);
    const tries: [string, Record<string, unknown>][] = [
      ["create_guide", { system: "Lüftung", title: "Filter" }],
      ["update_home_system", { system: "Lüftung", model: "X" }],
      ["update_part", { part: "x", notes: "y" }],
      ["add_item", { system: "Lüftung", label: "Filter" }],
      ["update_item", { item: "Filter", label: "y" }],
      ["attach_photo", { target_kind: "system", target: "Lüftung", image_base64: "AAAA", mime_type: "image/jpeg" }],
      ["create_meter", { name: "Druck", kind: "level", unit: "bar" }],
    ];
    for (const [name, args] of tries) {
      const res = await call(reader, name, args);
      expect(res.error, name).toBe(true);
      expect(res.text, name).toMatch(/may not use .*(home:write|meters:manage)/);
    }
    expect(await changeCount(owner)).toBe(0);
  });
});

describe("create_guide and append_to_guide", () => {
  it("adds a further guide by the system's name, marked with the client, and undo removes it", async () => {
    const { id } = await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation", location: "Dachboden" });
    await createGuide(owner, id, { title: "Anleitung", body: "Läuft im Dauerbetrieb." });
    const caller = await callerWith(owner, WRITE);
    const res = await call(caller, "create_guide", { system: "Lüftung", title: "Filter wechseln", markdown: "1. Gerät ausschalten.\n2. Filter tauschen." });
    expect(res.error).toBe(false);
    expect(res.text).toBe("Anleitung „Filter wechseln“ an „Lüftungsanlage“ angelegt.");
    let guides = (await getSystemDetail(owner, id)).guides;
    expect(guides.map((g) => g.title)).toEqual(["Anleitung", "Filter wechseln"]);
    expect(guides[1]).toMatchObject({ body: "1. Gerät ausschalten.\n2. Filter tauschen.", updatedVia: "Chat-App" });

    const twice = await call(caller, "create_guide", { system: id, title: "filter wechseln" });
    expect(twice.error).toBe(true);
    expect(twice.text).toContain("append_to_guide");

    await undoLatest(owner);
    guides = (await getSystemDetail(owner, id)).guides;
    expect(guides.map((g) => g.title)).toEqual(["Anleitung"]);
  });

  it("writes nothing when the system's name fits two, and keeps another household's systems not found", async () => {
    await createSystem(owner, { name: "Perlatoren", category: "sanitary", location: "Bad" });
    await createSystem(owner, { name: "Perlatoren", category: "sanitary", location: "Küche" });
    const { id: foreign } = await createSystem(stranger, { name: "Fremde Anlage", category: "other" });
    const caller = await callerWith(owner, WRITE);
    const unclear = await call(caller, "create_guide", { system: "Perlatoren", title: "Entkalken" });
    expect(unclear.error).toBe(true);
    expect(unclear.text).toMatch(/fits 2 systems.*Nothing was written/);
    const other = await call(caller, "create_guide", { system: foreign, title: "Entkalken" });
    expect(other.error).toBe(true);
    expect(other.text).toContain("not found");
    expect((await getSystemDetail(stranger, foreign)).guides).toEqual([]);
    expect(await changeCount(owner)).toBe(0);
  });

  it("append_to_guide gives a system without a guide its first one, and undo takes it away", async () => {
    const { id } = await createSystem(owner, { name: "Gartenpumpe", category: "garden" });
    const caller = await callerWith(owner, WRITE);
    const res = await call(caller, "append_to_guide", { system: "Gartenpumpe", markdown: "Im Herbst entleeren." });
    expect(res.error).toBe(false);
    expect(res.text).toBe("Erste Anleitung „Anleitung“ an „Gartenpumpe“ angelegt.");
    const [guide] = (await getSystemDetail(owner, id)).guides;
    expect(guide).toMatchObject({ title: "Anleitung", body: "Im Herbst entleeren.", updatedVia: "Chat-App" });
    await undoLatest(owner);
    expect((await getSystemDetail(owner, id)).guides).toEqual([]);
  });
});

describe("update_home_system", () => {
  it("changes only the given fields, and undo puts them back unless changed since", async () => {
    const { id } = await createSystem(owner, { name: "Enthärtungsanlage", category: "water", location: "Keller", model: "Alt 1" });
    const caller = await callerWith(owner, WRITE);
    const res = await call(caller, "update_home_system", { system: "Enthärtung", manufacturer: "Musterwerk", model: "Aqua 20", installed_on: "2024-03-15" });
    expect(res.error).toBe(false);
    expect(res.text).toContain("Hersteller „Musterwerk“");
    let d = await getSystemDetail(owner, id);
    expect(d).toMatchObject({ name: "Enthärtungsanlage", location: "Keller", manufacturer: "Musterwerk", model: "Aqua 20", installedOn: "2024-03-15", updatedVia: "Chat-App" });

    // A later note does not block the undo: only the fields it changed count.
    await createItem(owner, id, { label: "Salzbehälter" });
    await undoLatest(owner);
    d = await getSystemDetail(owner, id);
    expect(d).toMatchObject({ manufacturer: null, model: "Alt 1", installedOn: null, updatedVia: null });

    await call(caller, "update_home_system", { system: id, model: "Aqua 30" });
    await updateSystem(owner, id, { model: "Aqua 40" });
    const [later] = await listChanges(owner);
    await expect(undoChange(owner, PERMS.get(owner)!, later!.id)).rejects.toThrow(/changed since/);
    expect((await getSystemDetail(owner, id)).model).toBe("Aqua 40");

    const future = await call(caller, "update_home_system", { system: id, installed_on: "2999-01-01" });
    expect(future.error).toBe(true);
    expect((await call(caller, "update_home_system", { system: id, name: "" })).error).toBe(true);
  });

  it("writes nothing for an unclear name or another household's system", async () => {
    await createSystem(owner, { name: "Heizkörper", category: "heating", location: "Bad" });
    await createSystem(owner, { name: "Heizkörper", category: "heating", location: "Flur" });
    const { id: foreign } = await createSystem(stranger, { name: "Fremde Anlage", category: "other" });
    const caller = await callerWith(owner, WRITE);
    expect((await call(caller, "update_home_system", { system: "Heizkörper", model: "X" })).error).toBe(true);
    const other = await call(caller, "update_home_system", { system: foreign, model: "X" });
    expect(other.text).toContain("not found");
    expect((await getSystemDetail(stranger, foreign)).model).toBeNull();
    expect(await changeCount(owner)).toBe(0);
  });
});

describe("update_part", () => {
  it("changes fields and fitted systems, and undo puts both back", async () => {
    const { id: vent } = await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation" });
    const { id: hood } = await createSystem(owner, { name: "Dunstabzugshaube", category: "other", location: "Küche" });
    const { id } = await createPart(owner, { name: "Luftfilter G4", storageLocation: "Keller, Regal 2", stock: 3 });
    const caller = await callerWith(owner, WRITE);
    await call(caller, "update_part", { part: "Luftfilter", systems_add: ["Lüftungsanlage"] });
    const res = await call(caller, "update_part", {
      part: "Luftfilter G4",
      storage_location: "Keller, Regal 3",
      ean: "0000000000017",
      systems_add: ["Dunstabzug"],
      systems_remove: ["Lüftungsanlage"],
    });
    expect(res.error).toBe(false);
    let part = await getPartDetail(owner, id);
    expect(part).toMatchObject({ storageLocation: "Keller, Regal 3", ean: "0000000000017", updatedVia: "Chat-App", stock: 3 });
    expect(part.systems.map((s) => s.id)).toEqual([hood]);

    await undoLatest(owner);
    part = await getPartDetail(owner, id);
    expect(part).toMatchObject({ storageLocation: "Keller, Regal 2", ean: null });
    expect(part.systems.map((s) => s.id)).toEqual([vent]);

    const bad = await call(caller, "update_part", { part: id, ean: "12" });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain("Nothing was written");
  });

  it("refuses an undo after a later edit, an unclear name and another household's part", async () => {
    const { id } = await createPart(owner, { name: "Dichtung 1/2 Zoll", stock: 4 });
    await createPart(owner, { name: "Dichtung 3/4 Zoll", stock: 2 });
    const { id: foreign } = await createPart(stranger, { name: "Fremdes Teil" });
    const caller = await callerWith(owner, WRITE);
    await call(caller, "update_part", { part: id, notes: "für den Gartenhahn" });
    await updatePart(owner, id, { notes: "für die Waschmaschine" });
    const [change] = await listChanges(owner);
    await expect(undoChange(owner, PERMS.get(owner)!, change!.id)).rejects.toThrow(/changed since/);

    const before = await changeCount(owner);
    expect((await call(caller, "update_part", { part: "Dichtung", notes: "x" })).text).toMatch(/fits 2 parts/);
    expect((await call(caller, "update_part", { part: foreign, notes: "x" })).text).toContain("not found");
    expect((await getPartDetail(stranger, foreign)).notes).toBeNull();
    expect(await changeCount(owner)).toBe(before);
  });
});

describe("add_item and update_item", () => {
  it("adds an item with attributes and its spare part, merges attributes on update, and undoes both", async () => {
    const { id } = await createSystem(owner, { name: "Perlatoren", category: "sanitary" });
    const { id: partId } = await createPart(owner, { name: "Perlator M24x1", stock: 2 });
    const caller = await callerWith(owner, WRITE);
    const add = await call(caller, "add_item", {
      system: "Perlatoren",
      label: "Perlator",
      location: "Küche",
      attributes: [{ key: "Gewinde", value: "M24x1" }, { key: "Schlüsselweite", value: "22" }],
      part: "Perlator M24x1",
    });
    expect(add.error).toBe(false);
    let [item] = (await getSystemDetail(owner, id)).items;
    expect(item).toMatchObject({ label: "Perlator", location: "Küche", partId, createdVia: "Chat-App" });
    expect(item!.attributes).toEqual([{ key: "Gewinde", value: "M24x1" }, { key: "Schlüsselweite", value: "22" }]);
    // Fitted to the system as well, like in the app.
    expect((await getSystemDetail(owner, id)).parts.map((p) => p.id)).toEqual([partId]);

    const upd = await call(caller, "update_item", {
      item: "Perlator Küche",
      attributes: [{ key: "schlüsselweite", value: "24" }, { key: "Gewinde", value: "" }, { key: "Material", value: "Messing" }],
    });
    expect(upd.error).toBe(false);
    [item] = (await getSystemDetail(owner, id)).items;
    expect(item!.attributes).toEqual([{ key: "Schlüsselweite", value: "24" }, { key: "Material", value: "Messing" }]);
    expect(item!.updatedVia).toBe("Chat-App");

    await undoLatest(owner);
    [item] = (await getSystemDetail(owner, id)).items;
    expect(item!.attributes).toEqual([{ key: "Gewinde", value: "M24x1" }, { key: "Schlüsselweite", value: "22" }]);

    // The item was changed after it was made, so taking it away is refused…
    const created = (await listChanges(owner)).find((c) => c.tool === "add_item")!;
    await expect(undoChange(owner, PERMS.get(owner)!, created.id)).rejects.toThrow(/changed since/);
    // …while a fresh one goes.
    await call(caller, "add_item", { system: id, label: "Perlator", location: "Bad" });
    await undoLatest(owner);
    expect((await getSystemDetail(owner, id)).items.map((i) => i.location)).toEqual(["Küche"]);
  });

  it("writes nothing when an item's label is on two systems, until the system narrows it", async () => {
    const { id: kitchen } = await createSystem(owner, { name: "Küchenarmatur", category: "sanitary" });
    const { id: bath } = await createSystem(owner, { name: "Badarmatur", category: "sanitary" });
    await createItem(owner, kitchen, { label: "Perlator" });
    const { id: bathItem } = await createItem(owner, bath, { label: "Perlator" });
    const caller = await callerWith(owner, WRITE);
    const unclear = await call(caller, "update_item", { item: "Perlator", location: "Waschbecken" });
    expect(unclear.error).toBe(true);
    expect(unclear.text).toMatch(/fits 2 items/);
    expect(await changeCount(owner)).toBe(0);
    const res = await call(caller, "update_item", { item: "Perlator", system: "Badarmatur", location: "Waschbecken" });
    expect(res.error).toBe(false);
    expect((await getSystemDetail(owner, bath)).items.find((i) => i.id === bathItem)!.location).toBe("Waschbecken");
    expect((await getSystemDetail(owner, kitchen)).items[0]!.location).toBeNull();

    // A later edit in the app blocks the undo.
    await updateItem(owner, bath, bathItem, { location: "Wanne" });
    const [change] = await listChanges(owner);
    await expect(undoChange(owner, PERMS.get(owner)!, change!.id)).rejects.toThrow(/changed since/);
  });

  it("keeps another household's systems and items not found", async () => {
    const { id: foreign } = await createSystem(stranger, { name: "Fremde Anlage", category: "other" });
    const { id: foreignItem } = await createItem(stranger, foreign, { label: "Fremdes Teil" });
    const caller = await callerWith(owner, WRITE);
    expect((await call(caller, "add_item", { system: foreign, label: "x" })).text).toContain("not found");
    expect((await call(caller, "update_item", { item: foreignItem, label: "x" })).text).toContain("not found");
    expect((await getSystemDetail(stranger, foreign)).items.map((i) => i.label)).toEqual(["Fremdes Teil"]);
    expect(await changeCount(owner)).toBe(0);
  });
});

describe("create_meter", () => {
  it("creates a level with its target range, linked to the system, in the household; undo removes it until it has readings", async () => {
    const { id: softener } = await createSystem(owner, { name: "Enthärtungsanlage", category: "water", location: "Keller" });
    const caller = await callerWith(owner, ["meters:manage"]);
    const res = await call(caller, "create_meter", {
      name: "Wasserhärte nach Enthärtung",
      kind: "level",
      unit: "°dH",
      system: "Enthärtung",
      target_min: 3,
      target_max: 6,
    });
    expect(res.error).toBe(false);
    expect(res.text).toBe("Messpunkt „Wasserhärte nach Enthärtung“ (°dH) angelegt, verknüpft mit „Enthärtungsanlage“.");
    const meter = await getMeterDetail(owner, res.data.meterId);
    expect(meter).toMatchObject({ kind: "level", unit: "°dH", targetMin: 3, targetMax: 6, homeSystemId: softener, household: true, createdVia: "Chat-App", type: "other" });

    const twice = await call(caller, "create_meter", { name: "wasserhärte nach enthärtung", kind: "level", unit: "°dH" });
    expect(twice.error).toBe(true);
    await undoLatest(owner);
    expect(await db.select().from(meters).where(eq(meters.id, res.data.meterId))).toHaveLength(0);

    const again = await call(caller, "create_meter", { name: "Anlagendruck Fußbodenheizung", kind: "level", unit: "bar", target_min: 1, target_max: 2 });
    await addReading(owner, again.data.meterId, { value: 1.4 });
    const [change] = await listChanges(owner);
    await expect(undoChange(owner, PERMS.get(owner)!, change!.id)).rejects.toThrow(/readings since/);
  });

  it("refuses a target on a counter, an unclear or foreign system, and linking without the house permission", async () => {
    await createSystem(owner, { name: "Heizkreis", category: "heating", location: "EG" });
    await createSystem(owner, { name: "Heizkreis", category: "heating", location: "OG" });
    const { id: foreign } = await createSystem(stranger, { name: "Fremde Anlage", category: "other" });
    const caller = await callerWith(owner, ["meters:manage"]);
    expect((await call(caller, "create_meter", { name: "Strom", kind: "counter", unit: "kWh", target_min: 1 })).text).toContain("Only a level");
    expect((await call(caller, "create_meter", { name: "Druck", kind: "level", unit: "bar", system: "Heizkreis" })).text).toMatch(/fits 2 systems/);
    expect((await call(caller, "create_meter", { name: "Druck", kind: "level", unit: "bar", system: foreign })).text).toContain("not found");
    const meterOnly = await user("meters", METERS);
    const noHouse = await call(await callerWith(meterOnly, ["meters:manage"]), "create_meter", { name: "Druck", kind: "level", unit: "bar", system: "Heizkreis" });
    expect(noHouse.text).toContain("home.view");
    const rows = await db.select().from(meters).where(inArray(meters.owner_user_id, [owner, meterOnly]));
    expect(rows).toHaveLength(0);
  });
});

describe("attach_photo", () => {
  it("stores a photo like an upload, without its location, and puts it into the guide as a new version", async () => {
    const { id } = await createSystem(owner, { name: "Duschablauf", category: "sanitary", location: "Bad" });
    const { id: guideId } = await createGuide(owner, id, { title: "Reinigen", body: "1. Abdeckung abnehmen." });
    const input = await photoWithPosition();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const caller = await callerWith(owner, WRITE);
    const res = await call(caller, "attach_photo", {
      target_kind: "guide",
      target: "Reinigen",
      image_base64: input.toString("base64"),
      mime_type: "image/jpeg",
      caption: "Abdeckung [offen]",
      insert_into_guide: true,
    });
    expect(res.error).toBe(false);
    const mediaId = res.data.mediaId as number;
    const [row] = await db.select().from(homeMedia).where(eq(homeMedia.id, mediaId));
    expect(row).toMatchObject({ target_kind: "guide", target_id: guideId, system_id: id, created_via: "Chat-App", width: 2048 });
    const stored = await sharp(await fs.readFile(mediaFilePath(row!.object_key, "full"))).metadata();
    expect(stored.exif).toBeUndefined();

    const guide = (await getSystemDetail(owner, id)).guides[0]!;
    expect(guide.body).toBe(`1. Abdeckung abnehmen.\n\n![Abdeckung  offen](media:${mediaId})`);
    expect((await listGuideRevisions(owner, id, guideId))[0]!.body).toBe("1. Abdeckung abnehmen.");

    await undoLatest(owner);
    expect((await getSystemDetail(owner, id)).guides[0]!.body).toBe("1. Abdeckung abnehmen.");
    expect(await db.select().from(homeMedia).where(eq(homeMedia.id, mediaId))).toHaveLength(0);
  });

  it("attaches to a part, and refuses a photo that is too large, an unclear target and another household's", async () => {
    const { id: partId } = await createPart(owner, { name: "Brausekopf" });
    await createSystem(owner, { name: "Heizkörper", category: "heating", location: "Bad" });
    await createSystem(owner, { name: "Heizkörper", category: "heating", location: "Flur" });
    const { id: foreign } = await createSystem(stranger, { name: "Fremde Anlage", category: "other" });
    const caller = await callerWith(owner, WRITE);
    const photo = (await photoWithPosition()).toString("base64");

    const ok = await call(caller, "attach_photo", { target_kind: "part", target: "Brausekopf", image_base64: photo, mime_type: "image/jpeg" });
    expect(ok.error).toBe(false);
    expect((await getPartDetail(owner, partId)).media).toHaveLength(1);
    const before = await changeCount(owner);

    const huge = "A".repeat(Math.ceil((MAX_TOOL_PHOTO_BYTES * 4) / 3) + 8);
    const tooLarge = await call(caller, "attach_photo", { target_kind: "part", target: partId, image_base64: huge, mime_type: "image/jpeg" });
    expect(tooLarge.error).toBe(true);
    expect(tooLarge.text).toContain("larger than 10 MB");
    expect((await call(caller, "attach_photo", { target_kind: "system", target: "Heizkörper", image_base64: photo, mime_type: "image/jpeg" })).text).toMatch(/fits 2 systems/);
    expect((await call(caller, "attach_photo", { target_kind: "system", target: foreign, image_base64: photo, mime_type: "image/jpeg" })).text).toContain("not found");
    expect((await call(caller, "attach_photo", { target_kind: "part", target: partId, image_base64: photo, mime_type: "image/jpeg", insert_into_guide: true })).error).toBe(true);
    expect(await changeCount(owner)).toBe(before);
    expect((await getPartDetail(owner, partId)).media).toHaveLength(1);
    expect(await db.select().from(homeMedia).where(eq(homeMedia.system_id, foreign))).toHaveLength(0);
  });
});

describe("attach_photo with a source_url", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads the image from a public https address and refuses what is unsafe", async () => {
    const { id: partId } = await createPart(owner, { name: "Dichtung" });
    const caller = await callerWith(owner, WRITE);
    const photo = await photoWithPosition();
    const fetcher = vi.fn(async () => new Response(new Uint8Array(photo), { status: 200, headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", fetcher);

    const ok = await call(caller, "attach_photo", { target_kind: "part", target: "Dichtung", source_url: "https://203.0.113.7/bilder/dichtung.jpg" });
    expect(ok.error).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await getPartDetail(owner, partId)).media).toHaveLength(1);
    const before = await changeCount(owner);

    const refused: [Record<string, unknown>, RegExp][] = [
      [{ source_url: "http://203.0.113.7/a.jpg" }, /https/],
      [{ source_url: "https://127.0.0.1/a.jpg" }, /internen Netz/],
      [{ source_url: "https://169.254.169.254/latest" }, /internen Netz/],
      [{ source_url: "https://[::1]/a.jpg" }, /internen Netz/],
      [{ source_url: "https://nutzer:geheim@203.0.113.7/a.jpg" }, /Zugangsdaten/],
      [{ source_url: "https://203.0.113.7/a.jpg", image_base64: "AAAA", mime_type: "image/jpeg" }, /not both/],
    ];
    for (const [extra, pattern] of refused) {
      const res = await call(caller, "attach_photo", { target_kind: "part", target: partId, ...extra });
      expect(res.error, JSON.stringify(extra)).toBe(true);
      expect(res.text).toMatch(pattern);
    }
    expect(fetcher).toHaveBeenCalledTimes(1);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } })));
    const html = await call(caller, "attach_photo", { target_kind: "part", target: partId, source_url: "https://203.0.113.7/seite" });
    expect(html.error).toBe(true);
    expect(html.text).toContain("does not point to an image");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://10.0.0.5/intern.jpg" } })));
    const bounce = await call(caller, "attach_photo", { target_kind: "part", target: partId, source_url: "https://203.0.113.7/weiter" });
    expect(bounce.error).toBe(true);
    expect(bounce.text).toMatch(/internen Netz/);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(MAX_TOOL_PHOTO_BYTES + 1) } })));
    const big = await call(caller, "attach_photo", { target_kind: "part", target: partId, source_url: "https://203.0.113.7/gross.jpg" });
    expect(big.error).toBe(true);
    expect(big.text).toContain("zu groß");

    expect(await changeCount(owner)).toBe(before);
    expect((await getPartDetail(owner, partId)).media).toHaveLength(1);
  });
});

describe("the same tools in the assistant", () => {
  it("proposes with the plan and applies it as the user, without a client mark", async () => {
    const { id } = await createSystem(owner, { name: "Enthärtungsanlage", category: "water" });
    const def = HOME_WRITE_DEFINITIONS.find((d) => d.name === "create_meter")!;
    const ctx = { user: { userID: String(owner), permissions: PERMS.get(owner)! }, today: "2026-11-30" };
    const prepared = await def.prepare({ name: "Wasserhärte", kind: "level", unit: "°dH", system: "Enthärtung", target_min: 3, target_max: 6 }, ctx);
    expect(prepared.summary).toBe("Messpunkt „Wasserhärte“ (°dH, Ziel 3–6 °dH) anlegen, verknüpft mit „Enthärtungsanlage“.");
    expect(await db.select().from(meters).where(eq(meters.owner_user_id, owner))).toHaveLength(0);
    const done = await def.execute(prepared.arguments, ctx);
    const [row] = await db.select().from(meters).where(eq(meters.owner_user_id, owner));
    expect(row).toMatchObject({ home_system_id: id, created_via: null });
    expect(done.route).toBe(`/zaehler/${row!.id}`);
    // The model sees one type per reference.
    expect(def.parameters.properties.system!.type).toBe("string");
    expect(HOME_WRITE_DEFINITIONS.map((d) => d.name)).not.toContain("attach_photo");
  });
});
