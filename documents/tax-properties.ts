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

import { and, count, eq, inArray, sql } from "drizzle-orm";
import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentTaxProperty, taxProperty } from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { queueUnreadPropertyDocuments } from "./property-facts-job";
import type { ValueOwner } from "./tax-form-mapping";
import { loadVisibleDocument } from "./visibility";

export interface TaxPropertyDetails {
  /** Zeile 4 and 5 of the Anlage V. */
  street: string | null;
  postal_city: string | null;
  /** Purchase (Eigentumsübergang) or completion: the AfA starts in this month. */
  acquired_on: string | null;
  completed_year: number | null;
  /** The building's share of the cost, without the land: the AfA's basis. */
  building_cost_cents: number | null;
  /** A rate of the user's own; null takes the one of § 7 Abs. 4 EStG by `completed_year`. */
  afa_rate_bp: number | null;
  /** The tags of the incoming rent bookings: a booking counts when it carries all of them. */
  booking_tags: string[];
  /** The lease's monthly Kaltmiete and Nebenkosten-Vorauszahlung, to split the payments. */
  rent_cold_cents: number | null;
  rent_utilities_cents: number | null;
  /** Let to relatives: the rent goes to Zeilen 19/22 instead of 13/20. */
  relatives: boolean;
}

export interface TaxProperty extends TaxPropertyDetails {
  id: number;
  name: string;
  /** Belege assigned to it by hand. */
  documents: number;
}

const DETAILS = {
  street: taxProperty.street,
  postal_city: taxProperty.postal_city,
  acquired_on: taxProperty.acquired_on,
  completed_year: taxProperty.completed_year,
  building_cost_cents: taxProperty.building_cost_cents,
  afa_rate_bp: taxProperty.afa_rate_bp,
  booking_tags: taxProperty.booking_tags,
  rent_cold_cents: taxProperty.rent_cold_cents,
  rent_utilities_cents: taxProperty.rent_utilities_cents,
  relatives: taxProperty.relatives,
};

/** A property with its details, as the form values read it. */
export type PropertyRecord = TaxPropertyDetails & {
  id: number;
  name: string;
  /** The address picked among those the documents name; "" for none of them, null not asked yet. */
  document_street: string | null;
};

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
  const rows = await propertyRecords(userId);
  if (!rows.length) return [];
  const counts = await db
    .select({ id: documentTaxProperty.property_id, n: count() })
    .from(documentTaxProperty)
    .where(inArray(documentTaxProperty.property_id, rows.map((r) => r.id)))
    .groupBy(documentTaxProperty.property_id);
  const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
  return rows.map(({ document_street: _picked, ...r }) => ({ ...r, documents: byId.get(r.id) ?? 0 }));
}

