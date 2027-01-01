/**
 * Photo read tools. The photo service checks `module.photos`, `photos.view`
 * and which photos the user may see (own, shared albums, group).
 */

import { feed, photo } from "~encore/clients";
import { bool, digestOf, int, isoDate, query, str, table } from "../format";
import type { ToolSpec } from "../types";
import { collect } from "../collected";
import { similarPairs, thinSimilar } from "../../photo/photo-book-subjects";
import { PHOTO_BLOCK_ROWS } from "../present";
import { compositeKey, dateKey, groupConflicts, groupProperties, groupRequires, groupRowCap, keepOf, groupSummary, isDateUnit, groupRows, parseGrouping, parseRanking, rankNote, rankProperties, rankRequires, type RankField } from "./ranking";
import { loosenAdvice, periodLabel, type LoosenAdvice, type Probe, type ProbeCount } from "./hints";

const PHOTOS = ["module.photos", "photos.view"];

/** Photos counted per call; past this the answer says "more than". */
const PHOTO_COUNT_CAP = 2000;
/** The most rows photo.listPhotos returns, whatever limit it is asked for. */
const LIST_ENDPOINT_MAX = 5000;
/**
 * Photos read to narrow a previous result or to group. One below the
 * endpoint's maximum: a read asks for one more than the cap to tell "more
 * than" apart, and a cap at the maximum got exactly the maximum back from a
 * longer list, which read as complete — a grouped read then held only the
 * best-ranked 5000 photos and lost every month they did not reach.
 */
const NARROW_CAP = LIST_ENDPOINT_MAX - 1;
/** With `distinct`, this many candidates per pick are compared before the picks are taken. */
const DISTINCT_POOL = 4;
/**
 * Photos one ungrouped pick keeps ("die 80 besten"). The table the model
 * reads stops at PICK_ROWS_SHOWN rows; the picks beyond it still go to
 * from_previous_result. With a cap of 60 on the pick itself, "ein Album mit
 * den N besten" (feedback-23) could not be picked at all, and the card took
 * every photo of the year instead.
 */
const PICK_MAX = 500;
/** Rows of an ungrouped pick written into the table for the model. */
const PICK_ROWS_SHOWN = 60;

/**
 * What a photo list is ranked by, in the words of the tool and of the photo
 * service (`sortBy` of GET /photos). A field the service computes
 * (favourites of every viewer, comments, the face) needs the service even
 * when the rows are an earlier result; the rest a row carries itself.
 */
const RANK_FIELDS = {
  taken_at: { description: "date taken", sortBy: "date", own: true },
  quality: { description: "quality score ('die besten')", sortBy: "quality", own: true },
  aesthetics: { description: "aesthetics score", sortBy: "aesthetics", own: true },
  person_face: { description: "how well the persons of person_ids show (needs person_ids)", sortBy: "face", own: false },
  favorites_count: { description: "favourites (Likes) of all users", sortBy: "favorites", own: false },
  comments_count: { description: "comments in shared albums", sortBy: "comments", own: false },
  file_size: { description: "file size", sortBy: "size", own: true },
} satisfies Record<string, RankField & { sortBy: string; own: boolean }>;
type PhotoRankField = keyof typeof RANK_FIELDS;

const GROUPS = {
  year: "taken",
  quarter: "taken, YYYY-Qn",
  month: "taken, YYYY-MM",
  week: "taken, ISO week",
  day: "taken, YYYY-MM-DD; 'je Tag' is a calendar day, never a keyword tag",
  country: "of the place",
  city: "of the place",
  person: "of person_ids, each person on its own (needs person_ids)",
  album: "of album_ids, each album on its own, albums without a match named (needs album_ids)",
} as const;
type PhotoGroup = keyof typeof GROUPS;

interface PhotoRow {
  id: number; taken_at?: string; created_at?: string; location_name?: string; location_city?: string; location_country?: string;
  filename?: string; original_name?: string; mime_type?: string; size?: number; latitude?: number; longitude?: number;
  ai_quality_score?: number; ai_quality_details?: Record<string, number>; description?: string; keywords?: string[];
  curation_status?: string; orientation?: string | null; rank_value?: number;
  /** Set when the rows were read per person (`group_by person`). */
  person_id?: number;
  /** Set when the rows were read per album (`group_by album`): its key, id and name. */
  album?: string;
}

/** The value of a field a row carries itself, for ranking an earlier result without the service. */
function ownValue(p: PhotoRow, field: PhotoRankField): number | undefined {
  switch (field) {
    case "taken_at": {
      const t = Date.parse(p.taken_at ?? p.created_at ?? "");
      return Number.isFinite(t) ? t : undefined;
    }
    case "quality": return p.ai_quality_score;
    case "aesthetics": return p.ai_quality_details?.clip_aesthetics;
    case "file_size": return p.size;
    default: return p.rank_value;
  }
}

/** The ranked value as the table prints it: scores as percent, counts and bytes as they are. */
function rankCell(p: PhotoRow, field: PhotoRankField): number | string | undefined {
  const v = ownValue(p, field);
  if (field === "taken_at") return (p.taken_at ?? p.created_at ?? "").slice(0, 10);
  if (field === "quality" || field === "aesthetics") return percent(v);
  if (field === "person_face") return v === undefined ? undefined : Math.round(v * 10) / 10;
  return v;
}

function groupKey(p: PhotoRow, by: PhotoGroup): string | undefined {
  if (by === "person") return p.person_id === undefined ? undefined : `person ${p.person_id}`;
  if (by === "album") return p.album;
  const date = p.taken_at ?? p.created_at;
  if (isDateUnit(by)) return dateKey(date, by);
  return by === "country" ? p.location_country || undefined : p.location_city || undefined;
}
interface NaturalResult { photoId: number; filename?: string; taken_at?: string; created_at: string; location_city?: string; location_country?: string; score: number }
interface Recap { id: number; kind: string; title: string; subtitle: string | null; period_start: string | null; period_end: string | null; photo_count: number }
interface Album {
  id: number; user_id: number; name: string; event_name: string | null;
  oldest_photo_at: string | null; newest_photo_at: string | null; photo_count: number;
  /** Shared with at least one user, or reachable by a public link. */
  is_shared: boolean;
}
interface AlbumShare { user_id: number; user_name: string; access_level: string }
interface AlbumShares { shares: AlbumShare[]; publicLink?: { token?: string } | null }

/** How many albums one `list_album_shares` call looks up — one service call each. */
const SHARE_LOOKUP_CAP = 40;

function place(p: { location_city?: string; location_country?: string }): string | undefined {
  return [p.location_city, p.location_country].filter(Boolean).join(", ") || undefined;
}

function yearOf(date: string | null | undefined): number | undefined {
  return date ? Number(date.slice(0, 4)) : undefined;
}

const MEDIA_TYPES = ["photo", "video", "raw"] as const;
const ORIENTATIONS = ["portrait", "landscape", "square"] as const;

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  const s = str(v);
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : undefined;
}

/** A score in [0, 1] as a whole percent; the tools speak 0–100. */
function percent(v: number | undefined): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : undefined;
}

/**
 * Hidden photos (Ausgeblendet) are what the user put out of sight: no photo
 * tool returns, counts or uses them unless the user asks for them in so many
 * words. The model says so with `hidden`; leaving it out excludes them.
 */
export type HiddenChoice = "exclude" | "include" | "only";
export const HIDDEN_PARAM = {
  type: "string",
  enum: ["include", "only"],
  description: "leave out: hidden (ausgeblendete) photos are left out. include = also hidden ones, only = just the hidden ones; only when the user explicitly asks for hidden photos",
} as const;

export function hiddenOf(v: unknown): HiddenChoice {
  const s = str(v);
  return s === "include" || s === "only" ? s : "exclude";
}

/**
 * Who is on a photo beyond "one of person_ids": all of them together, and
 * persons who must not be on it ("ohne Lena"). Shared by every tool that
 * picks photos by a filter, so a question reads the same in each.
 */
export const PERSON_FILTER_PARAMS = {
  person_match: { type: "string", enum: ["any", "all"], description: "all = every person_ids on the same photo ('A und B zusammen')" },
  without_person_ids: { type: "array", items: { type: "integer" }, description: "persons NOT on the photo ('ohne Lena')" },
} as const;

