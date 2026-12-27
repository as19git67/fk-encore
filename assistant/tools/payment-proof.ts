/**
 * Payment proofs of a tax year (documentation/plans/zahlungsnachweis.md):
 * which Belege that need a payment have none, what else would weaken the
 * proof (other year, cash, an unsplit collective transfer), and which
 * tax-relevant bookings have no Beleg. The Umsatznachweis itself is a PDF
 * on the document page and in the worksheet; the tool only points there.
 */

import { finance } from "~encore/clients";
import { int } from "../format";
import type { ToolSpec } from "../types";

const eur = (c: number) => `${(Math.abs(c) / 100).toFixed(2)} EUR`;

interface Hint { kind: string; serious: boolean; text: string }
interface GapDocument {
  document_id: number;
  title: string;
  evidence_kind_name: string | null;
  payment: "required" | "useful";
  paid_cents: number;
  expected_cents: number | null;
  hints: Hint[];
  suggestions: { suggestion_id: number; transaction_id: number; booking_date: string; amount: string; counterparty: string | null }[];
}
interface GapBooking { transaction_id: number; booking_date: string; amount: string; counterparty: string | null; purpose: string | null; account_label: string }
export interface Gaps { year: number; documents_total: number; documents_ok: number; documents: GapDocument[]; bookings: GapBooking[]; unread: number }

/** The gaps as the model reads them: every Beleg and booking with its hint, nothing to judge. */
export function paymentProofsText(g: Gaps): string {
  const out = [`Payment proofs ${g.year}: ${g.documents_ok} of ${g.documents_total} Belege that need or should show a payment are covered by linked bookings of the year.`];
  if (g.unread) out.push(`${g.unread} Beleg(e) not read yet: whether they need a payment is unknown.`);
  if (g.documents.length) {
    out.push("\n== Belege with a gap ==");
    for (const d of g.documents) {
      const head = [
        `document ${d.document_id} "${d.title}"`,
        d.evidence_kind_name ?? "",
        d.payment === "required" ? "payment to an account required by law" : "payment useful as proof",
        d.expected_cents !== null ? `amount on the Beleg ${eur(d.expected_cents)}` : "",
        d.paid_cents ? `paid in ${g.year} ${eur(d.paid_cents)}` : "no payment in the year",
      ].filter(Boolean);
      out.push(`  ${head.join("; ")}`);
      for (const h of d.hints) out.push(`    - ${h.serious ? "[serious] " : ""}${h.text}`);
      for (const s of d.suggestions) out.push(`    candidate booking ${s.transaction_id}: ${s.booking_date} ${s.counterparty ?? ""} ${s.amount} EUR (link it on the Steuer page or the document)`);
    }
  }
  if (g.bookings.length) {
    out.push("\n== Tax-relevant bookings without a Beleg ==");
    for (const b of g.bookings) out.push(`  booking ${b.transaction_id}: ${b.booking_date} ${b.counterparty ?? b.purpose ?? ""} ${b.amount} EUR (${b.account_label})`);
  }
  if (!g.documents.length && !g.bookings.length) out.push("Nothing is missing.");
  out.push("\nThe Umsatznachweis (PDF of the bookings with their sum) is on each document page under the linked bookings and per value in the worksheet (\"Umsatznachweis\"). Repeat the hints above; never decide yourself whether the Finanzamt accepts a payment.");
  return out.join("\n");
}

export const paymentProofs: ToolSpec = {
  name: "payment_proofs",
  kind: "read",
  summary: "Whether the Belege of a tax year are backed by payments: for Handwerker, haushaltsnahe Dienstleistungen and Kinderbetreuung a payment to an account is required, for donations, church tax, medical costs and school fees it is useful proof. Lists the Belege without a matching booking of the year (with candidate bookings), payments in another year, in cash or by an unsplit collective transfer, and tax-relevant bookings without a Beleg. Use it for 'Zahlungsnachweis', 'Umsatznachweis', 'kann ich die Zahlung belegen', 'fehlen Belege für die Steuer'.",
  permissions: ["module.finance", "finance.view", "documents.view"],
  source: "hand",
  parameters: {
    type: "object",
    properties: { year: { type: "integer", description: "the tax year (default: last year)" } },
  },
  async run(args) {
    const year = int(args.year, { min: 2000, max: 2100 }) ?? new Date().getFullYear() - 1;
    const gaps = (await finance.getPaymentProofGaps({ year })) as unknown as Gaps;
    return {
      text: paymentProofsText(gaps),
      digest: `[earlier result of payment_proofs: ${year}, ${gaps.documents_ok}/${gaps.documents_total} Belege covered, ${gaps.documents.length} with a gap, ${gaps.bookings.length} booking(s) without a Beleg]`,
      rowCount: gaps.documents.length + gaps.bookings.length,
    };
  },
};

export const PAYMENT_PROOF_TOOLS: ToolSpec[] = [paymentProofs];
