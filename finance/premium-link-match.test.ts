/** Which debits pay an insurance premium Beleg — the pure rules. Synthetic values only. */
import { describe, expect, it } from "vitest";
import {
  buildPickPrompt,
  expandByMandate,
  parsePick,
  paysStatedPremium,
  recurringGroups,
  referenceHits,
  usableReferences,
  type PremiumBooking,
} from "./premium-link-match";

let next = 1;
function debit(date: string, amount: number, extra: Partial<PremiumBooking> = {}): PremiumBooking {
  return {
    id: next++, booking_date: date, amount, purpose: null, counterparty: null, counterparty_iban: null,
    mandate_ref: null, creditor_id: null, end_to_end_ref: null, ...extra,
  };
}

describe("premium debits", () => {
  const mandate = { creditor_id: "DE00ZZZ00000000001", mandate_ref: "MANDAT-1", counterparty: "Beispiel Versicherung AG" };
  const named = debit("2025-01-01", -12.9, { ...mandate, purpose: "Beitrag Vers.-Nr. AB 123.456-7 Januar" });
  const sameMandate = debit("2025-07-01", -14.1, { ...mandate, purpose: "Beitrag Juli" });
  const other = debit("2025-02-01", -12.9, { creditor_id: "DE00ZZZ00000000002", mandate_ref: "X-9", counterparty: "Musterwerk", purpose: "Strom" });
  const credit = debit("2025-03-01", 12.9, { purpose: "Erstattung AB1234567" });
  const all = [named, sameMandate, other, credit];

  it("finds the document's number in the purpose, however it is printed, and never in a credit", () => {
    expect(referenceHits(["AB1234567"], all).map((b) => b.id)).toEqual([named.id]);
  });

  it("ignores numbers too short to be sure or without a digit", () => {
    expect(usableReferences(["12345", "ABCDEFGH", "AB1234567", "AB1234567"])).toEqual(["AB1234567"]);
    expect(referenceHits(["12345"], [debit("2025-01-01", -1, { purpose: "Kunde 12345" })])).toEqual([]);
  });

  it("brings every debit of the same mandate, also after the premium changed", () => {
    expect(expandByMandate([named], all).map((b) => b.id)).toEqual([named.id, sameMandate.id]);
  });

  it("finds the number in the mandate reference too", () => {
    const viaMandate = debit("2025-01-01", -5, { mandate_ref: "AB1234567-001", creditor_id: "DE00ZZZ3" });
    expect(referenceHits(["AB1234567"], [viaMandate])).toHaveLength(1);
  });

  it("lists recurring debits, the one paying a stated premium first", () => {
    const groups = recurringGroups([
      debit("2025-01-05", -40, { creditor_id: "C1", mandate_ref: "M1", counterparty: "Musterwerk" }),
      debit("2025-02-05", -40, { creditor_id: "C1", mandate_ref: "M1", counterparty: "Musterwerk" }),
      debit("2025-03-05", -40, { creditor_id: "C1", mandate_ref: "M1", counterparty: "Musterwerk" }),
      debit("2025-01-02", -9.5, { creditor_id: "C2", mandate_ref: "M2", counterparty: "Beispiel Leben" }),
      debit("2025-02-02", -9.5, { creditor_id: "C2", mandate_ref: "M2", counterparty: "Beispiel Leben" }),
      debit("2025-01-09", -3, { counterparty: "Einmalig" }),
    ], { sender: "Andere Versicherung", premiums: [950] });
    expect(groups.map((g) => g.counterparty)).toEqual(["Beispiel Leben", "Musterwerk"]);
    expect(groups[0]).toMatchObject({ amounts: [950], first: "2025-01-02", last: "2025-02-02" });
    expect(paysStatedPremium(groups[0]!, [950])).toBe(true);
    expect(paysStatedPremium(groups[1]!, [950])).toBe(false);
  });

  it("ranks a payee named like the sender before others", () => {
    const groups = recurringGroups([
      debit("2025-01-05", -40, { counterparty: "Musterwerk", counterparty_iban: "DE01" }),
      debit("2025-02-05", -40, { counterparty: "Musterwerk", counterparty_iban: "DE01" }),
      debit("2025-01-02", -9.5, { counterparty: "Beispiel Krankenversicherung AG", counterparty_iban: "DE02" }),
      debit("2025-02-02", -9.5, { counterparty: "Beispiel Krankenversicherung AG", counterparty_iban: "DE02" }),
    ], { sender: "Beispiel Krankenversicherung a.G.", premiums: [] });
    expect(groups[0]!.counterparty).toBe("Beispiel Krankenversicherung AG");
  });

  it("reads the model's pick strictly", () => {
    const groups = recurringGroups([
      debit("2025-01-02", -9.5, { creditor_id: "C2", mandate_ref: "M2", counterparty: "Beispiel Leben" }),
      debit("2025-02-02", -9.5, { creditor_id: "C2", mandate_ref: "M2", counterparty: "Beispiel Leben" }),
    ], { sender: null, premiums: [] });
    expect(parsePick({ group: 1 }, groups)).toBe(groups[0]);
    expect(parsePick({ group: "1" }, groups)).toBe(groups[0]);
    expect(parsePick({ group: 2 }, groups)).toBeNull();
    expect(parsePick({ group: null }, groups)).toBeNull();
    expect(parsePick("1", groups)).toBeNull();
    expect(buildPickPrompt({ sender: "Beispiel Leben", text: "Versicherungsschein", premiums: [950] }, groups))
      .toContain("1. Empfänger: Beispiel Leben; Beträge: 9.50 €; 2 Abbuchungen 2025-01-02 bis 2025-02-02");
  });
});
