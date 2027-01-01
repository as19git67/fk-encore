import { describe, it, expect, vi, beforeEach } from "vitest";
import { getAuthData } from "~encore/auth";
import { sql } from "drizzle-orm";

vi.mock("~encore/clients", async () => (await import("./clients.test-helper")).clients);
vi.mock("./titles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./titles")>()),
  suggestTitle: vi.fn(async () => null),
}));
vi.mock("./llm-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("./llm-client")>();
  return { ...real, chat: vi.fn() };
});

import db from "../db/database";
import { assistantConversation, assistantMessage, assistantProposal } from "../db/schema";
import { __resetRateLimiterForTests } from "../user/rateLimiter";
import { calledEndpoints, clients, resetClients } from "./clients.test-helper";
import { chat, type ChatReply } from "./llm-client";
import { __resetLiveTurnsForTests } from "./live";
import { isSummaryRequest } from "./summary";
import {
  __settleSummariesForTests,
  ask,
  createConversation,
  discardAssistantProposal,
  executeAssistantProposal,
  getAssistantProposal,
  getConversation,
} from "./assistant";
import { HAND_TOOLS } from "./catalog";
import { CONSENT_NUDGE, REVISION_NUDGE } from "./agent";
import { continuedCard, setContinuation } from "./proposals";
import { collect, collectedIds } from "./collected";
import type { ToolContext } from "./types";

const PERMS = [
  "module.assistant", "module.photos", "photos.view", "albums.manage",
  "module.documents", "documents.view", "module.finance", "finance.view",
];

function setAuth(userID: string, permissions: string[] = PERMS) {
  vi.mocked(getAuthData).mockReturnValue({ userID, permissions });
}