/** The same two, bare: a write tool's `photos` filter says "as list_photos" once for all. */
export const PERSON_FILTER_PARAMS_BARE = {
  person_match: { type: "string", enum: ["any", "all"] },
  without_person_ids: { type: "array", items: { type: "integer" } },
} as const;

/** `person_match` needs persons to match; `without_person_ids` stands alone. */
export const PERSON_FILTER_REQUIRES: Record<string, string[]> = { person_match: ["person_ids"] };

export function personFilterOf(args: Record<string, unknown>, personIds: number[]): { personMatch: "any" | "all"; withoutPersonIds: number[] } {
  const personMatch = str(args.person_match) === "all" ? "all" : "any";
  const withoutPersonIds = Array.isArray(args.without_person_ids)
    ? [...new Set(args.without_person_ids.map((v) => int(v)).filter((v): v is number => v !== undefined && v > 0))]
    : [];
  const both = withoutPersonIds.filter((id) => personIds.includes(id));
  if (both.length) throw new Error(`person ${both.join(", ")} is in person_ids and in without_person_ids: a photo cannot show and not show a person; drop it from one of them`);
  return { personMatch, withoutPersonIds };
}

/** Whether a photo with this curation status belongs into a result under `hidden`. */
export function passesHidden(status: string | null | undefined, hidden: HiddenChoice): boolean {
  const isHidden = status === "hidden";
  return hidden === "include" || (hidden === "only" ? isHidden : !isHidden);
}

const HIDDEN_NOTE: Record<HiddenChoice, string> = {
  exclude: "hidden photos left out",
  include: "hidden photos included",
  only: "only hidden photos",
};

