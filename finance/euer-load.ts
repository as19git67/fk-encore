/**
 * The EÜR of a business from the database: its assets' AfA and the bookings
 * of the Wirtschaftsjahr that carry its tag, on accounts the viewer may read.
 * Used by the business page and by the tax return's form values, which need
 * it without a request of their own (documentation/plans/steuer-landwirtschaft.md).
 */

import { asc, eq, sql } from "drizzle-orm";
import db from "../db/database";
import { financeBusiness, financeBusinessAsset } from "../db/schema";
import { buildEuer, type EuerBooking, type EuerReport } from "./euer";
import { depreciationOfFiscalYear, fiscalPeriod, fiscalYearOf } from "./fiscal-year";

export interface FinanceViewer {
  userId: number;
  financeAdmin: boolean;
}

export type BusinessRow = typeof financeBusiness.$inferSelect;

/** The bookings of the period carrying the business's tag, with every tag they carry. */
export async function businessBookings(viewer: FinanceViewer, tag: string | null, from: string, to: string): Promise<EuerBooking[]> {
  if (!tag) return [];
  const access = viewer.financeAdmin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${viewer.userId})`;
  const res = await db.execute<{ id: string; booking_date: string; counterparty: string | null; purpose: string | null; amount: string; is_tax_relevant: boolean; tags: string[] }>(sql`
    SELECT t.id, t.booking_date::date::text AS booking_date, t.counterparty, t.purpose, t.amount::text AS amount, t.is_tax_relevant,
           (SELECT array_agg(DISTINCT g.name) FROM finance_tag_transaction tt JOIN finance_tag g ON g.id = tt.tag_id WHERE tt.transaction_id = t.id) AS tags
      FROM finance_transaction t
     WHERE EXISTS (SELECT 1 FROM finance_tag_transaction tt JOIN finance_tag g ON g.id = tt.tag_id WHERE tt.transaction_id = t.id AND g.name = ${tag})
       AND t.booking_date >= ${from} AND t.booking_date < ${to}::date + 1
       AND ${access}
     ORDER BY t.booking_date, t.id`);
  return res.rows.map((r) => ({ ...r, id: Number(r.id), tags: r.tags ?? [] }));
}

/** The EÜR of the Wirtschaftsjahr that begins in `year`; `today` decides whether it is still running. */
export async function loadEuer(viewer: FinanceViewer, row: BusinessRow, year: number, today: string): Promise<EuerReport> {
  const start = row.fiscal_year_start;
  const period = fiscalPeriod(year, start);
  const [assets, bookings] = await Promise.all([
    db.select().from(financeBusinessAsset).where(eq(financeBusinessAsset.business_id, row.id)).orderBy(asc(financeBusinessAsset.id)),
    businessBookings(viewer, row.booking_tag, period.from, period.to),
  ]);
  const afa = assets
    .map((a) => ({ asset_id: a.id, name: a.name, kind: a.kind as string, afa: Math.round(Number(depreciationOfFiscalYear(a, year, start).afa) * 100) }))
    .filter((a) => a.afa !== 0);
  const disposed = assets.filter((a) => a.disposal_date && fiscalYearOf(a.disposal_date, start) === year).map((a) => a.name);
  return buildEuer({
    year, business: row.name, tag: row.booking_tag, lines: row.euer_lines, bookings, afa,
    period, kind: row.kind, smallBusiness: row.small_business, disposed, today,
  });
}
