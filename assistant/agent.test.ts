import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~encore/clients", async () => (await import("./clients.test-helper")).clients);
vi.mock("../trip-planner/plan-store", () => ({ listPlans: vi.fn() }));

import { calledEndpoints, clients, resetClients } from "./clients.test-helper";
import { listPlans } from "../trip-planner/plan-store";
import { __resetCalibrationForTests, albumChooserKey, albumSubsetGuard, personPickGuard, budgetForWindow, calibrateEstimate, buildSystemPrompt, cleanAnswer, NO_ROWS_MARKER, wantsNoRows, DATA_QUESTION_NUDGE, EMPTY_REPLY_NUDGE, EMPTY_RESULT_HINT, FAKE_CALL_NUDGE, FINAL_ANSWER_NUDGE, fitContext, givesUp, GROUNDING_NUDGE, groupGuard, groupsAsked, shareAsked, shareGuard, distinctAsked, distinctGuard, pickAsked, pickCountAsked, unpickedWriteGuard, personsTogetherGuard, isBareYes, isDataQuestion, looksLikeFakeToolCall, looksLikeUserData, loosenGuard, openQuestion, NO_ANSWER, OUT_OF_ROUNDS, parsePlan, planNudge, planStatus, planText, runTurn, timeGrounding, unbound, withHint, WRITE_PLAN_NAME, writePlanDefinition } from "./agent";
import { catalogFor, HAND_TOOLS } from "./catalog";
import { checkArguments } from "./arguments";
import { MalformedReplyError, type ChatRequest, type ChatReply } from "./llm-client";
import type { ChatMessage, TurnEvent } from "./types";
import { CHECK_ANSWER_NAME, isCheckRequest, ungroundedNudge, unverifiedNote } from "./verify";

const EVERYTHING = [
  "module.finance", "finance.view", "module.documents", "documents.view",
  "module.photos", "photos.view", "module.meters", "meters.view",
  "module.home", "home.view",
];
const USER = { userID: "7", permissions: EVERYTHING };
const NOW = new Date(2026, 9, 15, 10, 0, 0); // Thursday, 15 October 2026, local

/** A /chat stand-in that plays a script: one reply per round. */
function scripted(replies: Array<ChatReply | ((req: ChatRequest) => ChatReply)>) {
  const requests: ChatRequest[] = [];
  const fn = vi.fn(async (req: ChatRequest, onToken?: (t: string) => void) => {
    requests.push(JSON.parse(JSON.stringify(req)));
    const next = replies[requests.length - 1];
    if (!next) throw new Error("script ran out");
    const reply = typeof next === "function" ? next(req) : next;
    if (reply.content) onToken?.(reply.content);
    return reply;
  });
  return { fn, requests };
}

