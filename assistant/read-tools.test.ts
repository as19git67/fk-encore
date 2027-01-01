/**
 * The read tools that answer "meine Konten" and "meine freigegebenen Alben":
 * accounts come from the Übersicht page with their balances, a booking list
 * for one account carries the account and its balance, and shared albums
 * name who they are shared with. Services are mocked; data is synthetic.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("~encore/clients", async () => (await import("./clients.test-helper")).clients);

import { clients, resetClients } from "./clients.test-helper";
import { checkArguments } from "./arguments";
import { HAND_TOOLS, toolDefinition } from "./catalog";
import { scriptData } from "./script/bridge";
import type { ToolContext } from "./types";
import { periodHoldsMonth } from "./tools/photos";

const PERMS = ["module.finance", "finance.view", "module.photos", "photos.view", "module.documents", "documents.view", "module.assistant"];
const ctx = (userID = "711"): ToolContext => ({ user: { userID, permissions: PERMS }, today: "2026-10-15" });

function tool(name: string) {
  const t = HAND_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

const GIRO = { id: 1, label: "Girokonto", type_kind: "giro", type_label: "Girokonto", currency_code: "EUR", balance: "1234.56", balance_as_of: "2026-10-14T06:00:00Z" };
const CASH = { id: 3, label: "Portemonnaie", type_kind: "bargeld", type_label: "Bargeld", currency_code: "EUR", balance: null, balance_as_of: null };
const DEPOT = { id: 2, label: "Depot", type_kind: "depot", type_label: "Depot", currency_code: "EUR", balance: "9800.00", balance_as_of: "2026-10-01T06:00:00Z" };

beforeEach(() => resetClients());

describe("list_accounts", () => {
  it("lists the accounts of the Übersicht page in its sections, with balances, and says why a cash account has none", async () => {
    clients.finance.getOverview.mockResolvedValue({
      sections: [{ name: "Täglich", accounts: [GIRO, CASH] }, { name: "Sparen", accounts: [DEPOT] }],
      unassigned: [{ ...GIRO, id: 9, label: "Altes Konto", balance: null }],
    });
    const out = await tool("list_accounts").run({}, ctx());
    expect(clients.finance.listAccounts).not.toHaveBeenCalled();
    expect(out.text).toContain("1 | Täglich | Girokonto | Girokonto | 1234.56 EUR (as of 2026-10-14)");
    expect(out.text).toContain("3 | Täglich | Portemonnaie | Bargeld | none (cash account)");
    expect(out.text).toContain("9 | (not on the Übersicht page) | Altes Konto");
    expect(out.text).toContain("latest statement balance");
    expect(out.block).toMatchObject({ kind: "accounts", route: "/finanzen/uebersicht" });
    expect(out.block?.rows.map((r) => [r.id, r.section, r.balance])).toEqual([[1, "Täglich", "1234.56"], [3, "Täglich", null], [2, "Sparen", "9800.00"], [9, null, null]]);
  });
});

describe("list_transactions", () => {
  it("heads a list for one account with the account and its balance", async () => {
    clients.finance.getOverview.mockResolvedValue({ sections: [{ name: "Täglich", accounts: [GIRO] }], unassigned: [] });
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 5, account_id: 1, booking_date: "2026-10-10", amount: "-12.00", counterparty: "Beispiel Markt", purpose: "Einkauf" }], total: 1 });
    const out = await tool("list_transactions").run({ account_id: 1, limit: 10 }, ctx());
    expect(out.block?.subtitle).toBe("Girokonto · Saldo 1234.56 EUR");
    expect(out.text).toContain("Account: Girokonto, balance 1234.56 EUR (as of 2026-10-14).");
  });

  it("has no heading without an account, and never asks the overview then", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const out = await tool("list_transactions").run({ q: "Miete" }, ctx());
    expect(out.block?.subtitle).toBeUndefined();
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "date", sortDir: "desc" }));
  });

  it("asks the server for the largest first and keeps the first booking of each month", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [
      { id: 1, account_id: 1, booking_date: "2026-09-03", amount: "-1250.00", counterparty: "Beispiel Vermietung", purpose: "Miete" },
      { id: 2, account_id: 1, booking_date: "2026-09-10", amount: "-80.00", counterparty: "Beispiel Markt", purpose: "Einkauf" },
      { id: 3, account_id: 1, booking_date: "2026-08-03", amount: "-60.00", counterparty: "Beispiel Markt", purpose: "Einkauf" },
    ], total: 900 });
    const out = await tool("list_transactions").run({ direction: "out", rank_by: "amount", order: "desc", group_by: "month" }, ctx());
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "amount", sortDir: "desc", limit: 500 }));
    expect(out.text).toContain("2026-09 | 1 | 2026-09-03 | -1250.00");
    expect(out.text).toContain("2026-08 | 3 | 2026-08-03 | -60.00");
    expect(out.text).not.toContain("| 2 | 2026-09-10");
    expect(out.text).toContain("Only the first 3 of 900 bookings in this order were grouped");
    expect(out.ref?.ids).toEqual([1, 3]);
    expect(out.block?.total).toBe(2);
    expect(clients.finance.getOverview).not.toHaveBeenCalled();
  });

  it("passes direction and amount range on, says so, and links to the same filtered list", async () => {
    clients.finance.getOverview.mockResolvedValue({ sections: [{ name: "Täglich", accounts: [GIRO] }], unassigned: [] });
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 6, account_id: 1, booking_date: "2026-10-11", amount: "-8.50", counterparty: "Beispiel Café", purpose: "Kaffee" }], total: 1 });
    clients.finance.listTags.mockResolvedValue({ items: [{ name: "Urlaub" }] });
    const out = await tool("list_transactions").run({ account_id: 1, tags: ["Urlaub"], direction: "out", amount_min: 5 }, ctx());
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ tagsCsv: "Urlaub", direction: "out", amountMin: 5 }));
    expect(out.text).toContain("Only money out (Ausgaben).");
    expect(out.block?.route).toContain("/finanzen/uebersicht/konto/1?");
    expect(out.block?.route).toContain("direction=out");
    expect(out.block?.route).toContain("amountMin=5");
  });

  it("ignores a direction it does not know", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    await tool("list_transactions").run({ direction: "both" }, ctx());
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ direction: undefined }));
  });
});

const ALBUMS = [
  { id: 1, user_id: 711, name: "Gardasee 2025", event_name: "Sommerurlaub", oldest_photo_at: "2025-08-02", newest_photo_at: "2025-08-16", photo_count: 40, is_shared: true },
  { id: 2, user_id: 711, name: "Küche", event_name: null, oldest_photo_at: "2025-01-01", newest_photo_at: "2025-01-01", photo_count: 3, is_shared: false },
  { id: 3, user_id: 712, name: "Geburtstag", event_name: "Feier", oldest_photo_at: "2025-03-03", newest_photo_at: "2025-03-03", photo_count: 12, is_shared: true },
];

describe("list_albums", () => {
  it("filters to shared albums and says who owns them", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    const out = await tool("list_albums").run({ shared: true }, ctx());
    expect(out.rowCount).toBe(2);
    expect(out.text).toContain("1 | Gardasee 2025 | Sommerurlaub | 2025-08-02 | 2025-08-16 | 40 | yes | me");
    expect(out.text).toContain("3 | Geburtstag | Feier | 2025-03-03 | 2025-03-03 | 12 | yes | another user");
    expect(out.block?.rows.map((r) => r.shared)).toEqual([true, true]);
  });

  it("caps the rows at the limit and reports the total", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    const out = await tool("list_albums").run({ limit: 1 }, ctx());
    expect(out.text).toContain("(1 of 3 shown)");
    expect(out.block?.total).toBe(3);
  });

  it("finds the album of a trip by where its photos were taken, most photos there first", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 501 }, { id: 502 }, { id: 503 }] });
    clients.photo.getPhotosAlbums.mockResolvedValue({ results: [
      { photoId: 501, albumIds: [1] }, { photoId: 502, albumIds: [1, 3] }, { photoId: 503, albumIds: [] },
    ] });
    const out = await tool("list_albums").run({ place: "Beispielland" }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ locationText: "Beispielland" }));
    expect(out.rowCount).toBe(2);
    expect(out.data?.map((a) => a.id)).toEqual([1, 3]);
    expect(out.text).toContain("photos there");
    expect(out.text).toContain("1 | Gardasee 2025 | Sommerurlaub | 2025-08-02 | 2025-08-16 | 40 | 2 | yes | me");
  });

  it("takes a month of any year", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    const out = await tool("list_albums").run({ month: 3 }, ctx());
    expect(out.data?.map((a) => a.id)).toEqual([3]);
  });

  it("says that a name without a match is better looked for as a place", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    const out = await tool("list_albums").run({ q: "Beispielland" }, ctx());
    expect(out.rowCount).toBe(0);
    expect(out.text).toContain("use place instead of q");
  });
});

describe("periodHoldsMonth", () => {
  it("reads the months a photo period spans, over a year end too", () => {
    expect(periodHoldsMonth("2024-02-10", "2024-02-20", 2)).toBe(true);
    expect(periodHoldsMonth("2024-02-10", "2024-02-20", 3)).toBe(false);
    expect(periodHoldsMonth("2023-12-28", "2024-01-03", 1)).toBe(true);
    expect(periodHoldsMonth("2023-12-28", "2024-01-03", 2)).toBe(false);
    expect(periodHoldsMonth("2020-05-01", "2022-05-01", 9)).toBe(true);
    expect(periodHoldsMonth(null, null, 2)).toBe(false);
  });
});

describe("list_album_shares", () => {
  it("names the participants of every shared album the user owns, and the owner of the others", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    clients.photo.getAlbumShares.mockResolvedValue({
      shares: [{ user_id: 712, user_name: "Erika Beispiel", access_level: "read" }, { user_id: 713, user_name: "Max Muster", access_level: "write" }],
      publicLink: undefined,
    });
    const out = await tool("list_album_shares").run({}, ctx());
    expect(clients.photo.getAlbumShares).toHaveBeenCalledTimes(1);
    expect(clients.photo.getAlbumShares).toHaveBeenCalledWith({ id: 1 });
    expect(out.text).toContain("1 | Gardasee 2025 | Sommerurlaub | me | Erika Beispiel, Max Muster | no");
    expect(out.text).toContain("3 | Geburtstag | Feier | another user | ? | no");
    expect(out.text).toContain("1 album is shared with the user by someone else");
    expect(out.block?.rows[0]).toMatchObject({ id: 1, shared_with: "Erika Beispiel, Max Muster", route: "/fotos/alben/1" });
  });

  it("looks up one album by id, link-only included", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: ALBUMS });
    clients.photo.getAlbumShares.mockResolvedValue({ shares: [], publicLink: { token: "abc" } });
    const out = await tool("list_album_shares").run({ album_id: 1 }, ctx());
    expect(out.text).toContain("1 | Gardasee 2025 | Sommerurlaub | me | nobody (link only) | yes");
  });
});

describe("search_documents", () => {
  it("passes a date order to the search and the list link, and says so in the note", async () => {
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [] });
    const out = await tool("search_documents").run({ q: "KinderPolice", rank_by: "doc_date", direction: "desc" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ sort_by: "doc_date", sort_dir: "desc" }));
    expect(out.text).toContain("ordered by doc_date descending");
    expect(out.block?.route).toBe("/dokumente?q=KinderPolice&sortBy=doc_date&sortDir=desc");
  });

  it("ranks by relevance unless asked", async () => {
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [] });
    const out = await tool("search_documents").run({ q: "Police" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ sort_by: undefined }));
    expect(out.text).toContain("Ranked by relevance");
  });

  it("lists without q by the filters alone, by date unless told otherwise", async () => {
    clients.documents.listDocuments.mockResolvedValue({ items: [], total: 0 });
    await tool("search_documents").run({ category: "versicherung" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).not.toHaveBeenCalled();
    expect(clients.documents.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ category: "versicherung", sort_by: "doc_date", sort_dir: "desc", limit: 15 }));
    await expect(tool("search_documents").run({ rank_by: "relevance", direction: "desc" }, ctx())).rejects.toThrow("needs q");
  });

  it("keeps the largest document of each sender", async () => {
    clients.documents.listDocuments.mockResolvedValue({ items: [
      { id: 1, title: "Jahresbericht", doc_date: "2025-02-01", correspondent_display: "Beispielkasse", size_bytes: 4820000 },
      { id: 2, title: "Brief", doc_date: "2025-03-01", correspondent_display: "Beispielkasse", size_bytes: 120000 },
      { id: 3, title: "Police", doc_date: "2024-01-01", sender: "Beispiel Versicherung AG", size_bytes: 90000 },
    ], total: 3 });
    const out = await tool("search_documents").run({ rank_by: "size_bytes", direction: "desc", group_by: "correspondent" }, ctx());
    expect(clients.documents.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ sort_by: "size_bytes", sort_dir: "desc", limit: 200 }));
    expect(out.text).toContain("group | id | date | size_bytes | title");
    expect(out.text).toContain("Beispielkasse | 1 | 2025-02-01 | 4820000 | Jahresbericht");
    expect(out.text).toContain("Beispiel Versicherung AG | 3 |");
    expect(out.ref?.ids).toEqual([1, 3]);
    expect(out.text).toContain("the first row of each correspondent (2 groups)");
  });

  it("groups the best matches of a search by year", async () => {
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [
      { id: 1, title: "Protokoll 2025", doc_date: "2025-06-12" }, { id: 2, title: "Protokoll 2024", doc_date: "2024-06-20" }, { id: 3, title: "Protokoll 2024 b", doc_date: "2024-07-20" },
    ] });
    const out = await tool("search_documents").run({ q: "Protokoll", rank_by: "doc_date", direction: "desc", group_by: "year" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ limit: 100, sort_by: "doc_date" }));
    expect(out.ref?.ids).toEqual([1, 2]);
    expect(out.text).toContain("Only the 100 best matches were grouped");
  });

  it("filters on the user's document tags as they say them and shows each document's tags", async () => {
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "renovierung", count: 4 }, { name: "garten", count: 1 }] });
    clients.documents.listDocuments.mockResolvedValue({ items: [
      { id: 7, title: "Rechnung Fliesen", doc_date: "2026-05-02", tags: ["renovierung", "bad"] },
    ], total: 1 });
    const out = await tool("search_documents").run({ tags: ["Renovierung"] }, ctx());
    expect(clients.documents.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ tags: "renovierung" }));
    expect(out.text).toContain("| renovierung, bad");
    expect(out.block?.route).toContain("tags=renovierung");
    await expect(tool("search_documents").run({ tags: ["Urlaub"] }, ctx())).rejects.toThrow(/no tag "Urlaub"; the user's tags are "renovierung", "garten"/);
  });

  it("names the tag filter when it shuts every document out", async () => {
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "garten", count: 1 }] });
    clients.documents.listDocuments
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({ items: [], total: 0 })  // without the category
      .mockResolvedValueOnce({ items: [], total: 3 }); // without the tags
    const out = await tool("search_documents").run({ category: "haus", tags: ["garten"] }, ctx());
    expect(out.hint).toContain("tags garten");
  });
});

describe("list_tags", () => {
  it("lists booking and document tags as two sets, documents with their count", async () => {
    clients.finance.listTags.mockResolvedValue({ items: [{ name: "Lebensmittel" }, { name: "Umbuchung" }] });
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "renovierung", count: 4 }] });
    const out = await tool("list_tags").run({}, ctx());
    expect(clients.finance.listTags).toHaveBeenCalledWith({ source: "all" });
    expect(out.text).toContain("booking tags:\ntag\nLebensmittel\nUmbuchung");
    expect(out.text).toContain("document tags:\ntag | documents\nrenovierung | 4");
    expect(out.rowCount).toBe(3);
  });

  it("reads only the sets the user may see", async () => {
    clients.documents.listDocumentTagFacet.mockResolvedValue({ items: [{ name: "renovierung", count: 4 }] });
    const docsOnly: ToolContext = { user: { userID: "711", permissions: ["module.assistant", "module.documents", "documents.view"] }, today: "2026-10-15" };
    const out = await tool("list_tags").run({}, docsOnly);
    expect(clients.finance.listTags).not.toHaveBeenCalled();
    expect(out.text).not.toContain("booking tags");
    await expect(tool("list_tags").run({ of: "bookings" }, docsOnly)).rejects.toThrow("may not see booking tags");
  });
});

describe("list_photos", () => {
  it("matches the place on the server and can ask for the oldest first", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 1, filename: "a.jpg", taken_at: "2003-07-14T10:00:00Z", location_city: "Musterstadt" }] });
    const out = await tool("list_photos").run({ place: "Musterstadt", direction: "asc", limit: 1 }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ locationText: "Musterstadt", sortBy: "date", sortDir: "asc" }));
    expect(out.text).toContain("1 | 2003-07-14 | Musterstadt");
    expect(out.text).toContain("ordered by taken_at ascending");
    expect(out.block?.route).toBeUndefined();
  });

  it("passes persons to leave out and 'all of them together' on, and links no gallery for them", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 3, taken_at: "2024-08-03T10:00:00Z" }] });
    const out = await tool("list_photos").run({ place: "Beispielland", person_ids: [41, 42], person_match: "all", without_person_ids: [43] }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({
      personIds: "41,42", personMode: "include", personMatch: "all", withoutPersonIds: "43",
    }));
    expect(out.block?.route).toBeUndefined();
  });

  it("refuses a person both on and off the photo", async () => {
    await expect(tool("list_photos").run({ person_ids: [41], without_person_ids: [41] }, ctx())).rejects.toThrow(/person_ids and in without_person_ids/);
  });

  it("asks newest first by default", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [] });
    await tool("list_photos").run({ favorite: true }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortDir: "desc", locationText: undefined }));
  });

  it("asks the server for the best first, and links the gallery in the same order", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 2, taken_at: "2024-04-02T10:00:00Z" }] });
    const out = await tool("list_photos").run({ rank_by: "quality", direction: "desc", limit: 20 }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "quality", sortDir: "desc" }));
    expect(out.text).toContain("ordered by quality descending");
    expect(out.block?.route).toBe("/fotos/galerie?sortBy=ai_quality_score&sortDir=desc");
  });

  it("asks the server for the favourites of every user and keeps the first photo of each year", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [
      { id: 5, taken_at: "2024-07-02T10:00:00Z", rank_value: 4 },
      { id: 6, taken_at: "2024-01-02T10:00:00Z", rank_value: 2 },
      { id: 7, taken_at: "2023-05-19T10:00:00Z", rank_value: 1 },
      { id: 8, rank_value: 0 },
    ] });
    const out = await tool("list_photos").run({ person_ids: [41], rank_by: "favorites_count", direction: "desc", group_by: "year" }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "41", sortBy: "favorites", sortDir: "desc" }));
    expect(out.text).toContain("group | id | taken | favorites_count | place");
    expect(out.text).toContain("2024 | 5 | 2024-07-02 | 4");
    expect(out.text).toContain("2023 | 7 | 2023-05-19 | 1");
    expect(out.text).not.toContain("| 6 |");
    expect(out.text).toContain("(none) | 8 |");
    expect(out.text).toContain("the first row of each year (3 groups)");
    // The picks are the result: an album made from it takes them, not everything that matched.
    expect(out.ref?.ids).toEqual([5, 7, 8]);
    expect(out.block?.route).toBeUndefined();
  });

  it("keeps per_group rows of each month, the lowest first on direction asc", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [
      { id: 1, taken_at: "2024-03-01T10:00:00Z", rank_value: 0 },
      { id: 2, taken_at: "2024-03-05T10:00:00Z", rank_value: 0 },
      { id: 3, taken_at: "2024-03-09T10:00:00Z", rank_value: 1 },
    ] });
    const out = await tool("list_photos").run({ rank_by: "comments_count", direction: "asc", group_by: "month", per_group: 2 }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "comments", sortDir: "asc" }));
    expect(out.ref?.ids).toEqual([1, 2]);
    expect(out.text).toContain("2024-03 | 1 |");
  });

  it("hands a follow-up the picks of a ranking, not everything that matched", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, taken_at: "2017-01-22T10:00:00Z", ai_quality_score: 90 - i })) });
    const out = await tool("list_photos").run({ person_ids: [41], rank_by: "quality", direction: "desc", limit: 5 }, ctx());
    expect(out.ref?.ids).toEqual([1, 2, 3, 4, 5]);
    expect(out.block?.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(out.text).toContain("from_previous_result takes these 5 picked photos");
    expect(out.ref?.picked).toBe(true);
  });

  it("keeps a pick of more than 60 photos whole and writes only the first 60 rows into the table", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, taken_at: "2024-05-01T10:00:00Z", ai_quality_score: 99 - i / 100 })) });
    const out = await tool("list_photos").run({ date_from: "2024-01-01", date_to: "2024-12-31", rank_by: "quality", direction: "desc", limit: 80 }, ctx());
    expect(out.ref?.ids).toHaveLength(80);
    expect(out.ref?.picked).toBe(true);
    expect(out.text).toContain("from_previous_result takes these 80 picked photos");
    expect(out.text).toContain("(60 of ");
  });

  it("hands a follow-up every match of a plain filter, and marks a set cut at the read cap", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: Array.from({ length: 2001 }, (_, i) => ({ id: i + 1, taken_at: "2017-01-22T10:00:00Z" })) });
    const out = await tool("list_photos").run({ person_ids: [41] }, ctx());
    expect(out.ref?.ids).toHaveLength(2000);
    expect(out.ref?.truncated).toBe(true);
    expect(out.text).toContain("from_previous_result would take only the first 2000");
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 1, taken_at: "2017-01-22T10:00:00Z" }, { id: 2, taken_at: "2017-01-23T10:00:00Z" }] });
    const small = await tool("list_photos").run({ person_ids: [41] }, ctx());
    expect(small.ref).toEqual({ type: "photo", ids: [1, 2] });
  });

  it("groups per person and year in one call, leaving out look-alikes ('die 5 besten je Person und Jahr, nicht zu ähnlich')", async () => {
    const { setSimilarPairsLoader } = await import("../photo/photo-book-subjects");
    // 11 and 12 are the same scene minutes apart; 12 goes, 13 moves up.
    setSimilarPairsLoader(async () => [{ a: 11, b: 12 }]);
    try {
      clients.photo.listPhotos.mockImplementation(async (req: { personIds?: string }) => ({
        photos: req.personIds === "41"
          ? [
            { id: 11, taken_at: "2017-01-22T10:00:00Z" },
            { id: 12, taken_at: "2017-01-22T10:05:00Z" },
            { id: 13, taken_at: "2017-06-01T10:00:00Z" },
            { id: 14, taken_at: "2016-06-01T10:00:00Z" },
          ]
          : [{ id: 11, taken_at: "2017-01-22T10:00:00Z" }, { id: 21, taken_at: "2018-03-01T10:00:00Z" }],
      }));
      const out = await tool("list_photos").run(
        { person_ids: [41, 42], rank_by: "quality", direction: "desc", group_by: "person", then_by: "year", per_group: 2, distinct: true },
        ctx(),
      );
      expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "41", limit: 5000 }));
      expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "42" }));
      expect(out.text).toContain("person 41 · 2017 | 11 |");
      expect(out.text).toContain("person 41 · 2017 | 13 |");
      expect(out.text).not.toContain("| 12 |");
      expect(out.text).toContain("person 42 · 2017 | 11 |");
      expect(out.text).toContain("of each person and year (4 groups)");
      expect(out.ref?.ids).toEqual([11, 13, 14, 21]);
    } finally {
      setSimilarPairsLoader(null);
    }
  });

  it("splits a grouped read that hits the cap by time, so every month gets its own best photos", async () => {
    // 6000 photos in 2016 rank above every photo of 2017: one capped read would hold no 2017 at all.
    const y2016 = Array.from({ length: 6000 }, (_, i) => ({ id: i + 1, taken_at: `2016-0${(i % 6) + 1}-10T10:00:00Z`, ai_quality_score: 90 }));
    const y2017 = [{ id: 9001, taken_at: "2017-03-01T10:00:00Z", ai_quality_score: 40 }, { id: 9002, taken_at: "2017-08-01T10:00:00Z", ai_quality_score: 50 }];
    const all = [...y2016, ...y2017];
    clients.photo.listPhotos.mockImplementation(async (req: { dateFrom?: string; dateTo?: string; sortBy?: string; sortDir?: string; limit: number }) => {
      let rows = all.filter((p) => (!req.dateFrom || p.taken_at.slice(0, 10) >= req.dateFrom) && (!req.dateTo || p.taken_at.slice(0, 10) <= req.dateTo));
      if (req.sortBy === "date") rows = [...rows].sort((a, b) => (req.sortDir === "asc" ? 1 : -1) * a.taken_at.localeCompare(b.taken_at));
      // Like the endpoint: never more than 5000 rows, whatever the limit.
      return { photos: rows.slice(0, Math.min(req.limit, 5000)) };
    });
    const out = await tool("list_photos").run({ rank_by: "quality", direction: "desc", group_by: "month" }, ctx());
    // 2016 alone exceeds the cap and is read month by month; 2017 fits in one read.
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ dateFrom: "2016-02-01", dateTo: "2016-02-29" }));
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ dateFrom: "2017-01-01", dateTo: "2017-08-01" }));
    expect(out.text).toContain("2017-03 | 9001 |");
    expect(out.text).toContain("2017-08 | 9002 |");
    expect(out.ref?.ids).toHaveLength(8);
    expect(out.text).not.toContain("more than");
  });

  it("splits a read that comes back at the endpoint's maximum: exactly 5000 rows is not 'all of them'", async () => {
    // 5000 photos of 2016 rank above 2017; the endpoint returns 5000 rows for any larger limit.
    const y2016 = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, taken_at: `2016-0${(i % 6) + 1}-10T10:00:00Z`, ai_quality_score: 90 }));
    const y2017 = [{ id: 9001, taken_at: "2017-03-01T10:00:00Z", ai_quality_score: 40 }];
    const all = [...y2016, ...y2017];
    clients.photo.listPhotos.mockImplementation(async (req: { dateFrom?: string; dateTo?: string; sortBy?: string; sortDir?: string; limit: number }) => {
      let rows = all.filter((p) => (!req.dateFrom || p.taken_at.slice(0, 10) >= req.dateFrom) && (!req.dateTo || p.taken_at.slice(0, 10) <= req.dateTo));
      if (req.sortBy === "date") rows = [...rows].sort((a, b) => (req.sortDir === "asc" ? 1 : -1) * a.taken_at.localeCompare(b.taken_at));
      return { photos: rows.slice(0, Math.min(req.limit, 5000)) };
    });
    const out = await tool("list_photos").run({ rank_by: "quality", direction: "desc", group_by: "month" }, ctx());
    expect(out.text).toContain("2017-03 | 9001 |");
    expect(out.ref?.ids).toContain(9001);
  });

  it("splits a range into years, then months, then days, and stops at a single day", async () => {
    const { splitPeriod } = await import("./tools/photos");
    expect(splitPeriod("2015-06-03", "2017-02-01")).toEqual([
      { from: "2015-06-03", to: "2015-12-31" }, { from: "2016-01-01", to: "2016-12-31" }, { from: "2017-01-01", to: "2017-02-01" },
    ]);
    expect(splitPeriod("2023-01-15", "2023-03-31")).toEqual([
      { from: "2023-01-15", to: "2023-01-31" }, { from: "2023-02-01", to: "2023-02-28" }, { from: "2023-03-01", to: "2023-03-31" },
    ]);
    expect(splitPeriod("2023-04-28", "2023-04-30")).toEqual([
      { from: "2023-04-28", to: "2023-04-28" }, { from: "2023-04-29", to: "2023-04-29" }, { from: "2023-04-30", to: "2023-04-30" },
    ]);
    expect(splitPeriod("2023-04-30", "2023-04-30")).toBeNull();
  });

  it("groups per day ('von jedem Tag die 10 besten'), each day with its own best photos", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [
      { id: 1, taken_at: "2025-05-02T21:00:00", ai_quality_score: 95 },
      { id: 2, taken_at: "2025-05-02T09:00:00", ai_quality_score: 90 },
      { id: 3, taken_at: "2025-05-02T12:00:00", ai_quality_score: 80 },
      { id: 4, taken_at: "2025-05-03T10:00:00", ai_quality_score: 40 },
    ] });
    const out = await tool("list_photos").run({ place: "Musterstadt", rank_by: "quality", direction: "desc", group_by: "day", per_group: 2 }, ctx());
    expect(out.text).toContain("2025-05-02 | 1 |");
    expect(out.text).toContain("2025-05-02 | 2 |");
    expect(out.text).toContain("2025-05-03 | 4 |");
    expect(out.ref?.ids).toEqual([1, 2, 4]);
  });

  it("goes through albums one by one in one call ('in welchen dieser Alben ist Lena') and names the albums without a match", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [
      { id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }, { id: 53, name: "Herbstwanderung" },
    ] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "51" ? [{ id: 1, taken_at: "2025-07-12T10:00:00Z" }, { id: 2, taken_at: "2025-07-13T10:00:00Z" }]
        : req.albumIds === "53" ? [{ id: 1, taken_at: "2025-07-12T10:00:00Z" }]
        : [],
    }));
    const withPrevious: ToolContext = { ...ctx(), previous: (type) => (type === "album" ? [51, 52, 53] : undefined) };
    const out = await tool("list_photos").run({ person_ids: [42], albums_from_previous_result: true, group_by: "album", per_group: 1 }, withPrevious);
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "42", albumIds: "52" }));
    expect(out.text).toContain('album 51 "Sommerurlaub" | 1 |');
    expect(out.text).toContain('album 53 "Herbstwanderung" | 1 |');
    expect(out.text).toContain('Albums looked at: 3; with matches: 2; without any match: album 52 "Gartenfest".');
    expect(out.block?.route).toBeUndefined();
  });

  it("filters by album ids, and needs them (or an earlier album list) for group_by album", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 7, taken_at: "2025-06-21T10:00:00Z" }] });
    await tool("list_photos").run({ person_ids: [41], album_ids: [52] }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "41", albumIds: "52" }));
    await expect(tool("list_photos").run({ group_by: "album" }, ctx())).rejects.toThrow("album_ids");
    await expect(tool("list_photos").run({ albums_from_previous_result: true }, ctx())).rejects.toThrow("list_albums");
  });

  it("hands the albums with a match on to the next call ('nur die Alben, in denen Lena ist')", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "51" ? [{ id: 1, taken_at: "2025-07-12T10:00:00Z" }] : [],
    }));
    const out = await tool("list_photos").run({ person_ids: [42], album_ids: [51, 52], group_by: "album", per_group: 1 }, ctx());
    expect(out.alsoRef).toEqual({ type: "album", ids: [51] });
    expect(out.text).toContain("albums_from_previous_result now takes the 1 albums with matches");
  });

  it("names the albums with a match for a call over several albums without group_by ('Lena in den Alben von 2025')", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }, { id: 53, name: "Herbstwanderung" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "52" ? [] : [{ id: 1, taken_at: "2025-07-12T10:00:00Z" }],
    }));
    const out = await tool("list_photos").run({ person_ids: [42], album_ids: [51, 52, 53] }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ personIds: "42", albumIds: "52", limit: 1 }));
    expect(out.alsoRef).toEqual({ type: "album", ids: [51, 53] });
    expect(out.text).toContain('without any match: album 52 "Gartenfest". albums_from_previous_result now takes the 2 albums with matches');
  });

  it("refuses from_previous_result with albums_from_previous_result: the pick is among every photo of those albums", () => {
    const problems = checkArguments(tool("list_photos"), { albums_from_previous_result: true, from_previous_result: true, group_by: "album", per_group_percent: 5 });
    expect(problems.join(" ")).toContain("from_previous_result cannot go with albums_from_previous_result");
    expect(checkArguments(tool("list_photos"), { albums_from_previous_result: true, group_by: "album", per_group_percent: 5 })).toEqual([]);
    expect(checkArguments(tool("list_photos"), { albums_from_previous_result: true, from_previous_result: false })).toEqual([]);
  });

  it("keeps a share of each album ('die 5 % besten je Album'), at least one, and reads every album of ten years in one call", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 51, name: "Sommerurlaub" }, { id: 52, name: "Gartenfest" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { albumIds?: string }) => ({
      photos: req.albumIds === "51"
        ? Array.from({ length: 40 }, (_, i) => ({ id: 1000 + i, taken_at: "2025-07-12T10:00:00Z" }))
        : req.albumIds === "52" ? [{ id: 2000, taken_at: "2025-06-21T10:00:00Z" }, { id: 2001, taken_at: "2025-06-21T11:00:00Z" }] : [],
    }));
    const out = await tool("list_photos").run({ album_ids: [51, 52], group_by: "album", per_group_percent: 5 }, ctx());
    // 5 % of 40 is 2; 5 % of 2 rounds up to the one a group always keeps.
    expect(out.ref).toMatchObject({ type: "photo", ids: [1000, 1001, 2000], picked: true });
    expect(out.text).toContain("the first 5 % of the rows (at least one) of each album");

    const many = Array.from({ length: 300 }, (_, i) => 100 + i);
    await expect(tool("list_photos").run({ album_ids: many, group_by: "album", per_group_percent: 5 }, ctx())).resolves.toBeDefined();
  });

  it("per_group_percent 1 is 1 %: one album, ranked, look-alikes left out, keeps 1 % of the album, and a program's total says the picks (2026-12-19)", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [{ id: 7, name: "Beispielalbum" }] });
    clients.photo.listPhotos.mockImplementation(async (req: { limit?: number }) => ({
      photos: Array.from({ length: 450 }, (_, i) => ({ id: 1000 + i, taken_at: `2025-07-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00Z`, ai_quality_score: 1 - i / 1000 })).slice(0, req.limit),
    }));
    const out = await tool("list_photos").run({ album_ids: [7], rank_by: "quality", direction: "desc", group_by: "album", per_group_percent: 1, distinct: true }, ctx());
    // 1 % of 450 rounds up to 5; no look-alike pairs in the mocked service.
    expect(out.ref?.ids).toEqual([1000, 1001, 1002, 1003, 1004]);
    expect(scriptData(out)).toMatchObject({ matched: 450, picked: 5, total: 5 });
    // A share written as a fraction is refused with the range, not cut to a whole number.
    expect(checkArguments(tool("list_photos"), { album_ids: [7], group_by: "album", per_group_percent: 0.01 })).toEqual(["per_group_percent must be at least 1 (1 to 100); got 0.01"]);
    expect(checkArguments(tool("list_photos"), { album_ids: [7], group_by: "album", per_group_percent: 150 })).toEqual(["per_group_percent must be at most 100 (1 to 100); got 150"]);
  });

  it("lists albums of a period and of a given list of names, and says which names it did not find", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [
      { id: 51, user_id: 711, name: "Sommerurlaub", event_name: null, oldest_photo_at: "2025-07-01", newest_photo_at: "2025-07-20", photo_count: 80, is_shared: false },
      { id: 52, user_id: 711, name: "Gartenfest", event_name: null, oldest_photo_at: "2025-06-21", newest_photo_at: "2025-06-21", photo_count: 64, is_shared: false },
      { id: 54, user_id: 711, name: "Gartenfest Nachlese", event_name: null, oldest_photo_at: "2024-06-21", newest_photo_at: "2024-06-22", photo_count: 9, is_shared: false },
      { id: 53, user_id: 711, name: "Herbstwanderung", event_name: null, oldest_photo_at: "2024-10-03", newest_photo_at: "2024-10-03", photo_count: 30, is_shared: false },
    ] });
    const period = await tool("list_albums").run({ date_from: "2025-06-01", date_to: "2025-06-30" }, ctx());
    expect(period.ref?.ids).toEqual([52]);
    const named = await tool("list_albums").run({ names: ["gartenfest", "Herbst", "Winterreise"] }, ctx());
    expect(named.ref?.ids).toEqual([52, 53]);
    expect(named.text).toContain('No album found for: "Winterreise".');
  });

  it("hands its albums to a follow-up", async () => {
    clients.photo.listAlbums.mockResolvedValue({ albums: [
      { id: 51, user_id: 711, name: "Sommerurlaub", event_name: "Urlaub", oldest_photo_at: "2025-07-01", newest_photo_at: "2025-07-20", photo_count: 80, is_shared: false },
      { id: 52, user_id: 711, name: "Gartenfest", event_name: null, oldest_photo_at: "2025-06-21", newest_photo_at: "2025-06-21", photo_count: 64, is_shared: true },
    ] });
    const out = await tool("list_albums").run({}, ctx());
    expect(out.ref).toEqual({ type: "album", ids: [51, 52] });
  });

  it("refuses group_by person without person_ids", async () => {
    await expect(tool("list_photos").run({ group_by: "person" }, ctx())).rejects.toThrow("person_ids");
  });

  it("rates a person's face only with person_ids", async () => {
    await expect(tool("list_photos").run({ rank_by: "person_face", direction: "desc" }, ctx())).rejects.toThrow("person_ids");
    clients.photo.listPhotos.mockResolvedValue({ photos: [] });
    await tool("list_photos").run({ rank_by: "person_face", direction: "desc", person_ids: [3] }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "face", personIds: "3" }));
  });

  it("refuses rank_by without its order, and names both values (the GPU runs never set asc for 'die wenigsten')", async () => {
    await expect(tool("list_photos").run({ rank_by: "comments_count", group_by: "year" }, ctx()))
      .rejects.toThrow('rank_by comments_count needs direction: "desc" for the largest, most or newest first, "asc" for the smallest, fewest or oldest first');
    await expect(tool("search_documents").run({ rank_by: "size_bytes" }, ctx())).rejects.toThrow("rank_by size_bytes needs direction");
    // list_transactions calls its order `order`: `direction` is money in or out there.
    await expect(tool("list_transactions").run({ rank_by: "amount", direction: "out" }, ctx())).rejects.toThrow("rank_by amount needs order");
    const schema = tool("list_transactions").parameters.properties as Record<string, { enum?: string[] }>;
    expect(schema.direction!.enum).toEqual(["out", "in"]);
    expect(schema.order!.enum).toEqual(["desc", "asc"]);
  });

  it("the schemas carry the rule, so the loop's argument check refuses the call before the tool runs (the benchmark's tools never run)", () => {
    for (const [name, field] of [["list_photos", "quality"], ["search_documents", "size_bytes"]]) {
      expect(checkArguments(tool(name!), { rank_by: field })).toEqual([expect.stringMatching(/^direction is required with rank_by — one of desc, asc \(desc = highest/)]);
      expect(checkArguments(tool(name!), { rank_by: field, direction: "desc" })).toEqual([]);
    }
    expect(checkArguments(tool("list_transactions"), { rank_by: "amount", direction: "out" })).toEqual([expect.stringMatching(/^order is required with rank_by/)]);
    expect(checkArguments(tool("list_transactions"), { rank_by: "amount", direction: "out", order: "desc" })).toEqual([]);
    // The model's copy of the schema has no dependentRequired: llama-server's grammar builder does not know the keyword.
    expect(tool("list_photos").parameters.dependentRequired).toEqual({ rank_by: ["direction"], per_group: ["group_by"], per_group_percent: ["group_by"], then_by: ["group_by"], person_match: ["person_ids"] });
    expect(toolDefinition(tool("list_photos")).function.parameters).not.toHaveProperty("dependentRequired");
  });

  it("a share or a count per group without group_by is refused, not dropped: the tool fell back to its default 15 and a program reported the album's size as the share (2026-12-19)", () => {
    for (const name of ["list_photos", "search_documents", "list_transactions"]) {
      expect(checkArguments(tool(name), { per_group_percent: 1 })).toEqual([expect.stringMatching(/^group_by is required with per_group_percent — one of /)]);
      expect(checkArguments(tool(name), { per_group: 3 })).toEqual([expect.stringMatching(/^group_by is required with per_group/)]);
      expect(checkArguments(tool(name), { then_by: "year" })).toEqual([expect.stringMatching(/^group_by is required with then_by/)]);
    }
    expect(checkArguments(tool("list_photos"), { album_ids: [7], group_by: "album", per_group_percent: 1, rank_by: "quality", direction: "desc", distinct: true })).toEqual([]);
  });

  it("without rank_by the order is optional: 'das älteste Foto' is direction asc on the default field", async () => {
    expect(tool("list_photos").parameters.properties).not.toHaveProperty("order");
    clients.photo.listPhotos.mockResolvedValue({ photos: [] });
    await tool("list_photos").run({ direction: "asc", limit: 1 }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortDir: "asc" }));
  });

  it("re-reads an earlier result from the server when the field is one the server computes", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 2, rank_value: 3 }, { id: 9, rank_value: 1 }] });
    const c = { ...ctx(), previous: () => [1, 2, 3] };
    const out = await tool("list_photos").run({ from_previous_result: true, rank_by: "favorites_count", direction: "desc" }, c);
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ sortBy: "favorites" }));
    expect(out.ref?.ids).toEqual([2]);
  });

  it("narrows the previous result by place on the server, which knows the place's other names", async () => {
    clients.photo.listPhotos.mockResolvedValueOnce({ photos: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const first = await tool("list_photos").run({}, ctx());
    clients.photo.listPhotos.mockResolvedValueOnce({ photos: [{ id: 2, location_country: "Pays d'exemple" }, { id: 9 }] });
    const c = { ...ctx(), previous: () => first.ref!.ids };
    const out = await tool("list_photos").run({ place: "Beispielland", from_previous_result: true }, c);
    expect(clients.photo.listPhotos).toHaveBeenLastCalledWith(expect.objectContaining({ locationText: "Beispielland" }));
    expect(out.ref?.ids).toEqual([2]);
  });
});

describe("photo metadata", () => {
  it("list_photos passes the metadata filters and prints description, keywords and quality", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 4, taken_at: "2022-08-14T10:00:00Z", description: "Sommerfest im Garten", keywords: ["Fest", "Garten"], ai_quality_score: 0.734 }] });
    const out = await tool("list_photos").run({ has_description: true, keyword: "Fest", sight: "Turm", orientation: "portrait", media_type: "photo", quality_min: 60, limit: 50 }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({
      hasDescription: true, keyword: "Fest", sight: "Turm", orientation: "portrait", mediaTypes: "photo", qualityMin: 60,
    }));
    expect(out.text).toContain("4 | 2022-08-14 | - | Sommerfest im Garten | Fest, Garten | 73");
    expect(out.block?.route).toBeUndefined();
  });

  it("list_photos passes a floor on the aesthetics score to the service", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 5, taken_at: "2022-08-14T10:00:00Z", ai_quality_score: 0.8, ai_quality_details: { clip_aesthetics: 0.7 } }] });
    await tool("list_photos").run({ aesthetics_min: 65, quality_min: 70, rank_by: "quality", direction: "desc" }, ctx());
    expect(clients.photo.listPhotos).toHaveBeenCalledWith(expect.objectContaining({ aestheticMin: 65, qualityMin: 70 }));
  });

  it("photo_details gathers what each service knows and leaves out what it may not see", async () => {
    clients.photo.getPhotoDetailsBatch.mockResolvedValue({ photos: [{
      id: 7, filename: "a.jpg", original_name: "IMG_0001.JPG", mime_type: "image/jpeg", size: 2_400_000, taken_at: "2023-04-02T09:15:00Z",
      location_name: "Beispielstadt, Beispielland", latitude: 1.5, longitude: 2.25, orientation: "portrait", curation_status: "favorite",
      description: "Am Hafen", keywords: ["Hafen"], ai_quality_score: 0.81, ai_quality_details: { clip_aesthetics: 0.7 },
    }] });
    clients.photo.getPhotoFaces.mockRejectedValue(new Error("permission denied"));
    clients.photo.getPhotoPoiMatches.mockResolvedValue({ matches: [{ name: "Example Tower", nameDe: "Beispielturm", distanceM: 120.4, ambiguous: false }] });
    clients.photo.getPhotoOcr.mockResolvedValue({ ocr: null });
    clients.photo.getPhotoCritique.mockResolvedValue({ critique: null });
    const out = await tool("photo_details").run({ ids: [7, 8] }, ctx());
    expect(clients.photo.getPhotoDetailsBatch).toHaveBeenCalledWith({ ids: "7,8" });
    expect(out.text).toContain("- place: Beispielstadt, Beispielland");
    expect(out.text).toContain("- gps: 1.50000, 2.25000");
    expect(out.text).toContain("- orientation: Hochformat");
    expect(out.text).toContain("- status: favorite");
    expect(out.text).toContain("- quality: 81");
    expect(out.text).toContain("- aesthetics: 70");
    expect(out.text).toContain("- sights: Beispielturm (120 m)");
    expect(out.text).toContain("- text in photo: not scanned yet");
    expect(out.text).not.toContain("- persons:");
    expect(out.text).toContain("Not found or not visible: 8");
  });
});

describe("depot tools", () => {
  const POSITION = {
    key: "DE0000000001", isin: "DE0000000001", wkn: "000001", name: "Beispiel AG", currency: "EUR", account_ids: [2], open: true,
    amount: "100", price: "75.10", price_as_of: "2026-10-16", price_source: "quote", value: "7510.00", cost_basis: "6000.00",
    unrealized_gain: "1510.00", unrealized_gain_pct: "25.17", weight_pct: "60.00", realized_gain: "0.00", realized_gain_complete: true,
    income: "48.20", yield_on_cost_pct: "0.80", fees: "9.90", taxes: "12.70", total_return: "1535.60", total_return_pct: "25.59",
    buy_count: 2, sell_count: 0, dividend_count: 1, first_transaction_at: "2024-02-01", last_transaction_at: "2026-05-12",
  };
  const SUMMARY = {
    as_of: "2026-10-16", price_as_of: "2026-10-16", market_value: "12510.00", cost_basis: "10000.00", cost_basis_complete: true,
    unrealized_gain: "2510.00", unrealized_gain_pct: "25.10", realized_gain: "210.00", realized_gain_ytd: "0.00", realized_gain_complete: true,
    income: "120.00", income_ytd: "48.20", fees: "14.80", taxes: "12.70", total_return: "2812.50", total_return_pct: "28.13",
    open_positions: 2, closed_positions: 0, transaction_count: 5,
  };

  it("portfolio_overview reads the summary, the positions and the years out, largest first", async () => {
    clients.finance.getPortfolio.mockResolvedValue({
      accounts: [{ id: 2, label: "Depot", currency_code: "EUR", closed: false }], closed_hidden: 0, currency: "EUR", fx: { converted: false, missing: [] },
      summary: SUMMARY,
      positions: [{ ...POSITION, key: "DE0000000002", name: "Muster ETF", value: "5000.00" }, POSITION],
      years: [{ year: 2025, realized: "210.00", sell_count: 1, realized_complete: true, income: "71.80", dividend_count: 2, fees: "4.90", taxes: "0.00", net_invested: "-1000.00" }],
    });
    const out = await tool("portfolio_overview").run({}, ctx());
    expect(out.text).toContain("market value 12510.00; cost basis 10000.00; unrealized gain 2510.00 (25.10 %)");
    expect(out.text).toContain("realized gain 210.00 (this year 0.00); income from dividends and interest 120.00 (this year 48.20)");
    expect(out.text).toContain("DE0000000001 | Beispiel AG | Depot | 100 | 75.10 | 7510.00 | 1510.00 | 25.17 %");
    expect(out.text).toContain("2025 | 210.00 | 1 | 71.80 | 2");
    expect(out.block?.rows.map((r) => r.key)).toEqual(["DE0000000001", "DE0000000002"]);
    expect(out.block).toMatchObject({ kind: "positions", route: "/finanzen/portfolio", subtitle: "Depotwert 12510.00 EUR · unrealisiert 2510.00 EUR" });

    const one = await tool("portfolio_overview").run({ q: "muster" }, ctx());
    expect(one.rowCount).toBe(1);
    expect(one.text).not.toContain("Per year");
  });

  it("depot_transactions filters by kind and period and repeats the server's sums", async () => {
    clients.finance.listPortfolioTransactions.mockResolvedValue({
      items: [{ id: 31, account_id: 2, account_label: "Depot", position_key: "DE0000000001", isin: "DE0000000001", wkn: null, name: "Beispiel AG", kind: "dividend", executed_at: "2026-05-12", amount: "100", price: null, gross_amount: "60.90", fees: "0.00", tax: "12.70", net_amount: "48.20", currency: "EUR", source: "bank", linked_transaction_id: null, note: null, document_ids: [] }],
      total: 1, sums: { net_amount: "48.20", fees: "0.00", taxes: "12.70" },
    });
    const out = await tool("depot_transactions").run({ kind: "dividend", from: "2026-01-01", to: "2026-12-31" }, ctx());
    expect(clients.finance.listPortfolioTransactions).toHaveBeenCalledWith(expect.objectContaining({ kind: "dividend", from: "2026-01-01", to: "2026-12-31", limit: 25 }));
    expect(out.text).toContain("31 | 2026-05-12 | dividend | Beispiel AG | Depot | 100 | - | 48.20 | 0.00 | 12.70 | EUR");
    expect(out.text).toContain("net 48.20, fees 0.00, taxes 12.70");
    expect(out.block).toMatchObject({ kind: "depot_transactions", subtitle: "Netto 48.20 · Gebühren 0.00 · Steuern 12.70", route: "/finanzen/portfolio?kind=dividend&from=2026-01-01&to=2026-12-31" });
    await expect(tool("depot_transactions").run({ kind: "bonus" }, ctx())).rejects.toThrow("kind must be one of");
  });

  it("position_detail reads one security with its sales and years", async () => {
    clients.finance.getPortfolioPosition.mockResolvedValue({
      currency: "EUR", position: POSITION,
      accounts: [{ account_id: 2, account_label: "Depot", amount: "100", value: "7510.00", cost_basis: "6000.00" }],
      transactions: [{ id: 1, account_label: "Depot", kind: "buy", executed_at: "2024-02-01", amount: "100", price: "60.00", net_amount: "-6009.90", fees: "9.90", tax: "0.00" }],
      sales: [{ transaction_id: 7, executed_at: "2025-03-03", quantity: "10", proceeds: "700.00", cost: "600.00", gain: "100.00" }],
      years: [{ year: 2025, realized: "100.00", realized_complete: true, sell_count: 1, income: "0.00", dividend_count: 0, fees: "0.00", taxes: "0.00" }],
    });
    const out = await tool("position_detail").run({ key: "DE0000000001" }, ctx());
    expect(out.text).toContain("Beispiel AG (ISIN DE0000000001, WKN 000001), held");
    expect(out.text).toContain("2025-03-03 | 10 | 700.00 | 600.00 | 100.00");
    expect(out.text).toContain("2024-02-01 | buy | Depot | 100 | 60.00 | -6009.90 | 9.90 | 0.00");
    expect(out.block).toMatchObject({ kind: "positions", route: "/finanzen/portfolio/DE0000000001" });
  });

  it("quotes lists last price, change and unread news, filtered by name", async () => {
    clients.finance.getQuotes.mockResolvedValue({
      range: "1m", as_of: "2026-10-16T13:30:00.000Z",
      tiles: [
        { key: "DE0000000001", isin: "DE0000000001", wkn: null, name: "Beispiel AG", amount: "100", currency: "EUR", last: { at: "2026-10-16T13:30:00.000Z", price: "75.100000" }, value: "7510.00", change: { absolute: "2.30", percent: "3.16" }, points: [], status: "ok", news_unread: 2 },
        { key: "XX0", isin: null, wkn: null, name: "Unbekannt", amount: "1", currency: null, last: null, value: null, change: null, points: [], status: "unresolved", news_unread: 0 },
      ],
    });
    const out = await tool("quotes").run({ q: "beispiel", range: "1m" }, ctx());
    expect(clients.finance.getQuotes).toHaveBeenCalledWith({ range: "1m", accounts: undefined });
    expect(out.rowCount).toBe(1);
    expect(out.text).toContain("DE0000000001 | Beispiel AG | 100 | 75.100000 | 2026-10-16 13:30 | 7510.00 | 2.30 | 3.16 | 2");
    expect(out.block).toMatchObject({ kind: "quotes", route: "/finanzen/kurse?range=1m" });
    await expect(tool("quotes").run({ range: "2y" }, ctx())).rejects.toThrow("range must be one of");
  });

  it("position_news reads the collected news of one security", async () => {
    clients.finance.getPositionNews.mockResolvedValue({
      items: [{ id: 5, url: "https://example.test/a", title: "Beispiel AG hebt Prognose an", source: "Beispiel Wirtschaft", at: "2026-10-15T07:00:00.000Z", summary: "Mehr Umsatz.", sentiment: 0.6, provider: "yahoo" }],
      checked_at: "2026-10-16T06:00:00.000Z", seen_at: null,
    });
    const out = await tool("position_news").run({ key: "DE0000000001", limit: 5 }, ctx());
    expect(clients.finance.getPositionNews).toHaveBeenCalledWith({ key: "DE0000000001", limit: 5 });
    expect(out.text).toContain("2026-10-15 | Beispiel Wirtschaft | Beispiel AG hebt Prognose an | 0.6 | Mehr Umsatz.");
    expect(out.block).toMatchObject({ kind: "news", route: "/finanzen/portfolio/DE0000000001" });
    expect(out.block?.rows[0]).toMatchObject({ url: "https://example.test/a", sentiment: 0.6 });
  });

  it("position_news and position_detail take the security's name and look its key up (the GPU runs called position_news(key = \"Beispiel AG\"))", async () => {
    clients.finance.getPortfolio.mockResolvedValue({
      accounts: [{ id: 2, label: "Depot", currency_code: "EUR", closed: false }], closed_hidden: 0, currency: "EUR", fx: { converted: false, missing: [] }, summary: SUMMARY,
      positions: [POSITION, { ...POSITION, key: "DE0000000002", isin: "DE0000000002", wkn: null, name: "Muster ETF", open: false }, { ...POSITION, key: "DE0000000003", isin: "DE0000000003", wkn: null, name: "Muster Fonds" }],
      years: [],
    });
    clients.finance.getPositionNews.mockResolvedValue({ items: [], checked_at: null, seen_at: null });
    await tool("position_news").run({ key: "beispiel ag" }, ctx());
    expect(clients.finance.getPositionNews).toHaveBeenLastCalledWith({ key: "DE0000000001", limit: 10 });
    expect(clients.finance.getPortfolio).toHaveBeenCalledWith({ closed: true });
    // A sold-out position is found as well; a key, ISIN or WKN passes as it is.
    await tool("position_news").run({ key: "Muster ETF" }, ctx());
    expect(clients.finance.getPositionNews).toHaveBeenLastCalledWith({ key: "DE0000000002", limit: 10 });
    await tool("position_news").run({ key: "000001" }, ctx());
    expect(clients.finance.getPositionNews).toHaveBeenLastCalledWith({ key: "DE0000000001", limit: 10 });
    await tool("position_news").run({ key: "XX0" }, ctx());
    expect(clients.finance.getPositionNews).toHaveBeenLastCalledWith({ key: "XX0", limit: 10 });
    // Two securities with the word: the error names both, so the next call picks one.
    await expect(tool("position_news").run({ key: "Muster" }, ctx())).rejects.toThrow('"Muster" matches several securities: Muster ETF (key DE0000000002), Muster Fonds (key DE0000000003); call again with one key');
    clients.finance.getPortfolioPosition.mockResolvedValue({ currency: "EUR", position: POSITION, accounts: [], transactions: [], sales: [], years: [] });
    await tool("position_detail").run({ key: "Beispiel" }, ctx());
    expect(clients.finance.getPortfolioPosition).toHaveBeenLastCalledWith({ key: "DE0000000001", closed: undefined });
  });

  it("portfolio_overview takes a depot's name in q when no security matches it", async () => {
    clients.finance.getPortfolio.mockResolvedValue({
      accounts: [{ id: 2, label: "Depot Beispielbank", currency_code: "EUR", closed: false }, { id: 5, label: "Depot Musterbank", currency_code: "EUR", closed: false }],
      closed_hidden: 0, currency: "EUR", fx: { converted: false, missing: [] }, summary: SUMMARY,
      positions: [POSITION, { ...POSITION, key: "DE0000000002", isin: "DE0000000002", name: "Muster ETF", account_ids: [5], value: "5000.00" }],
      years: [],
    });
    const out = await tool("portfolio_overview").run({ q: "Beispielbank" }, ctx());
    expect(out.rowCount).toBe(1);
    expect(out.block?.rows.map((r) => r.key)).toEqual(["DE0000000001"]);
    expect(out.text).toContain('q "Beispielbank" named no security but the depot Depot Beispielbank [id 2]: these are its positions.');
    // A security's name still wins over a depot's.
    const bank = await tool("portfolio_overview").run({ q: "Muster" }, ctx());
    expect(bank.block?.rows.map((r) => r.key)).toEqual(["DE0000000002"]);
    expect(bank.text).not.toContain("named no security");
  });
});

describe("search_documents with a sender", () => {
  it("turns the sender's name into the known correspondent's slug", async () => {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [
      { slug: "techniker-krankenkasse", display: "Techniker Krankenkasse (TK)", count: 40 },
      { slug: "tk-leasing", display: "TK Leasing GmbH", count: 2 },
    ] });
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [] });
    const out = await tool("search_documents").run({ q: "Gesundheitsdividende einlösen", correspondent: "TK", mode: "fts" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ mode: "fts", correspondent: "techniker-krankenkasse", sender: undefined }));
    expect(out.text).toContain('Correspondent "TK" taken as Techniker Krankenkasse (TK) (40 documents); also matching: TK Leasing GmbH.');
    expect(out.text).toContain("Word match only");
    expect(out.block?.route).toContain("correspondent=techniker-krankenkasse");
  });

  it("falls back to the sender line when no correspondent matches, and refuses an unknown mode", async () => {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [] });
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [] });
    const out = await tool("search_documents").run({ q: "Beitrag", correspondent: "Beispielkasse" }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ mode: "hybrid", correspondent: undefined, sender: "Beispielkasse" }));
    expect(out.text).toContain('No known correspondent matches "Beispielkasse"');
    await expect(tool("search_documents").run({ q: "x", mode: "fuzzy" }, ctx())).rejects.toThrow("mode must be one of");
  });
});

describe("get_document_summary for several documents", () => {
  it("reads them in one call and returns one block, naming the ones it could not read", async () => {
    clients.documents.getDocument
      .mockResolvedValueOnce({ id: 61, title: "Gesundheitsdividende beantragen", doc_date: "2026-02-10", correspondent_display: "TK", category_slug: "versicherung", summary: "So wird sie eingelöst." })
      .mockRejectedValueOnce(new Error("not found"))
      .mockResolvedValueOnce({ id: 63, title: "Bonusprogramm", doc_date: "2026-03-01", sender: "TK", summary: "Punkte sammeln." });
    const out = await tool("get_document_summary").run({ ids: [61, 62, 63] }, ctx());
    expect(out.rowCount).toBe(2);
    expect(out.text).toContain("title: Gesundheitsdividende beantragen");
    expect(out.text).toContain("title: Bonusprogramm");
    expect(out.text).toContain("Not found or not visible: 62.");
    expect(out.block).toMatchObject({ kind: "documents", rows: [{ id: 61 }, { id: 63 }] });
    expect(out.ref).toEqual({ type: "document", ids: [61, 63] });
  });

  it("keeps the single-document shape for one id", async () => {
    clients.documents.getDocument.mockResolvedValue({ id: 61, title: "Antrag", doc_date: "2026-02-10", summary: "x" });
    const out = await tool("get_document_summary").run({ id: 61 }, ctx());
    expect(out.block).toMatchObject({ kind: "document", route: "/dokumente/61" });
    await expect(tool("get_document_summary").run({}, ctx())).rejects.toThrow("id or ids is required");
  });
});

describe("photo comments and activity", () => {
  it("photo_comments lists who wrote what under a photo of an album", async () => {
    clients.photo.listComments.mockResolvedValue({
      comments: [{ id: 9, photoId: 1203, albumId: 31, author: { id: 712, name: "Erika Beispiel", kind: "user" }, body: "Was für ein Sonnenuntergang!", createdAt: "2026-10-15T19:02:00.000Z", editedAt: null }],
      nextCursor: 8,
    });
    const out = await tool("photo_comments").run({ photo_id: 1203, album_id: 31 }, ctx());
    expect(clients.photo.listComments).toHaveBeenCalledWith({ id: 1203, albumId: 31, limit: 30 });
    expect(out.text).toContain("9 | 2026-10-15 19:02 | Erika Beispiel | Was für ein Sonnenuntergang!");
    expect(out.text).toContain("Older comments exist");
    expect(out.block).toMatchObject({ kind: "comments", route: "/fotos/alben/31?photoId=1203" });
  });

  it("photo_activity filters the feed by kind and marks unread entries", async () => {
    clients.feed.listFeed.mockResolvedValue({
      items: [
        { id: 501, kind: "photo_commented", actor: { id: 712, name: "Erika Beispiel" }, album: { id: 31, name: "Gardasee 2025" }, photo: { id: 1203, filename: "a.jpg", description: null }, payload: { commentId: 9, excerpt: "Was für ein Sonnenuntergang!" }, seen_at: null, created_at: "2026-10-15T19:02:00.000Z" },
        { id: 500, kind: "photo_favorited", actor: { id: 713, name: "Max Muster" }, album: { id: 31, name: "Gardasee 2025" }, photo: { id: 1201, filename: "b.jpg", description: null }, payload: {}, seen_at: "2026-10-15T20:00:00.000Z", created_at: "2026-10-15T18:00:00.000Z" },
      ],
      nextCursor: null, unreadCount: 1,
    });
    const out = await tool("photo_activity").run({ kind: "photo_commented" }, ctx());
    expect(out.rowCount).toBe(1);
    expect(out.text).toContain("501 | 2026-10-15 19:02 | comment | Erika Beispiel | Gardasee 2025 | 1203 | Was für ein Sonnenuntergang! | yes");
    expect(out.text).toContain("1 unread entries in the whole feed");
    expect(out.block?.rows[0]).toMatchObject({ kind: "photo_commented", unread: true, route: "/fotos/alben/31?photoId=1203" });
    await expect(tool("photo_activity").run({ kind: "likes" }, ctx())).rejects.toThrow("kind must be one of");
  });
});

describe("depots per position and the day's gain", () => {
  it("portfolio_overview names the depot(s) a position lies in", async () => {
    clients.finance.getPortfolio.mockResolvedValue({
      accounts: [{ id: 2, label: "Depot Beispielbank", currency_code: "EUR", closed: false }, { id: 5, label: "Depot Musterbank", currency_code: "EUR", closed: false }],
      closed_hidden: 0, currency: "EUR", fx: { converted: false, missing: [] },
      summary: { as_of: null, price_as_of: null, market_value: "1.00", cost_basis: "1.00", cost_basis_complete: true, unrealized_gain: "0.00", unrealized_gain_pct: null, realized_gain: "0.00", realized_gain_ytd: "0.00", realized_gain_complete: true, income: "0.00", income_ytd: "0.00", fees: "0.00", taxes: "0.00", total_return: "0.00", total_return_pct: null, open_positions: 1, closed_positions: 0, transaction_count: 1 },
      positions: [{ key: "DE0000000001", isin: "DE0000000001", wkn: null, name: "Beispiel AG", currency: "EUR", account_ids: [2, 5], open: true, amount: "10", price: "1.00", price_as_of: null, price_source: null, value: "10.00", cost_basis: null, unrealized_gain: null, unrealized_gain_pct: null, weight_pct: null, realized_gain: null, realized_gain_complete: true, income: null, yield_on_cost_pct: null, fees: null, taxes: null, total_return: null, total_return_pct: null, buy_count: 1, sell_count: 0, dividend_count: 0, first_transaction_at: null, last_transaction_at: null }],
      years: [],
    });
    const out = await tool("portfolio_overview").run({ q: "Beispiel" }, ctx());
    expect(out.text).toContain("Depot Beispielbank [id 2], Depot Musterbank [id 5]");
    expect(out.text).toContain("DE0000000001 | Beispiel AG | Depot Beispielbank, Depot Musterbank | 10");
    expect(out.block?.rows[0]).toMatchObject({ depots: "Depot Beispielbank, Depot Musterbank" });
  });

  it("quotes sums the value and the change over the range, as the Kurse page does", async () => {
    clients.finance.getQuotes.mockResolvedValue({
      range: "1d", as_of: "2026-10-16T13:30:00.000Z",
      tiles: [
        { key: "A", isin: null, wkn: null, name: "Beispiel AG", amount: "100", currency: "EUR", last: { at: "2026-10-16T13:30:00.000Z", price: "75.10" }, value: "7510.00", change: { absolute: "0.60", percent: "0.81" }, points: [], status: "ok", news_unread: 0 },
        { key: "B", isin: null, wkn: null, name: "Muster ETF", amount: "50", currency: "EUR", last: { at: "2026-10-16T13:30:00.000Z", price: "100.00" }, value: "5000.00", change: { absolute: "-0.40", percent: "-0.40" }, points: [], status: "ok", news_unread: 0 },
        { key: "C", isin: null, wkn: null, name: "Unbekannt", amount: "1", currency: null, last: null, value: null, change: null, points: [], status: "unresolved", news_unread: 0 },
      ],
    });
    const out = await tool("quotes").run({ range: "1d" }, ctx());
    expect(out.text).toContain("Total value of the 2 priced holdings: 12510.00; change since yesterday: +40.00 (2 with a comparison price). Positive = gain.");
    expect(out.block?.subtitle).toBe("Wert 12510.00 · +40.00 seit gestern");
  });
});

describe("tax", () => {
  it("tax_documents groups the year's documents by Anlage", async () => {
    clients.documents.listTaxDocuments.mockResolvedValue({
      year: 2025, total_documents: 2,
      sections: [
        { slug: "anlage-n", name: "Anlage N", group: "income", documents: [{ document: { id: 71, title: "Lohnsteuerbescheinigung 2025", doc_date: "2026-01-20", correspondent_display: "Beispiel GmbH" }, confidence: null, source: "user" }] },
        { slug: "anlage-kap", name: "Anlage KAP", group: "income", documents: [{ document: { id: 72, title: "Jahressteuerbescheinigung", doc_date: "2026-02-02", sender: "Beispielbank" }, confidence: 0.91, source: "ai" }] },
      ],
    });
    const out = await tool("tax_documents").run({ year: 2025 }, ctx());
    expect(clients.documents.listTaxDocuments).toHaveBeenCalledWith({ year: 2025, section: undefined, review_needed: undefined, tax_return_person: undefined });
    expect(out.text).toContain("2 documents for the tax return of 2025, in 2 Anlagen");
    expect(out.text).toContain("Anlage N (anlage-n, income) — 1:");
    expect(out.text).toContain("72 | 2026-02-02 | Jahressteuerbescheinigung | Beispielbank (ai 91 %)");
    expect(out.ref).toEqual({ type: "document", ids: [71, 72] });
    expect(out.block).toMatchObject({ kind: "documents", subtitle: "Steuer 2025", route: "/finanzen/steuer?year=2025" });
    expect(out.block?.rows[1]).toMatchObject({ id: 72, section: "Anlage KAP" });
  });

  it("search_documents and list_transactions pass the tax-relevant flag on", async () => {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [] });
    clients.documents.searchDocumentsEndpoint.mockResolvedValue({ items: [] });
    await tool("search_documents").run({ q: "Spende", tax_relevant: true }, ctx());
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenCalledWith(expect.objectContaining({ tax_relevant: true }));
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 1, account_id: 1, booking_date: "2025-03-10", amount: "-480.00", counterparty: "Beispiel Handwerk GmbH", purpose: "Rechnung", is_tax_relevant: true }], total: 1 });
    const out = await tool("list_transactions").run({ tax_relevant: true, from: "2025-01-01", to: "2025-12-31" }, ctx());
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ taxRelevant: true, from: "2025-01-01", to: "2025-12-31" }));
    expect(out.text).toMatch(/Rechnung \| [^|]* \| yes/);
  });

  it("get_document_summary names the tax year and the Anlagen", async () => {
    clients.documents.getDocument.mockResolvedValue({ id: 71, title: "Lohnsteuerbescheinigung 2025", doc_date: "2026-01-20", tax_relevant: true, tax_year: 2025, tax_sections: [{ slug: "anlage-n", name: "Anlage N", group: "income" }], summary: "x" });
    const out = await tool("get_document_summary").run({ id: 71 }, ctx());
    expect(out.text).toContain("tax: relevant for the tax return of 2025, Anlage(n): Anlage N");
  });
});

/** The documents service's answer for 2025, synthetic (amounts in cents). */
const TAX_FORM = {
  year: 2025, catalogue_year: 2025, exact: true, joint: true, documents_read: 2, documents_unread: 1,
  previous: { year: 2024, missing: [{ key: "sonder.spenden", anlage_name: "Sonderausgaben", label: "Zuwendungen an steuerbegünstigte Organisationen", owner_label: "Gemeinsam", place: "Zeile 5 · Kz 123", previous_cents: 20000, previous_documents: [{ document_id: 8, document_title: "Zuwendungsbestätigung Beispielverein", issuer: null }], kinds: [] }] },
  values: [
    {
      key: "n.bruttoarbeitslohn", anlage: "anlage-n", anlage_name: "Anlage N — Nichtselbstständige Arbeit", label: "Bruttoarbeitslohn",
      owner: "self", owner_label: "Person A (du)", line: 5, kennzahl: "110", place: "Zeile 5 · Kz 110", checked: true, source: "Anlage N 2025", form_note: null,
      prefilled: true, cents: 4820000, notes: ["Vom Finanzamt elektronisch vorausgefüllt: nur prüfen."], open: 1, previous_cents: 4600000,
      contributions: [{ value_id: 1, document_id: 71, document_title: "Lohnsteuerbescheinigung 2025", evidence_kind: "lohnsteuerbescheinigung", evidence_kind_name: "Lohnsteuerbescheinigung", field_label: "Bruttoarbeitslohn", cents: 4820000, value_cents: 4820000, printed: "48.200,00", quote: null, page: 1, status: "read", note: null }],
    },
    {
      key: "vorsorge.rv_arbeitnehmer", anlage: "vorsorgeaufwand", anlage_name: "Vorsorgeaufwand", label: "Arbeitnehmeranteil zur gesetzlichen Rentenversicherung",
      owner: "spouse", owner_label: "Person B (Ehegatte)", line: 4, kennzahl: "400", place: "Zeile 4 · Kz 400", checked: true, source: "Anlage Vorsorgeaufwand 2025", form_note: null,
      prefilled: true, cents: 111600, notes: [], open: 0, previous_cents: null,
      contributions: [{ value_id: 2, document_id: 72, document_title: "Lohnsteuerbescheinigung Partner", evidence_kind: "lohnsteuerbescheinigung", evidence_kind_name: "Lohnsteuerbescheinigung", field_label: "Arbeitnehmeranteil zur gesetzlichen Rentenversicherung", cents: 111600, value_cents: 223200, printed: null, quote: null, page: null, status: "confirmed", note: null }],
    },
  ],
  skipped: [{ value_id: 3, document_id: 74, document_title: "Rechnung Malerbetrieb", evidence_kind_name: "Handwerkerrechnung", field_label: "Rechnungsbetrag brutto", form_label: null, value_cents: 99900, printed: "999,00", quote: null, status: "rejected", reason: "Zahl steht nicht im Text", note: "Zahl steht nicht im Text", cash_flag_value_id: null }],
};

