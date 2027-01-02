/**
 * A farm, its fixed assets and its parcels proposed from the user's documents
 * (documentation/plans/steuer-landwirtschaft.md, "Proposals from documents").
 * Nothing is entered until the user takes it over; what they turn down is
 * remembered. Taking over names proposals by key: the values come from the
 * readings again, so what is stored is what was shown with its sources.
 */

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import {
  documentBusinessReading,
  documentCategories,
  documents,
  financeBusiness,
  financeBusinessAsset,
  financeBusinessDismissal,
  financeBusinessDocument,
  financeBusinessParcel,
  users,
  userSubjectPersons,
  type BusinessDocumentTarget,
} from "../db/schema";
import { DEFAULT_RATE } from "../finance/depreciation";
import { defaultBookingTag, defaultDocumentCategory, defaultEuerLines } from "../finance/euer";
import { FARM_YEAR_STARTS } from "../finance/fiscal-year";
import { requirePermission } from "../user/auth-handler";
import { businessSourceKind, FACTS_VERSION, isFarmCategory } from "./business-facts";
import { farmCategoryWhere, queueUnreadBusinessDocuments, unreadBusinessDocuments } from "./business-facts-job";
import {
  assetProposals,
  matchLand,
  parcelProposals,
  yearStartOf,
  type AssetProposal,
  type BusinessReading,
  type ParcelProposal,
  type ProposalSource,
} from "./business-proposals";
import { triggerWorkers } from "./scan-worker";
import { loadUserGroupIds, visibleDocumentsWhere } from "./visibility";

export interface FarmProposal {
  name: string;
  /** First month of the Wirtschaftsjahr. */
  fiscal_year_start: number;
  /** The document that prints the dates of the year; null: the legal default, July. */
  year_source: ProposalSource | null;
  /** The newest documents that speak for a farm. */
  sources: ProposalSource[];
  document_count: number;
}

export interface BusinessProposalsResponse {
  /** Proposed while the user keeps no farm; null otherwise, and without any document of one. */
  farm: FarmProposal | null;
  assets: AssetProposal[];
  parcels: ParcelProposal[];
  notes: string[];
  /** Documents still being read. */
  pending: number;
}

interface Viewer { userId: number }

function caller(change: boolean): Viewer {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, "documents.view");
  requirePermission(auth, "finance.view");
  if (change && !auth.permissions.includes("finance.admin")) requirePermission(auth, "finance.accounts.manage");
  return { userId: parseInt(auth.userID, 10) };
}

const ownFarms = (userId: number) => and(eq(financeBusiness.owner_user_id, userId), eq(financeBusiness.kind, "landwirtschaft"));
const toCents = (v: string | null) => (v === null ? null : Math.round(Number(v) * 100));
/** Starts the note that holds a parcel's value while no date makes it an asset. */
const VALUE_NOTE = "Wert laut Anlagenverzeichnis";
const fromCents = (c: number) => (c / 100).toFixed(2);

async function loadReadings(userId: number): Promise<BusinessReading[]> {
  const rows = await db
    .select({
      id: documents.id, title: documents.title, filename: documents.original_filename, doc_date: documents.doc_date,
      text: documents.extracted_text, category: documentCategories.slug, kind: documentBusinessReading.source_kind, facts: documentBusinessReading.facts,
    })
    .from(documentBusinessReading)
    .innerJoin(documents, eq(documents.id, documentBusinessReading.document_id))
    .leftJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .where(and(
      visibleDocumentsWhere(userId, await loadUserGroupIds(userId)),
      isNull(documents.tax_return_person_id),
      sql`${documentBusinessReading.source_kind} IS NOT NULL`,
    ));
  // A reading from before the category was corrected proposes nothing while the new one is due.
  return rows.flatMap((r) => {
    const kind = businessSourceKind(r.category, r.text ?? "");
    return kind !== null && kind === r.kind
      ? [{ document_id: r.id, title: r.title || r.filename, kind, doc_date: r.doc_date, farm: isFarmCategory(r.category), facts: r.facts }]
      : [];
  });
}