function calls(...list: Array<[string, Record<string, unknown>]>): ChatReply {
  return {
    content: null,
    finish_reason: "tool_calls",
    tool_calls: list.map(([name, args], i) => ({ id: `c${i}-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } })),
  };
}

function answer(text: string): ChatReply {
  return { content: text, tool_calls: [], finish_reason: "stop" };
}

/** The plan call's reply: the steps as the model writes them. */
function planReply(steps: Array<[string, string]>): ChatReply {
  return calls([WRITE_PLAN_NAME, { steps: steps.map(([tool, goal]) => ({ tool, goal })) }]);
}

beforeEach(() => {
  resetClients();
  vi.mocked(listPlans).mockReset();
});

/** An earlier turn that showed these ids, as a tool result would: an id no result showed is refused as a guess. */
function shownIds(...ids: number[]): ChatMessage[] {
  return [
    { role: "user", content: "Was gibt es?" },
    { role: "assistant", content: `Gefunden: ids ${ids.join(", ")}.` },
  ];
}

describe("the note under a replayed summary (stage 4 of assistent-wegfindung.md)", () => {
  it("counts as a tool note when the model copies it, and is stripped from an answer", () => {
    const note = "[summary of an earlier turn; tools then: list_transactions (3 rows). Follow-ups on those rows use from_previous_result.]";
    expect(looksLikeFakeToolCall(`Drei Buchungen.\n\n${note}`)).toBe(true);
    expect(cleanAnswer(`Drei Buchungen.\n\n${note}\n\nMehr nicht.`)).toBe("Drei Buchungen.\n\nMehr nicht.");
  });
});

describe("the example questions of #1524", () => {
  it("Lastschriften diesen Monat → upcoming_payments(channel direct_debit)", async () => {
    clients.finance.listUpcomingDebits.mockResolvedValue({
      from: "2026-10-15", until: "2026-10-31", count: 1, total_amount: "-84.00",
      items: [{ mandate_id: 3, account_label: "Giro", counterparty: "Stadtwerke Musterstadt", expected_date: "2026-10-20", overdue: false, typical_amount: "-84.00", interval_days: 30 }],
    });
    const { fn, requests } = scripted([
      calls(["upcoming_payments", { until: "2026-10-31", channel: "direct_debit" }]),
      answer("Bis Monatsende kommt noch eine Lastschrift: Stadtwerke Musterstadt, 84,00 €."),
    ]);
    const events: TurnEvent[] = [];

    const res = await runTurn({
      user: USER, history: [], question: "Welche Lastschriften muss ich in diesem Monat noch erwarten?",
      tools: catalogFor(USER), chat: fn, emit: (e) => events.push(e), now: NOW,
    });

    expect(clients.finance.listUpcomingDebits).toHaveBeenCalledWith({ from: undefined, until: "2026-10-31", channel: "direct_debit" });
    expect(res.answer).toContain("Stadtwerke");
    expect(res.rounds).toBe(2);
    expect(res.blocks[0]).toMatchObject({ kind: "debits", route: "/finanzen/zahlungen?channel=direct_debit", subtitle: "Nur Lastschriften" });
    // The tool result the model saw carries the sum the server computed.
    const toolMsg = requests[1].messages.find((m) => m.role === "tool") as { content: string };
    expect(toolMsg.content).toContain("-84.00");
    expect(events.map((e) => e.type)).toEqual(["tool_start", "tool_result", "token", "done"]);
    // question, tool call, tool result, answer
    expect(res.transcript.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
  });

  it("Protokolle der Eigentümerversammlung → list_categories, then search_documents with the slug", async () => {
    clients.documents.listDocumentCategories.mockResolvedValue({ items: [
      { id: 1, slug: "kapitalanlage", name: "Kapitalanlage", parent_id: null },
      { id: 2, slug: "kapitalanlage-immobilie-muenchen", name: "Immobilie München", parent_id: 1 },
    ] });
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [
      { id: 101, title: "Protokoll Eigentümerversammlung 2025", doc_date: "2025-06-12", correspondent_display: "Muster Hausverwaltung", category_slug: "kapitalanlage-immobilie-muenchen" },
    ] });
    const { fn, requests } = scripted([
      calls(["list_categories", {}]),
      calls(["search_documents", { q: "Protokoll Eigentümerversammlung", category: "kapitalanlage-immobilie-muenchen" }]),
      answer("Ich habe ein Protokoll gefunden."),
    ]);

    const res = await runTurn({
      user: USER, history: [], question: "Gib mir alle Protokolle der Eigentümerversammlung der Immobilie in München.",
      tools: catalogFor(USER), chat: fn, now: NOW,
    });

    expect(calledEndpoints()).toEqual(["documents.listDocumentCategories", "documents.searchDocumentsEndpoint"]);
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({
      q: "Protokoll Eigentümerversammlung", category: "kapitalanlage-immobilie-muenchen", mode: "hybrid",
    }));
    // The category tool shows the path, so the model can find "München".
    const catResult = requests[1].messages.at(-1) as { content: string };
    expect(catResult.content).toContain("Kapitalanlage › Immobilie München");
    expect(res.blocks.at(-1)?.route).toBe("/dokumente?q=Protokoll+Eigent%C3%BCmerversammlung&category=kapitalanlage-immobilie-muenchen");
  });

  it("Urlaubsreisen letztes Jahr → list_recaps(kind trip, 2025) and list_trip_plans together", async () => {
    clients.photo.listRecaps.mockResolvedValue({ recaps: [
      { id: 7, kind: "trip", title: "Sommer am Gardasee", subtitle: null, period_start: "2025-08-02", period_end: "2025-08-16", photo_count: 212 },
      { id: 8, kind: "trip", title: "Ostsee", subtitle: null, period_start: "2024-07-20", period_end: "2024-08-03", photo_count: 90 },
      { id: 9, kind: "person", title: "Mit Oma", subtitle: null, period_start: "2025-01-01", period_end: "2025-12-31", photo_count: 40 },
    ] });
    vi.mocked(listPlans).mockResolvedValue([
      { id: 4, title: "Gardasee", legTitles: ["Beispielort"], dayCount: 14, startDate: "2025-08-02", updatedAt: "2025-07-01" },
      { id: 5, title: "Herbst", legTitles: [], dayCount: 3, startDate: "2026-10-10", updatedAt: "2026-09-01" },
    ] as never);
    const { fn, requests } = scripted([
      calls(["list_recaps", { kind: "trip", year: 2025 }], ["list_trip_plans", { year: 2025 }]),
      answer("Letztes Jahr wart ihr am Gardasee."),
    ]);

    const res = await runTurn({
      user: USER, history: [], question: "Welche Urlaubsreisen haben wir letztes Jahr gemacht?",
      tools: catalogFor(USER), chat: fn, now: NOW,
    });

    expect(clients.photo.listRecaps).toHaveBeenCalledTimes(1);
    expect(listPlans).toHaveBeenCalledWith(7);
    const results = requests[1].messages.filter((m) => m.role === "tool") as Array<{ content: string }>;
    expect(results[0].content).toContain("Sommer am Gardasee");
    expect(results[0].content).not.toContain("Ostsee");
    expect(results[0].content).not.toContain("Mit Oma");
    expect(results[1].content).toContain("Gardasee");
    expect(results[1].content).not.toContain("Herbst");
    expect(res.blocks.map((b) => b.kind)).toEqual(["recaps", "trip_plans"]);
  });

  it("Album mit den Favoriten von 2025 → list_photos(favorite, 2025)", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 11, taken_at: "2025-03-01T10:00:00Z" }, { id: 12, taken_at: "2025-07-01T10:00:00Z" }] });
    const { fn } = scripted([
      calls(["list_photos", { favorite: true, date_from: "2025-01-01", date_to: "2025-12-31" }]),
      answer("Ich habe 2 favorisierte Fotos aus 2025 gefunden."),
    ]);

    const res = await runTurn({
      user: USER, history: [], question: "Mach mir ein Album mit allen favorisierten Bildern von 2025.",
      tools: catalogFor(USER), chat: fn, now: NOW,
    });

    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({
      favorite: true, dateFrom: "2025-01-01", dateTo: "2025-12-31",
    }));
    expect(res.blocks[0]).toMatchObject({
      kind: "photos", total: 2, route: "/fotos/galerie?favorite=true&dateFrom=2025-01-01&dateTo=2025-12-31",
    });
  });
});

describe("the loop", () => {
  it("grounds time and lists the catalog in the system prompt", async () => {
    const { fn, requests } = scripted([answer("Hallo.")]);
    await runTurn({ user: USER, history: [], question: "Hallo", tools: catalogFor(USER), chat: fn, now: NOW });
    const system = requests[0].messages[0] as { content: string };
    expect(system.content).toContain("Today is Thursday, 2026-10-15.");
    expect(system.content).toContain('"last year" = 2025-01-01..2025-12-31');
    expect(system.content).toContain("- upcoming_payments:");
    expect(requests[0].tools).toHaveLength(catalogFor(USER).length + 1); // + calculate
    expect(timeGrounding(NOW)).toContain('"last month" = 2026-09-01..2026-09-30');
  });

  it("a tool the user may not use is refused even when the model asks for it", async () => {
    const noFinance = { userID: "7", permissions: EVERYTHING.filter((p) => p !== "finance.view") };
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "Miete" }]),
      answer("Dafür habe ich keinen Zugriff."),
    ]);
    await runTurn({ user: noFinance, history: [], question: "Zeig mir die Miete", tools: HAND_TOOLS, chat: fn, now: NOW });
    expect(calledEndpoints()).toEqual([]);
    const result = requests[1].messages.at(-1) as { content: string };
    expect(result.content).toBe("error: list_transactions is not in the catalog");
    expect(requests[0].tools!.some((t) => (t as { function: { name: string } }).function.name === "list_transactions")).toBe(false);
  });

  it("a failing tool becomes an error the model can explain", async () => {
    clients.meter.listReadings.mockRejectedValue(new Error("meter not found"));
    const { fn, requests } = scripted([calls(["latest_readings", { meter_id: 99 }]), answer("Den Zähler gibt es nicht.")]);
    const events: TurnEvent[] = [];
    await runTurn({ user: USER, history: [], question: "Stand von Zähler 99?", tools: catalogFor(USER), chat: fn, now: NOW, emit: (e) => events.push(e) });
    expect((requests[1].messages.at(-1) as { content: string }).content).toBe("error: latest_readings failed: meter not found. Fix what it names and call again, or use another tool; do not repeat the same call.");
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({ error: "meter not found" });
  });

  it("the last round forbids tools, so the loop always ends with an answer", async () => {
    clients.finance.getOverview.mockResolvedValue({ sections: [], unassigned: [] });
    const { fn, requests } = scripted([
      calls(["list_accounts", {}]),
      { content: "Keine Konten.", tool_calls: [{ id: "z", type: "function", function: { name: "list_accounts", arguments: "{}" } }], finish_reason: "tool_calls" },
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Konten?", tools: catalogFor(USER), chat: fn, now: NOW, maxRounds: 2 });
    expect(requests.map((r) => r.tool_choice)).toEqual(["auto", "none"]);
    expect(res.answer).toBe("Keine Konten.");
    expect(clients.finance.getOverview).toHaveBeenCalledTimes(1);
  });

  it("past the schema budget the model gets describe_tools and fetches schemas first", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([
      calls(["list_meters", {}]),
      calls(["describe_tools", { names: ["list_meters"] }]),
      calls(["list_meters", {}]),
      answer("Keine Zähler."),
    ]);
    await runTurn({ user: USER, history: [], question: "Zähler?", tools: catalogFor(USER), chat: fn, now: NOW, schemaBudgetTokens: 1 });
    const offered = requests.map((r) => (r.tools ?? []).map((t) => (t as { function: { name: string } }).function.name));
    expect(offered[0]).toEqual(["describe_tools", "switch_area", "calculate"]);
    expect((requests[1].messages.at(-1) as { content: string }).content).toBe("error: call describe_tools for list_meters first");
    expect(offered[2]).toEqual(["describe_tools", "switch_area", "calculate", "list_meters"]);
    expect(clients.meter.listMeters).toHaveBeenCalledTimes(1);
    expect((requests[0].messages[0] as { content: string }).content).toContain("fetch a tool's argument schema with describe_tools");
  });

  it("reports the largest request's tokens, the window and the earlier questions it kept", async () => {
    const history: ChatMessage[] = [
      { role: "user", content: "alt ".repeat(5000) },
      { role: "assistant", content: "antwort" },
      { role: "user", content: "vorhin" },
      { role: "assistant", content: "ja" },
    ];
    const { fn } = scripted([
      { ...answer("Hallo."), usage: { n_ctx: 30000, prompt_tokens: 900, completion_tokens: 4 } },
    ]);
    const res = await runTurn({
      user: USER, history, question: "Hallo?", tools: [], chat: fn, now: NOW, contextTokens: 8100,
    });
    expect(res.context).toMatchObject({ used: 904, window: 30000, historyTurns: 2, keptTurns: 1, digested: 0, budget: 8100 - 1024 });
    expect(res.context.estimated).toBeGreaterThan(0);
    expect(res.context.estimated).toBeLessThanOrEqual(8100 - 1024);
  });

  it("budgets against the model's window, learnt from the first reply, and forgets the oldest first", async () => {
    __resetCalibrationForTests();
    // Eight earlier turns, each with a whole result of ~1000 estimated tokens.
    // The window leaves room for the fixed prompt (rules and every area's examples) plus a few whole results.
    const history: ChatMessage[] = [];
    const historyDigests: Record<string, string> = {};
    for (let i = 0; i < 8; i++) {
      history.push(
        { role: "user", content: `Frage ${i}` },
        { role: "assistant", content: null, tool_calls: [{ id: `h${i}`, type: "function", function: { name: "x", arguments: "{}" } }] },
        { role: "tool", tool_call_id: `h${i}`, content: `zeile ${i} `.repeat(400) },
        { role: "assistant", content: `Antwort ${i}` },
      );
      historyDigests[`h${i}`] = `[earlier result of x: turn ${i}]`;
    }
    const { fn, requests } = scripted([{ ...answer("Ja."), usage: { n_ctx: 10000, prompt_tokens: 3000, completion_tokens: 2 } }]);
    const res = await runTurn({
      user: USER, history, historyDigests, question: "Und?", tools: [], chat: fn, now: NOW, contextWindow: 10000,
    });
    const sent = requests[0]!.messages;
    // Every question stays; the oldest results shrank to their digests, the newest are whole.
    expect(sent.filter((m) => m.role === "user")).toHaveLength(9);
    const results = sent.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results[0]).toBe("[earlier result of x: turn 0]");
    expect(results.at(-1)).toBe("zeile 7 ".repeat(400));
    expect(res.context.digested).toBeGreaterThan(0);
    expect(res.context.digested).toBeLessThan(8);
    expect(res.context.window).toBe(10000);
    expect(res.context.keptTurns).toBe(8);
    __resetCalibrationForTests();
  });

  it("drops whole turns from the oldest end once every result is a digest", async () => {
    __resetCalibrationForTests();
    const history: ChatMessage[] = [];
    for (let i = 0; i < 12; i++) history.push({ role: "user", content: `frage ${i} `.repeat(300) }, { role: "assistant", content: `Antwort ${i}` });
    const { fn, requests } = scripted([answer("Ja.")]);
    const res = await runTurn({ user: USER, history, question: "Und?", tools: [], chat: fn, now: NOW, contextWindow: 9200 });
    const questions = requests[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
    expect(questions.at(-1)).toBe("Und?");
    expect(questions.length).toBeLessThan(13);
    // What stays is the newest end of the conversation, without gaps.
    expect(questions.at(-2)).toBe("frage 11 ".repeat(300));
    expect(res.context.keptTurns).toBe(questions.length - 1);
  });

  it("learns how many real tokens an estimated one is, within reason", () => {
    __resetCalibrationForTests();
    const before = budgetForWindow(30000);
    calibrateEstimate(10000, 13000);
    expect(budgetForWindow(30000)).toBeLessThan(before);
    for (let i = 0; i < 50; i++) calibrateEstimate(10000, 100000);
    expect(budgetForWindow(30000)).toBe(Math.floor((30000 * 0.95 - 1024) / 2));
    calibrateEstimate(100, 1000); // too small to say anything
    __resetCalibrationForTests();
    expect(budgetForWindow(30000)).toBe(before);
  });

  it("replays history and keeps the question when the context runs short", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "alt ".repeat(400) },
      { role: "assistant", content: "antwort ".repeat(400) },
      { role: "user", content: "neu" },
      { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "x", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t1", content: "row ".repeat(800) },
      { role: "assistant", content: null, tool_calls: [{ id: "t2", type: "function", function: { name: "y", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t2", content: "fresh" },
    ];
    const digests = new Map([["t1", "[earlier result of x: 3 rows]"]]);
    const removed = fitContext(messages, digests, 300, { protectFrom: 6, questionIndex: 3 });
    expect(removed).toBe(2);
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "assistant", "tool"]);
    expect((messages[3] as { content: string }).content).toBe("[earlier result of x: 3 rows]");
    expect((messages[5] as { content: string }).content).toBe("fresh");
    expect(buildSystemPrompt([], NOW, false)).toContain("no tools");
  });
});

describe("list routes", () => {
  it("a search within one account links to that account's list with the same filters", async () => {
    clients.finance.listTags.mockResolvedValue({ items: [{ name: "Strom" }] });
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    clients.finance.getOverview.mockResolvedValue({ sections: [], unassigned: [] });
    const tool = catalogFor(USER).find((t) => t.name === "list_transactions")!;
    const ctx = { user: USER, today: "2026-10-15" };

    const scoped = await tool.run({ account_id: 4, q: "Stadtwerke", from: "2026-01-01", to: "2026-09-30", tags: ["Strom"] }, ctx);
    expect(scoped.block?.route).toBe("/finanzen/uebersicht/konto/4?q=Stadtwerke&dateFrom=2026-01-01&dateTo=2026-09-30&tags=Strom");

    // Across accounts there is no list page showing the same set.
    const all = await tool.run({ q: "Stadtwerke" }, ctx);
    expect(all.block?.route).toBeUndefined();
  });
});

describe("answers without a tool behind them", () => {
  const INVENTED = "Hier sind deine 10 neuesten Buchungen:\n1. 14.10.2026 Supermarkt −23,40 €\n2. 13.10.2026 Tankstelle −61,00 €\n3. 12.10.2026 Gehalt 2.400,00 €";

  it("are recognised by amounts, dates or a numbered list", () => {
    expect(looksLikeUserData(INVENTED)).toBe(true);
    expect(looksLikeUserData("Das kostet 12,50 €.")).toBe(true);
    expect(looksLikeUserData("Am 2026-10-01 war das.")).toBe(true);
    expect(looksLikeUserData("Gern geschehen!")).toBe(false);
    expect(looksLikeUserData("Dazu brauche ich ein Konto. Welches meinst du?")).toBe(false);
  });

  it("are sent back once, withdrawn from the stream and kept out of the transcript", async () => {
    clients.finance.listTransactions.mockResolvedValue({
      items: [{ id: 41, booking_date: "2026-10-14", amount: "-9.99", currency_code: "EUR", counterparty: "Beispiel Markt", purpose: "Einkauf", tags: [] }],
      total: 1,
    });
    const { fn, requests } = scripted([
      answer(INVENTED),
      calls(["list_transactions", { limit: 10 }]),
      answer("Die neueste Buchung ist ein Einkauf bei Beispiel Markt."),
    ]);
    const events: TurnEvent[] = [];
    const res = await runTurn({
      user: USER, history: [], question: "Zeige mir die 10 neuesten Buchungen", tools: catalogFor(USER), chat: fn,
      emit: (e) => events.push(e), now: NOW,
    });

    expect(res.answer).toBe("Die neueste Buchung ist ein Einkauf bei Beispiel Markt.");
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ limit: 10 }));
    // The second request carried the invented draft and the nudge; the third no longer does.
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: GROUNDING_NUDGE });
    expect(JSON.stringify(requests[2]!.messages)).not.toContain(GROUNDING_NUDGE);
    expect(events.map((e) => e.type)).toContain("retract");
    expect(JSON.stringify(res.transcript)).not.toContain("Supermarkt");
  });

  it("are accepted the second time, and never questioned after a tool call or for small talk", async () => {
    const again = scripted([answer("Das waren 116,50 €."), answer("Das waren 116,50 €.")]);
    const res = await runTurn({ user: USER, history: [], question: "Wie viel war das?", tools: catalogFor(USER), chat: again.fn, now: NOW });
    expect(res.answer).toBe("Das waren 116,50 €.");
    expect(again.requests).toHaveLength(2);

    const thanks = scripted([answer("Gern geschehen!")]);
    await runTurn({ user: USER, history: [], question: "Danke!", tools: catalogFor(USER), chat: thanks.fn, now: NOW });
    expect(thanks.requests).toHaveLength(1);
  });

  it("a question about the user's data is recognised by what it names", () => {
    expect(isDataQuestion("Welche Zähler haben wir?")).toBe(true);
    expect(isDataQuestion("Was war der letzte Zählerstand?")).toBe(true);
    expect(isDataQuestion("Wie ist mein Kontostand?")).toBe(true);
    expect(isDataQuestion("Welche Flächen sind verpachtet?")).toBe(true);
    expect(isDataQuestion("Danke!")).toBe(false);
    expect(isDataQuestion("Wie heißt du?")).toBe(false);
  });

  it("a data question answered in prose without a tool is sent back once, then the tool is called", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [{ id: 3, name: "Strom Haus", type: "electricity", unit: "kWh", lastReadingValue: 1200, lastReadingAt: "2026-10-01T06:00:00Z" }] });
    const { fn, requests } = scripted([
      answer("Sie haben einen Stromzähler, einen Wasserzähler und einen Gaszähler."),
      calls(["list_meters", {}]),
      answer("Im System ist ein Zähler angelegt: Strom Haus."),
    ]);
    const events: TurnEvent[] = [];
    const res = await runTurn({ user: USER, history: [], question: "Welche Zähler haben wir?", tools: catalogFor(USER), chat: fn, now: NOW, emit: (e) => events.push(e) });
    expect(res.answer).toBe("Im System ist ein Zähler angelegt: Strom Haus.");
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: DATA_QUESTION_NUDGE });
    expect(events.map((e) => e.type)).toContain("retract");
    expect(JSON.stringify(res.transcript)).not.toContain("Gaszähler");
  });

  it("the second answer stands even without a tool, so a clarifying question survives", async () => {
    const { fn, requests } = scripted([answer("Welchen Zähler meinst du?"), answer("Welchen Zähler meinst du?")]);
    const res = await runTurn({ user: USER, history: [], question: "Wie ist der Zählerstand?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(res.answer).toBe("Welchen Zähler meinst du?");
    expect(requests).toHaveLength(2);
  });

  it("a tool with no rows says so, instead of letting the model fill in a household's usual meters", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([calls(["list_meters", {}]), answer("Im System sind keine Zähler angelegt.")]);
    await runTurn({ user: USER, history: [], question: "Welche Zähler gibt es?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect((requests[1]!.messages.at(-1) as { content: string }).content).toContain("No meter is registered in the system");
    expect(buildSystemPrompt(catalogFor(USER), NOW, false)).toContain("never name a meter, account, document, photo, security or trip that no tool returned");
  });

  it("are covered by the rules: the model knows nothing of the user's data", () => {
    const prompt = buildSystemPrompt(catalogFor(USER), NOW, false);
    expect(prompt).toContain("You know nothing about this user's data");
    expect(prompt).toContain('"Zeige mir die 10 neuesten Buchungen." → list_transactions(limit = 10)');
  });
});

describe("what the benchmark caught", () => {
  it("a tool call written as text is sent back, and the model then calls it", async () => {
    clients.photo.getPhotoDetailsBatch.mockResolvedValue({ photos: [{ id: 5, taken_at: "2025-06-01T10:00:00Z", location_city: "München" }] });
    const { fn, requests } = scripted([
      answer("Album vorgeschlagen.\n\n[tools behind this answer: list_photos {\"from_previous_result\":true} → 2 rows]"),
      calls(["list_photos", { from_previous_result: true, place: "München" }]),
      answer("Eins aus München."),
    ]);
    const events: TurnEvent[] = [];
    const res = await runTurn({
      user: USER, history: [], question: "Nur die aus München.", tools: catalogFor(USER), chat: fn,
      emit: (e) => events.push(e), now: NOW, previousRefs: { photo: [5, 6] },
    });
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: FAKE_CALL_NUDGE });
    expect(events.some((e) => e.type === "retract")).toBe(true);
    expect(res.answer).toBe("Eins aus München.");
  });

  it("the forced last round's call-as-text is asked once more for words, and never shown", async () => {
    const raw = "<|tool_call>call:list_transactions{from:<|\"|>2019-01-01<|\"|>}<tool_call|>";
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const loop = scripted([calls(["list_transactions", { q: "a" }]), answer(raw), answer("Dazu habe ich keine Buchungen gefunden.")]);
    const res = await runTurn({ user: USER, history: [], question: "Kauf?", tools: catalogFor(USER), chat: loop.fn, now: NOW, maxRounds: 2 });
    expect(loop.requests[2]!.messages.at(-1)).toEqual({ role: "user", content: FINAL_ANSWER_NUDGE });
    expect(loop.requests[2]!.tools).toBeUndefined();
    expect(res.answer).toBe("Dazu habe ich keine Buchungen gefunden.");

    const stubborn = scripted([calls(["list_transactions", { q: "b" }]), answer(raw), answer(raw)]);
    const again = await runTurn({ user: USER, history: [], question: "Kauf?", tools: catalogFor(USER), chat: stubborn.fn, now: NOW, maxRounds: 2 });
    expect(again.answer).toBe(OUT_OF_ROUNDS);
  });

  it("an empty reply after the tool results is asked once more for words", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const loop = scripted([calls(["list_transactions", { q: "a" }]), answer(""), answer("Keine Buchungen gefunden.")]);
    const res = await runTurn({ user: USER, history: [], question: "Kauf?", tools: catalogFor(USER), chat: loop.fn, now: NOW });
    expect(loop.requests[2]!.messages.at(-1)).toEqual({ role: "user", content: FINAL_ANSWER_NUDGE });
    expect(loop.requests[2]!.tools).toBeUndefined();
    expect(res.answer).toBe("Keine Buchungen gefunden.");
    expect(res.rounds).toBe(3);

    const silent = scripted([calls(["list_transactions", { q: "b" }]), answer(""), answer("")]);
    const again = await runTurn({ user: USER, history: [], question: "Kauf?", tools: catalogFor(USER), chat: silent.fn, now: NOW });
    expect(again.answer).toBe(NO_ANSWER);
    expect(silent.requests).toHaveLength(3);
  });

  it("a second search in the same turn replaces the first one's rows beside the answer", async () => {
    // Searching again means the first rows did not fit; both tables showed
    // a list of near misses above the one the answer is about.
    clients.documents.searchDocumentsEndpoint
      .mockResolvedValueOnce({ items: [{ id: 1, title: "Beitragsbescheid" }, { id: 2, title: "Bonusprogramm" }] })
      .mockResolvedValueOnce({ items: [{ id: 3, title: "Gesundheitsdividende einlösen" }] });
    const loop = scripted([
      calls(["search_documents", { q: "TK" }]),
      calls(["search_documents", { q: "Gesundheitsdividende" }]),
      answer("Ein Dokument passt."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "TK Gesundheitsdividende?", tools: catalogFor(USER), chat: loop.fn, now: NOW });
    expect(res.blocks.map((b) => [b.tool, b.rows.map((r) => r.id)])).toEqual([["search_documents", [3]]]);

    // Lists are not searches: two accounts are two results.
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 9, booking_date: "2026-10-01", amount: "-1.00" }], total: 1 });
    clients.finance.getOverview.mockResolvedValue({ sections: [], unassigned: [] });
    const two = scripted([calls(["list_transactions", { account_id: 1 }], ["list_transactions", { account_id: 2 }]), answer("Zwei.")]);
    const both = await runTurn({ user: USER, history: [], question: "?", tools: catalogFor(USER), chat: two.fn, now: NOW });
    expect(both.blocks.filter((b) => b.tool === "list_transactions")).toHaveLength(2);
  });

  it("a document list from any tool replaces the document lists before it", async () => {
    // Tax documents, then a search, then the summary of what it read: one
    // trail to one list. The steps line keeps the trail.
    clients.documents.listTaxDocuments.mockResolvedValue({
      year: 2025, total_documents: 1,
      sections: [{ slug: "anlage-n", name: "Anlage N", group: "Einkünfte", documents: [{ source: "user", confidence: null, document: { id: 1, title: "Lohnsteuerbescheinigung", original_filename: "l.pdf", doc_date: "2025-12-10", correspondent_display: "Finanzamt Musterstadt", sender: null } }] }],
    });
    clients.documents.searchDocumentsEndpoint
      .mockResolvedValueOnce({ items: [{ id: 2, title: "Rechnung PV-Anlage" }, { id: 3, title: "Förderantrag" }] });
    clients.documents.getDocument.mockImplementation(async ({ id }: { id: number }) => ({ id, title: id === 2 ? "Rechnung PV-Anlage" : "Förderantrag", summary: "…" }));
    const loop = scripted([
      calls(["tax_documents", { year: 2025 }]),
      calls(["search_documents", { q: "PV-Anlage" }]),
      calls(["get_document_summary", { ids: [2, 3] }]),
      answer("Die Rechnung und der Förderantrag."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "PV-Rechnung?", tools: catalogFor(USER), chat: loop.fn, now: NOW });
    expect(clients.documents.listTaxDocuments).toHaveBeenCalledTimes(1);
    expect(res.blocks.map((b) => b.tool)).toEqual(["get_document_summary"]);
    expect(res.blocks[0]!.rows.map((r) => r.id)).toEqual([2, 3]);
    // The trail stays: every lookup is a step with its row count.
    expect(res.toolResults && Object.keys(res.toolResults)).toHaveLength(3);
  });

  it("a repeated call with the same arguments is answered from above, not run again", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const { fn, requests } = scripted([
      calls(["list_transactions", { from: "2019-01-01", to: "2019-12-31" }]),
      calls(["list_transactions", { to: "2019-12-31", from: "2019-01-01" }]),
      answer("Keine Buchungen 2019."),
    ]);
    await runTurn({ user: USER, history: [], question: "2019?", tools: catalogFor(USER), chat: fn, now: NOW });
    // One list call and its one probe (the period dropped); the repeat ran nothing.
    expect(clients.finance.listTransactions).toHaveBeenCalledTimes(2);
    expect(String(requests[1]!.messages.at(-1)!.content)).toContain("No bookings match the period 2019-01-01..2019-12-31 (without it: 0, which is everything)");
    expect(String(requests[2]!.messages.at(-1)!.content)).toContain("you already called list_transactions");
  });

  it("an answer ending with the no-rows line keeps its rows out of the chat", async () => {
    // Asked for flights, found coffee bills: the model says so and ends with
    // the marker; the answer stands alone and the marker is not shown.
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 9, booking_date: "2026-06-06", counterparty: "Beispiel Café Musterland", amount: "-2.51" }], total: 1 });
    clients.finance.getOverview.mockResolvedValue({ sections: [], unassigned: [] });
    const loop = scripted([
      calls(["list_transactions", { q: "Musterland" }]),
      answer(`Es gibt Buchungen mit "Musterland", aber keine Flugbuchung.\n\n${NO_ROWS_MARKER}`),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Flug nach Musterland?", tools: catalogFor(USER), chat: loop.fn, now: NOW });
    expect(res.answer).toBe('Es gibt Buchungen mit "Musterland", aber keine Flugbuchung.');
    expect(res.blocks).toEqual([]);
    expect(Object.keys(res.toolResults)).toHaveLength(1);

    // Without the line the rows stay beside the answer.
    const plain = scripted([calls(["list_transactions", { q: "Musterland" }]), answer("Eine Buchung.")]);
    const kept = await runTurn({ user: USER, history: [], question: "Musterland?", tools: catalogFor(USER), chat: plain.fn, now: NOW });
    expect(kept.blocks).toHaveLength(1);
  });

  it("notes about tools are taken out of the answer", () => {
    expect(cleanAnswer("Zwei Protokolle gefunden.\n\n*Tools: list_categories, search_documents*")).toBe("Zwei Protokolle gefunden.");
    expect(cleanAnswer("Werkzeuge: list_recaps\nOstsee 2024")).toBe("Ostsee 2024");
    expect(cleanAnswer("Das Tool hat 3 Treffer.")).toBe("Das Tool hat 3 Treffer.");
    expect(cleanAnswer("Keine Flüge.\n\n[[ohne Liste]]")).toBe("Keine Flüge.");
    expect(wantsNoRows("Keine Flüge. [[ ohne liste ]]")).toBe(true);
    expect(wantsNoRows("Keine Flüge.")).toBe(false);
    expect(looksLikeFakeToolCall("[tools behind this answer: x]")).toBe(true);
    expect(looksLikeFakeToolCall("Ich rufe gleich die Buchungen ab.")).toBe(false);
  });

  it("trimming drops a whole earlier turn, never a tool call without its question", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "alt ".repeat(200) },
      { role: "assistant", content: null, tool_calls: [{ id: "h1", type: "function", function: { name: "x", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "h1", content: "digest ".repeat(200) },
      { role: "assistant", content: "antwort ".repeat(200) },
      { role: "user", content: "neu" },
    ];
    const removed = fitContext(messages, new Map(), 60, { protectFrom: 6, questionIndex: 5 });
    expect(removed).toBe(4);
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
  });
});

describe("Abbrechen", () => {
  it("starts no further round or tool once the turn is cancelled", async () => {
    const controller = new AbortController();
    clients.meter.listMeters.mockImplementation(async () => {
      controller.abort();
      return { meters: [] };
    });
    const { fn } = scripted([
      planReply([["list_meters", "die Zähler"], ["list_accounts", "die Konten"]]),
      calls(["list_meters", {}], ["list_accounts", {}]),
      answer("Keine Zähler."),
    ]);
    const events: TurnEvent[] = [];

    await expect(runTurn({
      user: USER, history: [], question: "Zähler und Konten?", tools: catalogFor(USER), chat: fn, now: NOW,
      emit: (e) => events.push(e), signal: controller.signal,
    })).rejects.toThrow();

    // The running tool finishes; the next one and the next round never start.
    expect(fn).toHaveBeenCalledTimes(2);
    expect(clients.finance.listAccounts).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual(["tool_start", "tool_result"]);
  });

  it("hands the signal to every model call", async () => {
    const controller = new AbortController();
    const { fn } = scripted([answer("Hallo.")]);
    await runTurn({ user: USER, history: [], question: "Hallo", tools: catalogFor(USER), chat: fn, now: NOW, signal: controller.signal });
    expect(fn.mock.calls[0]![2]).toBe(controller.signal);
  });
});

describe("the user's permissions (#1648)", () => {
  const NO_FINANCE = { userID: "8", permissions: ["module.assistant", "module.meters", "meters.view"] };

  it("the prompt names the areas the user may use and those without permission", () => {
    const prompt = buildSystemPrompt(catalogFor(NO_FINANCE), NOW, false, [], NO_FINANCE.permissions);
    const access = prompt.slice(prompt.indexOf("Access of this user:"));
    expect(access).toMatch(/May use: Zähler/);
    expect(access).toMatch(/No permission for: Finanzen[^\n]*Dokumente[^\n]*Fotos/);
    expect(prompt).toContain("Für Finanzen fehlt dir die Berechtigung");
  });

  it("a user with every area has no line without permission", () => {
    const prompt = buildSystemPrompt(catalogFor(USER), NOW, false, [], USER.permissions);
    expect(prompt).toContain("Access of this user:");
    expect(prompt).not.toContain("No permission for:");
  });

  it("names the proposals the catalog offers", () => {
    const user = { userID: "9", permissions: [...EVERYTHING, "albums.manage"] };
    const prompt = buildSystemPrompt(catalogFor(user), NOW, false, [], user.permissions);
    expect(prompt).toMatch(/Changes you can propose: [^\n]*create_album/);
  });

  it("a question about a missing area is answered with the missing permission, without a tool and without a nudge", async () => {
    const { fn, requests } = scripted([answer("Für Finanzen fehlt dir die Berechtigung – wende dich an einen Administrator.")]);
    const res = await runTurn({ user: NO_FINANCE, history: [], question: "Wie ist mein Kontostand?", tools: catalogFor(NO_FINANCE), chat: fn, now: NOW });
    expect(res.answer).toContain("fehlt dir die Berechtigung");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.tools?.map((t) => t.function.name) ?? []).not.toContain("list_accounts");
    expect(calledEndpoints()).toHaveLength(0);
  });

  it("a user with every area is still pushed to a tool, whatever the draft says", async () => {
    clients.finance.getOverview.mockResolvedValue({ sections: [], unassigned: [] });
    const { fn, requests } = scripted([
      answer("Dafür fehlt dir die Berechtigung."),
      calls(["list_accounts", {}]),
      answer("Im System sind keine Konten angelegt."),
    ]);
    await runTurn({ user: USER, history: [], question: "Wie ist mein Kontostand?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: DATA_QUESTION_NUDGE });
  });

  it("a refused call reaches the model as no access, not as an empty result", async () => {
    clients.finance.getOverview.mockRejectedValue(Object.assign(new Error("account not accessible"), { code: "permission_denied" }));
    const { fn, requests } = scripted([calls(["list_accounts", {}]), answer("Dieses Konto kann ich nicht öffnen.")]);
    await runTurn({ user: USER, history: [], question: "Wie ist mein Kontostand?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect((requests[1]!.messages.at(-1) as { content: string }).content).toContain("no access (permission_denied)");
  });
});

describe("the router and the area packages (stage 1 of assistent-wegfindung.md)", () => {
  const names = (req: ChatRequest) => (req.tools ?? []).map((t) => (t as { function: { name: string } }).function.name);

  it("offers only the tools of the areas the question names, plus switch_area, and the other areas by name", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([calls(["list_meters", {}]), answer("Keine Zähler.")]);
    const res = await runTurn({ user: USER, history: [], question: "Welche Zähler haben wir?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(names(requests[0]!)).toEqual(["describe_tools", "switch_area", "calculate", "list_meters", "latest_readings", "consumption_report"]);
    const system = (requests[0]!.messages[0] as { content: string }).content;
    expect(system).toContain("- list_meters:");
    expect(system).not.toContain("- list_photos:");
    expect(system).not.toContain("Rules for photos:");
    expect(system).toContain("Other areas, added with switch_area(area):\n- finance:");
    expect(system).toContain('1. "Wie viel Strom haben wir letztes Jahr verbraucht?"');
    expect(system).not.toContain("Zeige mir die 10 neuesten Buchungen");
    expect(res).toMatchObject({ areas: ["meters"], routing: "keywords" });
  });

  it("the fixed part of the prompt comes first, then the day, the user, the areas", () => {
    const prompt = buildSystemPrompt(catalogFor(USER), NOW, false, ["document 1: x"], USER.permissions, ["photos"], ["finance"]);
    const at = (s: string) => prompt.indexOf(s);
    expect(at("You are the assistant")).toBe(0);
    expect(at("Today is")).toBeGreaterThan(0);
    expect(at("Access of this user:")).toBeGreaterThan(at("Today is"));
    expect(at("Working set")).toBeGreaterThan(at("Access of this user:"));
    expect(at("Rules for photos:")).toBeGreaterThan(at("Working set"));
    expect(at("Tools you may call:")).toBeGreaterThan(at("Rules for photos:"));
    expect(at("Examples of chained calls:")).toBeGreaterThan(at("Tools you may call:"));
    expect(at("Other areas")).toBeGreaterThan(at("Examples of chained calls:"));
  });

  it("with no area recognised, every area is in play, as before the router", async () => {
    const { fn, requests } = scripted([answer("Hallo!")]);
    const res = await runTurn({ user: USER, history: [], question: "Hallo", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(names(requests[0]!)).toEqual(["calculate", ...catalogFor(USER).map((t) => t.name)]);
    expect((requests[0]!.messages[0] as { content: string }).content).not.toContain("Other areas");
    expect(res.routing).toBe("all");
  });

  it("switch_area adds an area's rules, tools and examples for the rest of the turn", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([
      calls(["switch_area", { area: "meters" }]),
      calls(["list_meters", {}]),
      answer("Keine Zähler."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Zeig mir die 10 neuesten Buchungen", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(names(requests[0]!)).not.toContain("list_meters");
    const pkg = (requests[1]!.messages.at(-1) as { content: string }).content;
    expect(pkg).toContain("Tools of meters:\n- list_meters:");
    expect(pkg).toContain("Examples of chained calls:");
    expect(names(requests[1]!)).toContain("list_meters");
    expect(names(requests[1]!)).toContain("list_transactions");
    expect(clients.meter.listMeters).toHaveBeenCalledTimes(1);
    expect(res.areas).toEqual(["finance", "meters"]);
  });

  it("switch_area refuses an unknown area and notes one already in play", async () => {
    const { fn, requests } = scripted([
      calls(["switch_area", { area: "weather" }], ["switch_area", { area: "finance" }]),
      answer("Ok."),
    ]);
    await runTurn({ user: USER, history: [], question: "Zeig mir die 10 neuesten Buchungen", tools: catalogFor(USER), chat: fn, now: NOW });
    const results = requests[1]!.messages.filter((m) => m.role === "tool").map((m) => (m as { content: string }).content);
    expect(results[0]).toMatch(/^error: unknown area; one of finance, depot/);
    expect(results[1]).toBe("finance is already in play; its tools are offered.");
  });

  it("a tool of another area called by name runs, and its area joins the turn", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([calls(["list_meters", {}]), answer("Keine Zähler.")]);
    const res = await runTurn({ user: USER, history: [], question: "Zeig mir die 10 neuesten Buchungen", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(clients.meter.listMeters).toHaveBeenCalledTimes(1);
    expect(names(requests[1]!)).toContain("consumption_report");
    expect(res.areas).toEqual(["finance", "meters"]);
  });

  it("describe_tools on a tool of another area brings that area's rules along", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [], total: 0 });
    const { fn, requests } = scripted([
      calls(["describe_tools", { names: ["list_photos"] }]),
      answer("Keine Fotos."),
    ]);
    await runTurn({ user: USER, history: [], question: "Zeig mir die 10 neuesten Buchungen", tools: catalogFor(USER), chat: fn, now: NOW });
    const described = (requests[1]!.messages.at(-1) as { content: string }).content;
    expect(described).toContain("list_photos:");
    expect(described).toContain("Rules for photos:");
    expect(names(requests[1]!)).toContain("list_photos");
  });

  it("the model stage runs only when asked for and nothing cheaper decided", async () => {
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const { fn, requests } = scripted([
      { content: null, finish_reason: "tool_calls", tool_calls: [{ id: "r", type: "function", function: { name: "choose_areas", arguments: JSON.stringify({ areas: ["meters"] }) } }] },
      calls(["list_meters", {}]),
      answer("Keine Zähler."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Was haben wir so alles installiert?", tools: catalogFor(USER), chat: fn, now: NOW, routeModel: true });
    expect(requests[0]!.tool_choice).toBe("required");
    expect(names(requests[0]!)).toEqual(["choose_areas"]);
    expect(names(requests[1]!)).toEqual(["describe_tools", "switch_area", "calculate", "list_meters", "latest_readings", "consumption_report"]);
    expect(res).toMatchObject({ areas: ["meters"], routing: "model", rounds: 2 });

    const quiet = scripted([calls(["list_meters", {}]), answer("Keine Zähler.")]);
    await runTurn({ user: USER, history: [], question: "Welche Zähler haben wir?", tools: catalogFor(USER), chat: quiet.fn, now: NOW, routeModel: true });
    expect(quiet.requests).toHaveLength(2);
    expect(names(quiet.requests[0]!)).not.toContain("choose_areas");
  });

  it("a follow-up inherits the previous turn's area", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [], total: 0 });
    const history: ChatMessage[] = [
      { role: "user", content: "Zeig meine Favoriten von 2025." },
      { role: "assistant", content: null, tool_calls: [{ id: "h1", type: "function", function: { name: "list_photos", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "h1", content: "[earlier result of list_photos: 3 rows, ids 1,2,3]" },
      { role: "assistant", content: "Du hast 3 Favoriten aus 2025." },
    ];
    const { fn, requests } = scripted([calls(["list_photos", { from_previous_result: true, place: "München" }]), answer("Eins.")]);
    const res = await runTurn({ user: USER, history, question: "Nur die aus München.", tools: catalogFor(USER), chat: fn, now: NOW, previousRefs: { photo: [1, 2, 3] } });
    expect(names(requests[0]!)).toContain("list_photos");
    expect(names(requests[0]!)).not.toContain("list_meters");
    expect(res.routing).toBe("inherited");
  });
});

describe("tools written for the model (stage 2 of assistent-wegfindung.md)", () => {
  it("refuses a call whose arguments do not fit the schema, names the argument, and runs the corrected call", async () => {
    clients.finance.listPortfolioTransactions.mockResolvedValue({ items: [], total: 0, sums: { net_amount: "0", fees: "0", taxes: "0" } });
    const { fn, requests } = scripted([
      calls(["depot_transactions", { kind: "purchase", from: "2025" }]),
      calls(["depot_transactions", { kind: "buy", from: "2025-01-01" }]),
      answer("Keine Käufe 2025."),
    ]);
    const events: TurnEvent[] = [];
    const logged: Array<{ tool: string; error?: string }> = [];
    await runTurn({
      user: USER, history: [], question: "Welche Wertpapiere habe ich 2025 gekauft?", tools: catalogFor(USER), chat: fn, now: NOW,
      emit: (e) => events.push(e), log: (e) => logged.push({ tool: e.tool, error: e.error }),
    });
    const refused = String(requests[1]!.messages.at(-1)!.content);
    expect(refused).toBe('error: depot_transactions was not run: kind must be one of buy, sell, in, out, dividend, split, corp_action, tax; got "purchase"; from must be a day, YYYY-MM-DD; got "2025". For the year 2025 use 2025-01-01. Call depot_transactions again with the corrected arguments.');
    // Nothing ran for the refused call; the corrected one did.
    expect(clients.finance.listPortfolioTransactions).toHaveBeenCalledTimes(1);
    expect(clients.finance.listPortfolioTransactions).toHaveBeenCalledWith(expect.objectContaining({ kind: "buy", from: "2025-01-01" }));
    expect(events.filter((e) => e.type === "tool_result")).toMatchObject([{ rowCount: 0, error: expect.stringContaining("kind must be one of") }, { rowCount: 0 }]);
    expect(logged).toEqual([{ tool: "depot_transactions", error: expect.stringContaining("purchase") }, { tool: "depot_transactions", error: undefined }]);
  });

  it("refuses an album id no result showed, and runs the call with the id the album list printed (feedback-22)", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [
      { id: 61, user_id: 7, name: "Beispielstadt und Musterberg", event_name: null, oldest_photo_at: "2025-03-02", newest_photo_at: "2025-03-14", photo_count: 80, is_shared: false },
    ] });
    clients.photo.listPhotos.mockResolvedValue({ photos: [] });
    const { fn, requests } = scripted([
      calls(["list_photos", { album_ids: [5807], rank_by: "aesthetics", direction: "desc", limit: 20 }]),
      calls(["list_albums", { month: 3 }]),
      calls(["list_photos", { album_ids: [61], rank_by: "aesthetics", direction: "desc", limit: 20 }]),
      answer("Keine Fotos."),
    ]);
    await runTurn({ user: USER, history: [], question: "Die 20 Fotos mit der besten Ästhetik aus dem Album aus Beispielland im März.", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(String(requests[1]!.messages.at(-1)!.content)).toContain("list_photos was not run: it names the id 5807, which no tool result of this chat showed");
    // Nothing read the made-up album; the album the list printed was read.
    const albumReads = clients.photo.listPhotos.mock.calls.map((c) => (c[0] as { albumIds?: string }).albumIds);
    expect(albumReads).not.toContain("5807");
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ albumIds: "61", sortBy: "aesthetics" }));
  });

  it("an unknown argument names the one most likely meant", async () => {
    const { fn, requests } = scripted([
      calls(["list_transactions", { acount_id: 1 }]),
      answer("Hm."),
    ]);
    await runTurn({ user: USER, history: [], question: "Buchungen?", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(String(requests[1]!.messages.at(-1)!.content)).toContain("unknown argument acount_id; did you mean account_id?");
    expect(clients.finance.listTransactions).not.toHaveBeenCalled();
  });

  it("a list tool with no rows says which filter to loosen and what that brings", async () => {
    clients.finance.listTransactions
      .mockResolvedValueOnce({ items: [], total: 0 })  // the call
      .mockResolvedValueOnce({ items: [], total: 412 }) // without q
      .mockResolvedValueOnce({ items: [], total: 3 });  // without the period
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "Flug", from: "2026-09-01", to: "2026-09-30" }]),
      answer("Im September keine Flüge."),
    ]);
    await runTurn({ user: USER, history: [], question: "Flüge im September?", tools: catalogFor(USER), chat: fn, now: NOW });
    const text = String(requests[1]!.messages.at(-1)!.content);
    expect(text).toContain("(0 rows)");
    expect(text).toContain('No bookings match. The same call with one filter dropped: without q "Flug": 412; without the period 2026-09-01..2026-09-30: 3. Call again with the period 2026-09-01..2026-09-30 dropped and every other filter kept: that brings the 3 rows closest to the question. Dropping q "Flug" instead would bring rows the user did not ask for.');
    // The probes ask for one row each, the query otherwise unchanged.
    expect(clients.finance.listTransactions).toHaveBeenNthCalledWith(2, expect.objectContaining({ q: undefined, from: "2026-09-01", limit: 1 }));
    expect(clients.finance.listTransactions).toHaveBeenNthCalledWith(3, expect.objectContaining({ q: "Flug", from: undefined, to: undefined, limit: 1 }));
  });

  it("a result with no rows and no hint of its own gets the loop's hint, but only when the call had filters", () => {
    const empty = { text: "(0 rows)", digest: "d", rowCount: 0 };
    expect(withHint(empty, { q: "x" })).toBe(`(0 rows)\n\n${EMPTY_RESULT_HINT}`);
    expect(withHint(empty, {})).toBe("(0 rows)");
    expect(withHint(empty, { tags: [], q: "" })).toBe("(0 rows)");
    expect(withHint({ ...empty, hint: "own hint" }, {})).toBe("(0 rows)\n\nown hint");
    expect(withHint({ text: "rows", digest: "d", rowCount: 2 }, { q: "x" })).toBe("rows");
  });

  it("the general rules tell the model to act on the hint and on an error", () => {
    const prompt = buildSystemPrompt(catalogFor(USER), NOW, false);
    expect(prompt).toContain("call the tool again once with that filter dropped before you tell the user nothing exists");
    expect(prompt).toContain("A tool error names the argument and the allowed values: fix that argument and call again");
  });
});

describe("the plan of a multi-step question (stage 3 of assistent-wegfindung.md)", () => {
  const names = (req: ChatRequest) => (req.tools ?? []).map((t) => (t as { function: { name: string } }).function.name);
  const QUESTION = "Welche Rechnungen der Musterfirma Haustechnik liegen vor, und sind sie alle bezahlt?";

  function invoicesAndBookings() {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [] });
    clients.documents.listDocuments.mockResolvedValue({ items: [{ id: 201, title: "Rechnung Heizungswartung", doc_date: "2026-09-02", correspondent_display: "Musterfirma Haustechnik" }], total: 1 });
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 9, booking_date: "2026-09-10", amount: "-120.50", counterparty: "Musterfirma Haustechnik", purpose: "RE-2026-0101" }], total: 1 });
  }

  it("asks for a plan first, bound to write_plan and the round-1 tools, then follows it and ticks off the steps", async () => {
    invoicesAndBookings();
    const { fn, requests } = scripted([
      planReply([["search_documents", "die Rechnungen der Musterfirma"], ["list_transactions", "die Zahlungen an sie"]]),
      calls(["search_documents", { correspondent: "Musterfirma Haustechnik" }]),
      calls(["list_transactions", { q: "Musterfirma Haustechnik" }]),
      answer("Eine Rechnung, bezahlt am 10.09.2026."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: QUESTION, tools: catalogFor(USER), chat: fn, now: NOW });

    // The plan call: forced to write_plan, the real tools alongside, a small budget.
    const planCall = requests[0]!;
    expect(planCall.tool_choice).toEqual({ type: "function", function: { name: WRITE_PLAN_NAME } });
    expect(planCall.max_tokens).toBe(320);
    expect(names(planCall)).toContain("search_documents");
    expect(names(planCall)).toContain("list_transactions");
    expect(names(planCall)).toContain(WRITE_PLAN_NAME);
    expect(planCall.messages.at(-1)).toEqual({ role: "user", content: QUESTION });
    const planTool = planCall.tools!.find((t) => (t as { function: { name: string } }).function.name === WRITE_PLAN_NAME);
    const schema = (planTool as { function: { parameters: { properties: { steps: { items: { properties: { tool: { enum: string[] } } } } } } } }).function.parameters.properties.steps.items.properties.tool.enum;
    expect(schema).toContain("search_documents");
    expect(schema).not.toContain("list_meters");

    // Round 1 reads the plan as a tool round; the tool list is the same as the plan call's.
    const round1 = requests[1]!;
    expect(names(round1)).toEqual(names(planCall));
    expect(round1.tool_choice).toBe("auto");
    const planMessage = round1.messages.at(-1)!;
    expect(planMessage.role).toBe("tool");
    expect(String(planMessage.content)).toBe("Plan:\n[ ] 1. search_documents — die Rechnungen der Musterfirma\n[ ] 2. list_transactions — die Zahlungen an sie\nNext: step 1, search_documents — die Rechnungen der Musterfirma. Call it now; when every step is done, answer. Skip a step only when the results above already cover it.");
    // After step 1 the result ends with the ticked plan and the next step.
    const afterStep1 = String(requests[2]!.messages.at(-1)!.content);
    expect(afterStep1).toContain("Rechnung Heizungswartung");
    expect(afterStep1).toMatch(/\n\nPlan: 1 of 2 steps done\. Next: step 2, list_transactions — die Zahlungen an sie\. Call it now/);
    const afterStep2 = String(requests[3]!.messages.at(-1)!.content);
    expect(afterStep2).toMatch(/\n\nEvery planned step is done: answer now from the results above\.$/);
    expect(res.rounds).toBe(4);
    expect(res.plan).toEqual([
      { tool: "search_documents", goal: "die Rechnungen der Musterfirma", done: true },
      { tool: "list_transactions", goal: "die Zahlungen an sie", done: true },
    ]);
    // The plan round is part of the transcript, like any tool round, with a digest for later turns.
    const planCallId = res.transcript.find((m) => m.role === "assistant" && m.tool_calls?.[0]?.function.name === WRITE_PLAN_NAME)!.tool_calls![0]!.id;
    expect(res.toolResults[planCallId]).toEqual({ digest: "[plan of this turn: search_documents → list_transactions]" });
  });

  it("an answer with steps still open is sent back once, then accepted", async () => {
    invoicesAndBookings();
    const { fn, requests } = scripted([
      planReply([["search_documents", "Rechnungen"], ["list_transactions", "Zahlungen"]]),
      calls(["search_documents", { correspondent: "Musterfirma Haustechnik" }]),
      answer("Eine Rechnung liegt vor."),
      answer("Eine Rechnung liegt vor; ob sie bezahlt ist, habe ich nicht geprüft."),
    ]);
    const events: TurnEvent[] = [];
    const res = await runTurn({ user: USER, history: [], question: QUESTION, tools: catalogFor(USER), chat: fn, now: NOW, emit: (e) => events.push(e) });
    expect(String(requests[3]!.messages.at(-1)!.content)).toBe("Your plan has steps not done yet: step 2, list_transactions — Zahlungen. Call the next one now. Only if the results above already answer the whole question, repeat your answer unchanged.");
    expect(events.filter((e) => e.type === "retract")).toHaveLength(1);
    expect(res.answer).toBe("Eine Rechnung liegt vor; ob sie bezahlt ist, habe ich nicht geprüft.");
    expect(res.plan).toMatchObject([{ done: true }, { done: false }]);
  });

  it("runs without a plan when the model writes none usable, and for a one-area question without chain words", async () => {
    invoicesAndBookings();
    // Unknown tools in the steps: no plan, the loop goes on as before.
    const { fn, requests } = scripted([
      planReply([["nope", "y"]]),
      calls(["search_documents", { correspondent: "Musterfirma Haustechnik" }]),
      answer("Eine Rechnung."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: QUESTION, tools: catalogFor(USER), chat: fn, now: NOW });
    expect(res.plan).toBeUndefined();
    expect(names(requests[1]!)).not.toContain(WRITE_PLAN_NAME);
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: QUESTION });
    expect(res.rounds).toBe(3);

    const single = scripted([calls(["list_meters", {}]), answer("Zwei Zähler.")]);
    clients.meter.listMeters.mockResolvedValue({ meters: [] });
    const r2 = await runTurn({ user: USER, history: [], question: "Welche Zähler haben wir?", tools: catalogFor(USER), chat: single.fn, now: NOW });
    expect(single.requests[0]!.tool_choice).toBe("auto");
    expect(r2.plan).toBeUndefined();
  });

  it("a second write_plan call is answered with the plan, not run", async () => {
    invoicesAndBookings();
    const { fn, requests } = scripted([
      planReply([["search_documents", "Rechnungen"], ["list_transactions", "Zahlungen"]]),
      calls([WRITE_PLAN_NAME, { steps: [] }]),
      calls(["search_documents", {}], ["list_transactions", {}]),
      answer("Fertig."),
    ]);
    await runTurn({ user: USER, history: [], question: QUESTION, tools: catalogFor(USER), chat: fn, now: NOW });
    expect(String(requests[2]!.messages.at(-1)!.content)).toMatch(/^The plan is written; follow it\.\nPlan:/);
  });

  it("parses the steps strictly and writes them back as a checklist", () => {
    const allowed = new Set(["a", "b", "c", "d", "e"]);
    const reply = (steps: unknown) => calls([WRITE_PLAN_NAME, { steps }]);
    expect(parsePlan(reply([{ tool: "a", goal: "one" }, { tool: "zz" }, { tool: "b", goal: 3 }]), allowed)).toEqual([
      { tool: "a", goal: "one", done: false }, { tool: "b", goal: "", done: false },
    ]);
    expect(parsePlan(reply([{ tool: "a", goal: "one" }]), allowed)).toHaveLength(1);
    expect(parsePlan(reply([{ tool: "zz", goal: "one" }]), allowed)).toBeNull();
    expect(parsePlan(reply("a, b"), allowed)).toBeNull();
    expect(parsePlan(answer("plan: a then b"), allowed)).toBeNull();
    expect(parsePlan(reply(["a", "b", "c", "d", "e", "a", "b"].map((tool) => ({ tool, goal: tool }))), allowed)).toHaveLength(6);
    const steps = [{ tool: "a", goal: "one", done: true }, { tool: "b", goal: "", done: false }];
    expect(planText(steps)).toBe("Plan:\n[x] 1. a — one\n[ ] 2. b\nPlan: 1 of 2 steps done. Next: step 2, b. Call it now; when every step is done, answer. Skip a step only when the results above already cover it.");
    expect(planStatus(steps.map((s) => ({ ...s, done: true })))).toBe("Every planned step is done: answer now from the results above.");
    expect(planNudge(steps)).toContain("step 2, b.");
    const def = writePlanDefinition(["a", "b"]) as { function: { parameters: { properties: { steps: { minItems: number; maxItems: number } } } } };
    expect(def.function.parameters.properties.steps).toMatchObject({ minItems: 1, maxItems: 6 });
  });
});

describe("the checker (stage 5 of assistent-wegfindung.md)", () => {
  const names = (req: ChatRequest) => (req.tools ?? []).map((t) => (t as { function: { name: string } }).function.name);
  const ROWS = {
    items: [{ id: 41, booking_date: "2026-10-14", amount: "-45.00", currency_code: "EUR", counterparty: "Beispiel Baumarkt", purpose: "Schrauben", tags: [] }],
    total: 1,
  };
  const QUESTION = "Welche Buchungen habe ich im Baumarkt?";
  const verdict = (args: Record<string, unknown>) => calls([CHECK_ANSWER_NAME, args]);
  const GROUNDED = verdict({ grounded: true, missing: "", wrong_area: "none" });
  const MISSING = "Der Betrag 145,00 € steht in keinem Ergebnis.";
  const run = (fn: ReturnType<typeof scripted>["fn"], extra: Partial<Parameters<typeof runTurn>[0]> = {}, events?: TurnEvent[]) =>
    runTurn({ user: USER, history: [], question: QUESTION, tools: catalogFor(USER), chat: fn, now: NOW, verify: true, emit: (e) => events?.push(e), ...extra });

  it("holds an answer about the user's data against the results, once, and lets a grounded one stand", async () => {
    clients.finance.listTransactions.mockResolvedValue(ROWS);
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "baumarkt" }]),
      answer("45,00 € bei Beispiel Baumarkt am 14.10.2026."),
      GROUNDED,
    ]);
    const res = await run(fn);
    expect(res.answer).toBe("45,00 € bei Beispiel Baumarkt am 14.10.2026.");
    expect(res.checks).toEqual({ calls: 1, failed: 0 });
    // The check is its own small request, not a round of the loop.
    expect(res.rounds).toBe(2);
    expect(requests).toHaveLength(3);
    expect(isCheckRequest(requests[2]!)).toBe(true);
    const body = (requests[2]!.messages[1] as { content: string }).content;
    expect(body).toContain(`Question:\n${QUESTION}`);
    expect(body).toContain('Result 1, list_transactions({"q":"baumarkt"}):');
    expect(body).toContain("Beispiel Baumarkt");
    expect(body).toContain("Answer:\n45,00 € bei Beispiel Baumarkt am 14.10.2026.");
    expect(body).toContain("- finance (used this turn):");
    expect(body).toMatch(/- meters: .* Tools: list_meters/);
    expect(requests[2]!.messages).toHaveLength(2);
  });

  it("hands the check what earlier turns read and the working set, so a follow-up answered from them is not flagged", async () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Zeig mir die Buchungen im Oktober." },
      { role: "assistant", content: null, tool_calls: [{ id: "h1", type: "function", function: { name: "list_transactions", arguments: '{"month":"2026-10"}' } }] },
      { role: "tool", tool_call_id: "h1", content: "date | amount | counterparty\n2026-10-14 | -45,00 € | Beispiel Baumarkt\n(1 row)" },
      { role: "assistant", content: "Im Oktober gab es eine Buchung." },
    ];
    // The grounding nudge allows an answer from an earlier result: the model repeats it unchanged.
    const ANSWER = "45,00 € bei Beispiel Baumarkt am 14.10.2026.";
    const { fn, requests } = scripted([answer(ANSWER), answer(ANSWER), GROUNDED]);
    const res = await run(fn, {
      history,
      context: { refs: [{ type: "transaction", id: 41 }], briefs: ["booking 41: 2026-10-14, -45,00 €, Beispiel Baumarkt"] },
    });
    expect(res.checks).toEqual({ calls: 1, failed: 0 });
    const body = (requests.at(-1)!.messages[1] as { content: string }).content;
    expect(isCheckRequest(requests.at(-1)!)).toBe(true);
    expect(body).toContain("(no tool was called this turn)");
    expect(body).toContain('Earlier result, list_transactions({"month":"2026-10"}):\n');
    expect(body).toContain("2026-10-14 | -45,00 € | Beispiel Baumarkt");
    // An earlier answer grounds nothing.
    expect(body).not.toContain("Im Oktober gab es eine Buchung");
    expect(body).toContain("Working set:\nbooking 41: 2026-10-14, -45,00 €, Beispiel Baumarkt");
  });

  it("is off unless asked for, and asks nothing about small talk", async () => {
    clients.finance.listTransactions.mockResolvedValue(ROWS);
    const off = scripted([calls(["list_transactions", { q: "baumarkt" }]), answer("45,00 €.")]);
    const res = await run(off.fn, { verify: false });
    expect(res.checks).toBeUndefined();
    expect(off.requests).toHaveLength(2);

    const thanks = scripted([answer("Gern geschehen!")]);
    await run(thanks.fn, { question: "Danke!" });
    expect(thanks.requests).toHaveLength(1);
  });

  it("a claim the results do not hold goes back once with the checker's sentence, and the corrected answer is checked again", async () => {
    clients.finance.listTransactions.mockResolvedValue(ROWS);
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "baumarkt" }]),
      answer("145,00 € bei Beispiel Baumarkt."),
      verdict({ grounded: false, missing: MISSING, wrong_area: "none" }),
      answer("45,00 € bei Beispiel Baumarkt."),
      GROUNDED,
    ]);
    const events: TurnEvent[] = [];
    const res = await run(fn, {}, events);
    expect(res.answer).toBe("45,00 € bei Beispiel Baumarkt.");
    expect(res.checks).toEqual({ calls: 2, failed: 1 });
    expect(requests).toHaveLength(5);
    // The draft and the nudge go along once; neither stays in the transcript.
    expect(requests[3]!.messages.at(-2)).toEqual({ role: "assistant", content: "145,00 € bei Beispiel Baumarkt." });
    expect(requests[3]!.messages.at(-1)).toEqual({ role: "user", content: ungroundedNudge(MISSING) });
    expect(events.filter((e) => e.type === "retract")).toHaveLength(1);
    expect(JSON.stringify(res.transcript)).not.toContain("145,00");
    expect(res.transcript.at(-1)).toEqual({ role: "assistant", content: "45,00 € bei Beispiel Baumarkt." });
  });

  it("after two failed checks the answer goes out with a note naming what could not be backed", async () => {
    clients.finance.listTransactions.mockResolvedValue(ROWS);
    const second = "Die Angabe 145,00 € steht in keinem Ergebnis.";
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "baumarkt" }]),
      answer("145,00 € bei Beispiel Baumarkt."),
      verdict({ grounded: false, missing: MISSING, wrong_area: "none" }),
      answer("Es waren 145,00 €."),
      verdict({ grounded: false, missing: second, wrong_area: "none" }),
    ]);
    const res = await run(fn);
    expect(res.answer).toBe(`Es waren 145,00 €.\n\n${unverifiedNote(second)}`);
    expect(res.answer).toContain("_Hinweis: Diese Angabe konnte ich nicht in den gelesenen Daten belegen: Die Angabe 145,00 € steht in keinem Ergebnis._");
    expect(res.checks).toEqual({ calls: 2, failed: 2, unverified: second });
    expect(requests).toHaveLength(5);
  });

  it("a question answered from the wrong area gets that area once, and the model then calls its tool", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    clients.meter.listMeters.mockResolvedValue({ meters: [{ id: 3, name: "Strom Haus", type: "electricity", unit: "kWh", lastReadingValue: 1234, lastReadingAt: "2026-10-01T00:00:00Z" }] });
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "strom" }]),
      answer("Dazu habe ich keine Buchung gefunden."),
      verdict({ grounded: true, missing: "", wrong_area: "meters" }),
      calls(["list_meters", {}]),
      answer("Der Stromzähler steht bei 1234 kWh."),
      // A second detour is not taken: the answer stands.
      verdict({ grounded: true, missing: "", wrong_area: "photos" }),
    ]);
    const res = await run(fn, { question: "Zeig mir die Buchungen von den Stadtwerken" });
    expect(res.answer).toBe("Der Stromzähler steht bei 1234 kWh.");
    expect(res.checks).toEqual({ calls: 2, failed: 0, wrongArea: "meters" });
    expect(res.areas).toEqual(["finance", "meters"]);
    expect(names(requests[0]!)).not.toContain("list_meters");
    expect(names(requests[3]!)).toContain("list_meters");
    const nudge = (requests[3]!.messages.at(-1) as { content: string }).content;
    expect(nudge).toContain("the question is about meters, whose tools were not used this turn");
    expect(nudge).toContain("Tools of meters:\n- list_meters:");
    expect(clients.meter.listMeters).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(6);
  });

  it("a verdict the loop cannot read, a forced last round and a missing permission leave the answer as it is", async () => {
    clients.finance.listTransactions.mockResolvedValue(ROWS);
    const unreadable = scripted([calls(["list_transactions", { q: "baumarkt" }]), answer("45,00 €."), answer("Sieht gut aus.")]);
    const res = await run(unreadable.fn);
    expect(res.answer).toBe("45,00 €.");
    expect(res.checks).toEqual({ calls: 1, failed: 0 });

    const last = scripted([calls(["list_transactions", { q: "baumarkt" }]), answer("45,00 €.")]);
    const forced = await run(last.fn, { maxRounds: 2 });
    expect(forced.answer).toBe("45,00 €.");
    expect(forced.checks).toBeUndefined();
    expect(last.requests).toHaveLength(2);

    const noFinance = { userID: "8", permissions: ["module.meters", "meters.view"] };
    const denied = scripted([answer("Für Finanzen fehlt dir die Berechtigung.")]);
    const res2 = await run(denied.fn, { user: noFinance, tools: catalogFor(noFinance) });
    expect(res2.answer).toBe("Für Finanzen fehlt dir die Berechtigung.");
    expect(denied.requests).toHaveLength(1);
  });
});

describe("what the GPU run of 2026-10-26 showed (assistent-wegfindung.md, measurements)", () => {
  it("a plan call answered with a real tool call runs that call as round 1 instead of losing it", async () => {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [] });
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [], total: 0 });
    clients.documents.listDocuments.mockResolvedValue({ items: [], total: 0 });
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const { fn, requests } = scripted([
      // The bound plan call, answered with a search instead of a plan.
      calls(["search_documents", { q: "Musterfirma" }]),
      answer("Keine Rechnungen und keine Zahlungen der Musterfirma gefunden."),
    ]);
    const res = await runTurn({
      user: USER, history: [], question: "Welche Rechnungen der Musterfirma habe ich und welche Buchungen dazu?",
      tools: catalogFor(USER), chat: fn, now: NOW,
    });
    expect(requests[0]!.tool_choice).toEqual({ type: "function", function: { name: WRITE_PLAN_NAME } });
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledTimes(1);
    expect(res.planOutcome).toBe("tool_call");
    expect(res.plan).toBeUndefined();
    // Two model calls, two rounds: the plan call was round 1.
    expect(requests).toHaveLength(2);
    expect(res.rounds).toBe(2);
    expect(res.answer).toBe("Keine Rechnungen und keine Zahlungen der Musterfirma gefunden.");
  });

  it("an empty first reply is asked once more with the tools, never sent back as an assistant message without content", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const { fn, requests } = scripted([
      answer(""),
      calls(["list_transactions", { q: "Baumarkt" }]),
      answer("Keine Buchungen vom Baumarkt."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Zeig mir die Buchungen vom Baumarkt", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: EMPTY_REPLY_NUDGE });
    expect(requests[1]!.messages.some((m) => m.role === "assistant" && m.content === null && !m.tool_calls?.length)).toBe(false);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    expect(res.answer).toBe("Keine Buchungen vom Baumarkt.");
    expect(res.rounds).toBe(3);
    expect(JSON.stringify(res.transcript)).not.toContain('"content":null,"tool_calls":[]');
  });

  it("words about the user's data after an empty reply are sent back for a tool call like any first draft", async () => {
    // The fifth GPU run of 2026-10-27: an empty round, then "ich konnte keine
    // Dokumente der TK finden" without a single call, and the loop let it
    // through because the empty-reply nudge was still pending.
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [{ id: 61, title: "Gesundheitsdividende: Auszahlung beantragen" }], total: 1 });
    const { fn, requests } = scripted([
      answer(""),
      answer("Ich konnte keine Dokumente der TK finden."),
      calls(["search_documents", { q: "Gesundheitsdividende", correspondent: "TK" }]),
      answer("Ein Dokument der TK: Dokument 61."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Such mir die Dokumente der TK zur Gesundheitsdividende.", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: EMPTY_REPLY_NUDGE });
    expect(requests[2]!.messages.at(-1)).toEqual({ role: "user", content: DATA_QUESTION_NUDGE });
    expect(res.answer).toBe("Ein Dokument der TK: Dokument 61.");
    expect(res.rounds).toBe(4);
  });
});

describe("loosenGuard: the next call after an empty result, held to its advice", () => {
  const memory = { args: { q: "Musterfirma", from: "2026-09-01", to: "2026-09-30" }, drop: ["from", "to"], keep: ["q"], label: "the period 2026-09-01..2026-09-30" };
  it("refuses a call that drops the filter to keep while the one to drop stays", () => {
    expect(loosenGuard(memory, { from: "2026-09-01", to: "2026-09-30" }))
      .toBe("error: you dropped q, which the empty result above said to keep; it said to drop the period 2026-09-01..2026-09-30 (from, to). Call again with the earlier arguments, minus from and to only.");
    expect(loosenGuard(memory, { q: "", from: "2026-09-01", to: "2026-09-30" })).toContain("you dropped q");
  });
  it("lets through the advised call, a call that drops both, a changed spelling and any other tool", () => {
    expect(loosenGuard(memory, { q: "Musterfirma" })).toBeNull();
    expect(loosenGuard(memory, { q: "Musterfirma", from: "2026-01-01" })).toBeNull();
    expect(loosenGuard(memory, {})).toBeNull();
    expect(loosenGuard(memory, { q: "Musterfirma GmbH", from: "2026-09-01", to: "2026-09-30" })).toBeNull();
  });

  it("in the loop: the call that drops the sender is refused, the one that drops the month runs (the sixth GPU run of 2026-10-28)", async () => {
    clients.finance.listTransactions
      .mockResolvedValueOnce({ items: [], total: 0 })  // the call
      .mockResolvedValueOnce({ items: [], total: 212 }) // probe without q
      .mockResolvedValueOnce({ items: [], total: 1 })   // probe without the period
      .mockResolvedValueOnce({ items: [{ id: 9101, booking_date: "2026-08-12", amount: "-120.50", counterparty_name: "Musterfirma Haustechnik GmbH", purpose: "Rechnung", tags: [] }], total: 1 });
    const { fn, requests } = scripted([
      calls(["list_transactions", { q: "Musterfirma Haustechnik", from: "2026-09-01", to: "2026-09-30" }]),
      calls(["list_transactions", { from: "2026-09-01", to: "2026-09-30" }]),
      calls(["list_transactions", { q: "Musterfirma Haustechnik" }]),
      answer("Im September nichts; eine Buchung vom 12.08.2026."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Was habe ich im September an die Musterfirma Haustechnik gezahlt?", tools: catalogFor(USER), chat: fn, now: NOW });
    const refused = requests[2]!.messages.at(-1) as { role: string; content: string };
    expect(refused.role).toBe("tool");
    expect(refused.content).toBe("error: you dropped q, which the empty result above said to keep; it said to drop the period 2026-09-01..2026-09-30 (from, to). Call again with the earlier arguments, minus from and to only.");
    // Three model calls with tools, four list_transactions service calls: the refused call never ran.
    expect(clients.finance.listTransactions).toHaveBeenCalledTimes(4);
    expect(clients.finance.listTransactions).toHaveBeenLastCalledWith(expect.objectContaining({ q: "Musterfirma Haustechnik", from: undefined, to: undefined }));
    expect(res.answer).toBe("Im September nichts; eine Buchung vom 12.08.2026.");
  });
});

describe("a bare yes to the previous answer's question (the seventh GPU run of 2026-10-28)", () => {
  const asked = "Soll ich den drei Buchungen den Tag „Renovierung“ hinzufügen? Bitte bestätige die Änderung.";
  const history: ChatMessage[] = [
    { role: "user", content: "Zeig mir die Buchungen vom Baumarkt im September." },
    { role: "assistant", content: "Drei Buchungen." },
    { role: "user", content: "Gib denen den Tag Renovierung." },
    { role: "assistant", content: asked },
  ];

  it("knows a go-ahead and the question it answers", () => {
    for (const yes of ["Ja.", "ja", "Ja, bitte!", "OK", "okay, mach das", "Gerne.", "yes please"]) expect(isBareYes(yes), yes).toBe(true);
    for (const no of ["Ja, aber nur die erste.", "Nein.", "Welche Buchungen?", "Ja und die Fotos auch"]) expect(isBareYes(no), no).toBe(false);
    expect(openQuestion(history)).toBe(asked);
    expect(openQuestion([{ role: "user", content: "x" }, { role: "assistant", content: "Soll ich die Mappe anlegen?" }])).toBe("Soll ich die Mappe anlegen?");
    expect(openQuestion([{ role: "user", content: "x" }, { role: "assistant", content: "Drei Buchungen." }])).toBeNull();
    expect(openQuestion([])).toBeNull();
  });

  it("sends the words-only reply back once with the question it answers, then lets the next words stand", async () => {
    const { fn, requests } = scripted([
      answer("Da ich nicht weiß, worauf sich dein „Ja“ bezieht, beschreibe mir bitte kurz, was ich tun soll."),
      answer("Verstanden, ich lege nichts an."),
    ]);
    const res = await runTurn({ user: USER, history, question: "Ja.", tools: catalogFor(USER), chat: fn, now: NOW });
    expect(requests).toHaveLength(2);
    const nudge = requests[1]!.messages.at(-1) as { role: string; content: string };
    expect(nudge.role).toBe("user");
    expect(nudge.content).toContain('The user\'s "Ja." answers your previous question «Soll ich den drei Buchungen den Tag „Renovierung“ hinzufügen? Bitte bestätige die Änderung.»');
    expect(nudge.content).toContain("Do not ask what the yes refers to.");
    expect(res.answer).toBe("Verstanden, ich lege nichts an.");
  });

  it("does not push when the message is more than a yes, or the previous answer asked nothing", async () => {
    const more = scripted([answer("Zu welchen Buchungen?")]);
    await runTurn({ user: USER, history, question: "Ja, aber nur, wenn es schnell geht.", tools: catalogFor(USER), chat: more.fn, now: NOW });
    expect(more.requests).toHaveLength(1);
    const plain = scripted([answer("Wobei kann ich helfen?")]);
    await runTurn({ user: USER, history: history.slice(0, 2), question: "Ja.", tools: catalogFor(USER), chat: plain.fn, now: NOW });
    expect(plain.requests).toHaveLength(1);
  });
});

describe("unbound: a request without the grammar of its bound call", () => {
  const tools = [{ type: "function", function: { name: "a" } }, { type: "function", function: { name: "b" } }];
  it("cuts the tools to the bound one and frees the choice; 'required' keeps its tools", () => {
    expect(unbound({ messages: [], tools, tool_choice: { type: "function", function: { name: "b" } }, max_tokens: 5 }))
      .toEqual({ messages: [], tools: [tools[1]], tool_choice: "auto", max_tokens: 5 });
    expect(unbound({ messages: [], tools, tool_choice: "required" })).toEqual({ messages: [], tools, tool_choice: "auto" });
  });
  it("leaves an unbound request as it is", () => {
    const plain = { messages: [], tools, tool_choice: "auto" as const };
    expect(unbound(plain)).toBe(plain);
    const none = { messages: [], tools };
    expect(unbound(none)).toBe(none);
  });
});

describe("what the GPU runs of 2026-10-27 showed: replies llama-server could not parse (llama.cpp issues #25072 and #29089)", () => {
  const unread = () => { throw new MalformedReplyError("The model produced output that does not match the expected peg-gemma4 format"); };

  it("asks for the same round once more, withdraws what was streamed, and counts it", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const events: TurnEvent[] = [];
    const { fn, requests } = scripted([
      unread,
      calls(["list_transactions", { q: "Baumarkt" }]),
      answer("Keine Buchungen vom Baumarkt."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Zeig mir die Buchungen vom Baumarkt", tools: catalogFor(USER), chat: fn, now: NOW, emit: (e) => events.push(e) });
    expect(requests).toHaveLength(3);
    // The same request, sent again.
    expect(requests[1]!.messages).toEqual(requests[0]!.messages);
    expect(events.filter((e) => e.type === "retract")).toHaveLength(1);
    expect(res.malformedReplies).toBe(1);
    expect(res.rounds).toBe(2);
    expect(res.answer).toBe("Keine Buchungen vom Baumarkt.");
  });

  it("sends a plan call the grammar broke once more as the one tool without the grammar, then follows the plan (llama.cpp issue #29089)", async () => {
    // The fourth GPU run of 2026-10-27: the six cases llama-server's parser lost were
    // exactly the six plan calls that failed, twice each — the same prompt, every time.
    clients.documents.listCorrespondents.mockResolvedValue({ items: [] });
    clients.documents.listDocuments.mockResolvedValue({ items: [{ id: 201, title: "Rechnung Heizungswartung", doc_date: "2026-09-02", correspondent_display: "Musterfirma Haustechnik" }], total: 1 });
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const events: TurnEvent[] = [];
    const { fn, requests } = scripted([
      unread,
      planReply([["search_documents", "die Rechnungen"], ["list_transactions", "die Zahlungen"]]),
      calls(["search_documents", { correspondent: "Musterfirma Haustechnik" }]),
      calls(["list_transactions", { q: "Musterfirma Haustechnik" }]),
      answer("Eine Rechnung, keine Zahlung."),
    ]);
    const question = "Welche Rechnungen der Musterfirma Haustechnik liegen vor, und sind sie alle bezahlt?";
    const res = await runTurn({ user: USER, history: [], question, tools: catalogFor(USER), chat: fn, now: NOW, emit: (e) => events.push(e) });
    const bound = requests[0]!;
    expect(bound.tool_choice).toEqual({ type: "function", function: { name: WRITE_PLAN_NAME } });
    const names = (req: ChatRequest) => (req.tools ?? []).map((t) => (t as { function: { name: string } }).function.name);
    expect(names(bound)).toContain("search_documents");
    // The retry: the same messages, only write_plan on offer, and no grammar.
    const retry = requests[1]!;
    expect(retry.messages).toEqual(bound.messages);
    expect(names(retry)).toEqual([WRITE_PLAN_NAME]);
    expect(retry.tool_choice).toBe("auto");
    expect(retry.max_tokens).toBe(bound.max_tokens);
    // Round 1 then has the full list again and follows the plan.
    expect(names(requests[2]!)).toEqual(names(bound));
    expect(res.planOutcome).toBe("plan");
    expect(res.plan?.map((s) => s.done)).toEqual([true, true]);
    expect(res.malformedReplies).toBe(1);
    expect(events.filter((e) => e.type === "retract")).toHaveLength(1);
    expect(res.answer).toBe("Eine Rechnung, keine Zahlung.");
  });

  it("gives up after the second unreadable reply in a row, carrying the count, and reports none when every reply read", async () => {
    const { fn } = scripted([unread, unread]);
    const failed = runTurn({ user: USER, history: [], question: "Zeig mir die Buchungen vom Baumarkt", tools: catalogFor(USER), chat: fn, now: NOW });
    await expect(failed).rejects.toBeInstanceOf(MalformedReplyError);
    await expect(failed).rejects.toMatchObject({ repeated: 1 });
    const clean = scripted([answer("Gern geschehen!")]);
    const res = await runTurn({ user: USER, history: [], question: "Danke!", tools: catalogFor(USER), chat: clean.fn, now: NOW });
    expect(res.malformedReplies).toBeUndefined();
  });
});

describe("a plan whose next step waits for a card", () => {
  it("does not push for the open steps once a card was made, and hands them to the card", async () => {
    // The card is a row of its own user's.
    const { default: db } = await import("../db/database");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (7, 'u7@test.local', 'User7', 'x') ON CONFLICT (id) DO NOTHING`);
    const albumUser = { userID: "7", permissions: [...EVERYTHING, "albums.manage"] };
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    clients.photo.listAlbums.mockResolvedValue({ albums: [] });
    const { fn, requests } = scripted([
      planReply([["create_album", "das Album anlegen"], ["add_photos_to_album", "die Fotos vom Juli dazu"]]),
      calls(["create_album", { name: "Sommer", photos: { favorite: true } }]),
      answer("Ich habe das Album vorgeschlagen; nach dem Ausführen mache ich die Collage."),
    ]);
    const res = await runTurn({
      user: albumUser, history: [], question: "Leg ein Album mit meinen Favoriten an und dann füg die Fotos vom Juli dazu.",
      tools: catalogFor(albumUser), chat: fn, now: NOW,
    });
    // The status after the card says the rest waits, not "call step 2 now".
    const afterCard = String(requests[2]!.messages.at(-1)!.content);
    expect(afterCard).toContain("A proposal card was made. The steps still open (add_photos_to_album — die Fotos vom Juli dazu) wait until the user pressed \"Ausführen\"");
    expect(afterCard).not.toContain("Call it now");
    // No plan nudge: three requests, the answer stands.
    expect(requests).toHaveLength(3);
    expect(res.answer).toBe("Ich habe das Album vorgeschlagen; nach dem Ausführen mache ich die Collage.");
    expect(res.continuation).toMatchObject({ text: "die Fotos vom Juli dazu" });
    const row = res.blocks.find((b) => b.kind === "proposal")!.rows[0]!;
    expect(row.continuation).toBe("die Fotos vom Juli dazu");
  });

  it("hands the open steps to the card as steps too, so the next turn can follow them", async () => {
    const { default: db } = await import("../db/database");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (7, 'u7@test.local', 'User7', 'x') ON CONFLICT (id) DO NOTHING`);
    const albumUser = { userID: "7", permissions: [...EVERYTHING, "albums.manage"] };
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }] });
    clients.photo.listAlbums.mockResolvedValue({ albums: [] });
    const { fn } = scripted([
      planReply([["create_album", "das Album anlegen"], ["add_photos_to_album", "die besten aus A dazu"], ["add_photos_to_album", "die besten aus B dazu"]]),
      calls(["create_album", { name: "Beste", photos: { favorite: true } }]),
      answer("Vorgeschlagen; danach geht es weiter."),
    ]);
    const res = await runTurn({
      user: albumUser, history: [], question: "Leg ein Album an und dann füg die besten aus A und aus B dazu.",
      tools: catalogFor(albumUser), chat: fn, now: NOW,
    });
    expect(res.continuation).toMatchObject({
      text: "die besten aus A dazu, dann die besten aus B dazu",
      steps: [{ tool: "add_photos_to_album", goal: "die besten aus A dazu" }, { tool: "add_photos_to_album", goal: "die besten aus B dazu" }],
    });
  });

  it("a turn that goes on from a card follows the steps it left open, card by card, without planning again", async () => {
    // A chain of cards: the turn after "Ausführen" makes the next card, and
    // the steps after that one go with it. Before, the question "X, dann Y"
    // had no chain word, so the turn had no plan and nothing went on.
    const { default: db } = await import("../db/database");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (7, 'u7@test.local', 'User7', 'x') ON CONFLICT (id) DO NOTHING`);
    const albumUser = { userID: "7", permissions: [...EVERYTHING, "albums.manage"] };
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5 }, { id: 6 }] });
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 70, name: "Beste" }] });
    const steps = [
      { tool: "add_photos_to_album", goal: "die besten aus A dazu" },
      { tool: "add_photos_to_album", goal: "die besten aus B dazu" },
      { tool: "add_photos_to_album", goal: "die besten aus C dazu" },
    ];
    const { fn, requests } = scripted([
      calls(["list_photos", { album_ids: [51], rank_by: "quality", direction: "desc", distinct: true }]),
      calls(["add_photos_to_album", { album_id: 70, from_previous_result: true }]),
      answer("Die besten aus A sind vorgeschlagen; nach dem Ausführen geht es mit B weiter."),
    ]);
    const res = await runTurn({
      user: albumUser, history: shownIds(51, 70),
      question: "Die Karte ist ausgeführt: Album „Beste“ angelegt. Mach jetzt weiter: die besten aus A dazu, dann die besten aus B dazu, dann die besten aus C dazu",
      tools: catalogFor(albumUser), chat: fn, now: NOW, continues: { steps },
    });
    // No plan call: the first request is round 1, with the carried plan in it.
    expect(requests[0]!.tool_choice).not.toEqual({ type: "function", function: { name: WRITE_PLAN_NAME } });
    expect(requests[0]!.messages.some((m) => m.role === "tool" && String(m.content).includes("1. add_photos_to_album — die besten aus A dazu"))).toBe(true);
    expect(res.planOutcome).toBe("carried");
    expect(res.plan?.map((s) => s.done)).toEqual([true, false, false]);
    expect(String(requests[2]!.messages.at(-1)!.content)).toContain("A proposal card was made");
    expect(res.continuation).toMatchObject({
      text: "die besten aus B dazu, dann die besten aus C dazu",
      steps: steps.slice(1),
    });
  });

  it("a turn that goes on from a card's words with several steps plans them, though ', dann' is no chain word", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [] });
    const { fn, requests } = scripted([
      planReply([["list_photos", "die besten aus A"], ["add_photos_to_album", "dazu"]]),
      ...Array.from({ length: 6 }, () => answer("Nichts gefunden.")),
    ]);
    const question = "Die Karte ist ausgeführt: Album angelegt. Mach jetzt weiter: die besten aus A dazu, dann die besten aus B dazu";
    await runTurn({ user: USER, history: [], question, tools: catalogFor(USER), chat: fn, now: NOW, continues: { steps: [] } });
    expect(requests[0]!.tool_choice).toEqual({ type: "function", function: { name: WRITE_PLAN_NAME } });
  });

  it("every write tool takes after_execute, without it in each schema", () => {
    const writes = HAND_TOOLS.filter((x) => x.kind === "write");
    expect(writes.length).toBeGreaterThan(5);
    for (const t of writes) {
      expect(t.parameters.properties ?? {}).not.toHaveProperty("after_execute");
      expect(checkArguments(t, { after_execute: "das PDF erzeugen" }).join(" ")).not.toContain("unknown argument");
    }
    const read = HAND_TOOLS.find((x) => x.name === "list_photos")!;
    expect(checkArguments(read, { after_execute: "x" }).join(" ")).toContain("unknown argument after_execute");
  });
});