describe("tax_worksheet", () => {
  it("arranges documents per Anlage without amounts, counts the tax-relevant bookings, the depot year and hints", async () => {
    clients.documents.listTaxDocuments
      .mockResolvedValueOnce({
        year: 2025, total_documents: 2,
        sections: [
          { slug: "anlage-n", name: "Anlage N", group: "einkuenfte", documents: [{ document: { id: 71, title: "Lohnsteuerbescheinigung 2025", doc_date: "2026-01-20", correspondent_display: "Beispiel GmbH" }, confidence: null, source: "user" }] },
          { slug: "haushaltsnahe", name: "Haushaltsnahe Aufwendungen", group: "abzuege", documents: [{ document: { id: 73, title: "Rechnung Gartenpflege", doc_date: "2025-06-02", sender: "Beispiel Gartenbau" }, confidence: 0.8, source: "ai" }] },
          { slug: "anlage-v", name: "Anlage V", group: "einkuenfte", documents: [] },
        ],
      })
      .mockResolvedValueOnce({ year: 2024, total_documents: 1, sections: [{ slug: "anlage-kap", name: "Anlage KAP", group: "einkuenfte", documents: [{ document: { id: 5, title: "Jahressteuerbescheinigung 2024" }, confidence: null, source: "user" }] }] });
    clients.finance.listTransactions.mockResolvedValue({
      items: [
        { id: 1, booking_date: "2025-03-10", amount: "-480.00", counterparty: "Beispiel Handwerk GmbH", purpose: "Rechnung", tags: [{ name: "Handwerker" }] },
        { id: 2, booking_date: "2025-07-01", amount: "-700.00", counterparty: "Muster Sanitär", purpose: "Bad", tags: [{ name: "Handwerker" }] },
        { id: 3, booking_date: "2025-12-24", amount: "-200.00", counterparty: "Beispielverein", purpose: "Spende", tags: [] },
      ],
      total: 3,
    });
    clients.finance.getPortfolio.mockResolvedValue({ years: [{ year: 2025, realized: "210.00", sell_count: 1, realized_complete: true, income: "120.00", dividend_count: 4, fees: "9.90", taxes: "31.60" }] });
    clients.finance.listBusinesses.mockResolvedValue({ items: [{ id: 2, name: "Landwirtschaft Musterhof", kind: "landwirtschaft", tax_section: "anlage-l" }] });
    clients.finance.getBusinessEuer.mockResolvedValue({ total_income: 86000, total_expenses: 249640, result: -163640, afa: { sum: 240000 }, booking_count: 3, hints: [] });
    clients.finance.getExemptionSummary.mockResolvedValue({
      household: { joint: true }, limit_cents: 200000, used_cents: 150000,
      banks: [{ orders: [{ bank_name: "Beispielbank", owner: "joint", amount_cents: 100000 }] }, { orders: [{ bank_name: "Musterbank", owner: "joint", amount_cents: 50000 }] }],
    });
    const out = await tool("tax_worksheet").run({ year: 2025 }, ctx());
    expect(clients.finance.getBusinessEuer).toHaveBeenCalledWith({ id: 2, year: 2025 });
    expect(clients.finance.getExemptionSummary).toHaveBeenCalledWith({ year: 2025 });
    expect(out.text).toContain("== Freistellungsaufträge 2025 (note for Anlage KAP, not a value) ==");
    expect(out.text).toContain("Beispielbank 1000.00 EUR (joint); Musterbank 500.00 EUR (joint); in all 1500.00 EUR of the Sparer-Pauschbetrag of 2000.00 EUR (joint).");
    expect(out.text).toContain("never for the orders");
    expect(out.text).toContain("== Landwirtschaft Musterhof (anlage-l, EÜR 2025) ==");
    expect(out.text).toContain("Betriebseinnahmen 860.00 EUR; Betriebsausgaben 2496.40 EUR (AfA 2400.00 EUR included); Verlust -1636.40 EUR from 3 booking(s). Details: euer_report(business_id = 2).");
    expect(clients.documents.listTaxDocuments).toHaveBeenNthCalledWith(2, { year: 2024, tax_return_person: undefined });
    expect(out.text).toContain("71 | 2026-01-20 | Lohnsteuerbescheinigung 2025 | Beispiel GmbH\n");
    expect(out.text).toContain("73 | 2025-06-02 | Rechnung Gartenpflege | Beispiel Gartenbau | Anlage 80 %");
    expect(out.text).not.toContain("recognised");
    expect(clients.documents.getDocumentReceiptSuggestion).not.toHaveBeenCalled();
    // The sum by tag was dropped (steuer-ablauf.md, stage 5): only the count, read as a total.
    expect(clients.finance.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ taxRelevant: true, limit: 1 }));
    expect(out.text).toContain("3 booking(s) of 2025 are marked tax-relevant.");
    expect(out.text).not.toContain("Handwerker:");
    expect(out.text).toContain("income (dividends, interest): 120.00 EUR from 4 payment(s); realized gain: 210.00 EUR from 1 sale(s); taxes withheld: 31.60 EUR");
    expect(out.text).toContain("Anlage KAP: 1 document(s) last year, none flagged for 2025 yet.");
    // The documents service did not answer: no figure is invented for the documents.
    expect(out.text).toContain("The values read from the documents could not be loaded");
    expect(out.text).toContain("No value of a document is known to the worksheet: never state one");
    expect(out.text).not.toContain("Anlage V");
    expect(out.block).toMatchObject({ kind: "documents", subtitle: "Ausfüllhilfe 2025 · 2 Anlagen · 3 Buchungen", route: "/finanzen/steuer?year=2025" });
    expect(out.block?.rows[0]).toMatchObject({ section: "Anlage N", route: "/dokumente/71" });
    expect(out.block?.rows[0]).not.toHaveProperty("amount");
  });

  it("lists the documents' values by Anlage, line and Kennzahl, with where each came from", async () => {
    clients.documents.listTaxDocuments.mockImplementation(async ({ year }: { year: number }) => year === 2025
      ? { year, total_documents: 1, sections: [{ slug: "anlage-n", name: "Anlage N", group: "einkuenfte", documents: [{ document: { id: 71, title: "Lohnsteuerbescheinigung 2025", doc_date: "2026-01-20" }, confidence: null, source: "user" }] }] }
      : { year, total_documents: 0, sections: [] });
    clients.documents.getTaxFormValues.mockResolvedValue(TAX_FORM);
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    clients.finance.listBusinesses.mockResolvedValue({ items: [] });
    clients.finance.getPortfolio.mockResolvedValue({ years: [] });
    const out = await tool("tax_worksheet").run({ year: 2025 }, ctx());
    expect(clients.documents.getTaxFormValues).toHaveBeenCalledWith({ year: 2025, tax_return_person: undefined });
    expect(out.text).toContain("== Values by form field (joint assessment; form 2025) ==");
    expect(out.text).toContain("  Anlage N — Nichtselbstständige Arbeit — Person A (du)\n    Zeile 5 · Kz 110 | Bruttoarbeitslohn | 48200.00 EUR | 2024: 46000.00 EUR | 1 unconfirmed | prefilled by the Finanzamt, check only");
    expect(out.text).toContain("Had a value in 2024, none yet in 2025:\n    Sonderausgaben — Gemeinsam | Zeile 5 · Kz 123 | Zuwendungen an steuerbegünstigte Organisationen | 2024: 200.00 EUR from document 8 (Zuwendungsbestätigung Beispielverein)");
    expect(out.text).toContain("1 field(s) had a value in 2024 but none yet in 2025 (Zuwendungen an steuerbegünstigte Organisationen): check whether evidence is still missing.");
    expect(out.text).toContain("from document 71 (Lohnsteuerbescheinigung 2025, Lohnsteuerbescheinigung): Bruttoarbeitslohn 48200.00 EUR, unconfirmed, page 1");
    expect(out.text).toContain("Zeile 4 · Kz 400 | Arbeitnehmeranteil zur gesetzlichen Rentenversicherung | 1116.00 EUR | all confirmed");
    expect(out.text).toContain("share of 2232.00 EUR");
    expect(out.text).toContain("document 74 (Rechnung Malerbetrieb): Rechnungsbetrag brutto \"999,00\" — Zahl steht nicht im Text");
    expect(out.text).toContain("1 evidence document(s) of 2025 are not read yet");
    expect(out.text).toContain("1 value(s) were read but not confirmed yet");
    expect(out.text).toContain("1 value(s) could not be found in their document's text");
    expect(out.text).toContain("State a document's figure only as listed under the form values above, with its line and Kennzahl");
    expect(out.text).not.toContain("could not be loaded");
    expect(out.block).toMatchObject({ subtitle: "Ausfüllhilfe 2025 · 2 Werte nach Kennzahl · 1 Anlagen · 0 Buchungen" });
    expect(out.digest).toContain("2 form values");
  });

  it("leaves bookings and depot out without finance access", async () => {
    clients.documents.listTaxDocuments.mockResolvedValue({ year: 2025, total_documents: 0, sections: [] });
    const out = await tool("tax_worksheet").run({ year: 2025 }, { ...ctx(), user: { userID: "711", permissions: ["module.documents", "documents.view", "module.assistant"] } });
    expect(clients.finance.listTransactions).not.toHaveBeenCalled();
    expect(out.text).toContain("Bookings and depot figures are left out");
  });
});

