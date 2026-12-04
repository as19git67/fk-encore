/**
 * The tag facet (`GET /documents/tags`) the assistant's `list_tags` reads:
 * the tags on documents the caller can see, with their count. Tag rows are
 * shared between users, so a tag only on someone else's documents stays
 * unnamed.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { inArray, sql } from "drizzle-orm";

import db from "../db/database";
import { documents, documentTagLinks, documentTags } from "../db/schema";
import { listDocumentTagFacet } from "./documents";

const OWNER = 990611;
const OTHER = 990612;
const DOC_IDS = [990611, 990612, 990613];
const TAGS = ["facet-renovierung", "facet-garten", "facet-fremd"];

async function ensureUser(id: number): Promise<void> {
  await db.execute(
    sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x')
        ON CONFLICT (id) DO NOTHING`,
  );
}

async function addDocument(id: number, userId: number, tags: string[]): Promise<void> {
  await db.execute(
    sql`INSERT INTO documents
          (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status, title, visibility)
        VALUES
          (${id}, ${userId}, ${`sha-${id}`}, 'x.pdf', 'application/pdf', 1, ${`/tmp/x-${id}.pdf`}, 'ready', 'Beispiel', 'private')`,
  );
  for (const name of tags) {
    const [tag] = await db.select({ id: documentTags.id }).from(documentTags).where(inArray(documentTags.name, [name]));
    await db.insert(documentTagLinks).values({ document_id: id, tag_id: tag!.id, source: "user" });
  }
}

beforeEach(async () => {
  await db.delete(documentTagLinks).where(inArray(documentTagLinks.document_id, DOC_IDS));
  await db.delete(documents).where(inArray(documents.id, DOC_IDS));
  await db.delete(documentTags).where(inArray(documentTags.name, TAGS));
  await ensureUser(OWNER);
  await ensureUser(OTHER);
  await db.insert(documentTags).values(TAGS.map((name) => ({ name })));
  await addDocument(990611, OWNER, ["facet-renovierung", "facet-garten"]);
  await addDocument(990612, OWNER, ["facet-renovierung"]);
  await addDocument(990613, OTHER, ["facet-fremd", "facet-renovierung"]);
});

describe("document tag facet", () => {
  it("counts the tags on the caller's documents and leaves out tags only others use", async () => {
    vi.mocked(getAuthData).mockReturnValue({ userID: String(OWNER), permissions: ["module.documents", "documents.view"] });
    const res = await listDocumentTagFacet();
    const ours = res.items.filter((t) => TAGS.includes(t.name));
    expect(ours).toEqual([
      { name: "facet-renovierung", count: 2 },
      { name: "facet-garten", count: 1 },
    ]);
  });

  it("needs documents.view", async () => {
    vi.mocked(getAuthData).mockReturnValue({ userID: String(OWNER), permissions: ["module.documents"] });
    await expect(listDocumentTagFacet()).rejects.toThrow();
  });
});
