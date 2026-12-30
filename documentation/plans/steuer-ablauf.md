# Tax return with f4mil: one flow for Belege that were not read right

Status: all five stages implemented. Analysis with screenshots in the Claude Doc
"Steuererklärung mit f4mil: Ablauf, Brüche, Vorschlag" (28.12.2026).

## Problem

Playing a tax return through with Belege the model did not read perfectly
showed that the fixes were spread over the app:

- The check dialog of the Ausfüllhilfe corrects only an amount and the cash
  flag.
- The kind of evidence (Belegart) could not be changed anywhere; a wrong kind
  meant wrong fields and wrong lines on the form.
- Year, Anlage and person could only be changed on the tax card at the bottom
  of the document page, by ticking sections.
- A Beleg the worksheet misses had no path from the hint to the document.
- "zu prüfen" meant three different things; the same Belege appeared in two
  lists; "Steuerrelevante Buchungen nach Tag" showed a sum unrelated to any
  Kennzahl.

## Decisions (28.12.2026)

1. The user chooses the Belegart instead of ticking sections; the sections
   follow from the kind.
2. The Ausfüllhilfe and the tax page become one page with two views.
3. The sum "Steuerrelevante Buchungen nach Tag" goes.
4. A Beleg counts as uncertain below 75 % classification confidence.

## Stages

1. **Beleg dialog** (implemented). `components/documents/TaxBelegDialog.vue`
   over the page it is opened from: the document with the focused value
   marked, Belegart (model's guess or the user's choice), tax year,
   Bezugspersonen, every value of the kind (confirm, correct, state one that
   was not read), the payment where the Finanzamt asks for it, the debits for
   kinds whose value is a sum of bookings, and "Kein Steuerbeleg". Enter saves
   and moves to the next open value, "Nächster Beleg" walks the host's list.
   Opened from the Ausfüllhilfe (document link of a value, and "Belegart, Jahr
   oder Person falsch?" in the check dialog), from a card on Finanzen › Steuer
   (with the right to edit; a modifier key still opens the document page) and
   from "Belegart und Werte" on the document's tax card.
   Server in `documents/tax-beleg.ts`: `GET /documents/:id/tax/beleg`,
   `POST /documents/:id/tax/evidence-kind` (role `beleg`, sections from the
   kind via `sectionsForKind`, tax fields pinned, re-read queued) and
   `POST /documents/:id/tax/values` (a value stated by the user, stored as
   `corrected`). `document_tax_reading.kind_source` (migration 0342) says
   whether the kind is the model's or the user's; `chosenKind` in
   `tax-values.ts` makes the next reading take the user's kind without asking
   the model, as long as the document is still a Beleg in one of the kind's
   sections, and a re-read with a chosen kind drops values of other kinds.
2. **"Noch offen" bar** (implemented). On Finanzen › Steuer, for the chosen
   year, one line in the sticky stack: values read and not confirmed, values
   looked for and not found (`rejected`), Belege classified below 75 % that
   nobody looked at (`tax_reviewed` false), Belege read with no kind although
   kinds were on offer, and payments the law asks for on an account
   (`payment = required`) without a linked booking. "n Belege durchgehen"
   opens the Beleg dialog on the first and walks only the open ones, in the
   order of the list; a Beleg finished on the way drops out of the walk. Each
   open card carries a tag with why. The dialog asks "Unsicher eingeordnet
   (n %)" with "Passt so", which sets `tax_reviewed`; choosing a kind or a
   year answers it too. Server in `documents/tax-open.ts`
   (`GET /documents/tax/open?year=&tax_return_person=`, `UNCERTAIN_BELOW`),
   the payments from `GET /finance/payment-proof/gaps`, combined in
   `frontend/src/utils/taxOpen.ts`.
3. **Finding a missing Beleg** (implemented). Under "… vorhanden, … noch
   ohne Wert" in the worksheet every field carries "Beleg suchen": a dialog
   (`components/documents/TaxFindBelegDialog.vue`) searches this year's
   documents with last year's kind and sender filled in, and "Übernehmen"
   makes the found one a Beleg of that kind for the year
   (`POST /documents/:id/tax/evidence-kind`), after which the Beleg dialog
   opens on it. Server in `documents/tax-find.ts`
   (`GET /documents/tax/find?year=&kind=&issuer=&q=`): visible documents
   dated in the year or the year after, or with the year as tax year, never
   a Beleg of another year and never one already of this kind for the year;
   last year's sender first (`sameSender`), then a document type the kind is
   read from, then the tax year. The missing field names its kinds and last
   year's senders (`kinds`, `previous_documents[].issuer` in
   `TaxFormMissing`).
4. **One tax page** (implemented) with the views "Belege", "Formular" (the
   worksheet) and "Durchgang" (the guided walk of `steuer-durchgang.md`),
   switched in the list toolbar and kept in the URL as `view`
   (`useListView`). The worksheet is no longer a dialog
   (`components/documents/TaxWorksheet.vue`, "Als PDF ablegen" above it),
   nor is the walk; year and Steuerakte apply to all three views, form and
   walk show a hint under "Alle". The bar "Noch offen" stays above every
   view; "Fortsetzen" switches to the walk, the walk's "Ausfüllhilfe öffnen"
   to the form. Leaving the form reloads the bar, returning to the Belege
   reloads the list.
5. **Clean-up** (implemented). The sum "Steuerrelevante Buchungen nach Tag"
   is gone from the form, its PDF and the assistant's `tax_worksheet`; the
   worksheet keeps only how many bookings are marked (`bookingCount`) and
   tells the assistant to use `transaction_totals` for a sum. "Belegwerte
   nachlesen" (admin only) moved from the tax page to Dokumente ›
   Einstellungen › Verarbeitung (`components/admin/TaxValuesBackfillPanel.vue`).
   The form uses the type sizes of the view "Belege": parts like its group
   headings, Anlagen like its sections, rows and meta like its cards.
   Documents open the same way in every view (`utils/taxDocumentOpen.ts`):
   a Beleg of the year in the Beleg dialog for whoever may edit, otherwise
   and for any other document (last year's, the stored PDF) the quick
   preview; a modifier or the middle button opens the document page in a
   new tab. Dialogs that link to a document ("Dokument öffnen", the search
   for a missing Beleg) open it in a new tab, never a dialog over a dialog.
