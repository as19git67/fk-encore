import { describe, expect, it } from "vitest";
import { shownText } from "../agent";
import type { ChatMessage } from "../types";
import { guessedArgumentIds, guessedArgumentIdsError, guessedIds, guessedIdsError } from "./run-script";

const SHOWN = '{"rows":[{"id":41,"name":"Max"},{"id":42,"name":"Lena"}]} albums 51, 52, 53';

describe("ids a program writes that nobody showed the model", () => {
  it("lets ids through that a tool result named", () => {
    const code = "const maxId = 41;\nconst albumIds = [51, 52, 53];\nfor (const a of albumIds) await api.list_photos({ album_ids: [a], person_ids: [maxId], per_group_percent: 5, limit: 1 });";
    expect(guessedIds(code, SHOWN)).toEqual([]);
  });

  it("names an id written from memory, in a list, a field, a comparison or a variable", () => {
    expect(guessedIds("await api.list_photos({ person_ids: [999] });", SHOWN)).toEqual([999]);
    expect(guessedIds("await api.get_album({ album_id: 77 });", SHOWN)).toEqual([77]);
    expect(guessedIds("rows.find((p) => p.id === 68)", SHOWN)).toEqual([68]);
    expect(guessedIds("const max = 999;\nawait api.list_photos({ person_ids: [max] });", SHOWN)).toEqual([999]);
  });

  it("leaves numbers alone that are no ids, and does not take 4 for 41", () => {
    expect(guessedIds("await api.list_photos({ album_ids: [a.id], per_group_percent: 5, limit: 1 });", SHOWN)).toEqual([]);
    expect(guessedIds("await api.list_photos({ person_ids: [4] });", SHOWN)).toEqual([4]);
  });

  it("does not count what a program returned as shown: it may echo its own guess", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Alben mit Max" },
      { role: "assistant", content: null, tool_calls: [{ id: "s1", type: "function", function: { name: "run_script", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "s1", content: "None of the 3 calls with person_ids [999] returned a photo" },
      { role: "assistant", content: null, tool_calls: [{ id: "p1", type: "function", function: { name: "list_persons", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "p1", content: SHOWN },
    ];
    const seen = shownText(messages);
    expect(guessedIds("await api.list_photos({ person_ids: [999] });", seen)).toEqual([999]);
    expect(guessedIds("await api.list_photos({ person_ids: [41] });", seen)).toEqual([]);
    expect(guessedIdsError([999])).toContain("the id 999");
  });
});

describe("ids a tool call passes that nobody showed the model", () => {
  it("names an album id that no result showed, also inside a filter object", () => {
    expect(guessedArgumentIds({ album_ids: [5807], rank_by: "aesthetics", direction: "desc", limit: 20 }, SHOWN)).toEqual([5807]);
    expect(guessedArgumentIds({ album_id: 77, photos: { person_ids: [41, 999] } }, SHOWN)).toEqual([77, 999]);
    expect(guessedArgumentIdsError("list_photos", [5807])).toContain("list_photos was not run");
  });

  it("lets shown ids and numbers that are no ids through", () => {
    expect(guessedArgumentIds({ album_ids: [51, 52], person_ids: [42], limit: 20, per_group: 5, year: 2025 }, SHOWN)).toEqual([]);
  });
});
