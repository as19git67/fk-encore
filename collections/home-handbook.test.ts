/**
 * Systems and spare parts of the house in collections, and their handbook
 * PDF (Haus › Anlagen, stage 5). Every system, part and note here is invented.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const MEDIA_DIR = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || "/tmp"}/home-handbook-test-${process.pid}`;
  process.env.HOME_MEDIA_DIR = dir;
  process.env.COLLECTION_EXPORTS_DIR = `${dir}-exports`;
  return dir;
});

import { getAuthData } from "~encore/auth";
import { inArray, sql } from "drizzle-orm";
import fs from "fs";
import path from "path";
import sharp from "sharp";

import db from "../db/database";
import { groupMembers, groups, users } from "../db/schema";
import { createGuide, createItem, createNote, createSystem, listSystems, setSystemParts } from "../home/systems.service";
import { createPart, listParts } from "../home/parts.service";
import { processImage, storeMedia } from "../home/media-store";
import { guideBlocks, plainInline } from "../home/handbook-pdf";
import { createAnyCollection, getAnyCollection } from "./collections";
import { awaitExportRun, getExport, getExportSetup, startExport, COLLECTION_EXPORTS_DIR, type ExportRun } from "./exports";
import { normalizeExportOptions } from "./export-options";

const PERMISSIONS = ["module.home", "home.view", "home.manage"];
const userIds: number[] = [];
const groupIds: number[] = [];

function as(userId: number, permissions: string[] = PERMISSIONS): void {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userId), permissions });
}

async function user(label: string): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `handbook-${label}-${Date.now()}-${Math.random()}@example.test`, name: `Tester ${label}`, password_hash: "x" })
    .returning({ id: users.id });
  userIds.push(row!.id);
  return row!.id;
}

async function cleanup(): Promise<void> {
  if (userIds.length) {
    await db.execute(sql`DELETE FROM document_collections WHERE user_id IN (${sql.join(userIds, sql`, `)})`);
    await db.execute(sql`DELETE FROM home_systems WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
    await db.execute(sql`DELETE FROM home_parts WHERE owner_user_id IN (${sql.join(userIds, sql`, `)})`);
  }
  if (groupIds.length) {
    await db.delete(groupMembers).where(inArray(groupMembers.group_id, groupIds));
    await db.delete(groups).where(inArray(groups.id, groupIds));
  }
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
  groupIds.length = 0;
}

async function pdfText(bytes: Buffer): Promise<{ pages: number; text: string }> {
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as {
    getDocument(src: { data: Uint8Array }): { promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string }> }> }> }> };
  };
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  let text = "";
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    text += content.items.map((i) => i.str ?? "").join(" ") + "\n";
  }
  return { pages: doc.numPages, text: text.replace(/\s+/g, " ") };
}

async function finished(run: ExportRun): Promise<ExportRun> {
  await awaitExportRun(run.id);
  return await getExport({ exportId: run.id });
}

let owner = 0;
let stranger = 0;

beforeAll(async () => {
  await fs.promises.mkdir(MEDIA_DIR, { recursive: true });
});

beforeEach(async () => {
  await cleanup();
  owner = await user("owner");
  stranger = await user("stranger");
  as(owner);
});

afterAll(async () => {
  await cleanup();
  await fs.promises.rm(MEDIA_DIR, { recursive: true, force: true });
  await fs.promises.rm(COLLECTION_EXPORTS_DIR, { recursive: true, force: true });
});

/** A softener with a guide (warning and photo), an item, a part and two notes. */
async function softener(): Promise<{ systemId: number; partId: number }> {
  const { id: systemId } = await createSystem(owner, {
    name: "Enthärtungsanlage",
    category: "water",
    location: "Keller",
    manufacturer: "Beispielwerk",
    model: "Soft 3",
    groupId: null,
  });
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 120, b: 200 } } })
    .jpeg()
    .toBuffer();
  const { id: guideId } = await createGuide(owner, systemId, { title: "Salz nachfüllen", body: "" });
  const media = await storeMedia({
    systemId,
    targetKind: "guide",
    targetId: guideId,
    caption: "Deckel offen",
    uploadedBy: owner,
    image: await processImage(jpeg),
  });
  await db.execute(sql`
    UPDATE home_system_guides
       SET body = ${`> [!WARNING]\n> Nur Regeneriersalz verwenden.\n\n1. Deckel öffnen.\n![Deckel](media:${media.id})\n2. Salz bis zur **Markierung** einfüllen.`}
     WHERE id = ${guideId}
  `);
  const { id: partId } = await createPart(owner, { name: "Regeneriersalz 25 kg", storageLocation: "Keller, Regal 1", stock: 2, groupId: null });
  await setSystemParts(owner, systemId, [partId]);
  await createItem(owner, systemId, { label: "Bypass-Ventil", location: "am Zulauf", attributes: [{ key: "Gewinde", value: "1 Zoll" }] });
  await createNote(owner, systemId, { body: "Salz nachgefüllt", notedOn: "2026-09-30" });
  await createNote(owner, systemId, { body: "Härte gemessen", notedOn: "2026-10-05" });
  return { systemId, partId };
}

