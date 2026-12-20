import { describe, expect, it } from "vitest";
import { scriptData } from "./bridge";

describe("what a program gets back from a tool", () => {
  it("names what matched apart from what the call picked: one total meant both and a program reported an album's size as its best 1 % (2026-12-19)", () => {
    const pick = scriptData({ text: "", digest: "", rowCount: 3, matched: 300, data: [{ id: 1 }, { id: 2 }, { id: 3 }], ref: { type: "photo", ids: [1, 2, 3], picked: true } });
    // total is what came back, the picks: as matched, "best.total" in a program was the album's size again (2026-12-19).
    expect(pick).toMatchObject({ matched: 300, picked: 3, total: 3 });
    const capped = scriptData({ text: "", digest: "", rowCount: 15, matched: 4999, matchedCapped: true, data: [], ref: { type: "photo", ids: [1] } });
    expect(capped).toMatchObject({ matched: 4999, picked: 1, matched_at_least: true });
    // A tool without a separate count: both are its rows.
    const albums = scriptData({ text: "", digest: "", rowCount: 2, data: [{ id: 51 }, { id: 52 }], ref: { type: "album", ids: [51, 52] } });
    expect(albums).toMatchObject({ matched: 2, picked: 2, total: 2 });
  });
});
