/**
 * The farm's Belege against its bookings (documentation/plans/
 * steuer-landwirtschaft.md): the EÜR counts what was paid, so a Beleg adds
 * nothing to it — but one without a booking says that something is missing,
 * and a booking of another amount that one of the two is wrong.
 *
 * A Beleg belongs to the business it is linked to, or to the user's only
 * farm; with several farms an unlinked one is counted, never guessed.
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { documentTaxReading, documentTaxValue, documents, financeBusiness, financeBusinessDocument } from "../db/schema";
import { EVIDENCE_KINDS, findEvidenceKind } from "../documents/tax-evidence-kinds";
import { loadUserGroupIds, visibleDocumentsWhere } from "../documents/visibility";
import type { EuerBooking } from "./euer";
import { businessBookings, type BusinessRow, type FinanceViewer } from "./euer-load";
import { fiscalPeriod } from "./fiscal-year";
import { linkedBookings } from "./payment-proof";

/** The kinds read for a farm, whose amounts are compared and never entered. */
export const FARM_KINDS = EVIDENCE_KINDS.filter((k) => k.sections.every((s) => s === "anlage-l" || s === "betriebsausgaben-l"));
const FARM_KIND_KEYS = FARM_KINDS.map((k) => k.key);

/** The field of a kind that a booking should show; the others are private or for information. */
const COMPARED = new Set(FARM_KINDS.map((k) => `${k.key}|${k.fields[0]!.key}`));

/** A contract says what comes in every year until it ends. */
const STANDING = "pachtvertrag_flaechen";

export interface BelegMatch {
  /** `booked`: the whole amount; `partly`: some instalments, or another amount on the linked bookings; `open`: nothing found. */
  state: "booked" | "partly" | "open";
  /** Cents found, without sign. */
  booked_cents: number;
  booking_ids: number[];
}

/**
 * Finds the bookings a Beleg's amount is paid by: the linked ones as they
 * are, else one booking of the amount, else 2, 4 or 12 equal instalments.
 * `used` keeps one booking from answering for two Belege.
 */
export function matchBookings(cents: number, direction: "income" | "expense", linked: readonly { id: number; cents: number }[], bookings: readonly EuerBooking[], used: Set<number>): BelegMatch {
  if (linked.length) {
    const sum = Math.abs(linked.reduce((s, b) => s + b.cents, 0));
    for (const b of linked) used.add(b.id);
    return { state: Math.abs(sum - cents) <= 1 ? "booked" : "partly", booked_cents: sum, booking_ids: linked.map((b) => b.id) };
  }
  const free = bookings.flatMap((b) => {
    const c = Math.round(Number(b.amount) * 100) * (direction === "income" ? 1 : -1);
    return c > 0 && !used.has(b.id) ? [{ id: b.id, cents: c }] : [];
  });
  for (const parts of [1, 2, 4, 12]) {
    const rate = cents / parts;
    const hits = free.filter((b) => Math.abs(b.cents - rate) <= 1).slice(0, parts);
    // One payment of a twelfth may be anything; of a quarter or half it is an instalment.
    if (!hits.length || (parts === 12 && hits.length < 3)) continue;
    for (const h of hits) used.add(h.id);
    return { state: hits.length === parts ? "booked" : "partly", booked_cents: hits.reduce((s, h) => s + h.cents, 0), booking_ids: hits.map((h) => h.id) };
  }
  return { state: "open", booked_cents: 0, booking_ids: [] };
}

export interface BusinessBeleg extends BelegMatch {
  document_id: number;
  title: string;
  doc_date: string | null;
  kind_name: string;
  label: string;
  direction: "income" | "expense";
  /** As read off the Beleg, in cents. */
  cents: number;
  /** The user confirmed or corrected the value. */
  checked: boolean;
}

export interface BusinessBelegeView {
  year: number;
  belege: BusinessBeleg[];
  /** Belege of the period that could belong to any of several farms. */
  unassigned: number;
}