/** What speaks for a farm: documents in its categories, and those a parcel or an asset was read from. */
async function farmProposal(userId: number, readings: readonly BusinessReading[]): Promise<FarmProposal | null> {
  const filed = await db
    .select({ document_id: documents.id, title: documents.title, filename: documents.original_filename })
    .from(documents)
    .innerJoin(documentCategories, eq(documentCategories.id, documents.category_id))
    .where(and(visibleDocumentsWhere(userId, await loadUserGroupIds(userId)), isNull(documents.tax_return_person_id), farmCategoryWhere()))
    .orderBy(sql`${documents.doc_date} DESC NULLS LAST`, desc(documents.id));
  const sources = new Map<number, ProposalSource>(filed.map((d) => [d.document_id, { document_id: d.document_id, title: d.title || d.filename }]));
  for (const r of readings) {
    if (r.facts.assets.length || r.facts.parcels.length) sources.set(r.document_id, { document_id: r.document_id, title: r.title });
  }
  if (!sources.size) return null;
  const year = yearStartOf(readings);
  return { name: "Landwirtschaft", fiscal_year_start: year?.start ?? 7, year_source: year?.source ?? null, sources: [...sources.values()].slice(0, 5), document_count: sources.size };
}

export async function loadBusinessProposals(viewer: Viewer, businessId: number | null): Promise<BusinessProposalsResponse> {
  const { userId } = viewer;
  const farms = await db.select().from(financeBusiness).where(ownFarms(userId));
  const farm = businessId === null ? null : farms.find((f) => f.id === businessId);
  if (farm === undefined) throw APIError.notFound("Betrieb nicht gefunden");
  const ids = farms.map((f) => f.id);
  const [all, assets, parcels, dismissals, people, self, unread, links] = await Promise.all([
    loadReadings(userId),
    ids.length ? db.select().from(financeBusinessAsset).where(inArray(financeBusinessAsset.business_id, ids)) : [],
    ids.length ? db.select().from(financeBusinessParcel).where(inArray(financeBusinessParcel.business_id, ids)) : [],
    db.select().from(financeBusinessDismissal).where(eq(financeBusinessDismissal.user_id, userId)),
    db.select({ name: userSubjectPersons.full_name }).from(userSubjectPersons)
      .where(and(eq(userSubjectPersons.user_id, userId), inArray(userSubjectPersons.relation_kind, ["self", "spouse"]))),
    db.select({ name: users.name }).from(users).where(eq(users.id, userId)),
    unreadBusinessDocuments(userId),
    ids.length
      ? db.select({ document_id: financeBusinessDocument.document_id, business_id: financeBusinessDocument.business_id }).from(financeBusinessDocument).where(inArray(financeBusinessDocument.business_id, ids))
      : [],
  ]);
  // A document filed at another of the user's farms speaks for that one.
  const elsewhere = new Set(links.filter((l) => l.business_id !== businessId).map((l) => l.document_id));
  for (const l of links) if (l.business_id === businessId) elsewhere.delete(l.document_id);
  const readings = all.filter((r) => !elsewhere.has(r.document_id));
  const dismissed = new Set(dismissals.map((d) => `${d.kind}:${d.key}`));
  const today = new Date().toISOString().slice(0, 10);

  const found = parcelProposals(
    readings,
    // What lies at another farm counts as entered, but is not this farm's to fill in.
    parcels.map((p) => ({ ...p, annual_rent_cents: toCents(p.annual_rent), valued: p.asset_id !== null || !!p.notes?.includes(VALUE_NOTE) })),
    [...people, ...self].flatMap((p) => (p.name ? [p.name] : [])),
    dismissed,
    today,
  );
  const own = new Set(parcels.filter((p) => p.business_id === businessId).map((p) => p.id));
  const notes: string[] = [];
  if (found.rentedIn.length) notes.push(`Nicht vorgeschlagen, weil du dort selbst Pächter bist: ${found.rentedIn.map((s) => `„${s.title}“`).join(", ")}.`);
  // An older reading is done again: what it says about its length no longer holds.
  const cut = readings.filter((r) => r.facts.cut && r.facts.version === FACTS_VERSION);
  if (cut.length) notes.push(`Zu lang, um ganz gelesen zu werden: ${cut.map((r) => `„${r.title}“`).join(", ")}. Dort kann etwas fehlen.`);
  if (unread.failed.length) notes.push(`Konnte nicht gelesen werden: ${unread.failed.map((d) => `„${d.title}“`).join(", ")}. Beim nächsten Öffnen versucht die App es noch einmal.`);
  if (businessId === null && farms.length) notes.push("Du hast schon einen landwirtschaftlichen Betrieb. Öffne ihn, um Vorschläge dort zu übernehmen.");
  return {
    farm: farms.length ? null : await farmProposal(userId, readings),
    assets: assetProposals(
      readings,
      assets.map((a) => ({ name: a.name, acquisition_date: a.acquisition_date, cost_cents: toCents(a.acquisition_cost)! })),
      dismissed,
      farm?.small_business ?? null,
    ),
    parcels: found.proposals.filter((p) => p.parcel_id === null || own.has(p.parcel_id)),
    notes,
    pending: unread.pending,
  };
}

// -----------------------------------------------------------------------
// Endpoints
// -----------------------------------------------------------------------