describe("a share of each group the question asks for", () => {
  const listPhotos = {
    name: "list_photos",
    parameters: { type: "object" as const, properties: { group_by: { type: "string", enum: ["album", "year"] }, per_group: { type: "integer" }, per_group_percent: { type: "integer" } } },
  };
  it("reads the percent a question names", () => {
    expect(shareAsked("je Album die 5 % besten")).toBe(5);
    expect(shareAsked("die besten 10% je Jahr")).toBe(10);
    expect(shareAsked("12,5 Prozent davon")).toBe(13);
    expect(shareAsked("die 10 besten je Album")).toBeNull();
  });
  it("refuses a count per group once a share is asked, and names the argument", () => {
    const q = "Für jedes Album, in dem Lena vorkommt, die 5 % besten, nicht zu ähnlichen Fotos ins Album Best of";
    expect(shareGuard(q, listPhotos, { group_by: "album", per_group: 10 })).toContain("per_group_percent = 5");
    expect(shareGuard(q, listPhotos, { group_by: "album", per_group_percent: 5 })).toBeNull();
    expect(shareGuard(q, listPhotos, {})).toBeNull();
    expect(shareGuard("die 10 besten je Album", listPhotos, { group_by: "album", per_group: 10 })).toBeNull();
    // The group guard names the share too, not a count.
    expect(groupGuard("Für jedes Album die 5 % besten Fotos", listPhotos, {})).toContain("per_group_percent = 5");
  });
});

