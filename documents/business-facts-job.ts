/**
 * Reading what documents say about a farm (documentation/plans/
 * steuer-landwirtschaft.md, "Proposals from documents"): which documents are
 * queued, and the `business_facts` job itself. Nobody without a farm pays for
 * it: documents are queued when the user asks for the proposals, and from
 * then on, or once there is a farm, as they arrive.
 */

import { and, eq, exists, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import db from "../db/database";
import { documentBusinessReading, documentCategories, documentScanQueue, documents, financeBusiness } from "../db/schema";
import {
  BUSINESS_SYSTEM,
  buildBusinessPrompt,
  businessParts,
  businessSchema,
  businessSourceKind,
  checkBusinessFacts,
  EUER_CLUE,
  FACTS_VERSION,
  FARM_CATEGORY,
  FARM_LAND,
  FARM_WORD,
  halves,
  mergeBusinessFacts,
  NO_FACTS,
  PARCEL_CLUE,
  REGISTER_CLUE,
  type BusinessFacts,
  type BusinessSourceKind,
} from "./business-facts";
import { AnswerCutOffError, JSON_PROMPT_MAX_TOKENS, jsonPrompt } from "./llm-client";
import { printedLines } from "./page-words";
import { loadPageWords } from "./page-words-store";
import { enqueueDocumentScan, requeueDocument } from "./scan-queue";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** After uploads, their classification and the tax values. */
export const BUSINESS_FACTS_PRIORITY = 6;

/** Asks the model; swapped in tests. */
export interface BusinessReader {
  read(kind: BusinessSourceKind, text: string): Promise<unknown>;
}

export const modelBusinessReader: BusinessReader = {
  read: (kind, text) => jsonPrompt(buildBusinessPrompt(kind, text), BUSINESS_SYSTEM, JSON_PROMPT_MAX_TOKENS, businessSchema(kind)),
};

async function load(documentId: number) {
  const [row] = await db
    .select({ userId: documents.user_id, text: documents.extracted_text, personId: documents.tax_return_person_id, category: documentCategories.slug })
    .from(documents)
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .where(eq(documents.id, documentId));
  return row ? { ...row, kind: businessSourceKind(row.category, row.text ?? "") } : null;
}

/** Reads one passage; where the answer is full, its two halves, so no row is lost. */
async function readPart(kind: BusinessSourceKind, part: string, reader: BusinessReader): Promise<BusinessFacts[]> {
  const split = halves(part);
  try {
    const facts = checkBusinessFacts(kind, await reader.read(kind, part), part);
    // A full answer to a few lines is the model repeating itself, not a long table.
    if (!facts.cut || !split) return [{ ...facts, cut: false }];
  } catch (err) {
    if (!(err instanceof AnswerCutOffError)) throw err;
    if (!split) return [{ ...NO_FACTS, cut: true }];
  }
  return [...await readPart(kind, split[0], reader), ...await readPart(kind, split[1], reader)];
}

/** Job: `business_facts`. Reads one document and stores what it says. */
export async function runBusinessFacts(documentId: number, reader: BusinessReader = modelBusinessReader): Promise<BusinessFacts | null> {
  const doc = await load(documentId);
  if (!doc) return null;
  // The rows of a register only hold together as they are printed.
  const text = (doc.kind === "anlagenverzeichnis" && printedLines(await loadPageWords(documentId))) || (doc.text ?? "");
  const answers: BusinessFacts[] = [];
  let cut = false;
  if (doc.kind) {
    const split = businessParts(doc.kind, text);
    cut = split.cut;
    for (const part of split.parts) answers.push(...await readPart(doc.kind, part, reader));
  }
  const facts = mergeBusinessFacts(answers, cut, text);
  const row = { source_kind: doc.kind, facts };
  await db
    .insert(documentBusinessReading)
    .values({ document_id: documentId, ...row })
    .onConflictDoUpdate({ target: documentBusinessReading.document_id, set: { ...row, read_at: sql`now()` } });
  return facts;
}

/** The owner keeps a farm, or had their documents read for one. */
async function inUse(userId: number): Promise<boolean> {
  const [farm] = await db.select({ id: financeBusiness.id }).from(financeBusiness)
    .where(and(eq(financeBusiness.owner_user_id, userId), eq(financeBusiness.kind, "landwirtschaft"))).limit(1);
  if (farm) return true;
  const [read] = await db.select({ id: documentBusinessReading.document_id }).from(documentBusinessReading)
    .innerJoin(documents, eq(documents.id, documentBusinessReading.document_id))
    .where(eq(documents.user_id, userId)).limit(1);
  return !!read;
}

/** Queues one document after classify, when its owner uses this and it may name something. */
export async function queueBusinessFacts(documentId: number): Promise<boolean> {
  const doc = await load(documentId);
  if (!doc?.kind || doc.personId !== null || !(await inUse(doc.userId))) return false;
  await enqueueDocumentScan(documentId, ["business_facts"], BUSINESS_FACTS_PRIORITY);
  return true;
}

/** In a category of the farm. */
export const farmCategoryWhere = (): SQL => or(eq(documentCategories.slug, FARM_CATEGORY), ilike(documentCategories.slug, `${FARM_CATEGORY}-%`))!;

/** Queues the documents `where` finds that were never read, read as another kind than they are now, or by an older version. */
async function queueOutdated(where: SQL): Promise<number> {
  const rows = await db
    .select({ id: documents.id, text: documents.extracted_text, category: documentCategories.slug, read: documentBusinessReading.document_id, storedKind: documentBusinessReading.source_kind, facts: documentBusinessReading.facts })
    .from(documents)
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .leftJoin(documentBusinessReading, eq(documentBusinessReading.document_id, documents.id))
    .where(where);
  const due = rows.filter((r) => {
    const kind = businessSourceKind(r.category, r.text ?? "");
    if (r.read === null) return kind !== null;
    return r.storedKind !== kind || (kind !== null && (r.facts?.version ?? 1) < FACTS_VERSION);
  });
  for (const r of due) await requeueDocument(r.id, ["business_facts"], BUSINESS_FACTS_PRIORITY);
  return due.length;
}

/** Queues every document of the user's own returns that may describe the farm and is not read yet. */
export async function queueUnreadBusinessDocuments(userId: number): Promise<number> {
  const text = documents.extracted_text;
  return queueOutdated(and(
    visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
    isNull(documents.tax_return_person_id),
    sql`coalesce(${text}, '') <> ''`,
    or(
      farmCategoryWhere(),
      and(sql`${text} ~* ${REGISTER_CLUE}`, sql`${text} ~* ${FARM_WORD}`),
      and(sql`${text} ~* ${PARCEL_CLUE}`, sql`${text} ~* ${FARM_LAND}`),
      and(sql`${text} ~* ${EUER_CLUE}`, sql`${text} ~* ${PARCEL_CLUE}`, sql`${text} ~* ${FARM_WORD}`),
    ),
  )!);
}

/** After a user changed the category: reads the documents again that are another kind now. */
export async function rereadBusinessAfterCategoryChange(documentIds: readonly number[]): Promise<number> {
  if (!documentIds.length) return 0;
  return queueOutdated(and(
    inArray(documents.id, [...documentIds]),
    isNull(documents.tax_return_person_id),
    or(
      isNotNull(documentBusinessReading.document_id),
      exists(db.select({ id: financeBusiness.id }).from(financeBusiness)
        .where(and(eq(financeBusiness.owner_user_id, documents.user_id), eq(financeBusiness.kind, "landwirtschaft")))),
    ),
  )!);
}

/** Documents the user may see whose reading is waiting, and those whose last reading failed. */
export async function unreadBusinessDocuments(userId: number): Promise<{ pending: number; failed: { id: number; title: string }[] }> {
  const rows = await db
    .select({ id: documents.id, title: documents.title, filename: documents.original_filename, status: documentScanQueue.status })
    .from(documentScanQueue)
    .innerJoin(documents, eq(documents.id, documentScanQueue.document_id))
    .where(and(
      eq(documentScanQueue.service, "business_facts"),
      inArray(documentScanQueue.status, ["pending", "processing", "failed"]),
      visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
    ))
    .orderBy(documents.id);
  const waiting = new Set(rows.filter((r) => r.status !== "failed").map((r) => r.id));
  const failed = new Map(rows.filter((r) => !waiting.has(r.id)).map((r) => [r.id, { id: r.id, title: r.title || r.filename }]));
  return { pending: waiting.size, failed: [...failed.values()] };
}