/** The user's properties with their details, by name. */
export async function propertyRecords(userId: number): Promise<PropertyRecord[]> {
  const rows = await db
    .select({ id: taxProperty.id, name: taxProperty.name, document_street: taxProperty.document_street, ...DETAILS })
    .from(taxProperty)
    .where(eq(taxProperty.user_id, userId))
    .orderBy(taxProperty.name, taxProperty.id);
  return rows.map((r) => ({ ...r, building_cost_cents: r.building_cost_cents === null ? null : Number(r.building_cost_cents) }));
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

/**
 * The bookings of the year on accounts the viewer may read that carry all
 * of the tags, in cents: the incoming rent of a property (stage 2).
 */
export async function taggedBookings(
  viewer: { userId: number; financeAdmin: boolean },
  tags: readonly string[],
  year: number,
): Promise<{ id: number; cents: number }[]> {
  const names = [...new Set(tags.map((t) => t.toLowerCase()))];
  if (!names.length) return [];
  const access = viewer.financeAdmin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${viewer.userId})`;
  const res = await db.execute<{ id: string; cents: string }>(sql`
    SELECT t.id, ROUND(t.amount * 100)::bigint AS cents
      FROM finance_transaction t
     WHERE (SELECT count(DISTINCT lower(g.name))
              FROM finance_tag_transaction tt
              JOIN finance_tag g ON g.id = tt.tag_id
             WHERE tt.transaction_id = t.id
               AND lower(g.name) IN (${sql.join(names.map((n) => sql`${n}`), sql`, `)})) = ${names.length}
       AND t.booking_date >= ${`${year}-01-01`} AND t.booking_date < ${`${year + 1}-01-01`}
       AND ${access}`);
  return res.rows.map((r) => ({ id: Number(r.id), cents: Number(r.cents) }));
}

/** `property:<id>` → name with its address, for the labels of the worksheet. */
export async function propertyNames(userId: number): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: taxProperty.id, name: taxProperty.name, street: taxProperty.street, postal_city: taxProperty.postal_city })
    .from(taxProperty)
    .where(eq(taxProperty.user_id, userId));
  return new Map(rows.map((r) => {
    const address = [r.street, r.postal_city].filter(Boolean).join(", ");
    return [`property:${r.id}`, address ? `${r.name} (${address})` : r.name];
  }));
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
    const [row] = await db.insert(taxProperty).values({ user_id: userId, name: cleanName(name) }).returning({ id: taxProperty.id });
    // Old tax returns and contracts are read next (the worker polls), so the proposals are there when the user looks.
    await queueUnreadPropertyDocuments(userId);
    return (await listTaxProperties(userId)).find((p) => p.id === row!.id)!;
  },
);

export interface UpdateTaxPropertyRequest extends Partial<TaxPropertyDetails> {
  id: number;
  name?: string;
}

const MAX_TAGS = 5;

/** Without blanks and repeats, whatever the case. */
function cleanTags(tags: readonly (string | null)[]): string[] {
  const out = new Map<string, string>();
  for (const t of tags) if (t && !out.has(t.toLowerCase())) out.set(t.toLowerCase(), t);
  if (out.size > MAX_TAGS) throw APIError.invalidArgument(`Höchstens ${MAX_TAGS} Tags`);
  return [...out.values()];
}

/** "dem Tag „A“" or "den Tags „A“ und „B“", for the labels of the worksheet. */
export function withTags(tags: readonly string[]): string {
  const quoted = tags.map((t) => `„${t}“`);
  return quoted.length === 1 ? `dem Tag ${quoted[0]}` : `den Tags ${quoted.slice(0, -1).join(", ")} und ${quoted.at(-1)}`;
}

/** Only the fields given change; null clears one. */
export function propertyChanges(req: Omit<UpdateTaxPropertyRequest, "id">): Partial<typeof taxProperty.$inferInsert> {
  const out: Partial<typeof taxProperty.$inferInsert> = {};
  const text = (v: string | null | undefined, field: string): string | null => {
    const t = v?.trim().replace(/\s+/g, " ") ?? "";
    if (t.length > MAX_NAME) throw APIError.invalidArgument(`${field} ist länger als ${MAX_NAME} Zeichen`);
    return t || null;
  };
  const whole = (v: number | null, field: string, min: number, max: number): number | null => {
    if (v === null) return null;
    if (!Number.isInteger(v) || v < min || v > max) throw APIError.invalidArgument(`${field} ist ungültig`);
    return v;
  };
  if (req.name !== undefined) out.name = cleanName(req.name);
  if (req.street !== undefined) out.street = text(req.street, "Straße");
  if (req.postal_city !== undefined) out.postal_city = text(req.postal_city, "Ort");
  if (req.booking_tags !== undefined) out.booking_tags = cleanTags(req.booking_tags.map((t) => text(t, "Tag")));
  if (req.acquired_on !== undefined) {
    if (req.acquired_on !== null && !/^\d{4}-\d{2}-\d{2}$/.test(req.acquired_on)) throw APIError.invalidArgument("Anschaffungsdatum ist ungültig");
    out.acquired_on = req.acquired_on;
  }
  if (req.completed_year !== undefined) out.completed_year = whole(req.completed_year, "Baujahr", 1000, 2100);
  if (req.building_cost_cents !== undefined) out.building_cost_cents = whole(req.building_cost_cents, "Gebäudewert", 0, 10_000_000_000);
  if (req.afa_rate_bp !== undefined) out.afa_rate_bp = whole(req.afa_rate_bp, "AfA-Satz", 1, 10_000);
  if (req.rent_cold_cents !== undefined) out.rent_cold_cents = whole(req.rent_cold_cents, "Kaltmiete", 0, 100_000_000);
  if (req.rent_utilities_cents !== undefined) out.rent_utilities_cents = whole(req.rent_utilities_cents, "Nebenkosten", 0, 100_000_000);
  if (req.relatives !== undefined) out.relatives = !!req.relatives;
  return out;
}

export const updateTaxProperty = api(
  { expose: true, method: "PATCH", path: "/documents/tax/properties/:id", auth: true },
  async ({ id, ...req }: UpdateTaxPropertyRequest): Promise<{ properties: TaxProperty[] }> => {
    const { userId } = caller("documents.edit");
    await ownProperty(userId, id);
    const set = propertyChanges(req);
    if (Object.keys(set).length) await db.update(taxProperty).set(set).where(eq(taxProperty.id, id));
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
