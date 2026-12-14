import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~encore/clients", async () => (await import("./clients.test-helper")).clients);

import { resetClients } from "./clients.test-helper";
import { calculationText, evaluate, runCalculate, CALCULATE_NAME } from "./calculate";
import { runTurn } from "./agent";
import { HAND_TOOLS } from "./catalog";
import type { ChatReply, ChatRequest } from "./llm-client";
import type { ChatMessage } from "./types";

describe("evaluate", () => {
  it("knows the four operations, parentheses and precedence", () => {
    expect(evaluate("1 + 2 * 3")).toBe(7);
    expect(evaluate("(1 + 2) * 3")).toBe(9);
    expect(evaluate("10 / 4 - 1")).toBe(1.5);
    expect(evaluate("-3 + 5")).toBe(2);
    expect(evaluate("0.1 + 0.2")).toBe(0.3);
  });

  it("reads 5% as 0.05 and German numbers as the user writes them", () => {
    expect(evaluate("1234.56 * 5%")).toBe(61.728);
    expect(evaluate("1.234,56 * 5 %")).toBe(61.728);
    expect(evaluate("1234,56 * 5 / 100")).toBe(61.728);
    expect(evaluate("200 € - 50 EUR")).toBe(150);
    expect(evaluate("12 × 3")).toBe(36);
  });

  it("refuses what is not arithmetic, and says what is wrong", () => {
    expect(() => evaluate("process.exit()")).toThrow(/not allowed/);
    expect(() => evaluate("1 / 0")).toThrow(/division by zero/);
    expect(() => evaluate("(1 + 2")).toThrow(/not closed/);
    expect(() => evaluate("1 2")).toThrow(/left over/);
    expect(() => evaluate("1,2,3")).toThrow(/not a number/);
  });
});

describe("what the model reads", () => {
  it("prints the expression, the result and the German amount rounded to cents", () => {
    const text = calculationText("1234.56 * 5%", 61.728);
    expect(text).toContain("1234.56 * 5% = 61.728");
    expect(text).toContain("61,728");
    expect(text).toContain("61,73");
  });

  it("leaves out the rounding when the result is already whole cents", () => {
    expect(calculationText("100 * 5%", 5)).not.toMatch(/rounded/);
    expect(calculationText("61.73 * 1", 61.73)).not.toMatch(/rounded/);
  });

  it("turns a bad expression into an error the model can fix", () => {
    expect(runCalculate({ expression: "abc" }).text).toMatch(/^error: calculate could not evaluate/);
    expect(runCalculate({}).text).toMatch(/^error: calculate needs expression/);
  });
});

/** A follow-up on an amount of the previous answer (feedback case: "wie viel sind 5 % davon?"). */
const HISTORY: ChatMessage[] = [
  { role: "user", content: "Wie viel habe ich im September beim Baumarkt ausgegeben?" },
  { role: "assistant", content: null, tool_calls: [{ id: "h1", type: "function", function: { name: "transaction_totals", arguments: "{\"q\":\"Baumarkt\"}" } }] },
  { role: "tool", tool_call_id: "h1", content: "total: -1234.56 EUR over 3 bookings" },
  { role: "assistant", content: "Im September waren es 1.234,56 € beim Baumarkt." },
];

describe("a follow-up that needs arithmetic", () => {
  beforeEach(() => resetClients());

  it("is offered calculate in every round and answers from its result", async () => {
    const requests: ChatRequest[] = [];
    const replies: ChatReply[] = [
      { content: null, finish_reason: "tool_calls", tool_calls: [{ id: "c1", type: "function", function: { name: CALCULATE_NAME, arguments: JSON.stringify({ expression: "1234.56 * 5%" }) } }] },
      { content: "5 % davon sind 61,73 €.", tool_calls: [], finish_reason: "stop" },
    ];
    const chat = vi.fn(async (req: ChatRequest) => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return replies[requests.length - 1]!;
    });
    const logged: string[] = [];
    const res = await runTurn({
      user: { userID: "7", permissions: ["module.finance", "finance.view"] },
      history: HISTORY,
      question: "wieviel sind 5% davon?",
      tools: HAND_TOOLS,
      chat,
      now: new Date(2026, 9, 15, 10),
      log: (e) => logged.push(e.tool),
    });

    const offered = (requests[0]!.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(offered).toContain(CALCULATE_NAME);
    expect(String(requests[0]!.messages[0]!.content)).toContain("calculate(expression)");
    expect(logged).toEqual([CALCULATE_NAME]);
    const toolMessage = requests[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "c1");
    expect(toolMessage?.content).toContain("61,73");
    expect(res.answer).toBe("5 % davon sind 61,73 €.");
  });
});