describe("albums chosen by a person, then the best of each album", () => {
  const listPhotos = {
    name: "list_photos",
    parameters: { type: "object" as const, properties: { album_ids: { type: "array" }, albums_from_previous_result: { type: "boolean" }, person_ids: { type: "array" }, group_by: { type: "string", enum: ["album"] }, per_group_percent: { type: "integer" }, from_previous_result: { type: "boolean" } } },
  };
  it("refuses a call over part of the album list once, and lets the whole list or another tool through", () => {
    const err = albumSubsetGuard(listPhotos, { person_ids: [42], album_ids: [51] }, [51, 52, 53]);
    expect(err).toContain("only 1 of them");
    expect(err).toContain("albums_from_previous_result = true");
    expect(albumSubsetGuard(listPhotos, { person_ids: [42], album_ids: [53, 52, 51] }, [51, 52, 53])).toBeNull();
    expect(albumSubsetGuard(listPhotos, { person_ids: [42], albums_from_previous_result: true }, [51, 52, 53])).toBeNull();
    expect(albumSubsetGuard(listPhotos, { album_ids: [51] }, [51])).toBeNull();
    expect(albumSubsetGuard(listPhotos, { album_ids: [51] }, undefined)).toBeNull();
    // An album outside the list is another question.
    expect(albumSubsetGuard(listPhotos, { album_ids: [51, 99] }, [51, 52, 53])).toBeNull();
  });
  it("knows the call that chose the albums by a person", () => {
    expect(albumChooserKey(listPhotos, { person_ids: [42], album_ids: [51, 52, 53] }, undefined)).toBe("42");
    expect(albumChooserKey(listPhotos, { person_ids: [42], albums_from_previous_result: true }, [51, 52])).toBe("42");
    expect(albumChooserKey(listPhotos, { person_ids: [42], album_ids: [51] }, undefined)).toBeNull();
    expect(albumChooserKey(listPhotos, { album_ids: [51, 52] }, undefined)).toBeNull();
  });
  it("refuses a pick per album that keeps the person or her photos, once a call chose the albums by her", () => {
    const choosers = new Set(["42"]);
    expect(personPickGuard(listPhotos, { person_ids: [42], album_ids: [51, 53], group_by: "album", per_group_percent: 5 }, choosers)).toContain("without person_ids");
    expect(personPickGuard(listPhotos, { from_previous_result: true, album_ids: [51, 53], group_by: "album", per_group_percent: 5 }, choosers)).toContain("without from_previous_result");
    expect(personPickGuard(listPhotos, { albums_from_previous_result: true, group_by: "album", per_group_percent: 5 }, choosers)).toBeNull();
    // Another person in the pick is the user's own wish.
    expect(personPickGuard(listPhotos, { person_ids: [41], albums_from_previous_result: true, group_by: "album" }, choosers)).toBeNull();
    // Without a call that chose albums, "Lenas beste Fotos je Album" runs.
    expect(personPickGuard(listPhotos, { person_ids: [42], albums_from_previous_result: true, group_by: "album" }, new Set())).toBeNull();
  });
  it("sends the pick among her photos back once in the loop, and runs the pick among all photos", async () => {
    const run = vi.fn(async () => ({ text: "rows", digest: "d", rowCount: 2, alsoRef: { type: "album" as const, ids: [51, 53] } }));
    const tool = { ...listPhotos, kind: "read" as const, summary: "photos", permissions: [], source: "hand" as const, run };
    const call = (id: string, args: Record<string, unknown>) => ({ content: null, tool_calls: [{ id, type: "function", function: { name: "list_photos", arguments: JSON.stringify(args) } }] });
    const { fn, requests } = scripted([
      call("a", { person_ids: [42], album_ids: [51, 52, 53] }),
      call("b", { person_ids: [42], albums_from_previous_result: true, group_by: "album", per_group_percent: 5 }),
      call("c", { albums_from_previous_result: true, group_by: "album", per_group_percent: 5 }),
      answer("Fertig."),
    ]);
    await runTurn({ user: USER, history: shownIds(42, 51, 52, 53), question: "Nimm die Alben, in denen Lena ist, und daraus die 5 % besten.", tools: [tool as never], chat: fn, now: NOW });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![0]).not.toHaveProperty("person_ids");
    expect(String(requests[2]!.messages.at(-1)!.content)).toContain("without person_ids");
  });
});

