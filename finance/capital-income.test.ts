import { describe, expect, it } from "vitest";

import {
  bankForecast,
  expectedDividends,
  projectAccounts,
  projectedInterest,
  rateOf,
  realisedInterest,
  type InterestBookingIn,
  type InterestReadingIn,
} from "./capital-income";

const reading = (p: Partial<InterestReadingIn>): InterestReadingIn => ({
  id: 1,
  account_id: 10,
  document_id: 100,
  period_to: "2026-06-30",
  doc_date: "2026-07-01",
  interest: 12.5,
  tax: 0,
  rate_bp: null,
  transaction_id: null,
  status: "accepted",
  ...p,
});

const booking = (p: Partial<InterestBookingIn>): InterestBookingIn => ({
  id: 50,
  account_id: 10,
  date: "2026-06-30",
  amount: 12.5,
  ...p,
});

describe("realisedInterest", () => {
  it("counts a matched booking once, with the reading's gross amount", () => {
    const r = realisedInterest(
      new Set([10]),
      2026,
      [booking({ id: 50, amount: 9.2 })],
      [reading({ transaction_id: 50, interest: 12.5, tax: 3.3 })],
    );
    expect(r.total).toBe(12.5);
    expect(r.tax).toBe(3.3);
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0]).toMatchObject({ kind: "booking", id: 50, reading_id: 1, document_id: 100 });
  });

  it("adds readings without a booking and bookings without a reading", () => {
    const r = realisedInterest(
      new Set([10]),
      2026,
      [booking({ id: 51, date: "2026-03-31", amount: 4 })],
      [reading({ id: 2, interest: 6 })],
    );
    expect(r.total).toBe(10);
    expect(r.sources.map((s) => s.kind)).toEqual(["booking", "reading"]);
  });

  it("puts a reading into the year its period ends and skips rejected ones and other accounts", () => {
    const r = realisedInterest(
      new Set([10]),
      2026,
      [],
      [
        reading({ id: 3, period_to: "2027-01-31", interest: 100 }),
        reading({ id: 4, status: "rejected", interest: 100 }),
        reading({ id: 5, account_id: 11, interest: 100 }),
      ],
    );
    expect(r.total).toBe(0);
  });

  it("never counts a booking a reading of another year matched", () => {
    const r = realisedInterest(
      new Set([10]),
      2026,
      [booking({ id: 52, date: "2026-01-02", amount: 30 })],
      [reading({ id: 6, period_to: "2025-12-31", transaction_id: 52, interest: 30 })],
    );
    expect(r.total).toBe(0);
  });
});

describe("rateOf", () => {
  it("prefers the newest reading with a rate over the manual rate", () => {
    const readings = [
      reading({ id: 1, period_to: "2026-03-31", rate_bp: 150 }),
      reading({ id: 2, period_to: "2026-06-30", rate_bp: 175 }),
    ];
    expect(rateOf(10, readings, 200)).toEqual({ bp: 175, source: "reading", reading_id: 2 });
    expect(rateOf(10, [], 200)).toEqual({ bp: 200, source: "manual", reading_id: null });
    expect(rateOf(10, [], null)).toEqual({ bp: null, source: null, reading_id: null });
  });
});

describe("projectedInterest", () => {
  it("projects the rest of the current year", () => {
    // 10,000 € at 2 % for the second half of 2026 (184 of 365 days after 30 June).
    expect(projectedInterest(10_000, 200, "2026-06-30", 2026)).toBeCloseTo(100.82, 2);
  });

  it("is the whole year ahead, nothing for a past year or a negative balance", () => {
    expect(projectedInterest(10_000, 200, "2026-06-30", 2027)).toBe(200);
    expect(projectedInterest(10_000, 200, "2026-06-30", 2025)).toBe(0);
    expect(projectedInterest(-5, 200, "2026-06-30", 2026)).toBe(0);
    expect(projectedInterest(10_000, 200, "2026-12-31", 2026)).toBe(0);
  });
});