function excerpt(text: string | undefined, max = 60): string | undefined {
  const t = text?.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The filters of one `list_photos` call, as the photo service takes them. */
interface PhotoFilter {
  favorite?: boolean; dateFrom?: string; dateTo?: string; personIds?: string; personMode?: string; personMatch?: string; withoutPersonIds?: string;
  locationText?: string; hasDescription?: boolean; text?: string; keyword?: string; sight?: string;
  orientation?: string; mediaTypes?: string; hasGps?: boolean; qualityMin?: number; aestheticMin?: number; albumIds?: string;
}

/** Photos a probe reads at most; past it the hint says "200+". */
const PROBE_PAGE = 200;

async function photoCount(filter: PhotoFilter, hidden: HiddenChoice): Promise<ProbeCount> {
  const res = (await photo.listPhotos({ ...filter, hiddenMode: hidden, limit: PROBE_PAGE + 1 })) as unknown as { photos: unknown[] };
  return { n: Math.min(res.photos.length, PROBE_PAGE), atLeast: res.photos.length > PROBE_PAGE };
}

/**
 * Nothing found: the same query with each filter dropped in turn, and with
 * the hidden photos counted in (stage 2 of assistent-wegfindung.md).
 */
async function emptyPhotosHint(filter: PhotoFilter, hidden: HiddenChoice, previous: boolean): Promise<LoosenAdvice> {
  if (previous) {
    return { hint: "No photos of the previous result match these filters. To search all photos instead, call again without from_previous_result; otherwise tell the user none of those photos match." };
  }
  const probes: Probe[] = [];
  const without = (patch: Partial<PhotoFilter>): (() => Promise<ProbeCount>) => () => photoCount({ ...filter, ...patch }, hidden);
  if (filter.favorite) probes.push({ label: "favorite", args: ["favorite"], count: without({ favorite: undefined }) });
  if (filter.dateFrom || filter.dateTo) probes.push({ label: periodLabel(filter.dateFrom, filter.dateTo), args: ["date_from", "date_to"], count: without({ dateFrom: undefined, dateTo: undefined }) });
  if (filter.personIds) probes.push({ label: `person_ids ${filter.personIds}`, args: ["person_ids"], count: without({ personIds: undefined, personMode: undefined, personMatch: undefined }) });
  if (filter.personMatch === "all") probes.push({ label: "person_match all", args: ["person_match"], count: without({ personMatch: undefined }) });
  if (filter.withoutPersonIds) probes.push({ label: `without_person_ids ${filter.withoutPersonIds}`, args: ["without_person_ids"], count: without({ withoutPersonIds: undefined }) });
  if (filter.albumIds) probes.push({ label: `album_ids ${filter.albumIds}`, args: ["album_ids", "albums_from_previous_result"], count: without({ albumIds: undefined }) });
  if (filter.locationText) probes.push({ label: `place ${JSON.stringify(filter.locationText)}`, args: ["place"], count: without({ locationText: undefined }) });
  if (filter.text) probes.push({ label: `text ${JSON.stringify(filter.text)}`, args: ["text"], count: without({ text: undefined }) });
  if (filter.keyword) probes.push({ label: `keyword ${JSON.stringify(filter.keyword)}`, args: ["keyword"], count: without({ keyword: undefined }) });
  if (filter.sight) probes.push({ label: `sight ${JSON.stringify(filter.sight)}`, args: ["sight"], count: without({ sight: undefined }) });
  if (filter.orientation) probes.push({ label: `orientation ${filter.orientation}`, args: ["orientation"], count: without({ orientation: undefined }) });
  if (filter.mediaTypes) probes.push({ label: `media_type ${filter.mediaTypes}`, args: ["media_type"], count: without({ mediaTypes: undefined }) });
  if (filter.hasGps !== undefined) probes.push({ label: `has_gps ${filter.hasGps}`, args: ["has_gps"], count: without({ hasGps: undefined }) });
  if (filter.hasDescription !== undefined) probes.push({ label: `has_description ${filter.hasDescription}`, args: ["has_description"], count: without({ hasDescription: undefined }) });
  if (filter.qualityMin !== undefined) probes.push({ label: `quality_min ${filter.qualityMin}`, args: ["quality_min"], count: without({ qualityMin: undefined }) });
  if (filter.aestheticMin !== undefined) probes.push({ label: `aesthetics_min ${filter.aestheticMin}`, args: ["aesthetics_min"], count: without({ aestheticMin: undefined }) });
  if (!probes.length) return loosenAdvice("photos", []);
  if (hidden === "exclude") probes.push({ label: "hidden photos left out (hidden include instead)", args: ["hidden"], count: () => photoCount(filter, "include"), recommend: false });
  return loosenAdvice("photos", probes);
}

/**
 * Albums one `group_by album` call reads, one service call each (times the
 * persons when grouped by both). Enough for every album of twenty years in
 * one call: at 60, then at 500, "every album since 2005 with Lena" failed —
 * the model does not split an earlier album list into parts of its own
 * accord, so the tool goes through them all itself.
 */
const ALBUM_GROUP_MAX = 5000;

/**
 * Why `from_previous_result` does not go with `albums_from_previous_result`:
 * "nur die Alben, in denen Lena ist, daraus die besten" picked among the
 * photos of Lena only (a real request, 2026-12-15) — the earlier call's person filter
 * chose the albums, and from_previous_result carried it into the pick.
 */
const PER_PERSON_NOT_ALL = "a group per person reads each person on its own, and person_match all would keep only the photos with all of them, the same photos in every group. For each person on their own leave out person_match; for photos with them together leave out the person group";

const ALBUMS_NOT_PHOTOS = "the albums already come from the previous result, and from_previous_result would also keep only the photos the earlier call matched (its person or other filter), not every photo of those albums. Leave out from_previous_result to pick among all photos of those albums; to pick only photos of a person, pass person_ids again";

/** The persons and albums one read of a grouped list is limited to. */
interface Slice { persons: number[]; albums: number[] }

/** `album_ids`, or the albums of the previous album list (`albums_from_previous_result`). */
function albumIdsOf(args: Record<string, unknown>, ctx: { previous?: (type: "album") => number[] | undefined }): number[] {
  const given = Array.isArray(args.album_ids)
    ? args.album_ids.map((v) => int(v)).filter((v): v is number => v !== undefined && v > 0)
    : [];
  if (bool(args.albums_from_previous_result) !== true) return [...new Set(given)];
  const previous = ctx.previous?.("album");
  if (!previous) throw new Error("there is no earlier album list in this conversation: call list_albums first, or pass album_ids");
  if (given.length) throw new Error("pass album_ids or albums_from_previous_result, not both");
  return [...new Set(previous)];
}

/** The albums without a photo that matches the filter, one read of one row each. */
async function albumsWithout(albumIds: number[], filter: PhotoFilter, hidden: HiddenChoice): Promise<number[]> {
  const empty: number[] = [];
  for (const id of albumIds) {
    const res = (await photo.listPhotos({ ...filter, albumIds: String(id), hiddenMode: hidden, limit: 1 })) as unknown as { photos: unknown[] };
    if (!res.photos.length) empty.push(id);
  }
  return empty;
}

/** Every album the user sees, by id, for the group names. */
async function albumNamesOf(): Promise<Map<number, string>> {
  const res = (await photo.listAlbums()) as unknown as { albums: Array<{ id: number; name: string }> };
  return new Map(res.albums.map((a) => [a.id, a.name]));
}

/** The key of an album's group: its id, for the link, and its name, for the answer. */
function albumLabel(id: number, names: ReadonlyMap<number, string>): string {
  const name = names.get(id);
  return name ? `album ${id} "${name}"` : `album ${id}`;
}

export const listPhotos: ToolSpec = {
  name: "list_photos",
  kind: "read",
  summary: `Photos by metadata (favorite, dates, persons (any, all, or without), albums, place, description, keywords, text, sights, shape, type, GPS, quality), ranked by date, quality, aesthetics, a person's face, favourites of all users or comments (rank_by, direction), ${groupSummary(GROUPS)}; or narrows the previous photo result. For what the image shows ('Strand', 'Hund') use search_photos instead.`,
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      favorite: { type: "boolean", description: "only when the user says Favoriten; 'die besten' is rank_by=quality" },
      date_from: { type: "string", description: "taken on or after, YYYY-MM-DD" },
      date_to: { type: "string", description: "taken on or before, YYYY-MM-DD" },
      person_ids: { type: "array", items: { type: "integer" }, description: "ids from list_persons" },
      ...PERSON_FILTER_PARAMS,
      album_ids: { type: "array", items: { type: "integer" }, description: "only photos in these albums, ids from list_albums; with group_by album each album on its own ('ist Lena in Album X', 'in welchen Alben')" },
      albums_from_previous_result: { type: "boolean", description: "album_ids = the albums of the previous album list; after a photo list over several albums, only the albums with matches" },
      place: { type: "string", description: "country, region or city, any language, e.g. 'Italien', 'Rom'" },
      has_description: { type: "boolean", description: "with (true) or without (false) a description" },
      text: { type: "string", description: "word in description, keywords, file name or text in the photo" },
      keyword: { type: "string", description: "Stichwort" },
      sight: { type: "string", description: "recognised sight, e.g. 'Eiffelturm'" },
      orientation: { type: "string", enum: [...ORIENTATIONS] },
      media_type: { type: "string", enum: [...MEDIA_TYPES] },
      has_gps: { type: "boolean" },
      quality_min: { type: "integer", description: "0–100, 'nur wenn gut genug'" },
      aesthetics_min: { type: "integer" },
      ...rankProperties(RANK_FIELDS, "taken_at"),
      ...groupProperties(GROUPS),
      limit: { type: "integer", description: "at most 500 (default 15); with group_by: groups shown" },
      distinct: { type: "boolean", description: "'nicht zu ähnlich', 'unterschiedliche': leave out a photo that looks like a better-ranked one taken within hours" },
      from_previous_result: { type: "boolean", description: "narrow the previous answer's photos" },
      collect: { type: "boolean", description: "add the picks to this chat's collection (no card); grows over calls" },
      hidden: HIDDEN_PARAM,
    },
    dependentRequired: { ...rankRequires(), ...groupRequires(), ...PERSON_FILTER_REQUIRES },
    dependentExcludes: { albums_from_previous_result: { from_previous_result: ALBUMS_NOT_PHOTOS } },
    valueConflicts: [
      ...groupConflicts(),
      { when: { group_by: "person", person_match: "all" }, reason: PER_PERSON_NOT_ALL },
      { when: { then_by: "person", person_match: "all" }, reason: PER_PERSON_NOT_ALL },
    ],
  },
  async run(args, ctx) {
    const hidden = hiddenOf(args.hidden);
    const favorite = bool(args.favorite);
    const dateFrom = isoDate(args.date_from);
    const dateTo = isoDate(args.date_to);
    const personIds = Array.isArray(args.person_ids)
      ? args.person_ids.map((v) => int(v)).filter((v): v is number => v !== undefined)
      : [];
    const { personMatch, withoutPersonIds } = personFilterOf(args, personIds);
    const albumIds = albumIdsOf(args, ctx);
    const placeTerm = str(args.place);
    const hasDescription = bool(args.has_description);
    const text = str(args.text);
    const keyword = str(args.keyword);
    const sight = str(args.sight);
    const orientation = oneOf(args.orientation, ORIENTATIONS);
    const mediaType = oneOf(args.media_type, MEDIA_TYPES);
    const hasGps = bool(args.has_gps);
    const qualityMin = int(args.quality_min, { min: 0, max: 100 });
    const aestheticMin = int(args.aesthetics_min, { min: 0, max: 100 });
    const ranking = parseRanking(args, RANK_FIELDS, "taken_at");
    if (ranking.field === "person_face" && personIds.length === 0) throw new Error("rank_by person_face needs person_ids (ids from list_persons)");
    const grouping = parseGrouping(args, GROUPS);
    const perPerson = grouping?.by === "person" || grouping?.thenBy === "person";
    if (perPerson && personIds.length === 0) throw new Error("group_by person needs person_ids (ids from list_persons)");
    if (perPerson && personMatch === "all") throw new Error("group_by person reads each person on its own, so person_match all would give every group the same photos: leave out group_by person, or use person_match any");
    const perAlbum = grouping?.by === "album" || grouping?.thenBy === "album";
    if (perAlbum && albumIds.length === 0) throw new Error("group_by album needs album_ids (ids from list_albums, or albums_from_previous_result = true)");
    if (perAlbum && albumIds.length > ALBUM_GROUP_MAX) throw new Error(`group_by album reads each album on its own, at most ${ALBUM_GROUP_MAX} albums per call: split album_ids into several calls`);
    const distinct = bool(args.distinct) === true;
    const oldest = ranking.direction === "asc";
    const limit = int(args.limit, { min: 1, max: PICK_MAX }) ?? 15;
    const fromPrevious = bool(args.from_previous_result) === true;
    const filter = {
      favorite: favorite || undefined,
      dateFrom,
      dateTo,
      personIds: personIds.length ? personIds.join(",") : undefined,
      personMode: personIds.length ? "include" : undefined,
      personMatch: personMatch === "all" ? "all" : undefined,
      withoutPersonIds: withoutPersonIds.length ? withoutPersonIds.join(",") : undefined,
      albumIds: albumIds.length ? albumIds.join(",") : undefined,
      // The place is matched on the server, which knows its other names and
      // outline: filtering the newest 2000 here missed every older photo.
      locationText: placeTerm,
      hasDescription,
      text,
      keyword,
      sight,
      orientation,
      mediaTypes: mediaType,
      hasGps,
      qualityMin,
      aestheticMin,
    };
    const serverFilter = Object.values(filter).some((v) => v !== undefined);

    // Several albums without group_by album: which of them hold a match is
    // still worth knowing — "Lena in the albums of 2025" is how the albums
    // with her are chosen, and the next call goes on with those.
    const probeAlbums = !perAlbum && !fromPrevious && albumIds.length >= 2 && albumIds.length <= ALBUM_GROUP_MAX;
    const albumNames = perAlbum || probeAlbums ? await albumNamesOf() : new Map<number, string>();
    const previous = fromPrevious ? ctx.previous?.("photo") : undefined;
    if (fromPrevious && !previous) throw new Error("there is no earlier photo result in this conversation");

    let rows: PhotoRow[];
    let capped = false;
    // A metric the service computes is read from the service even for an
    // earlier result: the rows of that result do not carry it.
    if (!previous || serverFilter || !RANK_FIELDS[ranking.field].own) {
      // Grouped, every group needs its own best rows: the top of one capped
      // ranking holds only the groups that rank high overall.
      const cap = previous || grouping ? NARROW_CAP : PHOTO_COUNT_CAP;
      const read = async (slice: Slice, period?: Period, limit = cap + 1) => (await (photo.listPhotos({
        ...filter,
        ...(period ? { dateFrom: period.from, dateTo: period.to } : {}),
        personIds: slice.persons.length ? slice.persons.join(",") : undefined,
        albumIds: slice.albums.length ? slice.albums.join(",") : undefined,
        hiddenMode: hidden,
        sortBy: period?.edge ? "date" : RANK_FIELDS[ranking.field].sortBy,
        sortDir: period?.edge ?? ranking.direction,
        limit,
      })) as unknown as { photos: PhotoRow[] }).photos;
      // Grouped, every group needs its own best rows: a read cut at the cap
      // holds only the groups that rank high overall. Such a read is split by
      // time until each part fits (readComplete), whatever the groups are.
      const readGroup = async (slice: Slice) => {
        if (!grouping || previous) {
          const all = await read(slice);
          return { rows: all.slice(0, cap), capped: all.length > cap, split: false };
        }
        return readComplete((period) => read(slice, period), (edge) => read(slice, { from: dateFrom, to: dateTo, edge }, 1), cap, { from: dateFrom, to: dateTo });
      };
      const rankOf = (p: PhotoRow) => ownValue(p, ranking.field);
      // One read per person and per album that is a group of its own: a
      // photo of both persons, or in two albums, is in both groups.
      const personSlices = perPerson ? personIds.map((id) => [id]) : [personIds];
      const albumSlices = perAlbum ? albumIds.map((id) => [id]) : [albumIds];
      rows = [];
      for (const persons of personSlices) {
        for (const albums of albumSlices) {
          const part = await readGroup({ persons, albums });
          capped ||= part.capped;
          const tagged = (part.split ? rankedMerge(part.rows, rankOf, ranking.direction) : part.rows).map((p) => ({
            ...p,
            ...(perPerson ? { person_id: persons[0] } : {}),
            ...(perAlbum ? { album: albumLabel(albums[0]!, albumNames) } : {}),
          }));
          rows.push(...tagged);
        }
      }
      if (previous) {
        const keep = new Set(previous);
        rows = rows.filter((p) => keep.has(p.id));
        capped = false;
      }
    } else {
      // The details endpoint returns every photo it is asked for, hidden or not.
      rows = (await loadPhotoRows(previous)).filter((p) => passesHidden(p.curation_status, hidden));
      // Ranked here: the rows carry the field. Unvalued rows last either way.
      const sign = oldest ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        const av = ownValue(a, ranking.field);
        const bv = ownValue(b, ranking.field);
        if (av === undefined && bv === undefined) return 0;
        if (av === undefined) return 1;
        if (bv === undefined) return -1;
        return sign * (av - bv);
      });
    }

    const count = rows.length;
    const advice = count ? undefined : await emptyPhotosHint(filter, hidden, !!previous);
    const hint = advice?.hint;
    // Grouped: the rows become the first of every group; the count stays the
    // count of what matched, so "more than 2000" still says it was capped.
    const keyOf = grouping ? (p: PhotoRow) => compositeKey(grouping, (by) => groupKey(p, by)) : undefined;
    let groups = grouping ? groupRows(rows, keyOf!, (size) => keepOf(grouping, size) * (distinct ? DISTINCT_POOL : 1)) : undefined;
    let ungrouped = rows;
    if (distinct) {
      // The best of each look-alike set stays, in rank order; then the picks are taken.
      const pool = groups ? groups.flatMap((g) => g.rows) : rows.slice(0, limit * DISTINCT_POOL);
      const unique = [...new Map(pool.map((p) => [p.id, p])).values()];
      const pairs = await similarPairs(unique.map((p) => ({ id: p.id, takenAt: p.taken_at ?? p.created_at ?? null })));
      const thin = (list: PhotoRow[]) => thinSimilar(list.map((p, i) => ({ id: p.id, takenAt: p.taken_at ?? null, score: list.length - i, row: p })), pairs).map((c) => c.row);
      if (groups) groups = groups.map((g) => ({ ...g, rows: thin(g.rows).slice(0, keepOf(grouping!, g.size)) }));
      else ungrouped = thin(pool).slice(0, limit);
    }
    const shownRows = groups ? groups.flatMap((g) => g.rows.map((p) => ({ ...p, group: g.key }))) : ungrouped.map((p) => ({ ...p, group: undefined as string | undefined }));
    const rankColumn = ranking.field === "taken_at" ? [] : [ranking.field];
    // "In welchen Alben ist Lena?": an album without a match makes no group,
    // and silence would read as "not looked at".
    const emptyAlbums = perAlbum
      ? albumIds.filter((id) => !rows.some((p) => p.album === albumLabel(id, albumNames)))
      : probeAlbums ? await albumsWithout(albumIds, filter, hidden) : [];
    const matchedAlbums = albumIds.filter((id) => !emptyAlbums.includes(id));
    const albumNote = perAlbum || probeAlbums
      ? ` Albums looked at: ${albumIds.length}; with matches: ${matchedAlbums.length}; without any match: ${emptyAlbums.length ? emptyAlbums.map((id) => albumLabel(id, albumNames)).join("; ") : "none"}. albums_from_previous_result now takes the ${matchedAlbums.length} albums with matches.`
      : "";
    const columns = [...(groups ? ["group"] : []), "id", "taken", ...rankColumn, "place", "description", "keywords", "quality"];
    const tableRows = shownRows.map((p) => [
      ...(groups ? [p.group] : []),
      p.id, (p.taken_at ?? p.created_at ?? "").slice(0, 10),
      ...(rankColumn.length ? [rankCell(p, ranking.field)] : []),
      place(p), excerpt(p.description),
      p.keywords?.length ? p.keywords.slice(0, 5).join(", ") : undefined, percent(p.ai_quality_score),
    ]);
    // Grouped, limit counts the groups written out, as before the pick grew to PICK_MAX.
    const rowCap = groups ? groupRowCap(grouping!, Math.min(limit, PICK_ROWS_SHOWN), shownRows.length) : limit;
    // What the model reads: a pick of 80 is written as its first 60 rows.
    const tableCap = groups ? rowCap : Math.min(rowCap, PICK_ROWS_SHOWN);
    // What a follow-up ("leg sie in ein Album") takes: the picks when the call
    // picked (a ranking, a limit, groups, look-alikes left out) — "die 5
    // besten" put every match in the album before —, else all that matched.
    const picks = !!groups || distinct || args.limit !== undefined || ranking.field !== "taken_at";
    const resultIds = [...new Set((picks && !groups ? shownRows.slice(0, rowCap) : shownRows).map((p) => p.id))];
    const truncated = !picks && capped;
    let collectNote = "";
    let collectedNow: number | undefined;
    if (bool(args.collect) === true) {
      if (ctx.conversationId === undefined) throw new Error("collect needs a saved conversation; pass the photos to the write tool with from_previous_result instead");
      if (truncated) throw new Error(`more than ${PHOTO_COUNT_CAP} photos match and the read was cut: pick (rank_by, group_by, per_group or per_group_percent, distinct) before collecting`);
      const put = await collect(ctx.conversationId, "photo", resultIds);
      collectedNow = put.added;
      collectNote = ` Collected: ${put.added} new of these ${resultIds.length}; the collection of this chat now holds ${put.total} photos. Go on with the next part of the loop, or end with one write call with from_collected = true.`;
    }
    const countText = capped ? `more than ${PHOTO_COUNT_CAP}` : String(count);
    // The gallery knows neither a place by name, the text filters, nor "the previous result".
    const galleryCanShow = !previous && aestheticMin === undefined && !albumIds.length && !withoutPersonIds.length && personMatch !== "all" && !placeTerm && hasDescription === undefined && !text && !keyword && !sight && !orientation;
    // The gallery sorts by date, quality and aesthetics; a grouped result is no gallery page.
    const gallerySort = ranking.field === "quality" ? "ai_quality_score" : ranking.field === "aesthetics" ? "aesthetics" : ranking.field === "taken_at" ? undefined : null;
    const route = galleryCanShow && !groups && gallerySort !== null ? `/fotos/galerie${query({
      favorite: favorite ? "true" : undefined, dateFrom, dateTo, personIds: personIds.join(",") || undefined,
      mediaTypes: mediaType, hasGps: hasGps === undefined ? undefined : String(hasGps), qualityMin,
      sortBy: gallerySort, sortDir: gallerySort ? ranking.direction : undefined,
      hiddenMode: hidden === "exclude" ? undefined : hidden,
    })}` : undefined;
    return {
      text: table(
        columns,
        tableRows,
        {
          cap: tableCap,
          total: groups ? shownRows.length : count,
          note: `photo count: ${countText}, ${rankNote(ranking, grouping, groups?.length ?? 0)}${distinct ? ", look-alikes left out" : ""}, ${HIDDEN_NOTE[hidden]}${previous ? " (narrowed from the previous result)" : ""}. ${followUpNote(resultIds.length, picks, truncated)}${albumNote}${collectNote} For everything known about a few photos call photo_details(ids).`,
        },
      ),
      digest: digestOf("list_photos", groups ? shownRows.length : count, resultIds),
      // For a script: the rows the result stands for (the picks when it picked), with what a loop compares.
      data: (picks && !groups ? shownRows.slice(0, rowCap) : shownRows).map((p) => ({
        id: p.id, taken_at: p.taken_at ?? null, quality: p.ai_quality_score ?? null,
        aesthetics: p.ai_quality_details?.clip_aesthetics ?? null,
        ...(p.album !== undefined ? { album: p.album } : {}),
        ...(p.person_id !== undefined ? { person_id: p.person_id } : {}),
        ...(p.location_city ? { city: p.location_city } : {}),
        ...(p.location_country ? { country: p.location_country } : {}),
      })),
      ...(collectedNow !== undefined ? { collected: collectedNow } : {}),
      rowCount: groups ? shownRows.length : count,
      matched: count,
      ...(capped ? { matchedCapped: true } : {}),
      hint,
      loosen: advice?.loosen,
      ref: { type: "photo", ids: resultIds, ...(truncated ? { truncated: true } : {}), ...(picks ? { picked: true } : {}) },
      // "Only the albums Lena is in": the next call goes on with those.
      ...(perAlbum || probeAlbums ? { alsoRef: { type: "album" as const, ids: matchedAlbums } } : {}),
      block: {
        kind: "photos",
        tool: "list_photos",
        total: groups ? shownRows.length : count,
        // The filename is what a thumbnail URL is built from.
        // Picked from a ranking, the list shows the picks and no row beyond them.
        rows: shownRows.slice(0, picks && !groups ? rowCap : Math.max(rowCap, PHOTO_BLOCK_ROWS)).map((p) => ({ id: p.id, filename: p.filename ?? null, taken_at: p.taken_at ?? null })),
        route,
      },
    };
  },
};

