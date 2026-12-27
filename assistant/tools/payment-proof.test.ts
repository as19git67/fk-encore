import { describe, expect, it } from "vitest";
import { paymentProofsText, type Gaps } from "./payment-proof";

describe("paymentProofsText", () => {
  it("prints every gap with its hints and candidate bookings", () => {
    const gaps: Gaps = {
      year: 2025,
      documents_total: 2,
      documents_ok: 1,
      unread: 1,
      documents: [{
        document_id: 7,
        title: "Rechnung Malerbetrieb Beispiel",
        evidence_kind_name: "Handwerkerrechnung",
        payment: "required",
        paid_cents: 0,
        expected_cents: 119000,
        hints: [{ kind: "no_payment", serious: true, text: "Keine Buchung verknüpft." }],
        suggestions: [{ suggestion_id: 3, transaction_id: 99, booking_date: "2025-05-02", amount: "-1190.00", counterparty: "Malerbetrieb Beispiel" }],
      }],
      bookings: [{ transaction_id: 12, booking_date: "2025-03-01", amount: "-50.00", counterparty: "Musterverein", purpose: null, account_label: "Girokonto" }],
    };
    const text = paymentProofsText(gaps);
    expect(text).toContain("1 of 2 Belege");
    expect(text).toContain("payment to an account required by law");
    expect(text).toContain("amount on the Beleg 1190.00 EUR");
    expect(text).toContain("[serious] Keine Buchung verknüpft.");
    expect(text).toContain("candidate booking 99");
    expect(text).toContain("booking 12");
    expect(text).toContain("1 Beleg(e) not read yet");
  });

  it("says when nothing is missing", () => {
    expect(paymentProofsText({ year: 2025, documents_total: 1, documents_ok: 1, unread: 0, documents: [], bookings: [] })).toContain("Nothing is missing.");
  });
});
