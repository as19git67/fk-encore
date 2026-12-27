import { describe, expect, it } from "vitest";
import { buildPaymentProof, countedCents, expectedOf, nearTurnOfYear, type ProofBooking, type ProofDocument } from "./payment-proof-calc";

function doc(over: Partial<ProofDocument> = {}): ProofDocument {
  return {
    id: 1,
    title: "Rechnung Malerbetrieb",
    tax_year: 2026,
    evidence_kind: "handwerkerrechnung",
    evidence_kind_name: "Handwerkerrechnung",
    payment: "required",
    expected_cents: 120_000,
    form_cents: 80_000,
    form_label: "Arbeits-, Fahrt- und Maschinenkosten (Lohnanteil)",
    persons: [],
    ...over,
  };
}

let nextTx = 100;
function booking(over: Partial<ProofBooking> = {}): ProofBooking {
  return {
    transaction_id: nextTx++,
    document_id: 1,
    account_id: 7,
    account_label: "Girokonto",
    account_iban: "DE00000000000000000000",
    account_kind: "giro",
    bank_name: "Beispielbank",
    holder: "self",
    source: "bank",
    booking_date: "2026-03-10",
    value_date: "2026-03-10",
    counterparty: "Malerbetrieb Muster",
    counterparty_iban: "DE00999999999999999999",
    purpose: "Rechnung 1",
    amount_cents: -120_000,
    currency: "EUR",
    original_amount_cents: null,
    original_currency: null,
    share_cents: null,
    link_count: 1,
    shares_total_cents: 0,
    ...over,
  };
}

const kinds = (p: { hints: { kind: string }[] }) => p.hints.map((h) => h.kind);

