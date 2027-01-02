# Land- und Forstwirtschaft in der Steuererklärung (Anlage L, Anlage EÜR)

Status: implemented. The plan is in English, like the other tax plans.

## Problem

A farm in the app (`betriebe-euer.md`) had an EÜR per calendar year, in lines
the user named, with a free-text form line. Three things kept it apart from
the tax return:

- A farm's profit is determined for its Wirtschaftsjahr, by default 1 July to
  30 June (§ 4a Abs. 1 Nr. 1 EStG), and split by months over the two calendar
  years (Abs. 2 Nr. 1). A calendar-year EÜR is the wrong period.
- Nothing said which Zeile and Kennzahl of the Anlage EÜR or the Anlage L an
  amount goes to, and the Ausfüllhilfe listed the business without a value.
- Documents under `anlage-l` and `betriebsausgaben-l` had no evidence kind:
  nothing was read from them and nothing compared.

## Decisions

- **The Wirtschaftsjahr is a field of the business** (`fiscal_year_start`, a
  month). A farm starts in July, and may take the years § 8c EStDV allows
  (May, September, October) or the calendar year. Every other business stays
  on the calendar year. A Wirtschaftsjahr is named by the year it begins in;
  the page, the PDF and the assistant say "2025/2026".
- **The profit still comes from bookings plus AfA.** A Beleg of the farm never
  feeds the form, or every payment would count twice. It is compared with the
  bookings instead.
- **Nothing is guessed on the form.** The app suggests a position from a
  line's wording; the user's choice wins. What the wording leaves open (a
  hunting lease, which may or may not be taxed) has no line until the user
  picks one, and the page says so.
- **Who runs the business decides whose profit it is** (`operator`: self,
  spouse, or both with half each). A business of the spouse gives no value in
  a return of one person.

## How it works

**Wirtschaftsjahr** (`finance/fiscal-year.ts`): period and label, the year a
day falls in, the depreciation schedule by Wirtschaftsjahr, and
`calendarShares`. The return of year Y takes of a July farm 6/12 of the
Wirtschaftsjahr that ended in Y and 6/12 of the one that began in Y. Without
a `year` the endpoints answer for the running Wirtschaftsjahr.

**Anlage EÜR** (`finance/euer-form.ts`): positions with a stable key, and the
Zeile and Kennzahl per year of the form. A year without its own table borrows
the nearest and is marked (`exact: false`). A Kleinunternehmer's income all
goes to Zeile 12. `buildEuerForm` gathers the business's lines, the AfA per
asset kind, disposals and residual values by position.

**Anlage L** (`documents/tax-business-profit.ts`): the two shares become
answers with `origin: "business"` on `l.gewinn_wj_vorjahr` (Zeile 7, Kz 10/11)
and `l.gewinn_wj_laufend` (Zeile 8, Kz 12/13), each with how it came about
("6/12 von … Gewinn 2024/2025"). A Wirtschaftsjahr that is still running is
marked as provisional. Only the user's own farms count, and only for a caller
who may read bookings. A farm with no booking and no AfA gives no value.

**Belege** (`finance/business-belege.ts`): six evidence kinds — lease, lease
statement, Grundsteuerbescheid, contribution notice of the SVLFG, insurance,
invoice. Their amount is compared with linked bookings first, then with one
booking of the amount, then with 2, 4 or 12 equal instalments: booked, partly
booked, or no booking found. One booking answers for one Beleg. A Beleg
belongs to the farm it is linked to, or to the only farm; with several farms
an unlinked one is counted and never assigned.

**Guided walk**: the block "Betriebe" lists each farm's share of the year and
proposes its gate from the farms in the app.

Migration 0351 adds the fields, puts existing farms on July to June, and
clears the "no evidence kind" readings of farm documents, so "Belegwerte
nachlesen" (Dokumente › Einstellungen › Verarbeitung) reads them.

## Proposals from documents