/** A stretch of time to read, as the photo filter takes it; `edge` reads its first or last photo by date. */
interface Period { from?: string; to?: string; edge?: "asc" | "desc" }

/** Photos one grouped read takes in all, over every part; past this it says "more than". */
const GROUPED_READ_MAX = 60_000;

/**
 * Every row of a read that the cap would cut, read in parts of time: the
 * whole range, else year by year, else month by month. A month that alone
 * exceeds the cap stays cut and says so. Generic over the grouping: whether
 * the groups are years, months, places or persons, none of them loses its
 * rows because others rank higher overall.
 */
async function readComplete(
  read: (period?: Period) => Promise<PhotoRow[]>,
  edge: (dir: "asc" | "desc") => Promise<PhotoRow[]>,
  cap: number,
  range: Period,
): Promise<{ rows: PhotoRow[]; capped: boolean; split: boolean }> {
  const whole = await read(range.from || range.to ? range : undefined);
  if (whole.length <= cap) return { rows: whole, capped: false, split: false };
  const day = (p: PhotoRow | undefined) => (p?.taken_at ?? p?.created_at ?? "").slice(0, 10) || undefined;
  const from = range.from ?? day((await edge("asc"))[0]);
  const to = range.to ?? day((await edge("desc"))[0]);
  if (!from || !to) return { rows: whole.slice(0, cap), capped: true, split: false };
  const out: PhotoRow[] = [];
  let capped = false;
  const visit = async (period: Required<Pick<Period, "from" | "to">>): Promise<void> => {
    if (out.length >= GROUPED_READ_MAX) { capped = true; return; }
    const rows = await read(period);
    if (rows.length <= cap) { out.push(...rows); return; }
    const parts = splitPeriod(period.from, period.to);
    if (!parts) { out.push(...rows.slice(0, cap)); capped = true; return; }
    for (const part of parts) await visit(part);
  };
  for (const part of splitPeriod(from, to) ?? [{ from, to }]) await visit(part);
  return { rows: out, capped, split: true };
}

