import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, sql } from "drizzle-orm";
import type { Server } from "node:net";

vi.mock("~encore/clients", async () => (await import("../clients.test-helper")).clients);
vi.mock("../titles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../titles")>()),
  suggestTitle: vi.fn(async () => null),
}));
vi.mock("../llm-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../llm-client")>();
  return { ...real, chat: vi.fn() };
});

import db from "../../db/database";
import { assistantConversation, assistantMessage, assistantProposal, assistantUserPref } from "../../db/schema";
import { __resetRateLimiterForTests } from "../../user/rateLimiter";
import { clients, resetClients } from "../clients.test-helper";
import { chat, type ChatReply, type ChatRequest } from "../llm-client";
import { __resetLiveTurnsForTests } from "../live";
import { ask, createConversation, executeAssistantProposal, getAssistantSettings, updateAssistantSettings } from "../assistant";
import { collectedIds } from "../collected";
import { startServer } from "../../script-runner/src/server.mjs";
import { HAND_TOOLS } from "../catalog";
import { scriptBridge } from "./bridge";
import { SCRIPT_CONTINUATION } from "./run-script";

const PERMS = ["module.assistant", "module.photos", "photos.view", "albums.manage"];

async function ensureUser(id: number): Promise<void> {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
  await db.execute(sql`SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT MAX(id) FROM users), 1))`);
}

function toolCall(name: string, args: Record<string, unknown>): ChatReply {
  return { content: null, finish_reason: "tool_calls", tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}
function text(content: string): ChatReply {
  return { content, tool_calls: [], finish_reason: "stop" };
}

const PROGRAM = [
  "const lena = (await api.list_persons({})).rows.find((p) => p.name === 'Lena');",
  "const albums = await api.list_albums({});",
  "let used = 0;",
  "for (const a of albums.rows) {",
  "  const hit = await api.list_photos({ album_ids: [a.id], person_ids: [lena.id], limit: 1 });",
  "  if (!hit.total) continue;",
  "  const best = await api.list_photos({ album_ids: [a.id], group_by: 'album', per_group: 1, rank_by: 'quality', direction: 'desc' });",
  "  await collect('photo', best.ids);",
  "  used++;",
  "}",
  "return { albums: used, of: albums.rows.length };",
].join("\n");

let server: Server;

beforeAll(async () => {
  server = await startServer({ port: 0, host: "127.0.0.1" });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  process.env.SCRIPT_RUNNER_ADDR = `127.0.0.1:${address.port}`;
});

afterAll(async () => {
  delete process.env.SCRIPT_RUNNER_ADDR;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await db.delete(assistantProposal);
  await db.delete(assistantMessage);
  await db.delete(assistantConversation);
  await db.delete(assistantUserPref);
  await ensureUser(731);
  resetClients();
  vi.mocked(chat).mockReset();
  __resetRateLimiterForTests();
  __resetLiveTurnsForTests();
  vi.mocked(getAuthData).mockReturnValue({ userID: "731", permissions: PERMS });
  clients.photo.listPersons.mockResolvedValue({ persons: [{ id: 41, name: "Lena", faceCount: 12 }] });
  clients.photo.listAlbums.mockResolvedValue({ albums: [
    { id: 51, name: "Sommerurlaub", photo_count: 20 }, { id: 52, name: "Gartenfest", photo_count: 10 }, { id: 53, name: "Herbstwanderung", photo_count: 5 },
  ] });
  // Lena (41) is in albums 51 and 53; each album's best photo is the first.
  clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string; personIds?: string }) => {
    const album = req.albumIds;
    if (req.personIds) return { photos: album === "51" || album === "53" ? [{ id: 900 + Number(album) }] : [] };
    return { photos: album === "51" ? [{ id: 101, ai_quality_score: 0.9 }, { id: 102, ai_quality_score: 0.5 }]
      : album === "52" ? [{ id: 201, ai_quality_score: 0.8 }]
      : album === "53" ? [{ id: 301, ai_quality_score: 0.7 }] : [] };
  });
  clients.photo.createAlbum.mockResolvedValue({ id: 90, name: "beste Lena" });
  clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });
});