async function ensureUser(id: number): Promise<void> {
  await db.execute(
    sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`,
  );
  await db.execute(
    sql`SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT MAX(id) FROM users), 1))`,
  );
}

function toolCall(name: string, args: Record<string, unknown>): ChatReply {
  return { content: null, finish_reason: "tool_calls", tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

function text(content: string): ChatReply {
  return { content, tool_calls: [], finish_reason: "stop" };
}

/** The router's model stage, asked for a question without an area keyword, chooses nothing: every area stays in play. */
function noAreas(): ChatReply {
  return toolCall("choose_areas", { areas: [] });
}

const ctx = (userID = "711", permissions = PERMS): ToolContext => ({ user: { userID, permissions }, today: "2026-10-15" });

function tool(name: string) {
  const t = HAND_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

beforeEach(async () => {
  await db.delete(assistantProposal);
  await db.delete(assistantMessage);
  await db.delete(assistantConversation);
  await ensureUser(711);
  await ensureUser(712);
  resetClients();
  vi.mocked(chat).mockReset();
  __resetRateLimiterForTests();
  __resetLiveTurnsForTests();
  setAuth("711");
});

describe("a loop that collects, with one card at the end", () => {
  it("puts the picks of several calls aside without a card, proposes them all at once and empties the collection on Ausführen", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }, { id: 53, name: "Herbstwanderung" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "51" ? [{ id: 101, taken_at: "2025-07-12T10:00:00Z" }]
        : req.albumIds === "52" ? [{ id: 102, taken_at: "2025-06-21T10:00:00Z" }]
        : req.albumIds === "53" ? [{ id: 103, taken_at: "2017-10-03T10:00:00Z" }, { id: 101, taken_at: "2025-07-12T10:00:00Z" }]
        : [],
    }));
    clients.photo.createAlbum.mockResolvedValue({ id: 90, name: "Best of" });
    clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("list_albums", { names: ["Sommerurlaub", "Gartenfest", "Herbstwanderung"] }))
      .mockResolvedValueOnce(toolCall("list_photos", { album_ids: [51, 52], group_by: "album", per_group: 1, collect: true }))
      .mockResolvedValueOnce(toolCall("list_photos", { album_ids: [53], group_by: "album", per_group: 2, collect: true }))
      .mockResolvedValueOnce(toolCall("create_album", { name: "Best of", from_collected: true }))
      .mockResolvedValueOnce(text("Ich habe das Album „Best of“ mit 3 Fotos vorgeschlagen."));

    const res = await ask({ id: conversation.id, message: "Sammle aus den Alben Sommerurlaub, Gartenfest und Herbstwanderung die besten Fotos ins neue Album Best of." });

    const cards = res.blocks.filter((b) => b.kind === "proposal");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.rows[0]).toMatchObject({ tool: "create_album", count: 3, status: "pending" });
    expect(clients.photo.batchUpdateAlbumPhotos).not.toHaveBeenCalled();
    const [stored] = await db.select().from(assistantProposal);
    expect(stored.arguments).toMatchObject({ name: "Best of", from_collected: true });
    expect([...(stored.arguments as { photo_ids: number[] }).photo_ids].sort()).toEqual([101, 102, 103]);
    expect(await collectedIds(conversation.id, "photo")).toHaveLength(3);

    await executeAssistantProposal({ id: stored.id });
    expect(clients.photo.batchUpdateAlbumPhotos).toHaveBeenCalledWith(expect.objectContaining({ albumIds: [90], action: "add" }));
    expect(await collectedIds(conversation.id, "photo")).toEqual([]);
  });

  it("refuses from_collected on an empty collection and next to another selection", async () => {
    const conversation = await createConversation({});
    const inChat = { ...ctx(), conversationId: conversation.id };
    clients.photo.listAlbums.mockResolvedValue({ albums: [] });
    await expect(tool("create_album").run({ name: "Leer", from_collected: true }, inChat)).rejects.toThrow("empty");
    await collect(conversation.id, "photo", [5, 6]);
    await expect(tool("create_album").run({ name: "X", from_collected: true, from_previous_result: true }, inChat)).rejects.toThrow("whole collection");
    // The same ids twice stay once.
    expect(await collect(conversation.id, "photo", [6, 7])).toEqual({ added: 1, total: 3 });
  });
});

describe("write tools", () => {
  it("are in the catalog as proposals", () => {
    for (const name of ["create_album", "add_photos_to_album", "set_photo_favorite", "create_document_follow_up", "tag_transactions"]) {
      expect(tool(name).kind).toBe("write");
    }
  });

  it("an album request becomes a proposal and nothing is created", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }, { id: 7 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", {
        name: "Favoriten 2025",
        photos: { favorite: true, date_from: "2025-01-01", date_to: "2025-12-31" },
      }))
      .mockResolvedValueOnce(text("Ich habe das Album „Favoriten 2025“ mit 3 Fotos vorgeschlagen."));

    const res = await ask({ id: conversation.id, message: "Leg ein Album mit allen Favoriten von 2025 an." });

    // Only reads: the photos, and the albums to reuse one of the same name.
    expect(calledEndpoints()).toEqual(["photo.listPhotos", "photo.listAlbums"]);
    expect(clients.photo.listPhotos.mock.calls[0][0]).toMatchObject({ favorite: true, dateFrom: "2025-01-01", dateTo: "2025-12-31" });
    const block = res.blocks.find((b) => b.kind === "proposal");
    expect(block?.rows[0]).toMatchObject({
      tool: "create_album",
      summary: "Album „Favoriten 2025“ anlegen und 3 Fotos hinzufügen",
      count: 3,
      status: "pending",
    });
    const [stored] = await db.select().from(assistantProposal);
    expect(stored).toMatchObject({ conversation_id: conversation.id, user_id: 711, status: "pending" });
    expect(stored.arguments).toMatchObject({ name: "Favoriten 2025", photo_ids: [5, 6, 7] });

    // The tool result tells the model it is only a proposal.
    const second = vi.mocked(chat).mock.calls[1][0];
    const toolMessage = second.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("NOT executed");
  });

  it("a request for confirmation in words is sent back, so the card with the button appears", async () => {
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(noAreas())
      .mockResolvedValueOnce(text("Soll ich den Buchungen 1 und 2 den Tag „Renovierung“ hinzufügen? Bitte bestätige die Änderung."))
      .mockResolvedValueOnce(toolCall("tag_transactions", { transaction_ids: [1, 2], add: ["Renovierung"] }))
      .mockResolvedValueOnce(text("Vorgeschlagen: bei 2 Buchungen „Renovierung“ setzen. Bitte bestätige auf der Karte."));

    const res = await ask({ id: conversation.id, message: "Ja, mach das." });

    const second = vi.mocked(chat).mock.calls[2][0];
    expect(second.messages.at(-1)).toEqual({ role: "user", content: CONSENT_NUDGE });
    expect(res.blocks.find((b) => b.kind === "proposal")?.rows[0]).toMatchObject({ tool: "tag_transactions", status: "pending" });
    // With the card there, asking for confirmation is the right answer and is not sent back.
    // (The turn's summary, written after the answer, is a call of its own.)
    expect(vi.mocked(chat).mock.calls.filter((c) => !isSummaryRequest(c[0]))).toHaveLength(4);
    expect(clients.finance.batchTag).not.toHaveBeenCalled();
  });

  it("a correction claimed in words is sent back, so the corrected card appears under the answer", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", { name: "Sommer", photos: { favorite: true } }))
      .mockResolvedValueOnce(text("Ich habe das Album „Sommer“ vorgeschlagen."));
    await ask({ id: conversation.id, message: "Leg ein Album mit meinen Favoriten an." });
    // The summary of that turn runs after its answer; let it take its (unscripted) call before the next script.
    await __settleSummariesForTests();

    vi.mocked(chat)
      .mockResolvedValueOnce(text("Ich habe das Album angepasst, es heißt jetzt „Sommer 2025“."))
      .mockResolvedValueOnce(toolCall("create_album", { name: "Sommer 2025", photos: { favorite: true } }))
      .mockResolvedValueOnce(text("Das Album heißt jetzt „Sommer 2025“; die neue Karte wartet auf „Ausführen“."));
    const res = await ask({ id: conversation.id, message: "Nenn es lieber Sommer 2025." });

    const rounds = vi.mocked(chat).mock.calls.map((c) => c[0]).filter((r) => !isSummaryRequest(r));
    const nudged = rounds[3];
    expect(nudged.messages.at(-1)).toEqual({ role: "user", content: REVISION_NUDGE });
    expect(res.blocks.find((b) => b.kind === "proposal")?.rows[0]).toMatchObject({ tool: "create_album", status: "pending" });
    expect(await db.select().from(assistantProposal)).toHaveLength(2);
  });

  it("an answer about an earlier card is not sent back when nothing was proposed before", async () => {
    const conversation = await createConversation({});
    vi.mocked(chat).mockResolvedValueOnce(noAreas()).mockResolvedValueOnce(text("Ich habe nichts geändert."));
    await ask({ id: conversation.id, message: "Hallo" });
    // The router's call and the one answer; no nudge.
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(2);
  });

  it("refuses a selection that names no photos", async () => {
    await expect(tool("add_photos_to_album").run({ album_id: 1 }, ctx())).rejects.toThrow();
  });

  it("proposes the tax return's folder from the flagged documents and bookings, and creates a mixed Sammelmappe", async () => {
    clients.documents.listTaxDocuments.mockResolvedValue({
      year: 2025, total_documents: 2,
      sections: [
        { slug: "anlage-n", name: "Anlage N", group: "income", documents: [{ document: { id: 71, title: "Lohnsteuerbescheinigung" } }] },
        { slug: "anlage-kap", name: "Anlage KAP", group: "income", documents: [{ document: { id: 72, title: "Jahressteuerbescheinigung" } }, { document: { id: 71, title: "Lohnsteuerbescheinigung" } }] },
        { slug: "anlage-v", name: "Anlage V", group: "income", documents: [] },
      ],
    });
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 9301 }, { id: 9302 }], total: 2 });
    const out = await tool("tax_return_bundle").run({ year: 2025 }, { ...ctx(), user: { userID: "711", permissions: [...PERMS, "module.finance", "finance.view"] } });
    expect(clients.documents.listTaxDocuments).toHaveBeenCalledWith({ year: 2025, tax_return_person: undefined });
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ taxRelevant: true, from: "2025-01-01", to: "2025-12-31" }));
    const row = out.block?.rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ tool: "tax_return_bundle", summary: "Sammelmappe „Steuererklärung 2025“ mit 2 Dokumenten in 2 Anlagen (Anlage N 1, Anlage KAP 2) und 2 steuerrelevanten Buchungen", count: 4, status: "pending" });
    expect(calledEndpoints()).toEqual(["finance.listTransactions", "documents.listTaxDocuments"].sort() ? expect.arrayContaining(["documents.listTaxDocuments", "finance.listTransactions"]) : []);
    expect(clients.collections.createAnyCollection).not.toHaveBeenCalled();

    clients.collections.createAnyCollection.mockResolvedValue({ id: 88, name: "Steuererklärung 2025" });
    const done = await executeAssistantProposal({ id: Number(row.proposal_id) });
    expect(done).toMatchObject({ status: "executed", result_route: "/sammelmappen/88" });
    expect(clients.collections.createAnyCollection).toHaveBeenCalledWith({
      name: "Steuererklärung 2025",
      description: "Steuererklärung 2025: 2 Dokumente (Anlage N 1, Anlage KAP 2), 2 steuerrelevante Buchungen",
      members: [
        { entity_type: "document", entity_id: 71 }, { entity_type: "document", entity_id: 72 },
        { entity_type: "transaction", entity_id: 9301 }, { entity_type: "transaction", entity_id: 9302 },
      ],
    });
  });

  it("stores the worksheet as a PDF document linked to the flagged documents", async () => {
    clients.documents.listTaxDocuments.mockResolvedValue({
      year: 2025, total_documents: 1,
      sections: [{ slug: "anlage-n", name: "Anlage N", group: "einkuenfte", documents: [{ document: { id: 71, title: "Lohnsteuerbescheinigung 2025", doc_date: "2026-01-20" }, confidence: null, source: "user" }] }],
    });
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    clients.finance.getPortfolio.mockResolvedValue({ years: [] });
    const out = await tool("tax_worksheet_pdf").run({ year: 2025 }, ctx());
    const row = out.block?.rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ tool: "tax_worksheet_pdf", summary: "Ausfüllhilfe Steuer 2025 als PDF: 1 Dokumente in 1 Anlagen, 0 steuerrelevante Buchungen", status: "pending" });

    clients.documents.storeGeneratedDocument.mockResolvedValue({ id: 900 });
    const done = await executeAssistantProposal({ id: Number(row.proposal_id) });
    expect(done).toMatchObject({ status: "executed", result_route: "/dokumente/900" });
    const stored = clients.documents.storeGeneratedDocument.mock.calls[0]![0] as { filename: string; title: string; pdf_base64: string; linked_document_ids: number[] };
    expect(stored).toMatchObject({ filename: "Ausfüllhilfe Steuer 2025.pdf", title: "Ausfüllhilfe Steuererklärung 2025", linked_document_ids: [71] });
    expect(Buffer.from(stored.pdf_base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("proposes the EÜR of a business as a PDF and stores it as a document", async () => {
    clients.finance.getBusinessEuer.mockResolvedValue({
      year: 2025, from: "2025-01-01", to: "2025-12-31", label: "2025", provisional: false, business: "Landwirtschaft Musterhof", tag: "Landwirtschaft",
      form: { year: 2025, exact: true, source: "Anlage EÜR 2025", rows: [], open: [], total_income: { line: 23, kennzahl: "159" }, total_expenses: { line: 75, kennzahl: "199" }, result: { line: 97, kennzahl: "219" } },
      income: [{ name: "Pachteinnahmen", kind: "income", form_line: null, count: 2, sum: 86000, other: false, bookings: [{ id: 1, booking_date: "2025-03-01", counterparty: "Beispiel Agrar GbR", purpose: "Pacht", amount: "430.00" }] }],
      expenses: [], afa: { sum: 240000, assets: [{ asset_id: 7, name: "Stall", afa: 240000 }] },
      total_income: 86000, total_expenses: 240000, result: -154000, booking_count: 2, unflagged: 0, hints: [],
    });
    const out = await tool("euer_pdf").run({ business_id: 2, year: 2025 }, ctx());
    const row = out.block?.rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ tool: "euer_pdf", summary: "EÜR 2025 Landwirtschaft Musterhof als PDF: 2 Buchungen, Einnahmen 860.00 €, Ausgaben 2400.00 €, Verlust -1540.00 €", status: "pending" });

    clients.documents.storeGeneratedDocument.mockResolvedValue({ id: 901 });
    const done = await executeAssistantProposal({ id: Number(row.proposal_id) });
    expect(done).toMatchObject({ status: "executed", result_route: "/dokumente/901" });
    const stored = clients.documents.storeGeneratedDocument.mock.calls[0]![0] as { filename: string; title: string; pdf_base64: string };
    expect(stored).toMatchObject({ filename: "EÜR Landwirtschaft Musterhof 2025.pdf", title: "Einnahmen-Überschuss-Rechnung 2025 Landwirtschaft Musterhof" });
    expect(Buffer.from(stored.pdf_base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("refuses a tax folder for a year with nothing flagged", async () => {
    clients.documents.listTaxDocuments.mockResolvedValue({ year: 2019, total_documents: 0, sections: [] });
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    await expect(tool("tax_return_bundle").run({ year: 2019 }, ctx())).rejects.toThrow("nothing is flagged for the tax year 2019");
  });

  it("refuses a filter on top of the previous photos, naming the way round", async () => {
    // The filter would be dropped and every earlier photo would land in the
    // album; the benchmark saw Gemma try this for "nur die aus München".
    await expect(tool("create_album").run(
      { name: "München 2025", from_previous_result: true, photos: { place: "München" } },
      { ...ctx(), previous: (type) => (type === "photo" ? [1, 2, 3] : undefined) },
    )).rejects.toThrow("list_photos with from_previous_result");
  });

  it("refuses previous photos that were cut at the read cap: they do not hold every match", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 1, name: "Beispielalbum" }] });
    await expect(tool("add_photos_to_album").run(
      { album_id: 1, from_previous_result: true },
      { ...ctx(), previous: (type) => (type === "photo" ? [1, 2, 3] : undefined), previousTruncated: (type) => type === "photo" },
    )).rejects.toThrow("cut at its read cap");
  });

  it("refuses a photos filter after list_photos picked in the same answer: the filter would drop the pick", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [] });
    await expect(tool("create_album").run(
      { name: "Beispielalbum", photos: { person_ids: [1, 2], date_from: "2010-01-01" } },
      { ...ctx(), pickedThisTurn: (type) => (type === "photo" ? 120 : undefined) },
    )).rejects.toThrow("pass from_previous_result = true");
    expect(clients.photo.listPhotos).not.toHaveBeenCalled();
  });

  it("names the way to a selection when a filter matches more photos than an album takes", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [] });
    clients.photo.listPhotos.mockResolvedValue({ photos: Array.from({ length: 4001 }, (_, i) => ({ id: i + 1 })) });
    await expect(tool("create_album").run({ name: "Beispielalbum", photos: { person_ids: [1] } }, ctx()))
      .rejects.toThrow("group_by, then_by, per_group and distinct");
  });

  it("refuses a follow-up in the past", async () => {
    await expect(tool("create_document_follow_up").run({ document_ids: [1], date: "2026-10-01" }, ctx()))
      .rejects.toThrow("past");
  });
});

describe("deciding", () => {
  async function albumProposal(): Promise<number> {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    const out = await tool("create_album").run({ name: "Sommer", photos: { favorite: true } }, ctx());
    return Number(out.block?.rows[0].proposal_id);
  }

  it("executes once, through the services' endpoints", async () => {
    const id = await albumProposal();
    clients.photo.createAlbum.mockResolvedValue({ id: 42, name: "Sommer" });
    clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });

    const done = await executeAssistantProposal({ id });
    expect(done).toMatchObject({ status: "executed", result_route: "/fotos/alben/42", error: null });
    expect(clients.photo.createAlbum).toHaveBeenCalledWith({ name: "Sommer", description: undefined });
    expect(clients.photo.batchUpdateAlbumPhotos).toHaveBeenCalledWith({ albumIds: [42], photoIds: [5, 6], action: "add" });

    // A second "Ausführen" (the first answer got lost) shows it as done, without running it again.
    const again = await executeAssistantProposal({ id });
    expect(again).toMatchObject({ status: "executed", result_route: "/fotos/alben/42", error: null });
    await expect(discardAssistantProposal({ id })).rejects.toThrow("schon ausgeführt");
    expect(clients.photo.createAlbum).toHaveBeenCalledTimes(1);
    expect(clients.photo.batchUpdateAlbumPhotos).toHaveBeenCalledTimes(1);
  });

  it("reads a proposal as it stands, only for its owner", async () => {
    const id = await albumProposal();
    expect(await getAssistantProposal({ id })).toMatchObject({ proposal_id: id, status: "pending" });
    setAuth("712");
    await expect(getAssistantProposal({ id })).rejects.toThrow("gibt es nicht");
  });

  it("a discarded proposal cannot be executed", async () => {
    const id = await albumProposal();
    await discardAssistantProposal({ id });
    await expect(executeAssistantProposal({ id })).rejects.toThrow("schon verworfen");
    expect(clients.photo.createAlbum).not.toHaveBeenCalled();
  });

  it("fills the user's album of the same name instead of creating a second one", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [
      { id: 7, name: "sommer", my_access_level: "write" },
      { id: 8, name: "Sommer ", my_access_level: "owner" },
    ] });
    const id = await albumProposal();
    clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });

    const done = await executeAssistantProposal({ id });
    expect(done).toMatchObject({ status: "executed", result_route: "/fotos/alben/8" });
    expect(clients.photo.createAlbum).not.toHaveBeenCalled();
    expect(clients.photo.batchUpdateAlbumPhotos).toHaveBeenCalledWith({ albumIds: [8], photoIds: [5, 6], action: "add" });
  });

  it("an empty album that exists already is not proposed", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 8, name: "Sommer", my_access_level: "owner" }] });
    await expect(tool("create_album").run({ name: "sommer" }, ctx())).rejects.toThrow("already exists");
  });

  it("two proposals for the same name end in one album", async () => {
    const first = await albumProposal();
    const second = await albumProposal();
    clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });
    clients.photo.createAlbum.mockResolvedValueOnce({ id: 42, name: "Sommer" });
    expect((await executeAssistantProposal({ id: first })).status).toBe("executed");

    clients.photo.createAlbum.mockRejectedValueOnce(Object.assign(new Error("exists"), { code: "already_exists", details: { album_id: 42 } }));
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 42, name: "Sommer", my_access_level: "owner" }] });
    const done = await executeAssistantProposal({ id: second });
    expect(done).toMatchObject({ status: "executed", result_route: "/fotos/alben/42" });
    expect(clients.photo.batchUpdateAlbumPhotos).toHaveBeenLastCalledWith({ albumIds: [42], photoIds: [5, 6], action: "add" });
  });

  it("is not visible to another user", async () => {
    const id = await albumProposal();
    setAuth("712");
    await expect(executeAssistantProposal({ id })).rejects.toThrow("gibt es nicht");
    await expect(discardAssistantProposal({ id })).rejects.toThrow("gibt es nicht");
    expect(clients.photo.createAlbum).not.toHaveBeenCalled();
  });

  it("a failure stays pending with its error and can be retried", async () => {
    const id = await albumProposal();
    clients.photo.createAlbum.mockRejectedValueOnce(new Error("album name taken"));
    const failed = await executeAssistantProposal({ id });
    expect(failed).toMatchObject({ status: "pending", error: "album name taken" });

    clients.photo.createAlbum.mockResolvedValue({ id: 43, name: "Sommer" });
    clients.photo.batchUpdateAlbumPhotos.mockResolvedValue({ success: true });
    expect((await executeAssistantProposal({ id })).status).toBe("executed");
  });

  it("re-checks permissions at execution", async () => {
    const id = await albumProposal();
    setAuth("711", PERMS.filter((p) => p !== "albums.manage"));
    const res = await executeAssistantProposal({ id });
    expect(res.status).toBe("pending");
    expect(res.error).toContain("Berechtigung");
    expect(clients.photo.createAlbum).not.toHaveBeenCalled();
  });

  it("discarding leaves everything untouched, and the reopened conversation shows it", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", { name: "Herbst", photo_ids: [5] }))
      .mockResolvedValueOnce(text("Vorgeschlagen."));
    const res = await ask({ id: conversation.id, message: "Album Herbst mit Foto 5" });
    const id = Number(res.blocks.find((b) => b.kind === "proposal")?.rows[0].proposal_id);

    expect((await discardAssistantProposal({ id })).status).toBe("discarded");
    // Only the album lookup while proposing; nothing written.
    expect(calledEndpoints()).toEqual(["photo.listAlbums"]);

    const reopened = await getConversation({ id: conversation.id });
    const card = reopened.messages.at(-1)?.blocks.find((b) => b.kind === "proposal")?.rows[0];
    expect(card).toMatchObject({ status: "discarded", count: 1 });
  });

  it("tags bookings and sets follow-ups through their endpoints", async () => {
    clients.finance.listTags.mockResolvedValue({ items: [{ name: "Urlaub" }] });
    const tagged = await tool("tag_transactions").run({ transaction_ids: [1, 2], add: ["Urlaub"] }, ctx());
    clients.finance.batchTag.mockResolvedValue({ affected_transactions: 2, added_links: 2, removed_links: 0 });
    const tagRes = await executeAssistantProposal({ id: Number(tagged.block?.rows[0].proposal_id) });
    expect(tagRes.status).toBe("executed");
    expect(clients.finance.batchTag).toHaveBeenCalledWith({ transaction_ids: [1, 2], add: ["Urlaub"], remove: [] });

    const follow = await tool("create_document_follow_up").run({ document_ids: [9], date: "2026-11-02", note: "Frist" }, ctx());
    clients.documents.setDocumentFollowUp.mockResolvedValue({ scheduled: 1 });
    const followRes = await executeAssistantProposal({ id: Number(follow.block?.rows[0].proposal_id) });
    expect(followRes).toMatchObject({ status: "executed", result_route: "/dokumente/spaeter" });
    expect(clients.documents.setDocumentFollowUp).toHaveBeenCalledWith({ document_ids: [9], follow_up_date: "2026-11-02", note: "Frist" });
  });
});

describe("tags on documents", () => {
  const EDIT = [...PERMS, "documents.edit"];

  it("takes the tag a name means, marks new ones, and runs through the documents' batch endpoint", async () => {
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "renovierung", count: 2 }, { name: "garten", count: 1 }] });
    const card = await tool("tag_documents").run({ document_ids: [41, 42], add: ["Renovierung", "Bad"], remove: ["Garten"] }, ctx("711", EDIT));
    const row = card.block?.rows[0];
    expect(row).toMatchObject({ tool: "tag_documents", status: "pending", summary: "Bei 2 Dokumenten „renovierung“, „Bad“ (neu) setzen und „garten“ entfernen" });
    expect(clients.documents.batchUpdateTags).not.toHaveBeenCalled();

    setAuth("711", EDIT);
    clients.documents.batchUpdateTags.mockResolvedValue({ affected_documents: 2, added_links: 3, removed_links: 1 });
    const res = await executeAssistantProposal({ id: Number(row?.proposal_id) });
    expect(res.status).toBe("executed");
    expect(clients.documents.batchUpdateTags).toHaveBeenCalledWith({ document_ids: [41, 42], add: ["renovierung", "Bad"], remove: ["garten"] });
  });

  it("refuses to remove a tag there is not, and needs the right to edit documents", async () => {
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "garten", count: 1 }] });
    await expect(tool("tag_documents").run({ document_ids: [41], remove: ["Urlaub"] }, ctx("711", EDIT))).rejects.toThrow(/no tag "Urlaub"/);
    expect(tool("tag_documents").permissions).toContain("documents.edit");
  });
});

describe("a redacted Sammelmappe", () => {
  const box = (page: number) => ({ page, x: 0.2, y: 0.1, w: 0.15, h: 0.02 });

  function scriptBoxes() {
    clients.documents.findDocumentTextBoxes.mockImplementation(async ({ id }: { id: number }) => {
      if (id === 41) return { status: "ok", boxes: [box(1)], pages: [1] };
      if (id === 42) return { status: "ok", boxes: [box(2), box(3)], pages: [2, 3] };
      if (id === 43) return { status: "no_words", boxes: [], pages: [] };
      return { status: "ok", boxes: [], pages: [] };
    });
  }

  it("is only proposed: the boxes are found, nothing is created", async () => {
    scriptBoxes();
    const conversation = await createConversation({});
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({
      items: [41, 42, 43, 44].map((id) => ({ id, title: `Dokument ${id}`, doc_date: "2024-05-01" })),
    });
    vi.mocked(chat)
      .mockResolvedValueOnce(noAreas())
      .mockResolvedValueOnce(toolCall("search_documents", { q: "Kauf Wohnung" }))
      .mockResolvedValueOnce(text("Vier Dokumente."));
    await ask({ id: conversation.id, message: "Was war beim Kauf der Wohnung relevant?" });

    vi.mocked(chat)
      // "und mach … daraus" chains two steps: the loop asks for a plan first.
      .mockResolvedValueOnce(toolCall("write_plan", { steps: [{ tool: "create_collection", goal: "the redacted folder with its PDF" }] }))
      .mockResolvedValueOnce(toolCall("create_collection", { name: "Kauf Musterstadt", from_previous_result: true, redact: ["450.000,00"] }))
      .mockResolvedValueOnce(text("Vorgeschlagen."));
    const res = await ask({ id: conversation.id, message: "Schwärze den Kaufpreis und mach ein PDF daraus." });

    const card = res.blocks.find((b) => b.kind === "proposal")?.rows[0];
    expect(card).toMatchObject({
      tool: "create_collection",
      summary: "Sammelmappe „Kauf Musterstadt“ mit 4 Dokumenten, „450.000,00“ auf 3 Seiten geschwärzt, 1 Dokument noch ohne Wortpositionen, dort nichts geschwärzt, PDF wird erzeugt",
      count: 4,
    });
    expect(clients.documents.findDocumentTextBoxes).toHaveBeenCalledTimes(4);
    expect(clients.documents.createCollection).not.toHaveBeenCalled();
    expect(clients.documents.updateCollectionItem).not.toHaveBeenCalled();
    expect(clients.documents.startCollectionExport).not.toHaveBeenCalled();
  });

  it("is created with its boxes and its PDF started on 'Ausführen'", async () => {
    scriptBoxes();
    const out = await tool("create_collection").run({ name: "Kauf Musterstadt", document_ids: [41, 42, 43], redact: ["450.000,00"] }, ctx());
    const id = Number(out.block?.rows[0].proposal_id);
    clients.documents.createCollection.mockResolvedValue({ id: 7, title: "Kauf Musterstadt" });
    clients.documents.updateCollectionItem.mockResolvedValue({});
    clients.documents.startCollectionExport.mockResolvedValue({ status: "running" });

    const done = await executeAssistantProposal({ id });
    expect(done).toMatchObject({ status: "executed", result_route: "/dokumente/mappen/7" });
    expect(done.result_summary).toContain("3 Seiten geschwärzt");
    expect(clients.documents.createCollection).toHaveBeenCalledWith({ title: "Kauf Musterstadt", document_ids: [41, 42, 43] });
    expect(clients.documents.updateCollectionItem.mock.calls.map((c) => c[0])).toEqual([
      { id: 7, documentId: 41, redactions: [box(1)] },
      { id: 7, documentId: 42, redactions: [box(2), box(3)] },
    ]);
    expect(clients.documents.startCollectionExport).toHaveBeenCalledWith({ id: 7 });
  });

  it("says so when the value is nowhere, and refuses documents the user cannot see", async () => {
    clients.documents.findDocumentTextBoxes.mockResolvedValue({ status: "ok", boxes: [], pages: [] });
    const out = await tool("create_collection").run({ name: "Leer", document_ids: [44], redact: ["999,99"], build_pdf: false }, ctx());
    expect(out.block?.rows[0].summary).toBe("Sammelmappe „Leer“ mit 1 Dokument, „999,99“ nirgends gefunden, nichts geschwärzt");

    clients.documents.findDocumentTextBoxes.mockRejectedValue(Object.assign(new Error("document not found"), { code: "not_found" }));
    await expect(tool("create_collection").run({ name: "Fremd", document_ids: [99], redact: ["1"] }, ctx())).rejects.toThrow("documents 99 not found");
  });

  it("find_text_in_document names the pages and the documents without positions", async () => {
    scriptBoxes();
    const out = await tool("find_text_in_document").run({ document_ids: [41, 42, 43], query: "450.000" }, ctx());
    expect(out.text).toContain("41 | pages 1");
    expect(out.text).toContain("42 | pages 2, 3");
    expect(out.text).toContain("43 | no word positions yet");
    expect(out.text).toContain('"450.000" found in 2 of 3 documents.');
  });
});

describe("a transaction report", () => {
  const preview = {
    id: null,
    title: "Wohnung Musterstadt",
    currency: "EUR",
    groups: [
      { name: "Kauf", count: 1, subtotal: -30000000 },
      { name: "Mieteinnahmen", count: 2, subtotal: 160000 },
      { name: "Sonstige", count: 1, subtotal: -1234 },
    ],
    total: -29841234,
    count: 4,
    yield: { formula: "Rendite = (1.600,00 € + 0,00 €) ÷ 300.000,00 € = 0,53 %\nRendite p. a. = 0,53 % ÷ 1,00 Jahre = 0,53 %", total: 0.0053, per_year: 0.0053 },
  };

  it("is computed by the server and only proposed; the model gets the figures to repeat", async () => {
    clients.finance.previewGroupedReport.mockResolvedValue(preview);
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("transaction_report", {
        title: "Wohnung Musterstadt",
        groups: [{ name: "Kauf", transaction_ids: [1] }, { name: "Mieteinnahmen", tag: "Miete" }],
        transaction_ids: [1, 2, 3, 4],
        yield: { investment_group: "Kauf", income_groups: ["Mieteinnahmen"] },
      }))
      .mockResolvedValueOnce(text("Bericht vorgeschlagen."));
    const res = await ask({ id: conversation.id, message: "Mach einen Bericht mit Rendite." });

    expect(clients.finance.previewGroupedReport).toHaveBeenCalledWith({
      title: "Wohnung Musterstadt",
      groups: [{ name: "Kauf", transaction_ids: [1] }, { name: "Mieteinnahmen", tag: "Miete" }],
      transaction_ids: [1, 2, 3, 4],
      yield: { investment_group: "Kauf", income_groups: ["Mieteinnahmen"], cost_groups: [] },
    });
    expect(clients.finance.createGroupedReport).not.toHaveBeenCalled();
    const card = res.blocks.find((b) => b.kind === "proposal")?.rows[0];
    expect(String(card?.summary).replace(/ /g, " ")).toBe(
      "Bericht „Wohnung Musterstadt“ als PDF: Kauf 1, Mieteinnahmen 2, Sonstige 1; 4 Buchungen, Summe -298.412,34 €, mit Rendite",
    );
    // The figures the answer may use come from the tool, subtotals and formula included.
    const toolMessage = vi.mocked(chat).mock.calls[1][0].messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content!.replace(/\u00a0/g, " ")).toContain("Mieteinnahmen: 2 bookings, subtotal 1.600,00 €");
    expect(toolMessage.content).toContain("Rendite p. a. = 0,53 %");
  });

  it("is saved on 'Ausführen' and offers its PDF", async () => {
    clients.finance.previewGroupedReport.mockResolvedValue(preview);
    const out = await tool("transaction_report").run({ title: "Wohnung Musterstadt", groups: [{ name: "Kauf", transaction_ids: [1] }] }, ctx());
    clients.finance.createGroupedReport.mockResolvedValue({ ...preview, id: 77 });
    const done = await executeAssistantProposal({ id: Number(out.block?.rows[0].proposal_id) });
    expect(done).toMatchObject({ status: "executed", result_download: "/finance/reports/grouped/77/pdf" });
    expect(String(done.result_summary).replace(/\u00a0/g, " ")).toContain("Rendite = (1.600,00 € + 0,00 €)");
    expect(clients.finance.createGroupedReport).toHaveBeenCalledWith({
      title: "Wohnung Musterstadt", groups: [{ name: "Kauf", transaction_ids: [1] }], transaction_ids: [], yield: null,
    });
  });

  it("takes the previous booking result as the bookings of the report", async () => {
    clients.finance.previewGroupedReport.mockResolvedValue(preview);
    await tool("transaction_report").run(
      { title: "x", groups: [{ name: "Kauf", transaction_ids: [1] }], from_previous_result: true },
      { ...ctx(), previous: (type) => (type === "transaction" ? [1, 2, 3] : undefined) },
    );
    expect(clients.finance.previewGroupedReport.mock.calls[0][0]).toMatchObject({ transaction_ids: [1, 2, 3] });
  });
});

describe("a card the rest of the question waits for", () => {
  it("keeps the step after the card, hands it back after Ausführen, and later turns read the card as executed", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", { name: "Sommer", photos: { favorite: true }, after_execute: "eine Collage aus dem Album machen" }))
      .mockResolvedValueOnce(text("Ich habe das Album „Sommer“ vorgeschlagen; sobald du es ausführst, mache ich die Collage."));
    const res = await ask({ id: conversation.id, message: "Leg ein Album mit meinen Favoriten an und mach dann eine Collage daraus." });
    await __settleSummariesForTests();

    const row = res.blocks.find((b) => b.kind === "proposal")!.rows[0]!;
    expect(row).toMatchObject({ status: "pending", continuation: "eine Collage aus dem Album machen" });
    const [stored] = await db.select().from(assistantProposal);
    expect(stored.continuation).toBe("eine Collage aus dem Album machen");
    // The argument is the loop's, not the action's.
    expect(stored.arguments).not.toHaveProperty("after_execute");
    const toolMessage = vi.mocked(chat).mock.calls[1]![0].messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("the app asks you to go on with: eine Collage aus dem Album machen");

    clients.photo.createAlbum.mockResolvedValue({ id: 31, name: "Sommer" });
    const done = await executeAssistantProposal({ id: Number(row.proposal_id) });
    expect(done).toMatchObject({ status: "executed", continuation: "eine Collage aus dem Album machen", result_route: "/fotos/alben/31" });

    // The next turn: the stored "NOT executed" is replaced by what became of the card.
    vi.mocked(chat).mockReset();
    vi.mocked(chat).mockResolvedValueOnce(noAreas()).mockResolvedValueOnce(text("Gut."));
    await ask({ id: conversation.id, message: "Die Karte ist ausgeführt. Mach jetzt weiter: eine Collage aus dem Album machen" });
    const request = vi.mocked(chat).mock.calls.map((c) => c[0]).find((r) => r.messages.some((m) => m.role === "tool"))!;
    const earlier = request.messages.find((m) => m.role === "tool")!;
    expect(earlier.content).toMatch(/^Proposal #\d+ \(Album „Sommer“ anlegen und 2 Fotos hinzufügen\) was EXECUTED by the user: Album „Sommer“ mit 2 Fotos angelegt \(\{"album_id":31\}\)\. It is done/);
    expect(request.messages.some((m) => m.role === "tool" && String(m.content).includes("NOT executed"))).toBe(false);
  });

  it("a question that goes on from an executed card follows the steps the card carries", async () => {
    const conversation = await createConversation({});
    const steps = [
      { tool: "add_photos_to_album", goal: "die besten aus A dazu" },
      { tool: "add_photos_to_album", goal: "die besten aus B dazu" },
    ];
    const [card] = await db.insert(assistantProposal).values({
      conversation_id: conversation.id, user_id: 711, tool: "create_album", arguments: { name: "Beste" },
      summary: "Album „Beste“ anlegen", status: "executed",
    }).returning({ id: assistantProposal.id });
    // The model's own words stay; the plan's steps go along.
    await setContinuation(card.id, "die besten aus A dazu, dann die besten aus B dazu", steps);
    await setContinuation(card.id, "anders", steps);
    const [stored] = await db.select().from(assistantProposal);
    expect(stored).toMatchObject({ continuation: "die besten aus A dazu, dann die besten aus B dazu", continuation_steps: steps });

    expect(await continuedCard(conversation.id, "Und jetzt die Fotos?")).toBeNull();
    const question = "Die Karte ist ausgeführt: Album „Beste“ angelegt. Mach jetzt weiter: die besten aus A dazu, dann die besten aus B dazu";
    expect(await continuedCard(conversation.id, question)).toEqual({ id: card.id, tool: "create_album", continuation: stored.continuation, steps });

    vi.mocked(chat).mockReset();
    vi.mocked(chat).mockResolvedValueOnce(noAreas()).mockResolvedValue(text("Gut."));
    await ask({ id: conversation.id, message: question });
    await __settleSummariesForTests();
    const requests = vi.mocked(chat).mock.calls.map((c) => c[0]);
    expect(requests.some((r) => r.messages.some((m) => m.role === "tool" && String(m.content).includes("The plan goes on from the card the user executed")))).toBe(true);
  });

  it("after Ausführen, the same card is not proposed again: the model reads that it ran", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", { name: "Sommer", photos: { favorite: true } }))
      .mockResolvedValueOnce(text("Ich habe das Album „Sommer“ vorgeschlagen."));
    const res = await ask({ id: conversation.id, message: "Leg ein Album mit meinen Favoriten an." });
    await __settleSummariesForTests();
    const id = Number(res.blocks.find((b) => b.kind === "proposal")!.rows[0]!.proposal_id);
    clients.photo.createAlbum.mockResolvedValue({ id: 31, name: "Sommer" });
    await executeAssistantProposal({ id });

    vi.mocked(chat).mockReset();
    vi.mocked(chat)
      .mockResolvedValueOnce(noAreas())
      .mockResolvedValueOnce(toolCall("create_album", { name: "Sommer", photos: { favorite: true } }))
      .mockResolvedValueOnce(text("Das Album ist angelegt."));
    const next = await ask({ id: conversation.id, message: "Die Karte ist ausgeführt. Mach jetzt weiter: das Album anlegen" });
    await __settleSummariesForTests();

    expect(next.blocks.some((b) => b.kind === "proposal")).toBe(false);
    expect(await db.select().from(assistantProposal)).toHaveLength(1);
    const refusal = vi.mocked(chat).mock.calls[2]![0].messages.filter((m) => m.role === "tool").at(-1)!;
    expect(refusal.content).toContain(`no new proposal: Proposal #${id} (Album „Sommer“ anlegen und 2 Fotos hinzufügen) was EXECUTED`);
  });

  it("a pending card is not doubled in its conversation, a discarded one may come again", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }] });
    const conversation = await createConversation({});
    const inConversation = { ...ctx(), conversationId: conversation.id };
    const first = await tool("create_album").run({ name: "Winter", photos: { favorite: true } }, inConversation);
    const id = Number(first.block?.rows[0].proposal_id);
    await expect(tool("create_album").run({ name: "Winter", photos: { favorite: true } }, inConversation))
      .rejects.toThrow(new RegExp(`Proposal #${id} \\(Album „Winter“[^)]*\\) already does exactly this`));
    // Another album is another card.
    await tool("create_album").run({ name: "Herbst", photos: { favorite: true } }, inConversation);

    await discardAssistantProposal({ id });
    const again = await tool("create_album").run({ name: "Winter", photos: { favorite: true } }, inConversation);
    expect(Number(again.block?.rows[0].proposal_id)).not.toBe(id);
  });

  it("a discarded card reads as discarded, and a placeholder is no continuation", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }] });
    const conversation = await createConversation({});
    vi.mocked(chat)
      .mockResolvedValueOnce(toolCall("create_album", { name: "Winter", photos: { favorite: true }, after_execute: "nichts" }))
      .mockResolvedValueOnce(text("Vorgeschlagen."));
    const res = await ask({ id: conversation.id, message: "Leg ein Album mit meinen Favoriten an." });
    await __settleSummariesForTests();
    const row = res.blocks.find((b) => b.kind === "proposal")!.rows[0]!;
    expect(row.continuation).toBeNull();
    await discardAssistantProposal({ id: Number(row.proposal_id) });

    vi.mocked(chat).mockReset();
    vi.mocked(chat).mockResolvedValueOnce(noAreas()).mockResolvedValueOnce(text("Ok."));
    await ask({ id: conversation.id, message: "Und jetzt?" });
    const request = vi.mocked(chat).mock.calls.map((c) => c[0]).find((r) => r.messages.some((m) => m.role === "tool"))!;
    expect(request.messages.find((m) => m.role === "tool")!.content).toMatch(/was DISCARDED by the user; nothing was changed\.$/);
  });
});