/** The years of a range, its months when it lies in one year, its days when it lies in one month; null for a single day. */
export function splitPeriod(from: string, to: string): Array<{ from: string; to: string }> | null {
  const [fy, fm] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  const [ty, tm] = [Number(to.slice(0, 4)), Number(to.slice(5, 7))];
  const pad = (n: number) => String(n).padStart(2, "0");
  const clamp = (a: string, b: string) => ({ from: a < from ? from : a, to: b > to ? to : b });
  if (fy !== ty) {
    return Array.from({ length: ty - fy + 1 }, (_, i) => clamp(`${fy + i}-01-01`, `${fy + i}-12-31`));
  }
  if (fm !== tm) {
    const last = (m: number) => new Date(Date.UTC(fy, m, 0)).getUTCDate();
    return Array.from({ length: tm - fm + 1 }, (_, i) => clamp(`${fy}-${pad(fm + i)}-01`, `${fy}-${pad(fm + i)}-${pad(last(fm + i))}`));
  }
  const [fd, td] = [Number(from.slice(8, 10)), Number(to.slice(8, 10))];
  if (fd !== td) {
    return Array.from({ length: td - fd + 1 }, (_, i) => {
      const day = `${fy}-${pad(fm)}-${pad(fd + i)}`;
      return { from: day, to: day };
    });
  }
  return null;
}

/** Rows read in parts, back in one ranking; rows without a value last, ties in read order. */
function rankedMerge(rows: PhotoRow[], valueOf: (p: PhotoRow) => number | undefined, direction: "asc" | "desc"): PhotoRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .map((p, i) => ({ p, i, v: valueOf(p) }))
    .sort((a, b) => {
      if (a.v === undefined && b.v === undefined) return a.i - b.i;
      if (a.v === undefined) return 1;
      if (b.v === undefined) return -1;
      return sign * (a.v - b.v) || a.i - b.i;
    })
    .map((x) => x.p);
}

/** What `from_previous_result` will take from this list, in the model's words. */
function followUpNote(n: number, picks: boolean, truncated: boolean): string {
  if (truncated) return `from_previous_result would take only the first ${PHOTO_COUNT_CAP}; to put all of them in an album pass the filter as photos instead.`;
  return picks ? `from_previous_result takes these ${n} picked photos.` : `from_previous_result takes all ${n} photos that matched.`;
}

/** Ids per call of the details endpoint, which takes them in the query string. */
const DETAILS_BATCH = 500;

async function loadPhotoRows(ids: number[]): Promise<PhotoRow[]> {
  const rows: PhotoRow[] = [];
  for (let i = 0; i < ids.length; i += DETAILS_BATCH) {
    const res = await (photo.getPhotoDetailsBatch({ ids: ids.slice(i, i + DETAILS_BATCH).join(",") })) as unknown as { photos: PhotoRow[] };
    rows.push(...res.photos);
  }
  return rows;
}

/** Photos one `photo_details` call describes — up to four service calls each. */
const DETAILS_CAP = 10;

interface FaceRow { person_id?: number; person_name?: string; ignored?: boolean }
interface PoiRow { name: string; nameDe: string | null; distanceM: number | null; ambiguous: boolean }
interface OcrRow { full_text: string }
interface CritiqueRow { summary: string; strengths: string[]; weaknesses: string[] }

/** One per-photo lookup; a missing right or a failing service leaves its field out. */
async function optional<T>(load: () => Promise<T>): Promise<T | undefined> {
  try { return await load(); } catch { return undefined; }
}

function shapeOf(p: PhotoRow): string | undefined {
  return p.orientation === "portrait" ? "Hochformat" : p.orientation === "landscape" ? "Querformat" : p.orientation === "square" ? "quadratisch" : undefined;
}