describe("buildPaymentProof", () => {
  it("lists the payment by account and sums it", () => {
    const p = buildPaymentProof({ year: 2026, title: "t", documents: [doc()], bookings: [booking()], joint: true });
    expect(p.accounts).toHaveLength(1);
    expect(p.accounts[0]!.rows).toHaveLength(1);
    expect(p.sum_cents).toBe(-120_000);
    expect(p.documents[0]!.paid_cents).toBe(-120_000);
    expect(p.form_cents).toBe(80_000);
  });

  it("says that only the labour costs go into the form", () => {
    const p = buildPaymentProof({ year: 2026, title: "t", documents: [doc()], bookings: [booking()], joint: true });
    const h = p.hints.find((x) => x.kind === "form_differs")!;
    expect(h.text).toContain("Arbeitskosten");
  });

  it("keeps payments of other years out of the sum (Abflussprinzip)", () => {
    const p = buildPaymentProof({
      year: 2026,
      title: "t",
      documents: [doc()],
      bookings: [booking({ amount_cents: -60_000 }), booking({ booking_date: "2027-01-05", amount_cents: -60_000 })],
      joint: true,
    });
    expect(p.sum_cents).toBe(-60_000);
    expect(p.other_years).toHaveLength(1);
    expect(kinds(p)).toContain("other_year");
    expect(kinds(p)).toContain("turn_of_year");
    expect(kinds(p)).toContain("paid_differs");
  });

  it("counts the share of a collective transfer", () => {
    const p = buildPaymentProof({
      year: 2026,
      title: "t",
      documents: [doc({ expected_cents: 30_000, form_cents: 30_000 })],
      bookings: [booking({ amount_cents: -100_000, share_cents: 30_000, link_count: 3, shares_total_cents: 100_000 })],
      joint: true,
    });
    expect(p.sum_cents).toBe(-30_000);
    expect(p.accounts[0]!.rows[0]!.share_note).toContain("Anteil");
    expect(kinds(p)).not.toContain("shared_unsplit");
  });

  it("warns when a collective transfer has no shares", () => {
    const p = buildPaymentProof({
      year: 2026,
      title: "t",
      documents: [doc()],
      bookings: [booking({ amount_cents: -100_000, link_count: 2 })],
      joint: true,
    });
    expect(kinds(p)).toContain("shared_unsplit");
  });

  it("counts a booking paying two Belege of one field proof once", () => {
    const tx = 999;
    const p = buildPaymentProof({
      year: 2026,
      title: "t",
      documents: [doc({ id: 1 }), doc({ id: 2 })],
      bookings: [
        booking({ transaction_id: tx, document_id: 1, amount_cents: -50_000, link_count: 2 }),
        booking({ transaction_id: tx, document_id: 2, amount_cents: -50_000, link_count: 2 }),
      ],
      form: { cents: 40_000, label: "Handwerkerleistungen" },
      joint: true,
    });
    expect(p.accounts[0]!.rows).toHaveLength(1);
    expect(p.accounts[0]!.rows[0]!.refs).toEqual(["B1", "B2"]);
    expect(p.sum_cents).toBe(-50_000);
    expect(p.form_cents).toBe(40_000);
  });

  it("reduces the sum by a refund linked to the same Beleg", () => {
    const p = buildPaymentProof({
      year: 2026,
      title: "t",
      documents: [doc({ evidence_kind: "krankheitskosten", payment: "useful", expected_cents: 20_000, form_cents: 20_000 })],
      bookings: [booking({ amount_cents: -20_000 }), booking({ amount_cents: 15_000, booking_date: "2026-05-01" })],
      joint: true,
    });
    expect(p.sum_cents).toBe(-5_000);
  });

  it("flags a Beleg without any payment, seriously where the law asks for a transfer", () => {
    const p = buildPaymentProof({ year: 2026, title: "t", documents: [doc()], bookings: [], joint: true });
    const h = p.hints.find((x) => x.kind === "no_payment")!;
    expect(h.serious).toBe(true);
    const q = buildPaymentProof({ year: 2026, title: "t", documents: [doc({ payment: "useful" })], bookings: [], joint: true });
    expect(q.hints.find((x) => x.kind === "no_payment")!.serious).toBe(false);
  });

  it("refuses cash where § 35a asks for payment to an account", () => {
    const p = buildPaymentProof({
      year: 2026, title: "t", documents: [doc()], bookings: [booking({ source: "cash", account_kind: "bargeld" })], joint: true,
    });
    expect(p.hints.find((x) => x.kind === "cash_required")?.serious).toBe(true);
  });

  it("marks bookings entered by hand and card payments", () => {
    const p = buildPaymentProof({
      year: 2026, title: "t", documents: [doc()], bookings: [booking({ source: "manual", account_kind: "kreditkarte" })], joint: true,
    });
    expect(kinds(p)).toEqual(expect.arrayContaining(["manual", "card"]));
  });

  it("names the spouse's account only without joint assessment", () => {
    const b = booking({ holder: "spouse" });
    const apart = buildPaymentProof({ year: 2026, title: "t", documents: [doc({ persons: ["self"] })], bookings: [b], joint: false });
    expect(kinds(apart)).toContain("spouse_account");
    const together = buildPaymentProof({ year: 2026, title: "t", documents: [doc({ persons: ["self"] })], bookings: [b], joint: true });
    expect(kinds(together)).not.toContain("spouse_account");
  });

  it("flags shares adding up to more than the booking", () => {
    const p = buildPaymentProof({
      year: 2026, title: "t", documents: [doc()],
      bookings: [booking({ amount_cents: -10_000, share_cents: 8_000, link_count: 2, shares_total_cents: 16_000 })], joint: true,
    });
    expect(p.hints.find((x) => x.kind === "shares_exceed")?.serious).toBe(true);
  });
});

describe("helpers", () => {
  it("signs a share like its booking and caps it", () => {
    expect(countedCents({ amount_cents: -1000, share_cents: 300 })).toBe(-300);
    expect(countedCents({ amount_cents: 1000, share_cents: 3000 })).toBe(1000);
    expect(countedCents({ amount_cents: -1000, share_cents: null })).toBe(-1000);
  });

  it("knows the ten days around the turn of the year", () => {
    expect(nearTurnOfYear("2027-01-08", 2026)).toBe(true);
    expect(nearTurnOfYear("2026-12-25", 2026)).toBe(true);
    expect(nearTurnOfYear("2027-01-20", 2026)).toBe(false);
    expect(nearTurnOfYear("2026-06-01", 2026)).toBe(false);
  });

  it("takes the invoice total before the other amounts", () => {
    expect(expectedOf([{ field: "arbeitskosten", cents: 800, isAmount: true }, { field: "rechnungsbetrag", cents: 1200, isAmount: true }])).toBe(1200);
    expect(expectedOf([{ field: "betreuung", cents: 800, isAmount: true }, { field: "verpflegung", cents: 200, isAmount: true }])).toBe(1000);
    expect(expectedOf([{ field: "bargeld", cents: 0, isAmount: false }])).toBeNull();
  });
});
