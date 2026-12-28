# Payment proof for tax receipts ("Umsatznachweis")

The Finanzamt sometimes asks for proof that a deductible expense was really
paid. Until now the user exported statements from a banking app by hand. The
app already knows the bookings and which Beleg they pay
(`finance_transaction_document`), so it builds that proof itself: a PDF of
the bookings next to each scanned Beleg, with the sum that goes into the
form.

Decisions (December 2026): everything in one go; the Beleg and the proof
stay two files (no bundle); no credit-card or PayPal accounts to cover; the
PDF is called "Umsatznachweis" and never looks like a bank's statement.

## What counts

- **Abflussprinzip (§ 11 EStG).** Only bookings of the tax year go into the
  sum. Payments of other years prove nothing for this year and are left
  out of the PDF, except those within ten days of the turn
  of the year: they are listed below the sum, not counted, with a hint on
  the 10-day rule; the app never applies it itself (it only covers
  recurring payments). The document page still says when a Beleg was paid
  in another year.
- **Payment required by law.** For Handwerker and haushaltsnahe
  Dienstleistungen (§ 35a Abs. 5 EStG) and Kinderbetreuung (§ 10 Abs. 1
  Nr. 5) the payment must go to the provider's account. A Beleg of those
  kinds without a booking, or paid in cash, gets a serious hint. Which kinds
  need it is `payment` on the evidence kind in
  `documents/tax-evidence-kinds.ts` (`required` or `useful`); a new kind
  declares it there.
- **Only labour costs** count for § 35a. When the payment differs from the
  form value the proof says so instead of guessing which is right.
- **Refunds** (bookings with the other sign) reduce the sum.
- **Collective transfers.** One booking can pay several Belege. The link
  carries an optional `share` (Migration 0340); without it a booking linked
  to several Belege is counted fully and gets a hint, shares above the
  booking are refused.
- **Cash, manual bookings, card, other currency** are listed with a hint.
- **Spouse's account.** In a joint assessment payments from the spouse's
  account count; otherwise a hint names the Drittaufwand.

## Premiums paid in instalments

Insurances without an annual certificate (Haftpflicht, Unfall,
Risikoleben, Berufsunfähigkeit, Kranken-Zusatztarife) have only a
Versicherungsschein or a Beitragsrechnung with the premium per instalment.
The evidence kind `versicherungsbeitrag` carries `amountFrom: "bookings"`:

- The form value is the sum of the linked bookings of the tax year
  (refunds deducted, shares applied), never the instalment times twelve.
  Without a linked booking in the year the value stays under „Nicht
  übernommen“ with the reason; a value the user corrected wins.
- A Beleg of an earlier year counts in every year it has linked bookings
  in: a Versicherungsschein from 2023 serves 2025. Its payments of other
  years are its other years, so they get no "other year" hint (the turn of
  the year apart).
- The instalment is not compared with the year (`expected_cents` and
  `form_cents` stay empty on the proof).
- Where the amount of a series of at least three payments changes (at most
  four different amounts), the worksheet and the proof name it: „ab
  01.07.2025 14,10 € statt 12,90 €“ (`amountChanges`, hint
  `amount_changed`).
- Flags send a health top-up to the Wahlleistungen (Zeile 22 / 27) and BU to
  Zeile 45 (Kz 501); the rest goes to Zeile 46 (Kz 502), one column for the
  return. The Basis of a full private health insurance is never read off an
  invoice (`kv_basis`): it is on the insurer's certificate.
- § 10 Abs. 4 EStG: next to these values the worksheet says whether the
  Basis-KV/PV already uses up the Höchstbetrag (1.900 € with a tax-free
  subsidy, 2.800 € without, summed for spouses), so the value has no
  effect, or how much is left.
- Reading needs `finance.view`; without it the value stays open, and only
  bookings on accounts the reader may read count.

### Linking the debits

The value is only worth something once the debits are linked, and the
ordinary match (amount and date around the document date) never finds a
2025 debit for a Versicherungsschein of 2023. So the server links them
itself (`finance/premium-links.ts`, rules in `premium-link-match.ts`),
surest step first:

1. The document's own numbers (Versicherungs-, Vertrags-, Kundennummer from
   `reference_numbers`, at least six characters with a digit) in the
   purpose, mandate or end-to-end reference of a debit.
2. Every debit of the same SEPA mandate (creditor id plus mandate
   reference), also after a premium change; a Beleg that already has links
   continues its mandates the same way.