describe("run_script in a turn", () => {
  it("runs the program, collects in a loop and ends with one card", async () => {
    const conversation = await createConversation({});
    let scriptResult = "";
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("run_script", { code: PROGRAM, purpose: "Aus jedem Album mit Lena das beste Foto sammeln" }))
      .mockImplementationOnce(async (req: ChatRequest) => {
        const last = req.messages[req.messages.length - 1] as { content: string };
        scriptResult = last.content;
        return toolCall("create_album", { name: "beste Lena", from_collected: true });
      })
      .mockResolvedValueOnce(text("Ich habe das Album „beste Lena“ mit 2 Fotos vorgeschlagen."));

    const res = await ask({ id: conversation.id, message: "Aus jedem Album, in dem Lena ist, das beste Foto ins Album beste Lena." });

    expect(scriptResult).toContain("The program ran");
    expect(scriptResult).toContain(JSON.stringify({ albums: 2, of: 3 }));
    expect(scriptResult).toContain("Collected: 2 new photos");
    expect([...(await collectedIds(conversation.id, "photo"))].sort()).toEqual([101, 301]);
    const cards = res.blocks.filter((b) => b.kind === "proposal");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.rows[0]).toMatchObject({ tool: "create_album", count: 2, status: "pending" });
    expect(clients.photo.batchUpdateAlbumPhotos).not.toHaveBeenCalled();
  });

  it("with the setting on, a program that picks among the choosing person's photos comes back before any card (2026-12-20)", async () => {
    await updateAssistantSettings({ review_scripts: true });
    const conversation = await createConversation({});
    const picking = PROGRAM
      .replace("album_ids: [a.id], person_ids: [lena.id], limit: 1", "album_id: a.id, person_ids: [lena.id]")
      .replace("album_ids: [a.id], group_by: 'album', per_group: 1", "album_id: a.id, person_ids: [lena.id], per_group_percent: 1");
    let refusal = "";
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("run_script", { code: picking, purpose: "Aus jedem Album mit Lena das beste Foto" }))
      .mockImplementationOnce(async (req: ChatRequest) => {
        refusal = (req.messages[req.messages.length - 1] as { content: string }).content;
        return toolCall("run_script", { code: PROGRAM, purpose: "Aus jedem Album mit Lena das beste Foto" });
      })
      .mockResolvedValueOnce(text("Das Programm steht auf der Karte."));

    const res = await ask({ id: conversation.id, message: "Aus jedem Album, in dem Lena ist, das beste Foto ins Album beste Lena." });

    expect(refusal).toMatch(/^error: the program was not run: it finds the albums with person_ids/);
    const cards = res.blocks.filter((b) => b.kind === "proposal");
    // Only the fixed program reaches a card.
    expect(cards).toHaveLength(1);
    expect(JSON.stringify(cards[0])).not.toContain("album_id:");
  });

  it("with the setting on, shows the program on a card; Ausführen approves it and the next turn runs it and writes", async () => {
    expect(await getAssistantSettings()).toEqual({ review_scripts: false, scripts_available: true });
    expect(await updateAssistantSettings({ review_scripts: true })).toEqual({ review_scripts: true, scripts_available: true });
    const conversation = await createConversation({});
    // No after_execute: the card goes on all the same.
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("run_script", { code: PROGRAM, purpose: "Aus jedem Album mit Lena das beste Foto sammeln" }))
      .mockResolvedValueOnce(text("Sobald du auf Ausführen klickst, starte ich den Vorgang."));

    const res = await ask({ id: conversation.id, message: "Aus jedem Album, in dem Lena ist, das beste Foto ins Album beste Lena." });

    const card = res.blocks.find((b) => b.kind === "proposal")!.rows[0]!;
    expect(card).toMatchObject({ tool: "run_script", status: "pending", script: { code: PROGRAM, purpose: "Aus jedem Album mit Lena das beste Foto sammeln" } });
    expect(card.summary).toContain("Programm ausführen");
    expect(card.continuation).toBe(SCRIPT_CONTINUATION);
    // Nothing ran yet.
    expect(clients.photo.listAlbums).not.toHaveBeenCalled();

    // "Ausführen" only approves: the program does not run in that request.
    const done = await executeAssistantProposal({ id: Number(card.proposal_id) });
    expect(done).toMatchObject({ status: "executed", continuation: SCRIPT_CONTINUATION });
    expect(done.result_summary).toContain("freigegeben");
    expect(clients.photo.listAlbums).not.toHaveBeenCalled();

    // The app goes on with the card's words; the turn runs the program first.
    let scriptResult = "";
    vi.mocked(chat).mockReset();
    let wrote = false;
    vi.mocked(chat).mockImplementation(async (req: ChatRequest) => {
      const ran = req.messages.find((m) => m.role === "tool" && String(m.content).includes("The program ran"));
      if (ran && !scriptResult) scriptResult = String(ran.content);
      // The router's and other bound calls are not the turn's rounds.
      if (ran && !wrote && typeof req.tool_choice !== "object") {
        wrote = true;
        return toolCall("create_album", { name: "beste Lena", from_collected: true });
      }
      return text("Ich habe das Album „beste Lena“ mit 2 Fotos vorgeschlagen.");
    });
    const question = `Die Karte ist ausgeführt: ${String(done.result_summary)}. Mach jetzt weiter: ${SCRIPT_CONTINUATION}`;
    const next = await ask({ id: conversation.id, message: question });

    expect(scriptResult).toContain("The user approved this program on its card; it ran now.");
    expect(scriptResult).toContain("Collected: 2 new photos");
    expect([...(await collectedIds(conversation.id, "photo"))].sort()).toEqual([101, 301]);
    const albumCard = next.blocks.find((b) => b.kind === "proposal")!.rows[0]!;
    expect(albumCard).toMatchObject({ tool: "create_album", count: 2, status: "pending" });
    const [stored] = await db.select().from(assistantProposal).where(eq(assistantProposal.id, Number(card.proposal_id)));
    expect(String(stored!.result?.summary)).toContain("Programm lief");
    expect(stored!.result?.ran_at).toBeTruthy();

    // The same words again do not run the program twice.
    const albumsAsked = clients.photo.listAlbums.mock.calls.length;
    await ask({ id: conversation.id, message: question });
    expect(clients.photo.listAlbums.mock.calls.length).toBe(albumsAsked);
  });
});

