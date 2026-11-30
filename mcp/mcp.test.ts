/**
 * The MCP endpoint of the house (Haus › Anlagen, stage 6): tokens, scopes,
 * names instead of ids, the module's checks through MCP, and undo. Every
 * system, part and note here is invented.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PERMS = vi.hoisted(() => new Map<number, string[]>());
vi.mock("~encore/auth", () => ({ getAuthData: vi.fn() }));
vi.mock("../user/user.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../user/user.service")>()),
  getPermissionsForUser: async (id: number) => PERMS.get(id) ?? [],
}));

import { eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { homeSystemNotes, mcpChanges, meterReadings, personalAccessTokens, users } from "../db/schema";
import { createGuide, createSystem, getSystemDetail, listGuideRevisions, updateGuide } from "../home/systems.service";
import { createPart, getPartDetail, updatePart } from "../home/parts.service";
import { createMeter } from "../meter/meter.service";
import { addReading } from "../meter/readings.service";
import { handleBody } from "./protocol";
import { authenticate } from "./mcp";
import { listChanges, undoChange } from "./changes.service";
import { createToken, hashToken, resolveToken, revokeToken, TOKEN_PREFIX, type McpCaller } from "./tokens.service";

const HOME = ["module.home", "home.view", "home.manage"];
const METERS = ["module.meters", "meters.view", "meters.read_entry"];
const userIds: number[] = [];

async function user(label: string, permissions: string[]): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `mcp-${label}-${Date.now()}-${Math.random()}@beispiel.test`, name: `Tester ${label}`, password_hash: "x" })
    .returning({ id: users.id });
  userIds.push(row!.id);
  PERMS.set(row!.id, permissions);
  return row!.id;
}

async function cleanup(): Promise<void> {
  if (!userIds.length) return;
  await db.execute(sql`DELETE FROM meters WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
  await db.execute(sql`DELETE FROM home_systems WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
  await db.execute(sql`DELETE FROM home_parts WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
  await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
}

async function callerWith(userId: number, scopes: string[]): Promise<McpCaller> {
  const { token } = await createToken(userId, { name: "Sprachassistent", scopes });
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

let owner = 0;

beforeEach(async () => {
  await cleanup();
  owner = await user("owner", [...HOME, ...METERS]);
});

afterAll(cleanup);

describe("personal access tokens", () => {
  it("shows the token once, keeps only its hash and stops it when revoked or expired", async () => {
    const created = await createToken(owner, { name: "Telefon", scopes: ["home:read"], expiresInDays: 30 });
    expect(created.token.startsWith(TOKEN_PREFIX)).toBe(true);
    const [row] = await db.select().from(personalAccessTokens).where(eq(personalAccessTokens.id, created.id));
    expect(row!.token_hash).toBe(hashToken(created.token));
    expect(JSON.stringify(row)).not.toContain(created.token);

    expect((await resolveToken(created.token))?.userId).toBe(owner);
    expect(await resolveToken(`${TOKEN_PREFIX}falsch`)).toBeNull();
    expect(await resolveToken("irgendwas")).toBeNull();

    await db.update(personalAccessTokens).set({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .where(eq(personalAccessTokens.id, created.id));
    expect(await resolveToken(created.token)).toBeNull();

    const other = await createToken(owner, { name: "Laptop", scopes: ["home:read"] });
    await revokeToken(owner, other.id);
    expect(await resolveToken(other.token)).toBeNull();
    await expect(authenticate(other.token)).rejects.toMatchObject({ status: 401 });
    await expect(authenticate(null)).rejects.toMatchObject({ status: 401 });
  });

  it("refuses a scope the user has no permissions for, and an unknown one", async () => {
    const reader = await user("reader", ["module.home", "home.view"]);
    await expect(createToken(reader, { name: "x", scopes: ["home:write"] })).rejects.toThrow(/permissions/);
    await expect(createToken(reader, { name: "x", scopes: ["admin"] })).rejects.toThrow(/unknown scope/);
    await expect(createToken(reader, { name: "x", scopes: [] })).rejects.toThrow(/at least one/);
  });
});

describe("the protocol", () => {
  it("initializes and lists only the tools of the token's scopes", async () => {
    const caller = await callerWith(owner, ["home:read"]);
    const init = (await handleBody(caller, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    })) as any;
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.tools).toBeDefined();
    expect(await handleBody(caller, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();

    const list = (await handleBody(caller, { jsonrpc: "2.0", id: 2, method: "tools/list" })) as any;
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      ["get_home_system", "list_home_systems", "search_home"],
    );
    const unknown = (await handleBody(caller, { jsonrpc: "2.0", id: 3, method: "nope" })) as any;
    expect(unknown.error.code).toBe(-32601);
  });

  it("refuses a write without the scope, and once the permission is taken away", async () => {
    const { id } = await createSystem(owner, { name: "Enthärtungsanlage", category: "water", location: "Keller", groupId: null });
    const reader = await callerWith(owner, ["home:read"]);
    const refused = await call(reader, "add_system_note", { system: "Enthärtung", text: "Salz nachgefüllt" });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("home:write");

    const { token } = await createToken(owner, { name: "Telefon", scopes: ["home:read", "home:write"] });
    // The role goes after the token was made: the next call no longer writes.
    PERMS.set(owner, ["module.home", "home.view"]);
    const res = await call((await resolveToken(token))!, "add_system_note", { system: id, text: "x" });
    expect(res.error).toBe(true);
    expect((await getSystemDetail(owner, id)).notes).toEqual([]);
  });
});

describe("the tools", () => {
  it("writes a note by name, marked with the client, and reads it back", async () => {
    const { id } = await createSystem(owner, { name: "Enthärtungsanlage", category: "water", location: "Keller", groupId: null });
    await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation", groupId: null });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "add_system_note", { system: "enthärtung", text: "Regelventil getauscht", date: "2026-11-02" });
    expect(res.error).toBe(false);
    expect(res.text).toBe("Notiz an „Enthärtungsanlage“ vom 02.11.2026 gespeichert.");
    const detail = await getSystemDetail(owner, id);
    expect(detail.notes[0]).toMatchObject({ body: "Regelventil getauscht", notedOn: "2026-11-02", createdVia: "Sprachassistent" });

    const read = await call(caller, "get_home_system", { system: "Enthärtungsanlage Keller" });
    expect(read.data.notes[0].text).toBe("Regelventil getauscht");

    const future = await call(caller, "add_system_note", { system: id, text: "x", date: "2999-01-01" });
    expect(future.error).toBe(true);
    expect(future.text).toContain("future");
  });

  it("writes nothing when a name fits several systems", async () => {
    await createSystem(owner, { name: "Perlatoren", category: "sanitary", location: "Bad", groupId: null });
    await createSystem(owner, { name: "Perlatoren", category: "sanitary", location: "Küche", groupId: null });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "add_system_note", { system: "Perlatoren", text: "Perlator entkalkt" });
    expect(res.error).toBe(true);
    expect(res.text).toMatch(/fits 2 systems.*Perlatoren \(Bad\).*Perlatoren \(Küche\)/);
    expect(res.text).toContain("Nothing was written");
    const notes = await db.execute(sql`SELECT 1 FROM home_system_notes n JOIN home_systems s ON s.id = n.system_id WHERE s.owner_user_id = ${owner}`);
    expect(notes.rows).toHaveLength(0);

    const exact = await call(caller, "add_system_note", { system: "Perlatoren Küche", text: "Perlator entkalkt" });
    expect(exact.error).toBe(false);
  });

  it("keeps a counter monotonic and the unit of a meter", async () => {
    await createMeter(owner, {
      name: "Wasser Haus",
      type: "water",
      unit: "m³",
      groupId: null,
      device: { installedAt: "2026-01-01T00:00:00.000Z", startValue: 0 },
    } as never);
    const caller = await callerWith(owner, ["meters:read", "meters:read_entry"]);
    const first = await call(caller, "record_reading", { meter: "Wasser", value: 120.5, taken_at: "2026-11-01" });
    expect(first.error).toBe(false);
    const lower = await call(caller, "record_reading", { meter: "Wasser", value: 100, taken_at: "2026-11-05" });
    expect(lower.error).toBe(true);
    expect(lower.text).toContain("120.5");
    const unit = await call(caller, "record_reading", { meter: "Wasser", value: 130, unit: "kWh" });
    expect(unit.error).toBe(true);
    expect(unit.text).toContain("m³");
    const [row] = await db.select().from(meterReadings).where(eq(meterReadings.id, first.data.readingId));
    expect(row).toMatchObject({ source: "mcp", created_via: "Sprachassistent" });
  });

  it("changes a stock and undoes it, but not after a later edit", async () => {
    const { id } = await createPart(owner, { name: "Perlator M24", storageLocation: "Keller, Schublade", stock: 3, groupId: null });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "update_part_stock", { part: "perlator", delta: -1 });
    expect(res.text).toBe("Bestand von „Perlator M24“: 3 → 2.");
    const [change] = await listChanges(owner);
    expect(change).toMatchObject({ tool: "update_part_stock", clientName: "Sprachassistent", route: `/haus/ersatzteile/${id}` });
    await undoChange(owner, PERMS.get(owner)!, change!.id);
    expect((await getPartDetail(owner, id)).stock).toBe(3);
    await expect(undoChange(owner, PERMS.get(owner)!, change!.id)).rejects.toThrow(/already undone/);

    await call(caller, "update_part_stock", { part: id, stock: 0 });
    const [second] = await listChanges(owner);
    await new Promise((r) => setTimeout(r, 5));
    await updatePart(owner, id, { stock: 7 });
    await expect(undoChange(owner, PERMS.get(owner)!, second!.id)).rejects.toThrow(/changed since/);
    expect((await getPartDetail(owner, id)).stock).toBe(7);
  });

  it("appends to a guide as a revision, and undo names who changed it since", async () => {
    const { id } = await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation", groupId: null });
    const { id: guideId } = await createGuide(owner, id, { title: "Filter wechseln", body: "1. Gerät ausschalten." });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "append_to_guide", { system: "Lüftung", markdown: "## Nachtrag\nFilter F7 innen." });
    expect(res.error).toBe(false);
    let guide = (await getSystemDetail(owner, id)).guides[0]!;
    expect(guide.body).toBe("1. Gerät ausschalten.\n\n## Nachtrag\nFilter F7 innen.");
    expect(guide.updatedVia).toBe("Sprachassistent");

    const [change] = await listChanges(owner);
    await undoChange(owner, PERMS.get(owner)!, change!.id);
    guide = (await getSystemDetail(owner, id)).guides[0]!;
    expect(guide.body).toBe("1. Gerät ausschalten.");
    expect(guide.updatedVia).toBeNull();
    expect((await listGuideRevisions(owner, id, guideId))[0]!.editedVia).toBe("Sprachassistent");

    await call(caller, "append_to_guide", { system: id, guide: "Filter", markdown: "Noch ein Satz." });
    const [again] = await listChanges(owner);
    await new Promise((r) => setTimeout(r, 5));
    await updateGuide(owner, id, guideId, { body: "Neu geschrieben." });
    await expect(undoChange(owner, PERMS.get(owner)!, again!.id)).rejects.toThrow(/changed since by Tester owner/);
  });

  it("creates a system with its first guide, refuses a duplicate, and undo removes it", async () => {
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "create_home_system", { name: "Regenwasserzisterne", category: "garden", location: "Garten" });
    expect(res.error).toBe(false);
    const detail = await getSystemDetail(owner, res.data.systemId);
    expect(detail).toMatchObject({ createdVia: "Sprachassistent" });
    expect(detail.guides.map((g) => g.title)).toEqual(["Anleitung"]);
    const twice = await call(caller, "create_home_system", { name: "regenwasserzisterne", category: "garden", location: "Garten" });
    expect(twice.error).toBe(true);

    const [change] = await listChanges(owner);
    await undoChange(owner, PERMS.get(owner)!, change!.id);
    await expect(getSystemDetail(owner, res.data.systemId)).rejects.toThrow(/not found/);
    const [gone] = await listChanges(owner);
    expect(gone!.route).toBeNull();
  });

  it("adds a part fitted to a system, and no second one of the same name", async () => {
    const { id } = await createSystem(owner, { name: "Gas-Brennwerttherme", category: "heating", groupId: null });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "add_part", { name: "Dichtungssatz", stock: 1, systems: ["Therme"] });
    expect(res.error).toBe(false);
    expect(res.data.systems).toEqual(["Gas-Brennwerttherme"]);
    expect((await getSystemDetail(owner, id)).parts.map((p) => p.name)).toEqual(["Dichtungssatz"]);
    expect((await call(caller, "add_part", { name: "dichtungssatz" })).error).toBe(true);
    const unclear = await call(caller, "add_part", { name: "Filter", systems: ["Unbekannt"] });
    expect(unclear.error).toBe(true);
    const changes = await db.select().from(mcpChanges).where(eq(mcpChanges.user_id, owner));
    expect(changes).toHaveLength(1);
  });

  it("does not see another user's systems", async () => {
    const stranger = await user("stranger", HOME);
    await createSystem(stranger, { name: "Fremde Anlage", category: "other", groupId: null });
    const caller = await callerWith(owner, ["home:read", "home:write"]);
    const res = await call(caller, "add_system_note", { system: "Fremde Anlage", text: "x" });
    expect(res.error).toBe(true);
    expect((await db.select().from(homeSystemNotes)).filter((n) => n.body === "x")).toHaveLength(0);
  });

  it("undoes a reading only while it is as recorded", async () => {
    const { id: meterId } = await createMeter(owner, {
      name: "Härte nach Enthärtung",
      type: "other",
      kind: "level",
      unit: "°dH",
      decimals: 1,
      targetMin: 4,
      targetMax: 8,
      groupId: null,
      device: { installedAt: "2026-01-01T00:00:00.000Z" },
    } as never);
    const caller = await callerWith(owner, ["meters:read_entry"]);
    const res = await call(caller, "record_reading", { meter: "Härte", value: 9, unit: "°dH" });
    expect(res.text).toContain("außerhalb des Zielbereichs");
    const [change] = await listChanges(owner);
    await undoChange(owner, PERMS.get(owner)!, change!.id);
    expect(await db.select().from(meterReadings).where(eq(meterReadings.id, res.data.readingId))).toHaveLength(0);
    // A reading of the app is never in the log.
    await addReading(owner, meterId, { value: 5 });
    expect(await listChanges(owner)).toHaveLength(1);
  });
});