export const photoDetails: ToolSpec = {
  name: "photo_details",
  kind: "read",
  summary: `All metadata of up to ${DETAILS_CAP} photos: date, place, GPS, file, description, keywords, status, scores, persons, sights, text in the photo, critique.`,
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "integer" } },
      from_previous_result: { type: "boolean" },
    },
  },
  async run(args, ctx) {
    let ids = Array.isArray(args.ids) ? args.ids.map((v) => int(v)).filter((v): v is number => v !== undefined) : [];
    if (!ids.length && bool(args.from_previous_result)) ids = ctx.previous?.("photo") ?? [];
    if (!ids.length) throw new Error("ids are required");
    ids = [...new Set(ids)].slice(0, DETAILS_CAP);
    const rows = await loadPhotoRows(ids);
    const lines: string[] = [];
    for (const p of rows) {
      const [faces, pois, ocr, critique] = await Promise.all([
        optional(async () => ((await photo.getPhotoFaces({ id: p.id })) as unknown as { faces: FaceRow[] }).faces),
        optional(async () => ((await photo.getPhotoPoiMatches({ id: p.id })) as unknown as { matches: PoiRow[] }).matches),
        optional(async () => ((await photo.getPhotoOcr({ id: p.id })) as unknown as { ocr: OcrRow | null }).ocr),
        optional(async () => ((await photo.getPhotoCritique({ id: p.id })) as unknown as { critique: CritiqueRow | null }).critique),
      ]);
      const d = p.ai_quality_details ?? {};
      const persons = faces ? [...new Set(faces.filter((f) => !f.ignored && f.person_name).map((f) => f.person_name!))] : undefined;
      const unnamed = faces ? faces.filter((f) => !f.ignored && !f.person_name).length : 0;
      const fields: Array<[string, string | number | undefined]> = [
        ["taken", p.taken_at?.slice(0, 16).replace("T", " ")],
        ["imported", p.created_at?.slice(0, 10)],
        ["place", p.location_name || place(p)],
        ["gps", p.latitude != null && p.longitude != null ? `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}` : "none"],
        ["file", p.original_name],
        ["type", p.mime_type],
        ["size", p.size ? `${(p.size / 1_000_000).toFixed(1)} MB` : undefined],
        ["orientation", shapeOf(p)],
        ["status", p.curation_status],
        ["description", p.description?.trim() || "none"],
        ["keywords", p.keywords?.length ? p.keywords.join(", ") : "none"],
        ["quality", percent(p.ai_quality_score)],
        ["aesthetics", percent(d.clip_aesthetics)],
        ["composition", percent(d.clip_composition)],
        ["sharpness", percent(d.sharpness)],
        ["persons", persons ? [...persons, ...(unnamed ? [`${unnamed} unnamed face${unnamed === 1 ? "" : "s"}`] : [])].join(", ") || "none" : undefined],
        ["sights", pois ? pois.map((m) => `${m.nameDe ?? m.name}${m.distanceM != null ? ` (${Math.round(m.distanceM)} m)` : ""}${m.ambiguous ? " (unsure)" : ""}`).join(", ") || "none" : undefined],
        ["text in photo", ocr === undefined ? undefined : ocr === null ? "not scanned yet" : excerpt(ocr.full_text, 300) ?? "none"],
        ["critique", critique ? [critique.summary, ...critique.strengths.map((x) => `+ ${x}`), ...critique.weaknesses.map((x) => `− ${x}`)].join(" ") : undefined],
      ];
      lines.push(`Photo ${p.id}:\n${fields.filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `- ${k}: ${v}`).join("\n")}`);
    }
    const missing = ids.filter((id) => !rows.some((p) => p.id === id));
    if (missing.length) lines.push(`Not found or not visible: ${missing.join(", ")}`);
    lines.push("Scores are 0–100. Camera, lens and exposure settings are not stored.");
    return {
      text: lines.join("\n\n"),
      digest: digestOf("photo_details", rows.length, rows.map((p) => p.id)),
      rowCount: rows.length,
      ref: { type: "photo", ids: rows.map((p) => p.id) },
      block: {
        kind: "photos",
        tool: "photo_details",
        total: rows.length,
        rows: rows.map((p) => ({ id: p.id, filename: p.filename ?? null, taken_at: p.taken_at ?? null })),
      },
    };
  },
};

export const searchPhotos: ToolSpec = {
  name: "search_photos",
  kind: "read",
  refines: true,
  summary: "Search over what the image shows (German works), e.g. 'Strand', 'Hund'. Only for the picture's content: for dates, persons, places, favorites or quality use list_photos instead.",
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "e.g. 'Strand in Italien 2024'" },
      hidden: HIDDEN_PARAM,
    },
    required: ["query"],
  },
  async run(args) {
    const q = str(args.query);
    if (!q) throw new Error("query is required");
    const hidden = hiddenOf(args.hidden);
    const res = await (photo.searchPhotosNatural({ query: q, limit: 200, hiddenMode: hidden })) as unknown as { results: NaturalResult[] };
    const rows = res.results;
    return {
      text: table(
        ["id", "taken", "place", "score"],
        rows.map((r) => [r.photoId, (r.taken_at ?? r.created_at).slice(0, 10), place(r), r.score.toFixed(2)]),
        { cap: 15, total: rows.length, note: HIDDEN_NOTE[hidden] },
      ),
      digest: digestOf("search_photos", rows.length, rows.map((r) => r.photoId)),
      rowCount: rows.length,
      ref: { type: "photo", ids: rows.map((r) => r.photoId) },
      block: {
        kind: "photos",
        tool: "search_photos",
        total: rows.length,
        rows: rows.slice(0, PHOTO_BLOCK_ROWS).map((r) => ({ id: r.photoId, filename: r.filename ?? null, taken_at: r.taken_at ?? null })),
        route: `/fotos/galerie${query({ q, hiddenMode: hidden === "exclude" ? undefined : hidden })}`,
      },
    };
  },
};

export const listRecaps: ToolSpec = {
  name: "list_recaps",
  kind: "read",
  summary: "Photo recaps (Rückblicke) with period and photo count; kind 'trip' are journeys the photos show.",
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["trip", "person", "place", "theme", "on_this_day", "recent_highlights", "scene_then_now"] },
      year: { type: "integer", description: "only recaps whose period touches this year" },
    },
  },
  async run(args) {
    const kind = str(args.kind);
    const year = int(args.year);
    const res = await (photo.listRecaps()) as unknown as { recaps: Recap[] };
    const rows = res.recaps.filter((r) => {
      if (kind && r.kind !== kind) return false;
      if (year !== undefined) {
        const from = yearOf(r.period_start);
        const to = yearOf(r.period_end) ?? from;
        if (from === undefined || to === undefined || year < from || year > to) return false;
      }
      return true;
    });
    return {
      text: table(
        ["id", "kind", "title", "from", "to", "photos"],
        rows.map((r) => [r.id, r.kind, r.subtitle ? `${r.title} — ${r.subtitle}` : r.title, r.period_start?.slice(0, 10), r.period_end?.slice(0, 10), r.photo_count]),
        { cap: 30 },
      ),
      digest: digestOf("list_recaps", rows.length, rows.map((r) => r.id)),
      rowCount: rows.length,
      block: {
        kind: "recaps",
        tool: "list_recaps",
        rows: rows.map((r) => ({
          id: r.id, kind: r.kind, title: r.title, period_start: r.period_start, period_end: r.period_end, photo_count: r.photo_count,
          route: `/fotos/rueckblicke?id=${r.id}`,
        })),
        route: "/fotos/rueckblicke",
      },
    };
  },
};

