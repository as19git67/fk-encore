/**
 * Rented properties for the Anlage V (documentation/plans/steuer-vermietung.md).
 *
 * The Finanzamt wants one Anlage V per property, so every value of a field
 * with scope `property` needs to know which one it belongs to. A Beleg is
 * assigned to a property by a row in `document_tax_property`; a user with
 * exactly one property needs no row: every Beleg is about that one. With
 * several properties and no row the value stays on "Objekt nicht
 * zugeordnet" — never guessed.
 */

import { and, count, eq, inArray } from "drizzle-orm";
import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxProperty, taxProperty } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import type { ValueOwner } from "./tax-form-mapping";
import { loadVisibleDocument } from "./visibility";

export interface TaxProperty {
  id: number;
  name: string;
  /** Belege assigned to it by hand. */
  documents: number;
}

const MAX_NAME = 120;

function caller(permission: "documents.view" | "documents.edit"): { userId: number; admin: boolean } {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  return { userId: parseInt(auth.userID, 10), admin: auth.permissions.includes("data.manage") };
}

function cleanName(name: string): string {
  const out = name.trim().replace(/\s+/g, " ");
  if (!out) throw APIError.invalidArgument("Name fehlt");
  if (out.length > MAX_NAME) throw APIError.invalidArgument(`Name ist länger als ${MAX_NAME} Zeichen`);
  return out;
}

// -----------------------------------------------------------------------
// Whose value it is (pure)
// -----------------------------------------------------------------------

/**
 * The property a Beleg's values belong to: the one it is assigned to, else
 * the user's only property, else none (`property:?` on the form).
 */
export function propertyOwner(assigned: number | null | undefined, properties: readonly number[]): ValueOwner | null {
  if (assigned != null) return `property:${assigned}`;
  if (properties.length === 1) return `property:${properties[0]}`;
  return null;
}

// -----------------------------------------------------------------------
// Reads
// -----------------------------------------------------------------------

export async function listTaxProperties(userId: number): Promise<TaxProperty[]> {
  const rows = await db
    .select({ id: taxProperty.id, name: taxProperty.name })
    .from(taxProperty)
    .where(eq(taxProperty.user_id, userId))
    .orderBy(taxProperty.name, taxProperty.id);
  if (!rows.length) return [];
  const counts = await db
    .select({ id: documentTaxProperty.property_id, n: count() })
    .from(documentTaxProperty)
    .where(inArray(documentTaxProperty.property_id, rows.map((r) => r.id)))
    .groupBy(documentTaxProperty.property_id);
  const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
  return rows.map((r) => ({ id: r.id, name: r.name, documents: byId.get(r.id) ?? 0 }));
}

/** The owner of each document's property-scope values, for the documents given. */
export async function propertyOwners(userId: number, documentIds: readonly number[]): Promise<Map<number, ValueOwner>> {
  const out = new Map<number, ValueOwner>();
  if (!documentIds.length) return out;
  const [links, own] = await Promise.all([
    db
      .select({ document_id: documentTaxProperty.document_id, property_id: documentTaxProperty.property_id })
      .from(documentTaxProperty)
      .where(inArray(documentTaxProperty.document_id, [...documentIds])),
    db.select({ id: taxProperty.id }).from(taxProperty).where(eq(taxProperty.user_id, userId)),
  ]);
  const assigned = new Map(links.map((l) => [l.document_id, l.property_id]));
  const ids = own.map((p) => p.id);
  for (const id of documentIds) {
    const owner = propertyOwner(assigned.get(id), ids);
    if (owner) out.set(id, owner);
  }
  return out;
}

/** `property:<id>` → name, for the labels of the worksheet. */
export async function propertyNames(userId: number): Promise<Map<string, string>> {
  const rows = await db.select({ id: taxProperty.id, name: taxProperty.name }).from(taxProperty).where(eq(taxProperty.user_id, userId));
  return new Map(rows.map((r) => [`property:${r.id}`, r.name]));
}

/** The property a document is assigned to by hand, or null. */
export async function assignedProperty(documentId: number): Promise<number | null> {
  const [row] = await db
    .select({ id: documentTaxProperty.property_id })
    .from(documentTaxProperty)
    .where(eq(documentTaxProperty.document_id, documentId));
  return row?.id ?? null;
}

async function ownProperty(userId: number, id: number): Promise<void> {
  const [row] = await db
    .select({ id: taxProperty.id })
    .from(taxProperty)
    .where(and(eq(taxProperty.id, id), eq(taxProperty.user_id, userId)));
  if (!row) throw APIError.notFound("Objekt nicht gefunden");
}

// -----------------------------------------------------------------------
// Endpoints
// -----------------------------------------------------------------------

export const getTaxProperties = api(
  { expose: true, method: "GET", path: "/documents/tax/properties", auth: true },
  async (): Promise<{ properties: TaxProperty[] }> => {
    const { userId } = caller("documents.view");
    return { properties: await listTaxProperties(userId) };
  },
);

export const createTaxProperty = api(
  { expose: true, method: "POST", path: "/documents/tax/properties", auth: true },
  async ({ name }: { name: string }): Promise<TaxProperty> => {
    const { userId } = caller("documents.edit");
    const [row] = await db.insert(taxProperty).values({ user_id: userId, name: cleanName(name) }).returning();
    return { id: row!.id, name: row!.name, documents: 0 };
  },
);

export const renameTaxProperty = api(
  { expose: true, method: "PATCH", path: "/documents/tax/properties/:id", auth: true },
  async ({ id, name }: { id: number; name: string }): Promise<{ properties: TaxProperty[] }> => {
    const { userId } = caller("documents.edit");
    await ownProperty(userId, id);
    await db.update(taxProperty).set({ name: cleanName(name) }).where(eq(taxProperty.id, id));
    return { properties: await listTaxProperties(userId) };
  },
);

/** Deleting a property frees its Belege: their values go back to "Objekt nicht zugeordnet" (or the only one left). */
export const deleteTaxProperty = api(
  { expose: true, method: "DELETE", path: "/documents/tax/properties/:id", auth: true },
  async ({ id }: { id: number }): Promise<{ properties: TaxProperty[] }> => {
    const { userId } = caller("documents.edit");
    await ownProperty(userId, id);
    await db.delete(taxProperty).where(eq(taxProperty.id, id));
    return { properties: await listTaxProperties(userId) };
  },
);

export interface AssignTaxPropertyRequest {
  id: number;
  /** Null removes the assignment. */
  property_id: number | null;
}

export const assignTaxProperty = api(
  { expose: true, method: "POST", path: "/documents/:id/tax/property", auth: true },
  async ({ id, property_id }: AssignTaxPropertyRequest): Promise<{ property_id: number | null }> => {
    const { userId, admin } = caller("documents.edit");
    await loadVisibleDocument(userId, id, admin);
    if (property_id === null) {
      await db.delete(documentTaxProperty).where(eq(documentTaxProperty.document_id, id));
      return { property_id: null };
    }
    await ownProperty(userId, property_id);
    await db
      .insert(documentTaxProperty)
      .values({ document_id: id, property_id })
      .onConflictDoUpdate({ target: documentTaxProperty.document_id, set: { property_id } });
    return { property_id };
  },
);
