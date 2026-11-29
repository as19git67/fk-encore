/**
 * What a house system links from other modules (documentation/plans/
 * haus-anlagen.md, stage 4): the meters that belong to it — counters and
 * levels alike — and documents of the documents module (manual, invoice,
 * service report).
 *
 * Each list shows only what the caller sees in its own module: a meter by
 * the meters' household rules, a document by the documents' visibility. A
 * link to something the caller cannot see stays untouched when they change
 * the links, as with the spare parts.
 */

import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { APIError } from "encore.dev/api";
import db from "../db/database";
import { dbAll } from "../db/adapter";
import { documents, homeSystemDocuments, type HomeSystemDocumentRole, type MeterKind } from "../db/schema";
import { visibleDocumentsWhere } from "../documents/visibility";
import { loadUserGroupIds } from "../lib/household";
import { listMeters } from "../meter/meter.service";

export const HOME_DOCUMENT_ROLES: readonly HomeSystemDocumentRole[] = [
  "manual",
  "invoice",
  "service_report",
  "other",
];

/** At most this many documents hang on one system. */
export const MAX_SYSTEM_DOCUMENTS = 200;

export interface HomeSystemMeter {
  id: number;
  name: string;
  kind: MeterKind;
  unit: string;
  decimals: number;
  targetMin: number | null;
  targetMax: number | null;
  lastReadingValue: number | null;
  lastReadingAt: string | null;
  /** A level's latest reading lies outside its target range. */
  lastReadingOutside: boolean;
}

/** The visible meters that belong to a system, by name. */
export async function systemMeters(userId: number, systemId: number): Promise<HomeSystemMeter[]> {
  const rows = await listMeters(userId, { homeSystemId: systemId });
  return rows.map((m) => ({
    id: m.id,
    name: m.name,
    kind: m.kind,
    unit: m.unit,
    decimals: m.decimals,
    targetMin: m.targetMin,
    targetMax: m.targetMax,
    lastReadingValue: m.lastReadingValue,
    lastReadingAt: m.lastReadingAt,
    lastReadingOutside: m.lastReadingOutside,
  }));
}

export interface HomeSystemDocument {
  documentId: number;
  role: HomeSystemDocumentRole;
  title: string | null;
  originalFilename: string;
  docDate: string | null;
}

/** The visible documents linked to a system: manuals first, then by date. */
export async function systemDocuments(userId: number, systemId: number): Promise<HomeSystemDocument[]> {
  const groupIds = await loadUserGroupIds(userId);
  const rows = await dbAll<{
    document_id: number;
    role: HomeSystemDocumentRole;
    title: string | null;
    original_filename: string;
    doc_date: string | null;
  }>(
    db
      .select({
        document_id: homeSystemDocuments.document_id,
        role: homeSystemDocuments.role,
        title: documents.title,
        original_filename: documents.original_filename,
        doc_date: documents.doc_date,
      })
      .from(homeSystemDocuments)
      .innerJoin(documents, eq(documents.id, homeSystemDocuments.document_id))
      .where(and(eq(homeSystemDocuments.system_id, systemId), visibleDocumentsWhere(userId, groupIds)))
      .orderBy(desc(documents.doc_date), asc(documents.id)),
  );
  const order = (role: HomeSystemDocumentRole) => HOME_DOCUMENT_ROLES.indexOf(role);
  return rows
    .map((r) => ({
      documentId: r.document_id,
      role: r.role,
      title: r.title,
      originalFilename: r.original_filename,
      docDate: r.doc_date,
    }))
    .sort((a, b) => order(a.role) - order(b.role));
}

export interface SystemDocumentLink {
  documentId: number;
  role?: HomeSystemDocumentRole;
}

function normalizeRole(role: HomeSystemDocumentRole | undefined): HomeSystemDocumentRole {
  if (role === undefined) return "other";
  if (!HOME_DOCUMENT_ROLES.includes(role)) {
    throw APIError.invalidArgument(`role must be one of: ${HOME_DOCUMENT_ROLES.join(", ")}`);
  }
  return role;
}

/**
 * Set the documents of a system among those the caller sees. A document they
 * cannot see is `not_found`; links to such documents stay as they are.
 * The caller's right to the system is checked by the caller of this.
 */
export async function setSystemDocumentLinks(
  userId: number,
  systemId: number,
  links: SystemDocumentLink[],
): Promise<void> {
  const wanted = new Map<number, HomeSystemDocumentRole>();
  for (const link of links) {
    if (!Number.isInteger(link.documentId) || link.documentId <= 0) {
      throw APIError.invalidArgument("documentId is required");
    }
    wanted.set(link.documentId, normalizeRole(link.role));
  }
  if (wanted.size > MAX_SYSTEM_DOCUMENTS) {
    throw APIError.invalidArgument(`at most ${MAX_SYSTEM_DOCUMENTS} documents per system`);
  }
  const groupIds = await loadUserGroupIds(userId);
  const ids = [...wanted.keys()];
  if (ids.length > 0) {
    const visible = await dbAll<{ id: number }>(
      db
        .select({ id: documents.id })
        .from(documents)
        .where(and(inArray(documents.id, ids), visibleDocumentsWhere(userId, groupIds))),
    );
    if (visible.length !== ids.length) throw APIError.notFound("document not found");
  }
  const current = await dbAll<{ document_id: number }>(
    db
      .select({ document_id: homeSystemDocuments.document_id })
      .from(homeSystemDocuments)
      .innerJoin(documents, eq(documents.id, homeSystemDocuments.document_id))
      .where(and(eq(homeSystemDocuments.system_id, systemId), visibleDocumentsWhere(userId, groupIds))),
  );
  const remove = current.map((c) => c.document_id).filter((id) => !wanted.has(id));
  await db.transaction(async (tx) => {
    if (remove.length > 0) {
      await tx
        .delete(homeSystemDocuments)
        .where(and(eq(homeSystemDocuments.system_id, systemId), inArray(homeSystemDocuments.document_id, remove)));
    }
    for (const [documentId, role] of wanted) {
      await tx
        .insert(homeSystemDocuments)
        .values({ system_id: systemId, document_id: documentId, role })
        .onConflictDoUpdate({
          target: [homeSystemDocuments.system_id, homeSystemDocuments.document_id],
          set: { role },
        });
    }
  });
}