describe("what the GPU run of 2026-12-15 showed: the call that finds the albums, look-alikes, several persons", () => {
  const listPhotos = {
    name: "list_photos",
    parameters: {
      type: "object" as const,
      properties: {
        album_ids: { type: "array" }, albums_from_previous_result: { type: "boolean" }, person_ids: { type: "array" }, person_match: { type: "string", enum: ["any", "all"] },
        rank_by: { type: "string" }, group_by: { type: "string", enum: ["album", "person", "year"] }, then_by: { type: "string", enum: ["album", "person", "year"] },
        per_group: { type: "integer" }, per_group_percent: { type: "integer" }, distinct: { type: "boolean" }, from_previous_result: { type: "boolean" },
      },
    },
  };
  const chain = "Nimm jedes Album der letzten 10 Jahre, in dem Lena auf mindestens einem Foto ist, such aus jedem davon die 5 % besten, nicht zu ähnlichen Fotos und leg damit ein neues Album an.";

  it("lets the call that finds the albums with the person run, and still sends a pick without group_by album back", () => {
    expect(groupGuard(chain, listPhotos, { person_ids: [42], albums_from_previous_result: true, person_match: "any" })).toBeNull();
    expect(groupGuard(chain, listPhotos, { person_ids: [42], album_ids: [51, 52, 53] })).toBeNull();
    // A pick (ranked) over the albums, or one album, is no such step.
    expect(groupGuard(chain, listPhotos, { person_ids: [42], albums_from_previous_result: true, rank_by: "quality" })).toContain('group_by = "album"');
    expect(groupGuard(chain, listPhotos, { albums_from_previous_result: true, rank_by: "quality" })).toContain('group_by = "album"');
    expect(groupGuard(chain, listPhotos, { person_ids: [42], album_ids: [51] })).toContain('group_by = "album"');
  });

  it("refuses a ranked call without distinct once the question asks for photos that do not look alike", () => {
    expect(distinctAsked("die 5 besten Bilder, nicht zu ähnlich")).toBe(true);
    expect(distinctAsked("die 5 besten unterschiedlichen Fotos")).toBe(true);
    expect(distinctAsked("keine ähnlichen Bilder")).toBe(true);
    expect(distinctAsked("die 5 besten Bilder")).toBe(false);
    expect(distinctAsked("Fotos ähnlich wie dieses")).toBe(false);
    const q = "Für Lena und Max je Jahr die 5 besten Bilder, nicht zu ähnlich, ins Album Lieblingsbilder.";
    expect(distinctGuard(q, listPhotos, { rank_by: "quality", group_by: "year" })).toContain("distinct = true");
    expect(distinctGuard(q, listPhotos, { rank_by: "quality", group_by: "year", distinct: true })).toBeNull();
    // Finding the albums ranks nothing.
    expect(distinctGuard(chain, listPhotos, { person_ids: [42], albums_from_previous_result: true })).toBeNull();
    expect(distinctGuard("die 5 besten Bilder", listPhotos, { rank_by: "quality" })).toBeNull();
  });

  it("refuses a write that takes every photo of a filter where the question asks for the best", () => {
    const createAlbum = {
      name: "create_album",
      parameters: { type: "object", properties: { name: {}, photos: {}, photo_ids: {}, from_previous_result: {}, from_collected: {} } },
    };
    const q = "Leg ein Album mit den 80 besten, nicht zu ähnlichen Fotos aus 2024 an";
    expect(pickCountAsked(q)).toBe(80);
    expect(pickCountAsked("die Top 20 Fotos")).toBe(20);
    expect(pickCountAsked("die besten 30 Bilder")).toBe(30);
    expect(pickCountAsked("die besten 5 % je Album")).toBeNull();
    expect(pickAsked(q)).toBe(true);
    expect(pickAsked("Leg alle Fotos aus 2024 ins Album Best of 2024")).toBe(false);
    const year = { photos: { date_from: "2024-01-01", date_to: "2024-12-31" } };
    const err = unpickedWriteGuard(q, createAlbum, { name: "Best of 2024", ...year }, undefined, false);
    expect(err).toContain("limit = 80");
    expect(err).toContain("distinct = true");
    expect(err).toContain("from_previous_result = true");
    // The list of this turn kept every match.
    expect(unpickedWriteGuard(q, createAlbum, { name: "x", from_previous_result: true }, undefined, true)).toContain("kept every match");
    // A pick of this turn, an earlier answer's list, explicit ids and the collection go through.
    expect(unpickedWriteGuard(q, createAlbum, { name: "x", from_previous_result: true }, 80, true)).toBeNull();
    expect(unpickedWriteGuard(q, createAlbum, { name: "x", from_previous_result: true }, undefined, false)).toBeNull();
    expect(unpickedWriteGuard(q, createAlbum, { name: "x", photo_ids: [1, 2] }, undefined, false)).toBeNull();
    expect(unpickedWriteGuard(q, createAlbum, { name: "x", from_collected: true }, undefined, false)).toBeNull();
    // A question that keeps every photo of the filter.
    expect(unpickedWriteGuard("Leg alle Fotos aus 2024 ins Album Best of 2024", createAlbum, { name: "Best of 2024", ...year }, undefined, false)).toBeNull();
  });

  it("refuses a pick per group with several persons kept together, unless the question says so", () => {
    const q = "Für Lena und Max je Jahr die 5 besten Bilder ins Album Lieblingsbilder.";
    const err = personsTogetherGuard(q, listPhotos, { person_ids: [41, 42], person_match: "all", group_by: "year", per_group: 5 });
    expect(err).toContain('group_by = "person", then_by = "year"');
    expect(personsTogetherGuard(q, listPhotos, { person_ids: [41, 42], group_by: "person", then_by: "year", per_group: 5 })).toBeNull();
    expect(personsTogetherGuard("Je Jahr die besten Fotos von Lena und Max zusammen", listPhotos, { person_ids: [41, 42], person_match: "all", group_by: "year" })).toBeNull();
    expect(personsTogetherGuard(q, listPhotos, { person_ids: [41, 42], person_match: "all" })).toBeNull();
  });

  it("refuses then_by repeating group_by, and a group per person with person_match all, before the run", async () => {
    const { listPhotos: listPhotosTool } = await import("./tools/photos");
    expect(checkArguments(listPhotosTool, { group_by: "year", then_by: "year" }).join(" ")).toContain("then_by \"year\" with group_by");
    expect(checkArguments(listPhotosTool, { person_ids: [41, 42], person_match: "all", group_by: "person", then_by: "year" }).join(" ")).toContain('person_match "all"');
    expect(checkArguments(listPhotosTool, { person_ids: [41, 42], person_match: "all", group_by: "year", then_by: "person" }).join(" ")).toContain('person_match "all"');
    expect(checkArguments(listPhotosTool, { person_ids: [41, 42], group_by: "person", then_by: "year" })).toEqual([]);
  });
});