describe("businesses", () => {
  const FARM = { id: 2, name: "Landwirtschaft Musterhof", kind: "landwirtschaft", tax_section: "anlage-l", notes: null, asset_count: 1, parcel_count: 1 };
  const PV = { id: 1, name: "PV-Anlage Dach", kind: "photovoltaik", tax_section: "anlage-g", notes: null, asset_count: 1, parcel_count: 0 };

  it("lists the register with kind, tax form and counts", async () => {
    clients.finance.listBusinesses.mockResolvedValue({ items: [PV, FARM] });
    const out = await tool("list_businesses").run({}, ctx());
    expect(out.text).toContain("2 | Landwirtschaft Musterhof | farm (Anlage L) | anlage-l | 1 | 1");
    expect(out.block).toMatchObject({ kind: "businesses", route: "/finanzen/betriebe" });
    expect(out.block?.rows[1]).toMatchObject({ id: 2, route: "/finanzen/betriebe/2" });
  });

  it("shows the assets with the year's AfA and the parcels, and leaves the arithmetic to the server", async () => {
    clients.finance.getBusiness.mockResolvedValue({
      business: FARM,
      year: 2025,
      assets: [{ id: 7, name: "Stallgebäude", kind: "gebaeude", acquisition_date: "2020-04-15", acquisition_cost: "120000.00", afa_rate_pct: "2.000", afa_start_date: null, disposal_date: null, disposal_proceeds: null, depreciation: { year: 2025, months: 12, afa: "2400.00", accumulated: "13800.00", book_value: "106200.00", disposal_result: null } }],
      parcels: [{ id: 3, gemarkung: "Musterfeld", flur: "4", flurstueck: "12/3", area_m2: 21500, usage: "acker", lessee: "Beispiel Agrar GbR", lease_from: "2019-10-01", lease_to: null, annual_rent: "860.00" }],
      totals: { acquisition_cost: "120000.00", afa: "2400.00", book_value: "106200.00", annual_rent: "860.00", area_m2: 21500 },
    });
    const out = await tool("business_assets").run({ business_id: 2, year: 2025 }, ctx());
    expect(clients.finance.getBusiness).toHaveBeenCalledWith({ id: 2, year: 2025 });
    expect(out.text).toContain("7 | Stallgebäude | gebaeude | 2020-04-15 | 120000.00 | 2% | 12 | 2400.00 | 106200.00 |");
    expect(out.text).toContain("3 | Musterfeld Flur 4 Flst. 12/3 | acker | 21500 | Beispiel Agrar GbR | 860.00 |");
    expect(out.text).toContain("AfA 2400.00, book value 106200.00");
    expect(out.block).toMatchObject({ kind: "business_assets", subtitle: "Landwirtschaft Musterhof · 2025 · AfA 2400.00 € · Buchwert 106200.00 €" });
    expect(out.block?.rows.map((r) => r.kind)).toEqual(["gebaeude", "parcel"]);
  });
});