export async function loadBusinessBelege(viewer: FinanceViewer, business: BusinessRow, year: number): Promise<BusinessBelegeView> {
  if (business.kind !== "landwirtschaft") return { year, belege: [], unassigned: 0 };
  const period = fiscalPeriod(year, business.fiscal_year_start);
  const groupIds = await loadUserGroupIds(viewer.userId);
  const rows = (await db
    .select({
      document_id: documentTaxValue.document_id, kind: documentTaxValue.evidence_kind, field: documentTaxValue.field_key, value: documentTaxValue.value,
      status: documentTaxValue.status, title: documents.title, filename: documents.original_filename, doc_date: documents.doc_date,
    })
    .from(documentTaxValue)
    .innerJoin(documents, eq(documents.id, documentTaxValue.document_id))
    .innerJoin(documentTaxReading, and(eq(documentTaxReading.document_id, documentTaxValue.document_id), eq(documentTaxReading.evidence_kind, documentTaxValue.evidence_kind)))
    .where(and(
      inArray(documentTaxValue.evidence_kind, FARM_KIND_KEYS),
      sql`${documentTaxValue.status} <> 'rejected'`,
      eq(documents.tax_role, "beleg"),
      visibleDocumentsWhere(viewer.userId, groupIds),
      // The date decides the Wirtschaftsjahr; only an undated Beleg goes by its tax year.
      sql`CASE WHEN ${documents.doc_date} IS NULL THEN ${documentTaxValue.tax_year} = ${year}
               WHEN ${documentTaxValue.evidence_kind} = ${STANDING} THEN ${documents.doc_date} <= ${period.to}
               ELSE ${documents.doc_date} BETWEEN ${period.from} AND ${period.to} END`,
    ))
    .orderBy(documents.doc_date, documentTaxValue.document_id)
  ).filter((r) => COMPARED.has(`${r.kind}|${r.field}`) && Number(r.value) > 0);
  if (!rows.length) return { year, belege: [], unassigned: 0 };

  const docIds = [...new Set(rows.map((r) => r.document_id))];
  const [links, farms] = await Promise.all([
    db.select({ document_id: financeBusinessDocument.document_id, business_id: financeBusinessDocument.business_id })
      .from(financeBusinessDocument).where(inArray(financeBusinessDocument.document_id, docIds)),
    db.select({ id: financeBusiness.id }).from(financeBusiness)
      .where(and(eq(financeBusiness.owner_user_id, business.owner_user_id), eq(financeBusiness.kind, "landwirtschaft"))),
  ]);
  const ownersOf = (id: number) => links.filter((l) => l.document_id === id).map((l) => l.business_id);
  const mine = rows.filter((r) => {
    const owners = ownersOf(r.document_id);
    return owners.length ? owners.includes(business.id) : farms.length === 1;
  });
  const unassigned = farms.length > 1 ? docIds.filter((id) => !ownersOf(id).length).length : 0;

  const [bookings, linked] = await Promise.all([
    businessBookings(viewer, business.booking_tag, period.from, period.to),
    linkedBookings(viewer, mine.map((r) => r.document_id)),
  ]);
  const inPeriod = (date: string) => date.slice(0, 10) >= period.from && date.slice(0, 10) <= period.to;
  const used = new Set<number>();
  // Linked bookings answer for their own Beleg before any amount is compared.
  const linksOf = new Map(mine.map((r) => [r.document_id, linked
    .filter((l) => l.document_id === r.document_id && inPeriod(l.booking_date))
    .map((l) => ({ id: l.transaction_id, cents: l.share_cents === null ? l.amount_cents : Math.sign(l.amount_cents) * l.share_cents }))]));
  for (const list of linksOf.values()) for (const l of list) used.add(l.id);

  const belege = mine.map((r): BusinessBeleg => {
    const kind = findEvidenceKind(r.kind)!;
    const direction = kind.sections.includes("anlage-l") ? "income" as const : "expense" as const;
    return {
      document_id: r.document_id, title: r.title ?? r.filename, doc_date: r.doc_date?.slice(0, 10) ?? null, kind_name: kind.name,
      label: kind.fields[0]!.label, direction, cents: Number(r.value), checked: r.status !== "read",
      ...matchBookings(Number(r.value), direction, linksOf.get(r.document_id) ?? [], bookings, used),
    };
  });
  return { year, belege, unassigned };
}