describe("a loop that collects", () => {
  it("earns rounds while it puts something new aside, and stops earning when it does not", async () => {
    let n = 0;
    const run = vi.fn(async () => ({ text: "rows", digest: "d", rowCount: 1, collected: ++n <= 3 ? 1 : 0 }));
    const tool = { name: "list_photos", kind: "read" as const, summary: "photos", permissions: [], source: "hand" as const, parameters: { type: "object", properties: { year: { type: "integer" }, collect: { type: "boolean" } } }, run };
    const call = (year: number) => ({ content: null, tool_calls: [{ id: `y${year}`, type: "function", function: { name: "list_photos", arguments: JSON.stringify({ year, collect: true }) } }] });
    const { fn } = scripted([...[2020, 2021, 2022, 2023, 2024, 2025].map(call), answer("Fertig.")]);
    const res = await runTurn({ user: USER, history: [], question: "Sammle Jahr für Jahr", tools: [tool as never], chat: fn, now: NOW, maxRounds: 2, maxLoopRounds: 7 });
    // Two rounds, three more for each of the first three collecting rounds, capped at seven.
    expect(run).toHaveBeenCalledTimes(6);
    expect(res.answer).not.toBe(OUT_OF_ROUNDS);
  });
});

describe("the group a question asks for", () => {
  const listPhotos = {
    name: "list_photos",
    parameters: { type: "object", properties: { group_by: { type: "string", enum: ["year", "month", "day", "person", "city"] }, then_by: { type: "string" } } },
  };

  it("reads 'je', 'pro', 'von jedem', 'für jede' and a second unit after 'und'", () => {
    expect(groupsAsked("Von jedem Tag der Reise die 10 besten Fotos")).toEqual(["day"]);
    expect(groupsAsked("Für Lena und Max je Person und Jahr die 5 besten")).toEqual(["person", "year"]);
    expect(groupsAsked("Was war in jedem Monat meine größte Ausgabe?")).toEqual(["month"]);
    expect(groupsAsked("Zeig mir pro Woche ein Foto")).toEqual(["week"]);
    expect(groupsAsked("Die 20 besten Fotos aus Beispielland")).toEqual([]);
  });

  it("reads 'gruppiert nach …' with a list, and folds a coarser date unit into a finer one", () => {
    expect(groupsAsked("Nimm die Fotos von Lena und Max gruppiert nach Person, Jahr, Monat und wähle jeweils die 3 besten")).toEqual(["person", "month"]);
    expect(groupsAsked("die Buchungen nach Konto und Quartal gruppiert")).toEqual(["account", "quarter"]);
    expect(groupsAsked("grouped by person and year")).toEqual(["person", "year"]);
    expect(groupsAsked("je Jahr und Tag")).toEqual(["day"]);
  });

  it("asks a person-and-month question for group_by person, then_by month", () => {
    const question = "Fotos von Lena und Max gruppiert nach Person, Jahr, Monat, jeweils die 3 besten";
    const err = groupGuard(question, listPhotos, { group_by: "person", per_group: 3, rank_by: "quality", direction: "desc" });
    expect(err).toContain('group_by = "person", then_by = "month"');
    expect(groupGuard(question, listPhotos, { group_by: "person", then_by: "month", per_group: 3 })).toBeNull();
  });

  it("refuses a call without the group the question names, and names the arguments to add", () => {
    const err = groupGuard("Nimm von jedem Tag die 10 besten, nicht ähnlichen Bilder", listPhotos, { place: "Beispielstadt", rank_by: "quality", direction: "desc", distinct: true });
    expect(err).toContain('group_by = "day"');
    expect(err).toContain("per_group");
  });

  it("lets a call run that groups as asked, also with the units the other way round", () => {
    expect(groupGuard("von jedem Tag die 10 besten", listPhotos, { group_by: "day", per_group: 10 })).toBeNull();
    expect(groupGuard("je Person und Jahr", listPhotos, { group_by: "year", then_by: "person" })).toBeNull();
  });

  it("lets a later call of the turn narrow a pick that already grouped by the unit", () => {
    expect(groupGuard("von jedem Tag die 10 besten", listPhotos, { from_previous_result: true, distinct: true }, new Set(["day"]))).toBeNull();
  });

  it("stays out of a tool that cannot group by that unit", () => {
    expect(groupGuard("pro Woche", listPhotos, {})).toBeNull();
    expect(groupGuard("je Tag", { name: "consumption_report", parameters: { type: "object", properties: {} } }, {})).toBeNull();
  });
});