describe("euer_report", () => {
  it("prints every line, the AfA, the totals and the result, and leaves nothing to add up", async () => {
    clients.finance.getBusinessEuer.mockResolvedValue({
      year: 2025, business: "Landwirtschaft Musterhof", tag: "Landwirtschaft",
      income: [{ name: "Pachteinnahmen", kind: "income", form_line: "Zeile 14", count: 2, sum: 86000, other: false, bookings: [] }],
      expenses: [{ name: "Grundsteuer", kind: "expense", form_line: null, count: 1, sum: 9640, other: false, bookings: [] }, { name: "Sonstige Betriebsausgaben", kind: "expense", form_line: null, count: 1, sum: 5000, other: true, bookings: [] }],
      afa: { sum: 240000, assets: [{ asset_id: 7, name: "Stall", afa: 240000 }] },
      total_income: 86000, total_expenses: 254640, result: -168640, booking_count: 4, unflagged: 0,
      hints: ['1 booking(s) went to "Sonstige Betriebsausgaben": no line names one of their tags.'],
    });
    const out = await tool("euer_report").run({ business_id: 2, year: 2025 }, ctx());
    expect(clients.finance.getBusinessEuer).toHaveBeenCalledWith({ id: 2, year: 2025 });
    expect(out.text).toContain("Zeile 14 · Pachteinnahmen: 860.00 EUR (2 bookings)");
    expect(out.text).toContain("AfA: 2400.00 EUR (Stall 2400.00 EUR)");
    expect(out.text).toContain("Verlust: -1686.40 EUR (= 860.00 EUR − 2546.40 EUR)");
    expect(out.text).toContain("Sonstige Betriebsausgaben");
    expect(out.block).toMatchObject({ kind: "euer", subtitle: "Landwirtschaft Musterhof · 2025 · Verlust -1686.40 €", route: "/finanzen/betriebe/2?year=2025" });
    expect(out.block?.rows.map((r) => [r.kind, r.sum])).toEqual([["income", 860], ["expense", 96.4], ["expense", 50], ["afa", 2400]]);
  });
});