3. Without either, the local model picks from at most 15 recurring debits
   (same mandate, else same payee and IBAN) the one that pays the Beleg.
   Its pick is linked only when a debit of it equals a premium the Beleg
   states, to the cent; otherwise its newest debit becomes a suggestion, and
   accepting it links the rest of the mandate.

It runs after the `tax_values` reading found such a Beleg (outside the job's
model slot), for every new booking (steps 1 and 2 only, no model), after an
accepted suggestion, and on request: „Abbuchungen suchen“ on the Beleg,
„Versicherungsbeiträge verknüpfen“ beside the bookings without a Beleg on Finanzen › Steuer. Only
accounts the Beleg's owner may read are searched. A pair the user unlinked
by hand is stored as a rejected suggestion and never linked again.

A contract's Beleg is replaced in time — after a Beitragsanpassung comes a
new Beitragsrechnung. Two premium Belege are the same contract when they
share a document number, or have none and the same sender
(`sameContract`). Each debit belongs to one of them only (`owningClaim`):
the newest dated no later than 31 days after the debit (the paper often
follows the first new debit), before all of them the oldest. Linking a
newer Beleg moves the debits from its date on, and only those the server
linked (`finance_transaction_document.linked_by = 'auto'`, migration 0341);
a link set by hand or by an accepted suggestion (`linked_by` NULL) keeps its
debit where it is. A year with a change sums both Belege, each debit once.
Debits are searched at any date, so a newer Beleg finds its contract by a
number printed on debits from before its date.

## Where it lives

- Calculation without the database: `finance/payment-proof-calc.ts`
  (`buildPaymentProof`, hints, references B1, B2, …).
- Loading as the reader: `finance/payment-proof.ts` (`documentProof`,
  `fieldProof`, `paymentProofGaps`). Only accounts the reader may read
  (`finance_account_access`, `finance.admin` sees all) and documents they
  may see.
- PDF: `finance/payment-proof-pdf.ts`. Per account bank, IBAN and holder,
  then the bookings, sums, form amount, the Belege, payments at the turn of the year and the
  hints; every page's footer says it was made from the account bookings and
  is no document of the bank. File name `{year}_{subject}_Umsatznachweis.pdf`.
- Endpoints in `finance/payment-proof-api.ts` (all need `finance.view` and
  `documents.view`): per document (JSON and PDF), per form value
  (`key`, `owner`, `year`, `person_id`, values from
  `documents.getTaxFormValues`), a summary for the worksheet
  (`GET /finance/payment-proof/fields`: per value with a Beleg the
  Finanzamt asks a payment for, the linked bookings of the year), the gaps
  of a year, and
  `POST /finance/document-matches/share`.
- Web: section under the linked bookings on the document page
  (`components/documents/PaymentProofSection.vue`, share per booking and
  the PDF), "Umsatznachweis" in the worksheet dialog only for values whose Belege need a payment and have linked bookings of the year, and on
  Finanzen › Steuer the payment status beside each Beleg whose kind has
  `payment = required` (`components/finance/BelegPaymentLine.vue`: „Bezahlt
  … (n Buchungen)“, or the hints, the matcher's suggestions with
  „Verknüpfen“ and „Buchung suchen“, which searches the outgoing bookings of
  the year up to 10 January, `LinkBookingDialog.vue`). There is no separate
  list of Belege: Belege with `payment = useful` (donations, medical costs,
  …) get no status there, because the Finanzamt rarely asks for it; their
  Umsatznachweis stays on the document page and in the worksheet. Above the
  Belege only the tax-relevant bookings without a Beleg and „Versicherungsbeiträge
  verknüpfen“ remain (`TaxBookingsWithoutBeleg.vue`). The gaps endpoint
  returns `covered` next to the gaps for that.
- Collection export: option `document.payment_proofs` puts
  `<document>_Umsatznachweis.pdf` next to each document with bookings
  (`addPaymentProofs` in `collections/exporters.ts`).
- Assistant: `payment_proofs(year)` in the tax area
  (`assistant/tools/payment-proof.ts`), benchmark case
  `payment-proofs-gaps`.

## Left out on purpose

- No imitation of a bank's layout, no logo: the Finanzamt accepted
  self-made statements, but a document that looks like the bank's would
  claim more than it is.
- No credit-card or PayPal statements (none in the app).
- No automatic application of the 10-day rule or of the labour share of a
  craftsman's invoice: both are hints for the user.
