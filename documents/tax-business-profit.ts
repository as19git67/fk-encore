/**
 * The farms' profit on the Anlage L (documentation/plans/
 * steuer-landwirtschaft.md): of each Wirtschaftsjahr that touches the
 * calendar year, the part that falls on it — the year begun before in one
 * line, the year begun in it in the next. A farm on the calendar year goes
 * into the first line, as the form prints it.
 *
 * Never added to a Beleg: the profit comes from the bookings and the asset
 * register, the Belege are only compared with them on the business page.
 */

import { and, asc, eq } from "drizzle-orm";
import db from "../db/database";
import { financeBusiness } from "../db/schema";
import type { EuerReport } from "../finance/euer";
import { loadEuer, type BusinessRow, type FinanceViewer } from "../finance/euer-load";
import { calendarShares } from "../finance/fiscal-year";

export interface BusinessShare {
  formKey: "l.gewinn_wj_vorjahr" | "l.gewinn_wj_laufend";
  owner: "self" | "spouse";
  business_id: number;
  /** The Wirtschaftsjahr the share is of, by its first year: the page opens on it. */
  year: number;
  cents: number;
  /** How the share came about: "Musterhof: 6/12 von 1.200,00 € Gewinn 2024/2025". */
  label: string;
  notes: string[];
}

const eur = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

type Farm = Pick<BusinessRow, "id" | "name" | "fiscal_year_start" | "operator">;

/** What one farm adds to the Anlage L of `year`; `before` and `current` are its EÜR of the two Wirtschaftsjahre. */
export function businessShares(farm: Farm, before: EuerReport | null, current: EuerReport, joint: boolean): BusinessShare[] {
  const out: BusinessShare[] = [];
  const add = (line: BusinessShare["formKey"], r: EuerReport, share: number, months: number) => {
    // Nothing booked and nothing written off: no figure, rather than a zero.
    if (months === 0 || (r.booking_count === 0 && r.afa.sum === 0)) return;
    // The form's first line takes the calendar year too: "Gewinn 2025 / 2026 (2026)".
    const formKey = months === 12 ? "l.gewinn_wj_vorjahr" : line;
    const notes: string[] = [];
    if (r.provisional) notes.push(`${farm.name}: Das Wirtschaftsjahr ${r.label} läuft noch, der Gewinn ist vorläufig.`);
    if (r.booking_count === 0) notes.push(`${farm.name}: Für ${r.label} ist nichts gebucht, der Betrag ist nur die AfA.`);
    if (farm.operator !== "self" && !joint) notes.push(`${farm.name} ist beim Betreiber auf ${farm.operator === "spouse" ? "den Ehegatten" : "beide Ehegatten"} eingestellt, die Erklärung ist aber eine Einzelveranlagung.`);
    const base = `${farm.name}: ${months === 12 ? "" : `${months}/12 von `}${eur.format(Math.abs(r.result) / 100)} ${r.result < 0 ? "Verlust" : "Gewinn"} ${r.label}`;
    const part = (owner: "self" | "spouse", cents: number, half: boolean) =>
      out.push({ formKey, owner, business_id: farm.id, year: r.year, cents, label: half ? `${base}, davon die Hälfte` : base, notes });
    if (farm.operator === "joint") {
      const own = Math.round(share / 2);
      part("self", own, true);
      if (joint) part("spouse", share - own, true);
    } else if (farm.operator === "self") part("self", share, false);
    else if (joint) part("spouse", share, false);
  };
  if (before) {
    const s = calendarShares(before.result, farm.fiscal_year_start);
    add("l.gewinn_wj_vorjahr", before, s.ending, s.months.ending);
  }
  const s = calendarShares(current.result, farm.fiscal_year_start);
  add("l.gewinn_wj_laufend", current, s.beginning, s.months.beginning);
  return out;
}

/** The user's own farms that file under the Anlage L; what an admin may see of others is not their return. */
export async function ownFarms(userId: number): Promise<BusinessRow[]> {
  return db.select().from(financeBusiness)
    .where(and(eq(financeBusiness.owner_user_id, userId), eq(financeBusiness.kind, "landwirtschaft"), eq(financeBusiness.tax_section, "anlage-l")))
    .orderBy(asc(financeBusiness.id));
}

export async function farmShares(viewer: FinanceViewer, year: number, joint: boolean, today: string): Promise<BusinessShare[]> {
  const out: BusinessShare[] = [];
  for (const farm of await ownFarms(viewer.userId)) {
    const [before, current] = await Promise.all([
      farm.fiscal_year_start === 1 ? null : loadEuer(viewer, farm, year - 1, today),
      loadEuer(viewer, farm, year, today),
    ]);
    out.push(...businessShares(farm, before, current, joint));
  }
  return out;
}