describe("business_documents", () => {
  it("lists the linked documents with what they are linked to, and leaves unreadable ones out of the block", async () => {
    clients.finance.listBusinessDocuments.mockResolvedValue({ items: [
      { id: 1, document_id: 71, target_kind: "parcel", target_id: 3, target_name: "Musterfeld Flst. 12/3", note: "Pacht ab 2025", document: { id: 71, title: "Pachtvertrag Musterfeld", original_filename: "71.pdf", doc_date: "2025-03-01", category_slug: "landwirtschaft-pacht", correspondent_display: "Beispiel Agrar GbR", sender: null } },
      { id: 2, document_id: 72, target_kind: "asset", target_id: 7, target_name: "Stall", note: null, document: { id: 72, title: null, original_filename: "dach.pdf", doc_date: null, category_slug: null, correspondent_display: null, sender: "Beispiel Dachdecker" } },
      { id: 3, document_id: 73, target_kind: "business", target_id: null, target_name: null, note: null, document: null },
    ] });
    const out = await tool("business_documents").run({ business_id: 2 }, ctx());
    expect(clients.finance.listBusinessDocuments).toHaveBeenCalledWith({ id: 2 });
    expect(out.text).toContain("71 | Pachtvertrag Musterfeld | 2025-03-01 | Beispiel Agrar GbR | parcel Musterfeld Flst. 12/3 | Pacht ab 2025");
    expect(out.text).toContain("72 | dach.pdf | - | Beispiel Dachdecker | asset Stall | -");
    expect(out.text).toContain("73 | (not readable) | - | - | business | -");
    expect(out.text).toContain("3 linked document(s), 1 not readable by the user");
    expect(out.ref).toEqual({ type: "document", ids: [71, 72] });
    expect(out.block?.rows.map((r) => [r.id, r.subtitle])).toEqual([[71, "Fläche Musterfeld Flst. 12/3"], [72, "Anlagegut Stall"]]);
  });
});