describe("expectedDividends", () => {
  const last = [
    { id: 1, account_id: 20, key: "isin:XX0000000001", name: "Fonds A", date: "2025-03-15", amount: 40 },
    { id: 2, account_id: 20, key: "isin:XX0000000001", name: "Fonds A", date: "2025-09-15", amount: 45 },
    { id: 3, account_id: 20, key: "isin:XX0000000002", name: "Fonds B", date: "2025-10-01", amount: 30 },
  ];
  const held = new Set(["20|isin:XX0000000001"]);

  it("expects last year's payouts of held positions after today", () => {
    const out = expectedDividends(last, [], held, "2026-06-30", 2026);
    expect(out.map((e) => [e.id, e.date, e.amount])).toEqual([[2, "2026-09-15", 45]]);
  });

  it("drops a payout that came already within 45 days", () => {
    const paid = [{ id: 9, account_id: 20, key: "isin:XX0000000001", name: "Fonds A", date: "2026-08-20", amount: 44 }];
    expect(expectedDividends(last, paid, held, "2026-08-31", 2026)).toEqual([]);
  });

  it("expects nothing for a past year", () => {
    expect(expectedDividends(last, [], held, "2027-01-10", 2026)).toEqual([]);
  });
});

describe("projectAccounts", () => {
  it("keeps only accounts that earn interest and flags missing rates", () => {
    const accounts = [
      { id: 10, label: "Tagesgeld", balance: 5000, balance_as_of: "2026-06-30", manual_rate_bp: 200 },
      { id: 11, label: "Giro", balance: 800, balance_as_of: "2026-06-30", manual_rate_bp: null },
      { id: 12, label: "Festgeld", balance: null, balance_as_of: null, manual_rate_bp: null },
    ];
    const out = projectAccounts(accounts, [reading({ account_id: 12 })], [], "2026-06-30", 2026);
    expect(out.map((a) => a.account_id)).toEqual([10, 12]);
    expect(out[0].projected).toBeGreaterThan(0);
    expect(out[0].incomplete).toBe(false);
    expect(out[1].incomplete).toBe(true);
  });

  it("takes an estimate by hand over balance and rate, minus the interest already found", () => {
    const accounts = [
      { id: 20, label: "Sparbuch", balance: null, balance_as_of: null, manual_rate_bp: null, estimate: 300 },
      { id: 21, label: "Festgeld", balance: 10_000, balance_as_of: "2026-06-30", manual_rate_bp: 300, estimate: 50 },
    ];
    const found = [
      { kind: "reading" as const, id: 1, account_id: 20, date: "2026-03-31", amount: 120 },
      { kind: "reading" as const, id: 2, account_id: 21, date: "2026-03-31", amount: 80 },
    ];
    const out = projectAccounts(accounts, [], found, "2026-06-30", 2026);
    expect(out.map((a) => [a.account_id, a.projected, a.estimate, a.incomplete])).toEqual([
      [20, 180, 300, false],
      [21, 0, 50, false],
    ]);
    // A past year expects nothing more, whatever the estimate.
    expect(projectAccounts(accounts, [], found, "2027-01-10", 2026).map((a) => a.projected)).toEqual([0, 0]);
  });
});

describe("bankForecast", () => {
  it("adds interest, depot income and expectations against the order", () => {
    const fc = bankForecast({
      interest: 100,
      interest_tax: 0,
      projected: [
        {
          account_id: 10,
          label: "Tagesgeld",
          balance: 1,
          balance_as_of: null,
          rate_bp: 1,
          rate_source: "manual",
          rate_reading_id: null,
          projected: 50,
          estimate: null,
          incomplete: false,
        },
      ],
      expected_dividends: [{ kind: "expected_dividend", id: 1, account_id: 20, date: "2026-09-15", amount: 25 }],
      depot: { dividends: 80, gains_net: 200, taxable: 280, taxes: 10, accumulation_tax: 0, complete: true },
      order: 400,
    });
    expect(fc).toEqual({ realised: 380, expected: 75, total: 455, tax_withheld: 10, headroom: -55, incomplete: false });
  });

  it("has no headroom without an order and caps a negative total at zero", () => {
    const base = { interest: 0, interest_tax: 0, projected: [], expected_dividends: [] };
    expect(bankForecast({ ...base, depot: null, order: null }).headroom).toBeNull();
    const loss = bankForecast({
      ...base,
      depot: { dividends: 0, gains_net: -300, taxable: -300, taxes: 0, accumulation_tax: 0, complete: false },
      order: 100,
    });
    expect(loss.headroom).toBe(100);
    expect(loss.incomplete).toBe(true);
  });
});
