/**
 * A program read before it runs or goes on a card (2026-12-20): the calls of
 * the real failure — album_id, a share per album without group_by, the
 * person kept in the pick — come back in the same turn, before the user is
 * asked to approve anything.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("~encore/clients", async () => (await import("../clients.test-helper")).clients);

import { checkArguments, normalizeArguments } from "../arguments";
import { allTools, HAND_TOOLS } from "../catalog";
import { scriptTools } from "./bridge";
import { RUN_SCRIPT_NAME } from "./run-script";
import { picksWithChoosingPerson, scriptCallError, scriptCallProblems, scriptCalls } from "./static-check";

const tools = scriptTools(allTools(), RUN_SCRIPT_NAME);
const listPhotos = HAND_TOOLS.find((t) => t.name === "list_photos")!;

/** The shape of the failing program, with an invented name. */
const FAILED = `const max = (await api.list_persons({})).rows.find((p) => p.name === "Max");
if (!max) return { error: "Max nicht gefunden" };
const albums = await api.list_albums({ date_from: "2025-01-01", date_to: "2026-12-31" });
let results = [];
for (const album of albums.rows) {
  const albumPhotos = await api.list_photos({ album_id: album.id, person_ids: [max.id] });
  if (albumPhotos.matched > 0) {
    const selection = await api.list_photos({
      album_id: album.id,
      person_ids: [max.id],
      rank_by: "quality",
      direction: "desc",
      per_group_percent: 1,
      distinct: true,
      collect: true
    });
    results.push({ album: album.name, picked: selection.picked });
  }
}
return results;`;

const FIXED = `const max = (await api.list_persons({})).rows.find((p) => p.name === "Max");
const albums = await api.list_albums({ date_from: "2025-01-01", date_to: "2026-12-31" });
const table = [];
for (const a of albums.rows) {
  const hit = await api.list_photos({ album_ids: [a.id], person_ids: [max.id], limit: 1 });
  if (!hit.matched) continue;
  // the pick runs over all photos of the album, { not: "a key" }
  const best = await api.list_photos({ album_ids: [a.id], group_by: "album", per_group_percent: 1, rank_by: "quality", direction: "desc", distinct: true });
  table.push({ album: a.name, photos: a.photo_count, picked: best.picked });
}
return table;`;

describe("the calls of a program", () => {
  it("reads each api call with its literal keys and line", () => {
    const calls = scriptCalls(FIXED);
    expect(calls.map((c) => c.tool)).toEqual(["list_persons", "list_albums", "list_photos", "list_photos"]);
    expect(calls[0].keys?.size).toBe(0);
    expect([...calls[3].keys!.keys()]).toEqual(["album_ids", "group_by", "per_group_percent", "rank_by", "direction", "distinct"]);
    expect(calls[3].line).toBe(8);
  });

  it("passes a program whose calls fit their tools", () => {
    expect(scriptCallProblems(FIXED, tools)).toEqual([]);
  });

  it("takes album_id for album_ids, and a share of one album as grouped by it", () => {
    // Both slips mean one thing; they are made whole when the call runs.
    const one = "await api.list_photos({ album_id: a.id, per_group_percent: 1, rank_by: \"quality\", direction: \"desc\" });";
    expect(scriptCallProblems(one, tools)).toEqual([]);
    const many = "await api.list_photos({ album_ids: [1, 2], per_group_percent: 1, rank_by: \"quality\", direction: \"desc\" });";
    expect(scriptCallProblems(many, tools)[0]).toMatch(/line 1: api\.list_photos: group_by is required with per_group_percent/);
  });

  it("names an argument no tool takes, and a tool that is not there", () => {
    const code = "await api.list_photos({ albumIds: [1], ranking: \"quality\" });\nawait api.list_photo({});";
    const problems = scriptCallProblems(code, tools);
    expect(problems[0]).toMatch(/^line 1: api\.list_photos: unknown argument albumIds; did you mean album_ids\?/);
    expect(problems[0]).toMatch(/unknown argument ranking/);
    expect(problems[1]).toBe("line 2: api.list_photo is not a read tool here; did you mean api.list_photos?");
    expect(scriptCallError(problems)).toMatch(/^error: the program was not run/);
  });

  it("leaves a call alone whose argument is no literal or spreads another object", () => {
    expect(scriptCallProblems("const o = { bogus: 1 };\nawait api.list_photos(o);\nawait api.list_photos({ ...o, per_group_percent: 1 });", tools)).toEqual([]);
  });

  it("refuses the failing program's pick among the choosing person's photos, not the fixed one", () => {
    expect(picksWithChoosingPerson(FAILED)).toBe(true);
    expect(picksWithChoosingPerson(FIXED)).toBe(false);
    // The failing program's names were fine once made whole; the person in the pick is what is left.
    expect(scriptCallProblems(FAILED, tools)).toEqual([]);
  });
});

describe("normalizeArguments", () => {
  it("makes album_id the list album_ids", () => {
    const args = normalizeArguments(listPhotos, { album_id: 51, person_ids: [41] });
    expect(args).toEqual({ album_ids: [51], person_ids: [41] });
    expect(checkArguments(listPhotos, args)).toEqual([]);
  });

  it("groups a share of exactly one album by that album, never a share over several", () => {
    const one = normalizeArguments(listPhotos, { album_ids: [51], per_group_percent: 1, rank_by: "quality", direction: "desc" });
    expect(one.group_by).toBe("album");
    expect(checkArguments(listPhotos, one)).toEqual([]);
    const many = normalizeArguments(listPhotos, { album_ids: [51, 52], per_group_percent: 1, rank_by: "quality", direction: "desc" });
    expect(many.group_by).toBeUndefined();
    expect(checkArguments(listPhotos, many).join(" ")).toMatch(/group_by is required with per_group_percent/);
  });

  it("returns the same object when nothing needs mending", () => {
    const args = { album_ids: [51], limit: 1 };
    expect(normalizeArguments(listPhotos, args)).toBe(args);
  });
});