describe("what an empty list says (stage 2 of assistent-wegfindung.md)", () => {
  it("list_transactions without any filter: the user has no bookings, nothing to loosen", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [], total: 0 });
    const out = await tool("list_transactions").run({}, ctx());
    expect(out.hint).toBe("No bookings at all: no filter was set, so the user has none. Say so; do not search again.");
    expect(clients.finance.listTransactions).toHaveBeenCalledTimes(1);
  });

  it("list_transactions probes every filter the call set, side by side, and survives a failing probe", async () => {
    clients.finance.listTransactions
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({ items: [], total: 9 })   // without account_id
      .mockRejectedValueOnce(new Error("boom"))          // without tags
      .mockResolvedValueOnce({ items: [], total: 0 })   // without direction
      .mockResolvedValueOnce({ items: [], total: 2 });  // without the amount range
    clients.finance.listTags.mockResolvedValue({ items: [{ name: "Reise" }] });
    const out = await tool("list_transactions").run({ account_id: 1, tags: ["Reise"], direction: "out", amount_min: 500 }, ctx());
    expect(out.hint).toBe("No bookings match. The same call with one filter dropped: without account_id 1: 9; without tags Reise: unknown; without direction out: 0; without the amount range: 2. Call again with the amount range dropped and every other filter kept: that brings the 2 rows closest to the question. Dropping account_id 1 or tags Reise or direction out instead would bring rows the user did not ask for. Say which filter you dropped; if the question needs every filter, tell the user nothing matches.");
    expect(out.loosen).toEqual({ drop: ["amount_min", "amount_max"], keep: ["account_id", "tags", "direction"], label: "the amount range" });
    expect(clients.finance.listTransactions).toHaveBeenCalledTimes(5);
    expect(clients.finance.listTransactions).toHaveBeenNthCalledWith(2, expect.objectContaining({ accountId: undefined, tagsCsv: "Reise", limit: 1 }));
  });

  it("list_transactions with rows has no hint", async () => {
    clients.finance.listTransactions.mockResolvedValue({ items: [{ id: 5, account_id: 1, booking_date: "2026-10-10", amount: "-12.00", counterparty: "Beispiel Markt", purpose: "Einkauf" }], total: 1 });
    const out = await tool("list_transactions").run({ q: "Markt" }, ctx());
    expect(out.hint).toBeUndefined();
    expect(clients.finance.listTransactions).toHaveBeenCalledTimes(1);
  });

  it("search_documents counts the list without q, the search without the sender, and the word search as hybrid", async () => {
    clients.documents.listCorrespondents.mockResolvedValue({ items: [{ slug: "beispiel-versicherung", display: "Beispiel Versicherung", count: 12 }] });
    clients.documents.searchDocumentsEndpoint
      .mockResolvedValueOnce({ items: [] })                                   // the call
      .mockResolvedValueOnce({ items: Array.from({ length: 25 }, (_, i) => ({ id: i })) }) // hybrid instead of fts
      .mockResolvedValueOnce({ items: [{ id: 1 }, { id: 2 }] });             // without the sender
    clients.documents.listDocuments.mockResolvedValue({ items: [], total: 12 }); // without q
    const out = await tool("search_documents").run({ q: "Gesundheitsdividende", mode: "fts", correspondent: "Beispiel Versicherung" }, ctx());
    expect(out.hint).toBe('No documents match. The same call with one filter dropped: without q "Gesundheitsdividende": 12; without mode fts (hybrid instead): 25+; without correspondent "Beispiel Versicherung": 2. Call again with correspondent "Beispiel Versicherung" dropped and every other filter kept: that brings the 2 rows closest to the question. Dropping q "Gesundheitsdividende" or mode fts (hybrid instead) instead would bring rows the user did not ask for. Say which filter you dropped; if the question needs every filter, tell the user nothing matches.');
    // The mode probe is a change, not a dropped argument: no guard for this result.
    expect(out.loosen).toBeUndefined();
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenNthCalledWith(2, expect.objectContaining({ mode: "hybrid", correspondent: "beispiel-versicherung", limit: 25 }));
    expect(clients.documents.searchDocumentsEndpoint).toHaveBeenNthCalledWith(3, expect.objectContaining({ mode: "fts", correspondent: undefined, sender: undefined }));
    expect(clients.documents.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ correspondent: "beispiel-versicherung", limit: 1 }));
  });

  it("search_documents with one filter says that dropping it is everything", async () => {
    clients.documents.listDocuments.mockResolvedValueOnce({ items: [], total: 0 }).mockResolvedValueOnce({ items: [], total: 300 });
    const out = await tool("search_documents").run({ category: "versicherung" }, ctx());
    expect(out.hint).toBe("No documents match category versicherung (without it: 300, which is everything). Tell the user nothing matches; search once more only with another spelling or a broader word the user's own wording allows. Do not repeat the same call.");
  });

  it("list_photos probes the filters and the hidden photos, with a capped count", async () => {
    clients.photo.listPhotos
      .mockResolvedValueOnce({ photos: [] })                                           // the call
      .mockResolvedValueOnce({ photos: Array.from({ length: 201 }, (_, i) => ({ id: i })) }) // without the period
      .mockResolvedValueOnce({ photos: [{ id: 1 }, { id: 2 }, { id: 3 }] })            // without the place
      .mockResolvedValueOnce({ photos: [{ id: 9 }] });                                 // hidden included
    const out = await tool("list_photos").run({ place: "Beispielland", date_from: "2024-01-01", date_to: "2024-12-31" }, ctx());
    expect(out.hint).toBe('No photos match. The same call with one filter dropped: without the period 2024-01-01..2024-12-31: 200+; without place "Beispielland": 3; without hidden photos left out (hidden include instead): 1. Call again with place "Beispielland" dropped and every other filter kept: that brings the 3 rows closest to the question. Dropping the period 2024-01-01..2024-12-31 or hidden photos left out (hidden include instead) instead would bring rows the user did not ask for. Say which filter you dropped; if the question needs every filter, tell the user nothing matches.');
    expect(out.loosen).toEqual({ drop: ["place"], keep: ["date_from", "date_to", "hidden"], label: 'place "Beispielland"' });
    expect(clients.photo.listPhotos).toHaveBeenNthCalledWith(2, expect.objectContaining({ dateFrom: undefined, dateTo: undefined, locationText: "Beispielland", limit: 201 }));
    expect(clients.photo.listPhotos).toHaveBeenNthCalledWith(4, expect.objectContaining({ hiddenMode: "include", locationText: "Beispielland" }));
  });

  it("list_photos narrowing an earlier result says to search all photos instead", async () => {
    clients.photo.listPhotos.mockResolvedValue({ photos: [{ id: 50 }] });
    const out = await tool("list_photos").run({ from_previous_result: true, place: "Beispielstadt" }, { ...ctx(), previous: () => [1, 2, 3] });
    expect(out.rowCount).toBe(0);
    expect(out.hint).toContain("No photos of the previous result match these filters. To search all photos instead, call again without from_previous_result");
    expect(clients.photo.listPhotos).toHaveBeenCalledTimes(1);
  });
});