/** The proposals for one farm, or, without `business`, for a farm that is not entered yet. */
export const getBusinessProposals = api(
  { expose: true, method: "GET", path: "/documents/tax/business-proposals", auth: true },
  async ({ business }: { business?: number }): Promise<BusinessProposalsResponse> => loadBusinessProposals(caller(false), business ?? null),
);

/** Queues the documents not read yet; the proposals follow as they are read. */
export const readBusinessDocuments = api(
  { expose: true, method: "POST", path: "/documents/tax/business-proposals", auth: true },
  async (): Promise<{ queued: number }> => {
    const { userId } = caller(true);
    const queued = await queueUnreadBusinessDocuments(userId);
    if (queued) triggerWorkers();
    return { queued };
  },
);

export interface TakeAsset {
  key: string;
  /** What no document prints, added by the user. */
  acquisition_date?: string;
  cost_cents?: number;
}

export interface TakeParcel {
  key: string;
  gemarkung?: string;
}

export interface TakeBusinessProposalsRequest {
  /** The farm they go to; null creates the proposed one. */
  business_id: number | null;
  name?: string;
  fiscal_year_start?: number;
  assets: TakeAsset[];
  parcels: TakeParcel[];
}

function pick<P extends { key: string }, T extends { key: string }>(wanted: readonly T[], proposed: readonly P[]): { take: T; proposal: P }[] {
  return [...new Map(wanted.map((w) => [w.key, w])).values()].map((take) => {
    const proposal = proposed.find((p) => p.key === take.key);
    if (!proposal) throw APIError.aborted("Die Vorschläge haben sich geändert. Bitte sieh sie noch einmal durch.");
    return { take, proposal };
  });
}

function validDate(v: string | undefined): string | null {
  if (v === undefined) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw APIError.invalidArgument("Das Anschaffungsdatum ist ungültig");
  return v;
}

