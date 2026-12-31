/**
 * Proposals for the details of rented properties from the user's documents
 * (documentation/plans/steuer-vermietung.md, stage 4). Nothing is stored on
 * a property until the user accepts it; what they turn down is remembered.
 */

import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import {
  documentCategories,
  documentPropertyReading,
  documentTaxProperty,
  documents,
  taxProperty,
  taxPropertyDismissal,
  userSubjectPersons,
} from "../db/schema";
import { requirePermission } from "../user/auth-handler";
import { readingFitsCategory, type PropertySourceKind } from "./property-facts";
import { pendingPropertyDocuments, queueUnreadPropertyDocuments } from "./property-facts-job";
import {
  proposalsFor,
  readingsFor,
  rentAmounts,
  rentTags,
  tagsValue,
  type AddressChoice,
  type IncomingBooking,
  type Proposal,
  type ProposalField,
  type Reading,
} from "./property-proposals";
import { triggerWorkers } from "./scan-worker";
import { propertyChanges, propertyRecords, type PropertyRecord, type UpdateTaxPropertyRequest } from "./tax-properties";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

export interface PropertyProposals {
  property_id: number;
  name: string;
  proposals: Proposal[];
  /** Addresses to choose from first, when it is open which one this property is. */
  addresses: AddressChoice[];
  notes: string[];
}

export interface PropertyProposalsResponse {
  properties: PropertyProposals[];
  /** Documents still being read. */
  pending: number;
}

interface Viewer {
  userId: number;
  /** Null: the caller may not read bookings. */
  finance: { admin: boolean } | null;
}

function caller(permission: "documents.view" | "documents.edit"): Viewer {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  return {
    userId: parseInt(auth.userID, 10),
    finance: auth.permissions.includes("finance.view") ? { admin: auth.permissions.includes("finance.admin") } : null,
  };
}

async function loadReadings(userId: number): Promise<Reading[]> {
  const rows = await db
    .select({
      id: documents.id,
      title: documents.title,
      filename: documents.original_filename,
      doc_date: documents.doc_date,
      kind: documentPropertyReading.source_kind,
      tax_year: documentPropertyReading.tax_year,
      facts: documentPropertyReading.facts,
      assigned: documentTaxProperty.property_id,
      category: documentCategories.slug,
    })
    .from(documentPropertyReading)
    .innerJoin(documents, eq(documents.id, documentPropertyReading.document_id))
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .leftJoin(documentTaxProperty, eq(documentTaxProperty.document_id, documents.id))
    .where(and(
      visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
      isNull(documents.tax_return_person_id),
      sql`${documentPropertyReading.source_kind} IS NOT NULL`,
    ));
  // A reading from before the category was corrected proposes nothing while the new one is due.
  return rows.filter((r) => readingFitsCategory(r.kind!, r.category)).flatMap((r) => r.facts.map((facts): Reading => ({
    document_id: r.id,
    title: r.title || r.filename,
    kind: r.kind as PropertySourceKind,
    tax_year: r.tax_year,
    doc_date: r.doc_date,
    assigned: r.assigned,
    facts,
  })));
}