A farm, its fixed assets and its parcels are proposed from the user's own
documents, each with its sources. Nothing is entered before the user takes it
over (Finanzen › Betriebe, or "Aus Dokumenten" on the farm's page).

- **Reading** (`documents/business-facts.ts`, queue service `business_facts`
  in `business-facts-job.ts`): registers of fixed assets (also Anlage AVEÜR),
  leases, land papers (Grundbuch, Grundsteuer, notices that list parcels) and
  invoices of the farm. The model reads, the rules keep only what the text
  prints. Documents are read when the user opens the dialog, later ones right
  after their classification. A long document is read in parts to its end (up
  to 40); a part whose answer does not fit into the 4096 tokens the
  llm-service allows is read again in halves. `FACTS_VERSION` makes older
  readings due again; the dialog names documents whose reading failed.
- **Scanned registers**: read line by line from the stored word positions
  (`printedLines` in `page-words.ts`), as the text of a scan may print a row's
  amounts before its name. Parts are cut where a row begins. "04/13" is the
  first of that month, also where the scan lost the slash; "150" under
  "Art ND" is AfA kind 1 and 50 years; "A" and "HF" name the land's use; the
  sum of a group and the book value at the start of the year are not a cost.
  A register that never says "Gemarkung" proposes none: the dialog takes one
  entry for all such parcels.
- **Land entered by hand** as a fixed asset is linked to its parcel
  (`matchLand`: by the number in its name, else by a value only it has), not
  entered a second time; where several fit, the value becomes a note.
- **Land in a register or Einnahmenüberschussrechnung**: read parcel by parcel
  ("Flurstück", "Flst.", "Fl.Nr.", "Flurnummer") with its value. With a date the
  value becomes a fixed asset "Grund und Boden" linked to the parcel; without
  one it is a note on the parcel, as no date is made up.
- **Assets** (`assetProposals` in `business-proposals.ts`): one proposal per
  asset across the registers of several years and its invoice; the register
  wins. An invoice up to 800 € net is no asset to register. Without input tax
  deduction the gross price counts. Where a register prints no cost, it is
  worked out (`derivedCost`): a full year's write-off over the rate, checked
  against book value plus write-offs since the acquisition, or the latter
  alone. It is marked as worked out and chosen only when both agree. A missing date or price stays empty and
  the user adds it.
- **Parcels** (`parcelProposals`): the land paper gives area and use, the
  lease gives the lessee, the term and the rent. One rent for several parcels
  is never split. Land the household itself leases is left out. An entered
  parcel only gets its empty fields filled.
- **Farm**: proposed while there is none and documents speak for one, with the
  Wirtschaftsjahr a register prints, otherwise July to June.
- **Taking over** (`business-proposals-api.ts`) is one transaction and links
  the source documents to what they created. "Nicht mehr vorschlagen" is kept
  in `finance_business_dismissal`; readings are in `document_business_reading`
  (migration 0352).

Only farms are covered: a PV system or a trade gets no proposals. Not yet
measured on real scans.

## Tarifermäßigung § 32c EStG

The Finanzamt spreads the income from agriculture over periods of three years
and refunds what the swings cost in tax, on application only (Anlage 32c, with
the return of the period's last year: 2025, then 2028).

- **Question** `b.tarifermaessigung_32c` in the block "Betriebe": asked only in
  the last year of a period (`years`) and only where the app knows of a farm
  (`farmOnly`, a business or a Beleg of one).
- **Hint** (`averaging` in `worth.ts`): the farm's income of the three years as
  the app has it, over both spouses, and which years have no booking. The app
  proposes "ja", as the application never raises the tax. A loss beside a
  year in profit makes a refund more likely, as it lowers the average; the hint
  says so and names the condition that the loss is not carried back into the
  period before. Without a known year in profit it proposes nothing.
- **Papers**: the step lists the user's visible documents whose text mentions
  § 32c or the Anlage 32c (earlier applications, computations, Bescheide).
- **Form**: a "ja" becomes the field `l.tarifermaessigung_32c` with the value 1
  and a note naming the Vordruck of its own and its Zeile 4. Its Kennzahl is not
  checked and not shown.
- **No amount.** The reduction depends on the taxable income and the income of
  every kind in all three years (BMF letter of 4 September 2025, Rn. 20–37).
  The app does not know them, the Finanzamt computes the reduction itself, so
  the app states no estimate.

## Sources and limits

- Lines and Kennzahlen: Anlage EÜR 2025 and 2026 (BMF, 1.9.2026: a new
  Zeile 27 moves every later line down by one, the Kennzahlen stayed) and
  Anlage L 2025 and 2026 (2026 from a reproduction of the print
  2026AnlL071, not the FMS edition).
- The 2026 print shows the columns of the Anlage L: Kz 10/12 for the
  taxpayer, 11/13 for the spouse.
- A farm on the calendar year goes into Zeile 7 ("Gewinn 2025 / 2026 (2026)").
- Profits from selling or giving up the farm (§ 14 EStG) are not split by
  months; the app does not separate them, the user has to.
- § 32c: law, BMF letter of 4 September 2025 (IV D 4 – S 2230/00036/003/151)
  and the description of the Anlage 32c 2025 at Haufe (HI16958801), not the
  print itself.
- Not covered: § 13a EStG (Durchschnittssätze), the Anlage AVEÜR as a form of
  its own, the publication details forestry and inland fisheries add to the
  Anlage 32c.