export const listAlbums: ToolSpec = {
  name: "list_albums",
  kind: "read",
  summary: "Photo albums with event name, photo period, count and whether they are shared; optionally only those with an event, in a year, period or month, from a list of names, or shared. For who an album is shared with use list_album_shares.",
  permissions: ["module.photos"],
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      year: { type: "integer", description: "only albums whose photos fall in this year" },
      date_from: { type: "string", description: "only albums with photos on or after, YYYY-MM-DD" },
      date_to: { type: "string", description: "only albums with photos on or before, YYYY-MM-DD" },
      names: { type: "array", items: { type: "string" }, description: "a given list of album names; exact name first, else a part of it" },
      has_event: { type: "boolean", description: "only albums with an event name (trips, parties)" },
      shared: { type: "boolean", description: "true: only albums shared with other users or by a public link; false: only unshared ones" },
      q: { type: "string", description: "text in name or event" },
      place: { type: "string", description: "taken there" },
      month: { type: "integer", description: "1–12, any year" },
      limit: { type: "integer", description: "rows to return, at most 100 (default 30)" },
    },
  },
  async run(args, ctx) {
    const year = int(args.year);
    const hasEvent = bool(args.has_event);
    const shared = bool(args.shared);
    const limit = int(args.limit, { min: 1, max: 100 }) ?? 30;
    const q = str(args.q)?.toLocaleLowerCase("de");
    const dateFrom = isoDate(args.date_from);
    const dateTo = isoDate(args.date_to);
    const names = Array.isArray(args.names) ? args.names.map((n) => str(n)).filter((n): n is string => !!n) : [];
    const placeTerm = str(args.place);
    const month = int(args.month, { min: 1, max: 12 });
    const me = Number(ctx.user.userID);
    const res = await (photo.listAlbums()) as unknown as { albums: Album[] };
    const named = names.length ? albumsByNames(res.albums, names) : undefined;
    const there = placeTerm ? await albumsWithPhotosIn(placeTerm, { from: dateFrom, to: dateTo }) : undefined;
    const rows = res.albums.filter((a) => {
      if (named && !named.ids.has(a.id)) return false;
      if (there && !there.counts.has(a.id)) return false;
      if (month !== undefined && !periodHoldsMonth(a.oldest_photo_at, a.newest_photo_at, month)) return false;
      if (dateFrom || dateTo) {
        // The album's photo period overlaps the asked one.
        const from = a.oldest_photo_at?.slice(0, 10);
        const to = a.newest_photo_at?.slice(0, 10) ?? from;
        if (!from || !to) return false;
        if (dateFrom && to < dateFrom) return false;
        if (dateTo && from > dateTo) return false;
      }
      if (hasEvent && !a.event_name) return false;
      if (shared !== undefined && Boolean(a.is_shared) !== shared) return false;
      if (q && !`${a.name} ${a.event_name ?? ""}`.toLocaleLowerCase("de").includes(q)) return false;
      if (year !== undefined) {
        const from = yearOf(a.oldest_photo_at);
        const to = yearOf(a.newest_photo_at) ?? from;
        if (from === undefined || to === undefined || year < from || year > to) return false;
      }
      return true;
    });
    // Most photos there first: the album of that trip, not one with a stray photo.
    if (there) rows.sort((a, b) => (there.counts.get(b.id) ?? 0) - (there.counts.get(a.id) ?? 0));
    const shown = rows.slice(0, limit);
    const notes = [
      named?.missing.length ? `No album found for: ${named.missing.map((n) => JSON.stringify(n)).join(", ")}.` : undefined,
      there?.capped ? `Only the newest ${LIST_ENDPOINT_MAX} photos taken in ${JSON.stringify(placeTerm)} were looked at: narrow with date_from/date_to.` : undefined,
      !rows.length && q && !placeTerm ? `No album name or event holds ${JSON.stringify(str(args.q))}. Albums are often named after a city or an event: for photos taken in a country or region use place instead of q.` : undefined,
    ].filter(Boolean).join(" ");
    return {
      text: table(
        ["id", "name", "event", "from", "to", "photos", ...(there ? ["photos there"] : []), "shared", "owner"],
        shown.map((a) => [
          a.id, a.name, a.event_name, a.oldest_photo_at?.slice(0, 10), a.newest_photo_at?.slice(0, 10), a.photo_count,
          ...(there ? [there.counts.get(a.id) ?? 0] : []),
          a.is_shared ? "yes" : "no", a.user_id === me ? "me" : "another user",
        ]),
        { total: rows.length, cap: limit, note: notes || undefined },
      ),
      digest: digestOf("list_albums", rows.length, rows.map((a) => a.id)),
      rowCount: rows.length,
      // A script goes through every album that matched, not only the shown ones.
      data: rows.map((a) => ({
        id: a.id, name: a.name, event_name: a.event_name ?? null, photo_count: a.photo_count ?? 0,
        from: a.oldest_photo_at?.slice(0, 10) ?? null, to: a.newest_photo_at?.slice(0, 10) ?? null,
        shared: Boolean(a.is_shared), mine: a.user_id === me,
      })),
      // "Geh die Alben durch": list_photos(albums_from_previous_result) takes them all.
      ref: { type: "album", ids: rows.map((a) => a.id) },
      block: {
        kind: "albums",
        tool: "list_albums",
        total: rows.length,
        rows: shown.map((a) => ({
          id: a.id, name: a.name, event_name: a.event_name, photo_count: a.photo_count, shared: Boolean(a.is_shared), route: `/fotos/alben/${a.id}`,
        })),
        route: `/fotos/alben${query({ q: str(args.q) })}`,
      },
    };
  },
};

/** Photo ids per request to `/photos/albums`, short enough for a query string. */
const ALBUM_LOOKUP_BATCH = 400;

/**
 * The albums holding photos taken in a place, with how many each holds: the
 * place is matched on the server (other names, outline), the albums of those
 * photos are the user's own and those shared with them.
 */
async function albumsWithPhotosIn(place: string, period: { from?: string; to?: string }): Promise<{ counts: Map<number, number>; capped: boolean }> {
  const res = (await photo.listPhotos({ locationText: place, dateFrom: period.from, dateTo: period.to, limit: LIST_ENDPOINT_MAX })) as unknown as { photos: Array<{ id: number }> };
  const ids = res.photos.map((p) => p.id);
  const counts = new Map<number, number>();
  for (let i = 0; i < ids.length; i += ALBUM_LOOKUP_BATCH) {
    const part = (await photo.getPhotosAlbums({ ids: ids.slice(i, i + ALBUM_LOOKUP_BATCH).join(",") })) as unknown as { results: Array<{ photoId: number; albumIds: number[] }> };
    for (const r of part.results) for (const a of r.albumIds) counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  return { counts, capped: ids.length >= LIST_ENDPOINT_MAX };
}

/** Whether a photo period (dates as ISO text) holds a day of the month (1–12), in any year. */
export function periodHoldsMonth(oldest: string | null | undefined, newest: string | null | undefined, month: number): boolean {
  const from = oldest?.slice(0, 7);
  const to = newest?.slice(0, 7) ?? from;
  if (!from || !to) return false;
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  // Twelve steps reach every month; a longer period holds them all.
  for (let i = 0; i < 12 && (y < ty || (y === ty && m <= tm)); i++) {
    if (m === month) return true;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return (ty - Number(from.slice(0, 4))) * 12 + (tm - Number(from.slice(5, 7))) >= 12;
}

/**
 * The albums of a given list of names: an album named exactly so (case
 * ignored) wins; a name without one takes every album whose name holds it.
 * Names that match nothing are said, never guessed.
 */
export function albumsByNames(albums: Array<{ id: number; name: string }>, names: string[]): { ids: Set<number>; missing: string[] } {
  const ids = new Set<number>();
  const missing: string[] = [];
  const key = (s: string) => s.trim().toLocaleLowerCase("de");
  for (const name of names) {
    const exact = albums.filter((a) => key(a.name) === key(name));
    const hits = exact.length ? exact : albums.filter((a) => key(a.name).includes(key(name)));
    if (!hits.length) missing.push(name);
    for (const a of hits) ids.add(a.id);
  }
  return { ids, missing };
}

export const listAlbumShares: ToolSpec = {
  name: "list_album_shares",
  kind: "read",
  summary: "Who the user's shared albums are shared with: the users (participants) by name and whether a public link exists — for every shared album the user owns, or one album by id.",
  permissions: ["module.photos"],
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      album_id: { type: "integer", description: "one album; default: every shared album the user owns" },
      q: { type: "string", description: "text in album name or event" },
      limit: { type: "integer", description: `albums to look up, at most ${SHARE_LOOKUP_CAP} (default ${SHARE_LOOKUP_CAP})` },
    },
  },
  async run(args, ctx) {
    const me = Number(ctx.user.userID);
    const albumId = int(args.album_id);
    const q = str(args.q)?.toLocaleLowerCase("de");
    const limit = int(args.limit, { min: 1, max: SHARE_LOOKUP_CAP }) ?? SHARE_LOOKUP_CAP;
    const res = await (photo.listAlbums()) as unknown as { albums: Album[] };
    const candidates = res.albums.filter((a) => {
      if (albumId !== undefined) return a.id === albumId;
      if (!a.is_shared) return false;
      if (q && !`${a.name} ${a.event_name ?? ""}`.toLocaleLowerCase("de").includes(q)) return false;
      return true;
    });
    // The share list is the owner's to see; an album shared *with* the user
    // is listed with its owner and no participants.
    const own = candidates.filter((a) => a.user_id === me);
    const foreign = candidates.filter((a) => a.user_id !== me);
    const looked = own.slice(0, limit);
    const rows: Array<{ id: number; name: string; event_name: string | null; shared_with: string[]; public_link: boolean; owner: "me" | "another user" }> = [];
    for (const a of looked) {
      const shares = (await photo.getAlbumShares({ id: a.id })) as unknown as AlbumShares;
      rows.push({
        id: a.id, name: a.name, event_name: a.event_name, owner: "me",
        shared_with: shares.shares.map((x) => x.user_name),
        public_link: Boolean(shares.publicLink),
      });
    }
    for (const a of foreign) rows.push({ id: a.id, name: a.name, event_name: a.event_name, owner: "another user", shared_with: [], public_link: false });
    const notes = [
      foreign.length ? `${foreign.length} album${foreign.length === 1 ? " is" : "s are"} shared with the user by someone else; only the owner sees their participants.` : undefined,
      own.length > looked.length ? `Only the first ${looked.length} of ${own.length} shared albums were looked up; narrow with q or ask for one album_id.` : undefined,
    ].filter(Boolean);
    return {
      text: table(
        ["id", "name", "event", "owner", "shared with", "public link"],
        rows.map((r) => [r.id, r.name, r.event_name, r.owner, r.shared_with.join(", ") || (r.owner === "me" ? "nobody (link only)" : "?"), r.public_link ? "yes" : "no"]),
        { cap: rows.length || 1, note: notes.join(" ") || undefined },
      ),
      digest: digestOf("list_album_shares", rows.length, rows.map((r) => r.id)),
      rowCount: rows.length,
      block: {
        kind: "albums",
        tool: "list_album_shares",
        rows: rows.map((r) => ({
          id: r.id, name: r.name, event_name: r.event_name, shared: true,
          shared_with: r.shared_with.join(", ") || null, public_link: r.public_link, route: `/fotos/alben/${r.id}`,
        })),
      },
    };
  },
};