/** What came in within two years, on accounts the caller may read. */
async function incomingBookings(viewer: { userId: number; admin: boolean }): Promise<IncomingBooking[]> {
  const access = viewer.admin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${viewer.userId})`;
  const res = await db.execute<{ id: string; month: string; cents: string; text: string; tags: string[] }>(sql`
    SELECT t.id, to_char(t.booking_date, 'YYYY-MM') AS month, ROUND(t.amount * 100)::bigint AS cents,
           concat_ws(' ', t.counterparty, t.originator_name, t.purpose) AS text,
           COALESCE(array_agg(g.name) FILTER (WHERE g.name IS NOT NULL), '{}') AS tags
      FROM finance_transaction t
      LEFT JOIN finance_tag_transaction tt ON tt.transaction_id = t.id
      LEFT JOIN finance_tag g ON g.id = tt.tag_id
     WHERE t.amount > 0
       AND t.booking_date >= now() - interval '2 years'
       AND ${access}
     GROUP BY t.id`);
  return res.rows.map((r) => ({ id: Number(r.id), month: r.month, cents: Number(r.cents), text: r.text, tags: r.tags }));
}

const suggestedText = (list: readonly Proposal[], field: ProposalField): string | null =>
  list.find((p) => p.field === field)?.suggested ?? null;

function addRentTags(
  p: PropertyRecord,
  all: readonly PropertyRecord[],
  readings: readonly Reading[],
  bookings: readonly IncomingBooking[],
  out: PropertyProposals,
  dismissed: ReadonlySet<string>,
): void {
  if (p.booking_tags.length) return;
  const lower = (tags: readonly string[]) => tags.map((t) => t.toLowerCase());
  // "Miete" may stand at several properties; a set that would take in another property's rent may not.
  const others = all.filter((o) => o.id !== p.id && o.booking_tags.length).map((o) => new Set(lower(o.booking_tags)));
  const found = rentTags(bookings, {
    free: (tags) => !dismissed.has(`booking_tags:${tagsValue(tags)}`) && !others.some((o) => lower(tags).every((t) => o.has(t))),
    amounts: rentAmounts(p, readings),
    tenants: readings.flatMap((r) => (r.facts.tenant ? [r.facts.tenant] : [])),
    street: p.street ?? suggestedText(out.proposals, "street"),
    name: p.name,
    only: all.length === 1,
  });
  if (found.options.length) {
    out.proposals.push({ field: "booking_tags", options: found.options, suggested: found.suggested });
  } else if (found.months) {
    out.notes.push(`Mieteingänge in ${found.months} Monaten gefunden, aber ohne gemeinsamen Tag. Gib ihnen in der Buchungsliste einen oder mehrere Tags, dann werden sie hier vorgeschlagen.`);
  }
}

/** The proposals of every property; `choice` settles the address of one of them. */
export async function loadPropertyProposals(viewer: Viewer, choice: { propertyId: number; key: string } | null = null): Promise<PropertyProposalsResponse> {
  const { userId } = viewer;
  const properties = await propertyRecords(userId);
  if (!properties.length) return { properties: [], pending: 0 };
  const [readings, relatives, dismissals, pending, bookings] = await Promise.all([
    loadReadings(userId),
    db.select({ name: userSubjectPersons.full_name }).from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, userId), ne(userSubjectPersons.relation_kind, "self"))),
    db.select().from(taxPropertyDismissal).where(inArray(taxPropertyDismissal.property_id, properties.map((p) => p.id))),
    pendingPropertyDocuments(userId),
    viewer.finance && properties.some((p) => !p.booking_tags.length)
      ? incomingBookings({ userId, admin: viewer.finance.admin })
      : [],
  ]);
  const out: PropertyProposals[] = [];
  for (const p of properties) {
    const dismissed = new Set(dismissals.filter((d) => d.property_id === p.id).map((d) => `${d.field}:${d.value}`));
    const mine = readingsFor(p, properties, readings, choice?.propertyId === p.id ? choice.key : null);
    const entry: PropertyProposals = {
      property_id: p.id,
      name: p.name,
      proposals: proposalsFor(p, mine.readings, relatives.map((r) => r.name), dismissed),
      addresses: mine.choices,
      notes: [],
    };
    addRentTags(p, properties, mine.readings, bookings, entry, dismissed);
    out.push(entry);
  }
  return { properties: out, pending };
}

// -----------------------------------------------------------------------
// Endpoints
// -----------------------------------------------------------------------

export interface PropertyProposalsQuery {
  /** The property an address was chosen for, with the address's key. */
  property_id?: Query<number>;
  address?: Query<string>;
}

export const getPropertyProposals = api(
  { expose: true, method: "GET", path: "/documents/tax/property-proposals", auth: true },
  async ({ property_id, address }: PropertyProposalsQuery): Promise<PropertyProposalsResponse> =>
    loadPropertyProposals(caller("documents.view"), property_id && address ? { propertyId: property_id, key: address } : null),
);

/** Queues the documents not read yet or read as another kind; the proposals follow as they are read. */
export const readPropertyDocuments = api(
  { expose: true, method: "POST", path: "/documents/tax/property-proposals", auth: true },
  async (): Promise<{ queued: number }> => {
    const { userId } = caller("documents.edit");
    const queued = await queueUnreadPropertyDocuments(userId);
    if (queued) triggerWorkers();
    return { queued };
  },
);

export interface ProposalChoice {
  field: string;
  value: string;
}

export interface AnswerPropertyProposalsRequest {
  id: number;
  accept: ProposalChoice[];
  /** Turned down: not proposed again. */
  dismiss: ProposalChoice[];
}

const TEXT_FIELDS = ["street", "postal_city", "acquired_on"];
const NUMBER_FIELDS = ["completed_year", "building_cost_cents", "afa_rate_bp", "rent_cold_cents", "rent_utilities_cents"];

function tagList(value: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === "string")) throw APIError.invalidArgument("Tags sind ungültig");
  return raw;
}

/** The accepted values as a change of the property; checked like one typed by hand. */
export function acceptedChanges(accept: readonly ProposalChoice[]): Omit<UpdateTaxPropertyRequest, "id"> {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const { field, value } of accept) {
    if (TEXT_FIELDS.includes(field)) out[field] = value;
    else if (NUMBER_FIELDS.includes(field)) out[field] = Number(value);
    else if (field === "booking_tags") out[field] = tagList(value);
    else if (field === "relatives") out[field] = value === "true";
    else throw APIError.invalidArgument(`Unbekanntes Feld: ${field}`);
  }
  return out;
}

export const answerPropertyProposals = api(
  { expose: true, method: "POST", path: "/documents/tax/property-proposals/:id", auth: true },
  async ({ id, accept, dismiss }: AnswerPropertyProposalsRequest): Promise<PropertyProposalsResponse> => {
    const viewer = caller("documents.edit");
    const [own] = await db.select({ id: taxProperty.id }).from(taxProperty)
      .where(and(eq(taxProperty.id, id), eq(taxProperty.user_id, viewer.userId)));
    if (!own) throw APIError.notFound("Objekt nicht gefunden");
    const set = propertyChanges(acceptedChanges(accept));
    acceptedChanges(dismiss); // refuses unknown fields
    await db.transaction(async (tx) => {
      if (Object.keys(set).length) await tx.update(taxProperty).set(set).where(eq(taxProperty.id, id));
      if (dismiss.length) {
        await tx.insert(taxPropertyDismissal)
          .values(dismiss.map((d) => ({ property_id: id, field: d.field, value: d.value.slice(0, 200) })))
          .onConflictDoNothing();
      }
    });
    return loadPropertyProposals(viewer);
  },
);