describe("the loop and 'je Tag'", () => {
  it("refuses an ungrouped list once, then runs the grouped call", async () => {
    const run = vi.fn(async () => ({ text: "rows", rowCount: 1 }));
    const tool = {
      name: "list_photos", kind: "read" as const, summary: "photos", permissions: [], source: "hand" as const,
      parameters: { type: "object", properties: { place: { type: "string" }, group_by: { type: "string", enum: ["day", "month"] }, per_group: { type: "integer" } } },
      run,
    };
    const { fn, requests } = scripted([
      { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "list_photos", arguments: JSON.stringify({ place: "Beispielstadt" }) } }] },
      { content: null, tool_calls: [{ id: "b", type: "function", function: { name: "list_photos", arguments: JSON.stringify({ place: "Beispielstadt", group_by: "day", per_group: 10 }) } }] },
      answer("Fertig."),
    ]);
    await runTurn({ user: USER, history: [], question: "Von jedem Tag in Beispielstadt die 10 besten Fotos", tools: [tool as never], chat: fn, now: NOW });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ group_by: "day", per_group: 10 });
    expect(String(requests[1]!.messages.at(-1)!.content)).toContain('group_by = "day"');
  });
});

describe("the loop after a grouped call", () => {
  it("runs a narrowing call of the same turn without sending it back to group again", async () => {
    const run = vi.fn(async () => ({ text: "rows", rowCount: 1 }));
    const tool = {
      name: "list_photos", kind: "read" as const, summary: "photos", permissions: [], source: "hand" as const,
      parameters: { type: "object", properties: { place: { type: "string" }, group_by: { type: "string", enum: ["day", "month"] }, per_group: { type: "integer" }, from_previous_result: { type: "boolean" }, distinct: { type: "boolean" } } },
      run,
    };
    const { fn } = scripted([
      { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "list_photos", arguments: JSON.stringify({ place: "Beispielstadt", group_by: "day", per_group: 10 }) } }] },
      { content: null, tool_calls: [{ id: "b", type: "function", function: { name: "list_photos", arguments: JSON.stringify({ from_previous_result: true, distinct: true }) } }] },
      answer("Fertig."),
    ]);
    await runTurn({ user: USER, history: [], question: "Von jedem Tag in Beispielstadt die 10 besten Fotos", tools: [tool as never], chat: fn, now: NOW });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("an answer that gives up instead of trying several steps", () => {
  it("knows a giving up from an answer, a missing permission and an empty result", () => {
    for (const t of [
      "Es gibt eine technische Einschränkung: Ich kann Fotos nicht direkt nach einem Album filtern.",
      "Ein gezieltes Abarbeiten der Alben ist in dieser Form nicht möglich.",
      "Das ist leider nicht möglich.",
      "Dafür gibt es kein passendes Werkzeug.",
      "Ich kann die Alben leider nicht einzeln durchgehen.",
      "I cannot filter photos by album.",
    ]) expect(givesUp(t), t).toBe(true);
    for (const t of [
      "In zwei der drei Alben ist Lena drauf.",
      "Für Finanzen fehlt dir die Berechtigung – wende dich an einen Administrator.",
      "Im System sind keine Zähler angelegt.",
      "Keine Fotos gefunden, die dazu passen.",
      "Möglich wäre auch, nur die Favoriten zu nehmen.",
    ]) expect(givesUp(t), t).toBe(false);
  });

  it("sends a giving up back once with the way through several steps, then lets the next answer stand", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, user_id: 7, name: "Sommerurlaub", event_name: null, oldest_photo_at: null, newest_photo_at: null, photo_count: 3, is_shared: false }] });
    const { fn, requests } = scripted([
      calls(["list_albums", {}]),
      answer("Ich kann die Alben leider nicht einzeln durchgehen, das ist technisch nicht möglich."),
      calls(["list_albums", { q: "Sommer" }]),
      answer("Das geht doch nicht."),
    ]);
    const res = await runTurn({ user: USER, history: [], question: "Geh meine Alben einzeln durch.", tools: catalogFor(USER), chat: fn, now: NOW });
    const nudge = requests[2]!.messages.at(-1) as { role: string; content: string };
    expect(nudge.role).toBe("user");
    expect(nudge.content).toContain("You said this cannot be done");
    expect(nudge.content).toContain("several tool calls may go into one reply");
    // Once per turn: the second giving up is the answer.
    expect(requests).toHaveLength(4);
    expect(res.answer).toBe("Das geht doch nicht.");
  });
});

describe("a second result set of one call (alsoRef)", () => {
  it("lets the next call of the turn take the albums a grouped photo list found", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "51" ? [{ id: 1, taken_at: "2025-07-12T10:00:00Z" }] : [],
    }));
    const { fn } = scripted([
      calls(["list_photos", { person_ids: [42], album_ids: [51, 52], group_by: "album", per_group: 1 }]),
      calls(["list_photos", { albums_from_previous_result: true, rank_by: "quality", direction: "desc", group_by: "album", per_group: 10 }]),
      answer("Fertig."),
    ]);
    await runTurn({ user: USER, history: shownIds(42, 51, 52), question: "Aus den Alben, in denen Lena ist, je Album die besten Fotos.", tools: catalogFor(USER), chat: fn, now: NOW });
    const albumReads = clients.photo.listPhotos.mock.calls.map((c) => (c[0] as { albumIds?: string; personIds?: string }))
      .filter((r) => r.personIds === undefined).map((r) => r.albumIds);
    expect(albumReads).toEqual(["51"]);
  });
});