describe("guides as handbook blocks", () => {
  it("reads headings, lists, warnings and images, and drops inline marks", () => {
    expect(guideBlocks("## Vorbereitung\n- Eimer\n- Schlüssel 19\n\n> [!NOTE]\n> Wasser vorher abstellen.\n\n![Bild](media:7)\nText **fett** und `Code`.")).toEqual([
      { kind: "heading", level: 2, text: "Vorbereitung" },
      { kind: "item", marker: "•", text: "Eimer" },
      { kind: "item", marker: "•", text: "Schlüssel 19" },
      { kind: "callout", tone: "note", text: "Wasser vorher abstellen." },
      { kind: "image", mediaId: 7, alt: "Bild" },
      { kind: "paragraph", text: "Text fett und Code." },
    ]);
    expect(plainInline("[Handbuch](https://beispiel.test/a) und [intern](/x)")).toBe("Handbuch (https://beispiel.test/a) und intern");
  });
});

describe("the house in collections", () => {
  it("holds systems and parts, names them, and scopes the house lists", async () => {
    const { systemId, partId } = await softener();
    const col = await createAnyCollection({
      name: "Hausbuch",
      members: [
        { entity_type: "home_system", entity_id: systemId },
        { entity_type: "home_part", entity_id: partId },
      ],
    });
    expect(col.counts).toEqual({ home_system: 1, home_part: 1 });
    const detail = await getAnyCollection({ id: col.id });
    const byType = Object.fromEntries(detail.members.map((m) => [m.entity_type, m]));
    expect(byType.home_system).toMatchObject({ title: "Enthärtungsanlage", subtitle: "Keller · Beispielwerk Soft 3" });
    expect(byType.home_part).toMatchObject({ title: "Regeneriersalz 25 kg", subtitle: "Keller, Regal 1 · Bestand 2" });

    const { id: other } = await createSystem(owner, { name: "Lüftungsanlage", category: "ventilation", groupId: null });
    expect((await listSystems(owner)).map((s) => s.id).sort()).toEqual([systemId, other].sort());
    expect((await listSystems(owner, { collectionId: col.id })).map((s) => s.id)).toEqual([systemId]);
    expect((await listParts(owner, { collectionId: col.id })).map((p) => p.id)).toEqual([partId]);
    // Someone else's collection id scopes to nothing.
    expect(await listSystems(stranger, { collectionId: col.id })).toEqual([]);
  });

  it("leaves out what the reader may not see, and the type without the house module", async () => {
    const { systemId } = await softener();
    as(owner);
    const col = await createAnyCollection({ name: "Hausbuch", members: [{ entity_type: "home_system", entity_id: systemId }] });
    as(owner, ["module.documents", "documents.view"]);
    expect((await getAnyCollection({ id: col.id })).members).toEqual([]);
  });

  it("exports systems and parts as one handbook PDF with guides, warnings, photos, items, parts and notes", async () => {
    const { systemId, partId } = await softener();
    const col = await createAnyCollection({
      name: "Hausbuch",
      members: [
        { entity_type: "home_system", entity_id: systemId },
        { entity_type: "home_part", entity_id: partId },
      ],
    });
    expect((await getExportSetup({ id: col.id })).groups).toEqual({ home: 2 });

    const run = await finished(await startExport({ id: col.id }));
    expect(run.status).toBe("done");
    expect(run.filename).toBe("Hausbuch - Handbuch.pdf");
    expect(run.mime_type).toBe("application/pdf");
    expect(run.item_count).toBe(2);
    const bytes = await fs.promises.readFile(path.join(COLLECTION_EXPORTS_DIR, String(run.id)));
    const { pages, text } = await pdfText(bytes);
    expect(pages).toBeGreaterThanOrEqual(3);
    for (const expected of [
      "1. Enthärtungsanlage",
      "Hersteller und Modell: Beispielwerk Soft 3",
      "Salz nachfüllen",
      "Achtung",
      "Nur Regeneriersalz verwenden.",
      "Deckel offen",
      "Salz bis zur Markierung einfüllen.",
      "Bypass-Ventil",
      "Gewinde: 1 Zoll",
      "Regeneriersalz 25 kg",
      "30.09.2026",
      "2. Ersatzteile",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain("media:");
    expect(text).not.toContain("**");

    const quiet = await finished(await startExport({ id: col.id, options: { home: { notes: "none" } } }));
    expect((await pdfText(await fs.promises.readFile(path.join(COLLECTION_EXPORTS_DIR, String(quiet.id))))).text).not.toContain("Salz nachgefüllt");
  });

  it("keeps the notes choice in the options", () => {
    expect(normalizeExportOptions({}).home).toEqual({ notes: "recent" });
    expect(normalizeExportOptions({ home: { notes: "all" } }).home).toEqual({ notes: "all" });
    expect(() => normalizeExportOptions({ home: { notes: "some" } })).toThrow();
  });

  it("forgets a member when its system is deleted", async () => {
    const { systemId } = await softener();
    const col = await createAnyCollection({ name: "Hausbuch", members: [{ entity_type: "home_system", entity_id: systemId }] });
    await db.execute(sql`DELETE FROM home_systems WHERE id = ${systemId}`);
    const rows = await db.execute(sql`SELECT 1 FROM collection_members WHERE collection_id = ${col.id}`);
    expect(rows.rows).toHaveLength(0);
  });
});