describe("the bridge between a program and the tools", () => {
  const ctx = { user: { userID: "731", permissions: PERMS }, today: "2026-12-17" };

  it("offers only read tools, and checks every call like a call of the model", async () => {
    const bridge = scriptBridge(HAND_TOOLS.filter((t) => t.permissions.every((p) => PERMS.includes(p))), ctx, "run_script");
    expect(bridge.names).toContain("list_photos");
    expect(bridge.names).not.toContain("create_album");
    expect(bridge.names).not.toContain("run_script");
    await expect(bridge.handler("create_album", { name: "x", photo_ids: [1] })).rejects.toThrow("not a read tool");
    await expect(bridge.handler("list_photos", { no_such_argument: 1 })).rejects.toThrow("no_such_argument");
    await expect(bridge.handler("__collect", { type: "photo", ids: [1] })).rejects.toThrow("saved conversation");
    const albums = await bridge.handler("list_albums", {}) as { rows: Array<{ id: number }>; ids: number[]; total: number };
    expect(albums.rows.map((a) => a.id)).toEqual([51, 52, 53]);
    expect(albums.total).toBe(3);
    // A share over several albums without group_by fails at once instead of picking the default 15;
    // a share of one album is grouped by it (2026-12-20), and album_id stands for album_ids.
    await expect(bridge.handler("list_photos", { album_ids: [51, 52], rank_by: "quality", direction: "desc", per_group_percent: 1 })).rejects.toThrow("group_by is required with per_group_percent");
    await expect(bridge.handler("list_photos", { album_id: 51, rank_by: "quality", direction: "desc", per_group_percent: 1 })).resolves.toMatchObject({ picked: expect.any(Number) });
    expect(bridge.calls().at(-1)?.args).toMatchObject({ album_ids: [51], group_by: "album" });
  });

  it("collects only photos, by whole ids, in a saved conversation", async () => {
    const conversation = await createConversation({});
    const bridge = scriptBridge([], { ...ctx, conversationId: conversation.id }, "run_script");
    await expect(bridge.handler("__collect", { type: "document", ids: [1] })).rejects.toThrow("collect takes one of");
    await expect(bridge.handler("__collect", { type: "photo", ids: [1.5] })).rejects.toThrow("positive whole number");
    expect(await bridge.handler("__collect", { type: "photo", ids: [7, 8, 7] })).toEqual({ added: 2, total: 2 });
    expect(await bridge.handler("__collected", { type: "photo" })).toEqual({ total: 2 });
    expect(bridge.collected()).toBe(2);
  });
});
