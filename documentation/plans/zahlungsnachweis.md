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
  sum. Payments of other years are listed below it, not counted. Within ten
  days of the turn of the year a hint names the 10-day rule; the app never
  applies it itself (it only covers recurring payments).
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

## Where it lives

- Calculation without the database: `finance/payment-proof-calc.ts`
  (`buildPaymentProof`, hints, references B1, B2, …).
- Loading as the reader: `finance/payment-proof.ts` (`documentProof`,
  `fieldProof`, `paymentProofGaps`). Only accounts the reader may read
  (`finance_account_access`, `finance.admin` sees all) and documents they
  may see.
- PDF: `finance/payment-proof-pdf.ts`. Per account bank, IBAN and holder,
  then the bookings, sums, form amount, the Belege, other years and the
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
  the PDF), "Umsatznachweis" in the worksheet dialog only for values whose Belege need a payment and have linked bookings of the year, the card
  "Zahlungsnachweise" on Finanzen › Steuer
  (`components/finance/PaymentProofGaps.vue`, links a suggestion of the
  matcher with one click).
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