/** Enters the chosen proposals, all or none, and links each to the documents it was read from. */
export const takeBusinessProposals = api(
  { expose: true, method: "POST", path: "/documents/tax/business-proposals/take", auth: true },
  async (req: TakeBusinessProposalsRequest): Promise<{ business_id: number; assets: number; parcels: number }> => {
    const viewer = caller(true);
    const current = await loadBusinessProposals(viewer, req.business_id);
    if (req.business_id === null && !current.farm) throw APIError.failedPrecondition("Es gibt keinen Betrieb vorzuschlagen");
    const assets = pick(req.assets, current.assets).map(({ take, proposal }) => {
      const date = proposal.acquisition_date ?? validDate(take.acquisition_date);
      const cents = proposal.cost_cents ?? take.cost_cents ?? null;
      if (date === null || cents === null || !Number.isInteger(cents) || cents <= 0) throw APIError.invalidArgument(`„${proposal.name}“ braucht Anschaffungsdatum und Anschaffungskosten`);
      return { proposal, date, cents };
    });
    const parcels = pick(req.parcels, current.parcels).map(({ take, proposal }) => {
      const gemarkung = proposal.gemarkung ?? take.gemarkung?.trim().slice(0, 200);
      if (!gemarkung) throw APIError.invalidArgument(`Flurstück ${proposal.flurstueck} braucht eine Gemarkung`);
      return { proposal, gemarkung };
    });
    const name = (req.name ?? "").trim();
    const start = req.fiscal_year_start ?? current.farm?.fiscal_year_start ?? 7;
    if (req.business_id === null && (!name || name.length > 200)) throw APIError.invalidArgument("Der Name des Betriebs fehlt");
    if (!FARM_YEAR_STARTS.includes(start)) throw APIError.invalidArgument("Dieses Wirtschaftsjahr gibt es nicht");

    return db.transaction(async (tx) => {
      let businessId = req.business_id;
      const links: { document_id: number; target_kind: BusinessDocumentTarget; target_id: number | null }[] = [];
      const link = (sources: readonly ProposalSource[], target_kind: BusinessDocumentTarget, target_id: number | null) => {
        for (const s of sources) links.push({ document_id: s.document_id, target_kind, target_id });
      };
      if (businessId === null) {
        const [row] = await tx.insert(financeBusiness).values({
          owner_user_id: viewer.userId, name, kind: "landwirtschaft", tax_section: "anlage-l", fiscal_year_start: start,
          booking_tag: defaultBookingTag("landwirtschaft"), document_category: defaultDocumentCategory("landwirtschaft"), euer_lines: defaultEuerLines("landwirtschaft"),
        }).returning({ id: financeBusiness.id });
        businessId = row!.id;
      }
      for (const { proposal: p, date, cents } of assets) {
        const [row] = await tx.insert(financeBusinessAsset).values({
          business_id: businessId, name: p.name, kind: p.kind, acquisition_date: date, acquisition_cost: fromCents(cents),
          afa_rate_pct: p.rate_bp === null ? DEFAULT_RATE[p.kind] : (p.rate_bp / 100).toFixed(3),
          disposal_date: p.disposal_date !== null && p.disposal_date >= date ? p.disposal_date : null,
        }).returning({ id: financeBusinessAsset.id });
        link(p.sources, "asset", row!.id);
      }
      const landEntered = await tx.select({ id: financeBusinessAsset.id, name: financeBusinessAsset.name, cost: financeBusinessAsset.acquisition_cost }).from(financeBusinessAsset)
        .where(and(eq(financeBusinessAsset.business_id, businessId), eq(financeBusinessAsset.kind, "flaeche"),
          sql`NOT EXISTS (SELECT 1 FROM finance_business_parcel p WHERE p.asset_id = ${financeBusinessAsset.id})`));
      const known = matchLand(parcels.map((x) => x.proposal).filter((p) => p.parcel_id === null || p.value_cents !== null), landEntered.map((a) => ({ ...a, cost_cents: toCents(a.cost)! })));
      for (const { proposal: p, gemarkung } of parcels) {
        const found = { lessee: p.lessee, lease_from: p.lease_from, lease_to: p.lease_to, annual_rent: p.annual_rent_cents === null ? null : fromCents(p.annual_rent_cents), flur: p.flur, area_m2: p.area_m2 };
        const value: { asset_id?: number; notes?: string } = {};
        const land = known.get(p.key);
        if (typeof land === "number") {
          value.asset_id = land;
          link(p.sources, "asset", land);
        } else if (p.value_cents !== null && p.acquisition_date !== null && land !== "unclear") {
          const [created] = await tx.insert(financeBusinessAsset).values({
            business_id: businessId, name: `Grund und Boden ${gemarkung}, Flst. ${p.flurstueck}`, kind: "flaeche",
            acquisition_date: p.acquisition_date, acquisition_cost: fromCents(p.value_cents), afa_rate_pct: DEFAULT_RATE.flaeche,
          }).returning({ id: financeBusinessAsset.id });
          value.asset_id = created!.id;
          link(p.sources, "asset", created!.id);
        } else if (p.value_cents !== null) {
          const [entered] = p.parcel_id === null ? [] : await tx.select({ notes: financeBusinessParcel.notes }).from(financeBusinessParcel).where(eq(financeBusinessParcel.id, p.parcel_id));
          const amount = (p.value_cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          value.notes = [entered?.notes, `${VALUE_NOTE}: ${amount} €`].filter(Boolean).join("\n");
        }
        if (p.parcel_id !== null) {
          const filled = Object.fromEntries(Object.entries(found).filter(([, v]) => v !== null));
          await tx.update(financeBusinessParcel).set({ ...filled, ...value, updated_at: new Date().toISOString() }).where(eq(financeBusinessParcel.id, p.parcel_id));
          link(p.sources, "parcel", p.parcel_id);
        } else {
          const [row] = await tx.insert(financeBusinessParcel).values({ business_id: businessId, gemarkung, flurstueck: p.flurstueck, usage: p.usage ?? "sonstiges", ...found, ...value })
            .returning({ id: financeBusinessParcel.id });
          link(p.sources, "parcel", row!.id);
        }
      }
      const have = new Set((await tx.select().from(financeBusinessDocument).where(eq(financeBusinessDocument.business_id, businessId)))
        .map((l) => `${l.document_id}:${l.target_kind}:${l.target_id}`));
      const fresh = links.filter((l) => !have.has(`${l.document_id}:${l.target_kind}:${l.target_id}`));
      if (fresh.length) await tx.insert(financeBusinessDocument).values(fresh.map((l) => ({ business_id: businessId!, ...l })));
      return { business_id: businessId, assets: assets.length, parcels: parcels.length };
    });
  },
);

export interface DismissBusinessProposalRequest {
  kind: "asset" | "parcel";
  key: string;
}

/** Turned down: not proposed again. */
export const dismissBusinessProposal = api(
  { expose: true, method: "POST", path: "/documents/tax/business-proposals/dismiss", auth: true },
  async ({ kind, key }: DismissBusinessProposalRequest): Promise<{ ok: boolean }> => {
    const { userId } = caller(true);
    if (!key || key.length > 300) throw APIError.invalidArgument("Unbekannter Vorschlag");
    await db.insert(financeBusinessDismissal).values({ user_id: userId, kind, key }).onConflictDoNothing();
    return { ok: true };
  },
);