interface PhotoComment { id: number; photoId: number; albumId: number; author: { id: number; name: string | null; kind: string }; body: string; createdAt: string; editedAt: string | null }
interface FeedItem {
  id: number; kind: string; actor: { id: number | null; name: string | null }; album: { id: number; name: string } | null;
  photo: { id: number; filename: string; description: string | null } | null; payload: Record<string, unknown>; seen_at: string | null; created_at: string;
}
const FEED_KINDS = ["photo_commented", "photo_favorited", "photo_added", "album_shared", "album_left"] as const;
const FEED_LABEL: Record<string, string> = {
  photo_commented: "comment", photo_favorited: "favorite", photo_added: "photos added", album_shared: "album shared", album_left: "left the album",
};
const FEED_PAGE = 100;

export const photoComments: ToolSpec = {
  name: "photo_comments",
  kind: "read",
  summary: "The comments under one photo in a shared album — who wrote what and when. Needs the album the photo is discussed in (album ids from list_albums or photo_activity).",
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      photo_id: { type: "integer" },
      album_id: { type: "integer", description: "the album the comments belong to" },
      limit: { type: "integer", description: "newest comments to return, at most 100 (default 30)" },
    },
    required: ["photo_id", "album_id"],
  },
  async run(args) {
    const photoId = int(args.photo_id);
    const albumId = int(args.album_id);
    if (photoId === undefined || albumId === undefined) throw new Error("photo_id and album_id are required");
    const limit = int(args.limit, { min: 1, max: 100 }) ?? 30;
    const res = (await photo.listComments({ id: photoId, albumId, limit })) as unknown as { comments: PhotoComment[]; nextCursor: number | null };
    const rows = res.comments;
    return {
      text: table(
        ["id", "at", "author", "comment"],
        rows.map((c) => [c.id, c.createdAt.slice(0, 16).replace("T", " "), c.author.name ?? (c.author.kind === "guest" ? "guest" : `user ${c.author.id}`), c.body + (c.editedAt ? " (edited)" : "")]),
        { cap: limit, note: res.nextCursor !== null ? "Older comments exist beyond this page." : undefined },
      ),
      digest: digestOf("photo_comments", rows.length, rows.map((c) => c.id)),
      rowCount: rows.length,
      block: {
        kind: "comments",
        tool: "photo_comments",
        total: rows.length,
        rows: rows.map((c) => ({ id: c.id, author: c.author.name ?? "Gast", at: c.createdAt, body: c.body, photo_id: c.photoId, album_id: c.albumId, route: `/fotos/alben/${c.albumId}?photoId=${c.photoId}` })),
        route: `/fotos/alben/${albumId}?photoId=${photoId}`,
      },
    };
  },
};

export const photoActivity: ToolSpec = {
  name: "photo_activity",
  kind: "read",
  summary: "What happened in the user's shared albums, newest first: comments (with an excerpt), favorites, photos added, albums shared — the discussions around the photos. Filter by kind, album or photo; unread entries are marked.",
  permissions: PHOTOS,
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...FEED_KINDS], description: "only this kind of event; photo_commented for the discussions" },
      album_id: { type: "integer", description: "only one album" },
      photo_id: { type: "integer", description: "only one photo" },
      unread_only: { type: "boolean", description: "only what the user has not seen yet" },
      limit: { type: "integer", description: "entries to return, at most 50 (default 20)" },
    },
  },
  async run(args) {
    const kind = str(args.kind);
    if (kind && !(FEED_KINDS as readonly string[]).includes(kind)) throw new Error(`kind must be one of ${FEED_KINDS.join(", ")}`);
    const albumId = int(args.album_id);
    const photoId = int(args.photo_id);
    const unreadOnly = bool(args.unread_only) === true;
    const limit = int(args.limit, { min: 1, max: 50 }) ?? 20;
    // The feed is one stream; a filter reads a few pages of it, never the whole history.
    const rows: FeedItem[] = [];
    let cursor: number | undefined;
    let unread = 0;
    for (let page = 0; page < 5 && rows.length < limit; page++) {
      const res = (await feed.listFeed({ cursor, limit: FEED_PAGE })) as unknown as { items: FeedItem[]; nextCursor: number | null; unreadCount: number };
      if (page === 0) unread = res.unreadCount;
      for (const it of res.items) {
        if (kind && it.kind !== kind) continue;
        if (albumId !== undefined && it.album?.id !== albumId) continue;
        if (photoId !== undefined && it.photo?.id !== photoId) continue;
        if (unreadOnly && it.seen_at) continue;
        rows.push(it);
        if (rows.length >= limit) break;
      }
      if (res.nextCursor === null) break;
      cursor = res.nextCursor;
    }
    const what = (it: FeedItem) => {
      const excerpt = typeof it.payload.excerpt === "string" ? it.payload.excerpt : undefined;
      const count = typeof it.payload.count === "number" ? it.payload.count : undefined;
      return excerpt ?? (count !== undefined ? `${count} photos` : it.photo?.description ?? "");
    };
    return {
      text: table(
        ["id", "at", "kind", "who", "album", "photo", "what", "unread"],
        rows.map((it) => [it.id, it.created_at.slice(0, 16).replace("T", " "), FEED_LABEL[it.kind] ?? it.kind, it.actor.name, it.album?.name, it.photo?.id, what(it), it.seen_at ? "" : "yes"]),
        { cap: limit, note: `${unread} unread entries in the whole feed. For the full text of a comment call photo_comments(photo_id, album_id).` },
      ),
      digest: digestOf("photo_activity", rows.length, rows.map((it) => it.id)),
      rowCount: rows.length,
      block: {
        kind: "activity",
        tool: "photo_activity",
        total: rows.length,
        rows: rows.map((it) => ({
          id: it.id, kind: it.kind, label: FEED_LABEL[it.kind] ?? it.kind, actor: it.actor.name ?? "Gast", at: it.created_at,
          album: it.album?.name ?? null, photo_id: it.photo?.id ?? null, filename: it.photo?.filename ?? null, what: what(it), unread: !it.seen_at,
          route: it.album ? `/fotos/alben/${it.album.id}${it.photo ? `?photoId=${it.photo.id}` : ""}` : null,
        })),
        route: "/fotos/feed",
      },
    };
  },
};

export const PHOTO_TOOLS = [listPhotos, photoDetails, searchPhotos, listRecaps, listAlbums, listAlbumShares, photoComments, photoActivity];
