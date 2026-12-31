/**
 * Reading property details off documents (documentation/plans/
 * steuer-vermietung.md, stage 4): which documents are queued, and the
 * `property_facts` job itself. Nobody without a rented property pays for
 * it: documents are queued when a property exists or is created.
 */

import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import db from "../db/database";
import { documentCategories, documentPropertyReading, documentScanQueue, documents, taxProperty } from "../db/schema";
import { jsonPrompt } from "./llm-client";
import {
  ANLAGE_V_FIELD,
  ANLAGE_V_TITLE,
  buildFactsPrompt,
  checkFacts,
  factsSchema,
  FACTS_SYSTEM,
  propertySourceKind,
  propertyWindows,
  type PropertyFacts,
  type PropertySourceKind,
} from "./property-facts";
import { enqueueDocumentScan, requeueDocument } from "./scan-queue";
import { incomeTaxReturnYear } from "./tax-rules";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

/** After uploads, their classification and the tax values. */
export const PROPERTY_FACTS_PRIORITY = 6;

const CONTRACT_CATEGORIES = [
  "kapitalanlage-immobilie-kaufvertrag",
  "kapitalanlage-immobilie-mietvertrag",
  "kapitalanlage-immobilie-gebaeudeversicherung",
];

/** Asks the model; swapped in tests. */
export interface FactsReader {
  read(kind: PropertySourceKind, text: string): Promise<unknown>;
}

export const modelFactsReader: FactsReader = {
  read: (kind, text) => jsonPrompt(buildFactsPrompt(kind, text), FACTS_SYSTEM, 600, factsSchema(kind)),
};

async function load(documentId: number) {
  const [row] = await db
    .select({
      userId: documents.user_id,
      text: documents.extracted_text,
      taxYear: documents.tax_year,
      personId: documents.tax_return_person_id,
      category: documentCategories.slug,
    })
    .from(documents)
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .where(eq(documents.id, documentId));
  return row ?? null;
}

/** Job: `property_facts`. Reads one document and stores what it says per property. */
export async function runPropertyFacts(documentId: number, reader: FactsReader = modelFactsReader): Promise<PropertyFacts[] | null> {
  const doc = await load(documentId);
  if (!doc) return null;
  const text = doc.text ?? "";
  const kind = propertySourceKind(doc.category, text);
  const facts: PropertyFacts[] = [];
  if (kind) {
    for (const part of propertyWindows(kind, text)) {
      const one = checkFacts(kind, await reader.read(kind, part), part);
      if (one) facts.push(one);
    }
  }
  const row = {
    source_kind: kind,
    // The heading of the return names its year; the classifier can take the year it was sent.
    tax_year: kind === "anlage_v" ? incomeTaxReturnYear(text) ?? doc.taxYear : null,
    facts,
  };
  await db
    .insert(documentPropertyReading)
    .values({ document_id: documentId, ...row })
    .onConflictDoUpdate({ target: documentPropertyReading.document_id, set: { ...row, read_at: sql`now()` } });
  return facts;
}

/** Queues one document after classify, when its owner has a rented property and it may name one. */
export async function queuePropertyFacts(documentId: number): Promise<boolean> {
  const doc = await load(documentId);
  if (!doc || doc.personId !== null) return false;
  const [owner] = await db.select({ id: taxProperty.id }).from(taxProperty).where(eq(taxProperty.user_id, doc.userId)).limit(1);
  if (!owner || !propertySourceKind(doc.category, doc.text ?? "")) return false;
  await enqueueDocumentScan(documentId, ["property_facts"], PROPERTY_FACTS_PRIORITY);
  return true;
}

/** Documents of the user's own returns that may describe a rented property. */
async function candidatesWhere(userId: number): Promise<SQL> {
  return and(
    visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
    isNull(documents.tax_return_person_id),
    sql`coalesce(${documents.extracted_text}, '') <> ''`,
    or(
      inArray(documentCategories.slug, CONTRACT_CATEGORIES),
      and(sql`${documents.extracted_text} ~* ${ANLAGE_V_TITLE}`, sql`${documents.extracted_text} ~* ${ANLAGE_V_FIELD}`),
    ),
  )!;
}

/** Queues every such document not read yet; returns how many. */
export async function queueUnreadPropertyDocuments(userId: number): Promise<number> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .leftJoin(documentPropertyReading, eq(documentPropertyReading.document_id, documents.id))
    .where(and(await candidatesWhere(userId), isNull(documentPropertyReading.document_id)));
  for (const r of rows) await requeueDocument(r.id, ["property_facts"], PROPERTY_FACTS_PRIORITY);
  return rows.length;
}

/** Documents the user may see that still wait for their reading. */
export async function pendingPropertyDocuments(userId: number): Promise<number> {
  const rows = await db
    .select({ id: documentScanQueue.document_id })
    .from(documentScanQueue)
    .innerJoin(documents, eq(documents.id, documentScanQueue.document_id))
    .where(and(
      eq(documentScanQueue.service, "property_facts"),
      inArray(documentScanQueue.status, ["pending", "processing"]),
      visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
    ));
  return rows.length;
}