describe("exemption orders", () => {
  const SUMMARY = {
    year: 2026,
    household: { joint: true, assessment: "zusammen" },
    allowance: { single_cents: 100000, joint_cents: 200000 },
    pools: [{ key: "joint", limit_cents: 200000, used_cents: 150000, remaining_cents: 50000 }],
    limit_cents: 200000, used_cents: 150000, remaining_cents: 50000,
    banks: [
      { bank_name: "Beispielbank", amount_cents: 100000, orders: [{ id: 1, bank_name: "Beispielbank", owner: "joint", amount_cents: 100000, valid_from_tax_year: 2024, valid_to_tax_year: null, accounts: [{ label: "Tagesgeld A" }] }] },
      { bank_name: "Musterbank", amount_cents: 50000, orders: [{ id: 2, bank_name: "Musterbank", owner: "joint", amount_cents: 50000, valid_from_tax_year: 2026, valid_to_tax_year: null, accounts: [] }] },
    ],
    warnings: [],
  };
  const PROPOSAL = {
    year: 2026, withholding_rate: 0.26375,
    banks: [
      { bank_name: "Beispielbank", pool: "joint", has_order: true, order_cents: 100000, expected_cents: 160000, delta_cents: -60000, tax_expected_cents: 15825, proposed_cents: 160000, change_cents: 60000, incomplete: false, certificates: [], readings_allowance_cents: 0 },
      { bank_name: "Musterbank", pool: "joint", has_order: true, order_cents: 50000, expected_cents: 20000, delta_cents: 30000, tax_expected_cents: 0, proposed_cents: 40000, change_cents: -10000, incomplete: false, certificates: [{ document_id: 81, allowance_used_cents: 18000 }], readings_allowance_cents: 0 },
    ],
    tax_expected_cents: 15825, tax_after_proposal_cents: 0,
    warnings: [{ code: "tax_expected", bank_name: "Beispielbank", message: "Bei Beispielbank fällt voraussichtlich Kapitalertragsteuer an." }],
    unmatched_certificates: [],
  };

  it("exemption_orders prints the orders, the comparison and the proposal per bank", async () => {
    clients.finance.getExemptionSummary.mockResolvedValue(SUMMARY);
    clients.finance.getExemptionProposal.mockResolvedValue(PROPOSAL);
    const out = await tool("exemption_orders").run({ year: 2026 }, ctx());
    expect(clients.finance.getExemptionSummary).toHaveBeenCalledWith({ year: 2026 });
    expect(out.text).toContain("Sparer-Pauschbetrag 2000.00 EUR; orders 1500.00 EUR; not yet allocated 500.00 EUR.");
    expect(out.text).toContain("Beispielbank: 1000.00 EUR for joint (both spouses), from 2024 (until revoked), accounts Tagesgeld A");
    expect(out.text).toContain("Beispielbank (joint (both spouses)): order 1000.00 EUR; expected 1600.00 EUR; tax withheld without a change 158.25 EUR; proposed order 1600.00 EUR (+600.00 EUR)");
    expect(out.text).toContain("annual tax certificate(s): document 81 allowance used 180.00 EUR");
    expect(out.text).toContain("tax withheld in all: 158.25 EUR as the orders stand, 0.00 EUR with the proposal.");
    expect(out.text).toContain("- Bei Beispielbank fällt voraussichtlich Kapitalertragsteuer an.");
    expect(out.block).toMatchObject({ kind: "capital_income", route: "/finanzen/freistellungsauftraege?year=2026" });
    expect(out.block?.rows.map((r) => [r.bank_name, r.proposed_cents, r.tax_cents])).toEqual([["Beispielbank", 160000, 15825], ["Musterbank", 40000, 0]]);
  });

  it("exemption_orders still lists the orders when the comparison fails", async () => {
    clients.finance.getExemptionSummary.mockResolvedValue(SUMMARY);
    clients.finance.getExemptionProposal.mockRejectedValue(new Error("down"));
    const out = await tool("exemption_orders").run({}, ctx());
    expect(out.text).toContain("Musterbank: 500.00 EUR");
    expect(out.text).not.toContain("== Comparison");
    expect(out.block?.rows.map((r) => [r.bank_name, r.expected_cents])).toEqual([["Beispielbank", null], ["Musterbank", null]]);
  });

  it("capital_income_forecast prints income, projection and headroom per bank", async () => {
    clients.finance.getCapitalIncomeForecast.mockResolvedValue({
      year: 2026, as_of: "2026-10-15", realised_cents: 42000, expected_cents: 18000, total_cents: 60000, order_cents: 50000, fx_missing: 0,
      banks: [{
        bank_name: "Musterbank", has_order: true, order_cents: 50000, interest_cents: 42000, interest_projected_cents: 18000, dividends_cents: 0, dividends_expected_cents: 0,
        depot_taxable_cents: 0, realised_cents: 42000, expected_cents: 18000, total_cents: 60000, tax_withheld_cents: 0, headroom_cents: -10000, incomplete: false,
        notes: [], accounts: [{ label: "Tagesgeld B", rate_bp: 250, rate_source: "reading" }],
      }],
    });
    const out = await tool("capital_income_forecast").run({ year: 2026 }, ctx());
    expect(out.text).toContain("realised so far 420.00 EUR, still expected 180.00 EUR, total 600.00 EUR against orders of 500.00 EUR.");
    expect(out.text).toContain("Musterbank: interest 420.00 EUR so far + 180.00 EUR projected; dividends 0.00 EUR so far + 0.00 EUR expected; total 600.00 EUR; order 500.00 EUR, exceeded by 100.00 EUR; rates Tagesgeld B 2.50 % (from a statement)");
    expect(out.block?.rows[0]).toMatchObject({ bank_name: "Musterbank", expected_cents: 60000, headroom_cents: -10000 });
  });
});
