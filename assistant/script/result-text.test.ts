import { describe, expect, it } from "vitest";
import { scriptResultText, type ScriptRunReport } from "./run-script";

function report(over: Partial<ScriptRunReport>): ScriptRunReport {
  return {
    outcome: { ok: true, value: "{\"albums\":0,\"of\":3}", logs: [], calls: 4 },
    collected: 0,
    collectionTotal: null,
    ms: 1200,
    trace: [],
    collects: true,
    ...over,
  } as ScriptRunReport;
}

describe("what a program's result tells the model", () => {
  it("counts calls per tool and how many found something", () => {
    const text = scriptResultText(report({
      trace: [
        { tool: "list_albums", rows: 3 },
        { tool: "list_photos", rows: 1, personIds: [41] },
        { tool: "list_photos", rows: 0, personIds: [41] },
        { tool: "__collect", rows: 2 },
      ],
      collected: 2,
      collectionTotal: 2,
    }));
    expect(text).toContain("Calls: list_albums 1× (1 with rows, 3 rows); list_photos 2× (1 with rows, 1 rows)");
    expect(text).toContain("Collected: 2 new photos");
    expect(text).not.toContain("Collected nothing");
  });

  it("says a person id that never matched is likely wrong when nothing was collected", () => {
    const text = scriptResultText(report({
      trace: [
        { tool: "list_albums", rows: 3 },
        { tool: "list_photos", rows: 0, personIds: [999] },
        { tool: "list_photos", rows: 0, personIds: [999] },
        { tool: "list_photos", rows: 0, personIds: [999], hint: "0 photos with person_ids; without it 40" },
      ],
    }));
    expect(text).toContain("Collected nothing");
    expect(text).toContain("person_ids [999] returned a photo: the id is likely wrong");
    expect(text).toContain("api.list_persons");
    expect(text).toContain("Hint from an empty call: 0 photos with person_ids; without it 40");
    expect(text).toContain("never say the photos were added");
  });

  it("stays quiet about collecting when the program never meant to", () => {
    const text = scriptResultText(report({ collects: false, trace: [{ tool: "list_albums", rows: 3 }] }));
    expect(text).not.toContain("Collected nothing");
  });
});
