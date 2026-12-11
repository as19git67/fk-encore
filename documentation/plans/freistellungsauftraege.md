# Exemption orders and expected capital income (Freistellungsaufträge)

Issue #1549. Every bank withholds tax on capital income unless an
exemption order (Freistellungsauftrag) covers it, and the household may
hand out at most the yearly saver's allowance (Sparerpauschbetrag) across
all its banks. The app knows the accounts, the depots, the dividend and
tax settlements and the bank statements in the document store; it does not
know how the allowance is distributed, nor whether that distribution
matches the income each bank will actually pay. This plan adds both, and
a comparison that says where the allowance is wasted and where tax is
withheld for nothing.

## Goal

One page under Finanzen › Freistellungsaufträge that answers, for a tax
year: which bank holds which order, whether the sum fits the allowance,
how much interest, dividends and Vorabpauschale each bank will pay this
year (received so far plus what is still expected), where the order falls
short or runs over, and how the allowance should be redistributed. Every
number names the statements, settlements and bookings it comes from.

## Decisions

| Question | Decision |
|---|---|
| Where it lives | In the finance service (`finance/exemption-orders.ts`), page `frontend/src/views/finance/ExemptionOrdersView.vue`. Orders are personal data, read with `finance.view`; `finance.admin` sees everyone's. No new permission. An order is shared with the creator's household group (`group_id`, stage 6) — new orders by default, older ones stay private until shared; everyone in the household reads it, only its creator and the household's owners change or delete it (`mayManageShared`). Only the household: the allowance belongs to the tax household, so no other group makes sense. |
| Whose allowance | The tax household, not the user account: the user's subject persons (`user_subject_persons`) with `relation_kind` `self` and `spouse`, joint when `user_assessment_settings` says `zusammen` for the year (the same rule `documents/tax-form-values.ts` uses). An order carries `owner` `self` / `spouse` / `joint`; a joint order counts against the joint allowance, a single one against its person's half. A household without a spouse has only `self`. |
| The allowance | `finance_saver_allowance` (valid_from_tax_year, single_cents, joint_cents), seeded with 2009: 801 / 1 602 € and 2023: 1 000 / 2 000 €. The law changes it; the code never carries the number. Admins can add a row (`finance.admin`); the page shows the row in force for the chosen year. |
| What a bank is | `finance_exemption_order` names its bank with `bank_name` and an optional `bankcontact_id` (`finance_bankcontact` is global and has no owner; a manual account has no bank at all, so the name is the key the user sees). The accounts that belong to that bank are listed in `finance_exemption_order_account` (giro, Tagesgeld, Festgeld, depot) — the income forecast sums over those accounts. Accounts of a bank contact are preselected when the contact is chosen. |
| The order | `finance_exemption_order`: user_id, bank_name, bankcontact_id, owner, amount_cents, valid_from_tax_year, valid_to_tax_year (null = open), note, optional `document_id` for the bank's confirmation (the user picks it from the documents; no matcher — a confirmation is one letter, not a stream). History is the rows themselves: a change for a new year is a new row with the old one closed at the previous year. |
| Interest from statements | Stage 2. A bank statement that the depot reader rejects as `account_statement` today (`finance/depot-settlement-reader.ts`) is handed to a new reader instead of dropped: `finance/interest-statement-extract.ts` (pure: patterns for Zinsgutschrift, Habenzinsen, Zinssatz, Zinsperiode, Kapitalertragsteuer, "Freistellungsauftrag" used, year-end totals; the LLM reads the rest through `extractInterestStatement` in `finance/llm-client.ts`; every value passes the same plausibility checks whichever found it — the pattern of `forecast-statements-extract.ts`). Readings go to `finance_interest_reading` with the quote and page they were read from. |
| No double counting | A reading on an account that FinTS books (`finance_transaction` with BTC subfamily `INTR`, or a purpose matching Zinsen/Habenzinsen, same account, same amount, ±7 days of the period end) links to that booking (`transaction_id` on the reading) and the booking is the realised figure; the reading only contributes its rate and period. Without a booking the reading itself is realised interest. |
| Interest rate | From the newest reading of the account (`rate_bp`) first; a manual rate on the account as fallback (`finance_account.interest_rate_bp`, `interest_rate_note`), and nothing when both are missing — then the page says the projection is incomplete rather than guessing. |
| Dividends and Vorabpauschale | From `finance_depot_transaction`: `dividend` settlements of the year per depot account are realised; still expected is last year's payout of each ISIN still held in the months not yet passed (`finance/depot-derivation.ts` knows the holdings). A `tax` booking from an accumulation notice (Vorabpauschale, January) is realised income for the allowance; nothing is projected for next January. |
| Comparison | Per bank and year: order vs. expected income → unused allowance or expected overshoot (× 26.375 % plus church tax as the tax that will be withheld). The proposal distributes the allowance in proportion to expected income, in steps of 10 €, capped at the total; a bank without an order gets one proposed only when its expected income exceeds 10 €. The proposal is shown, never applied by itself. |
| Cross-check | The tax actually withheld per bank: from year-end statements (stage 2 readings), from `tax` settlements, and from the Jahressteuerbescheinigung the tax worksheet already reads (`document_tax_value` fields `kapitalertragsteuer` and `sparer_pauschbetrag` of kind `jahressteuerbescheinigung`, matched to the bank by sender). A bank whose certificate says more allowance was used than the order allows is flagged. |
| Assistant | Stage 5: `exemption_orders(year)` and `capital_income_forecast(year)` as read tools in `assistant/tools/exemption-orders.ts`, a bench case each in `assistant/bench/cases.ts`; the tax worksheet lists the household's orders under Anlage KAP as a note, not a value. |

## Stages

1. **Orders and allowance** — done. Migration 0331: `finance_saver_allowance`
   (seeded), `finance_exemption_order`, `finance_exemption_order_account`.
   `finance/exemption-orders.ts`: CRUD under `/finance/exemption-orders`,
   the allowance under `/finance/saver-allowances` (PUT only for
   `finance.admin`),
   `GET /finance/exemption-orders/summary?year=` (the household's
   allowance for the year, orders by bank and owner, the sum, over- or
   under-allocation). The household rule shared with the documents module
   (`taxHouseholdFor(userId, year)` in `finance/tax-household.ts`, reading
   `user_subject_persons` and the assessment through
   `getEffectiveAssessmentType`; joint when the settings say `zusammen`, or,
   with no setting, while a spouse without an own return for the year is in
   the list). The pure part — pools, sums and warnings (over the allowance,
   a joint order without joint assessment, a spouse's order without a
   spouse, two orders of one person at one bank) — is
   `finance/exemption-summary.ts`. A change for a new year is made on the
   page with "Ab {Jahr} ändern": a new order, the old one closed the year
   before. Page Finanzen › Freistellungsaufträge with
   `PageLayout`, year in `route.query`, tiles (allowance, sum of orders,
   remaining), the table per bank and an edit dialog (`dialog-md`) with
   bank, owner, amount, validity, accounts, confirmation document. Entry in
   `config/modules.ts` under Finanzen.
2. **Interest from bank statements** — done. Migration 0332:
   `finance_interest_reading` (one reading per document; account, or IBAN
   and bank name when no account matches; period, interest, rate, taxes,
   allowance used, the year's total, method regex|llm|user, status
   proposed|accepted|rejected, the linked booking, quote and page).
   Patterns, model answer, plausibility, anchoring and the booking match
   are pure in `finance/interest-statement-extract.ts`: a value of the
   model counts only when the text states it. The model is asked
   (`extractInterestStatement` in `finance/llm-client.ts`) only when the
   patterns miss the interest or the period. Securities papers (ISIN, WKN,
   Nominale) stay with the depot reader; debit interest never counts.
   `finance/interest-reading.ts` reads after classify next to
   `readDepotPaper` and on the rescan, matches the account by IBAN among the
   owner's accounts, else the single account of an order whose bank the
   statement names, and links the booking (ISO `INTR` or "Zins" in purpose
   or entry text, gross or net amount, ±7 days of the period end, a booking
   only once). A reading the user decided or corrected is never read over.
   Endpoints in `finance/interest-readings.ts`: `GET /finance/interest-readings?year=&status=`,
   `POST …/:id/accept`, `POST …/:id/reject`, `PATCH …/:id` (correct: `user`
   and `accepted`, the booking looked for again), `POST …/rescan` (paged,
   `next_before`). Section "Zinsen aus Kontoauszügen"
   (`components/finance/InterestReadings.vue`) on the page. A statement
   that lists several accounts gets one reading for the first match; one
   reading per account is left until a real statement needs it.
3. **Expected income per bank** — done. Migration 0333: `interest_rate_bp`
   (1–2000) and `interest_rate_note` on `finance_account`, entered in the
   account dialog ("Zinssatz", only for accounts that can earn interest).
   `finance/capital-income.ts` is pure: realised interest (a booking a
   reading matched counts once, with the reading's amount before tax; a
   reading without a booking counts by itself; a bare booking counts as
   booked — never a booking beside its reading, whatever year the reading
   is in), the rate (newest reading with a rate, else the manual one),
   projected interest (balance × rate × the days of the year after today;
   nothing for a year that is over, the whole year for one ahead), expected
   dividends (last year's payouts of a position still held, on the same day
   this year, unless one came within 45 days already), and the bank's sum
   with the headroom (order minus total, a negative total counts as 0).
   The depot part is the FIFO tax view of the bank's depots
   (`buildTaxYears`): `taxable` already carries dividends and gains after
   the loss offset, so it stands for what the bank charges against the
   order. The Vorabpauschale itself is not in the settlements (only the tax
   withheld on it), so it is missing from the sum and the bank gets a note
   saying so. `GET /finance/exemption-orders/forecast?year=` in
   `finance/capital-income-api.ts`: the banks of the caller's orders of the
   year with their readable accounts, plus own accounts no order lists,
   grouped by their bank and shown only with income (loans, cards and cash
   never); each bank with accounts (balance, rate and its source), parts,
   notes and every source. Section "Erwartete Kapitalerträge"
   (`components/finance/CapitalIncomeForecast.vue`) on the page; a row
   opens its sources with links to statements and bookings. Cash accounts
   in another currency are taken at face value; depots are converted with
   the ECB rates like the portfolio.
4. **Comparison and proposal** — done. `finance/exemption-proposal.ts`
   (pure): per bank the order against the expected total of the forecast,
   the delta, and the tax withheld on the overshoot (`WITHHOLDING_RATE`,
   25 % plus 5.5 % Soli; church tax per person since stage 7). The proposal hands out each pool's allowance in
   proportion to the expected income of its banks, in 10 € steps, the
   steps left by rounding to the largest remainders (`distribute`); a bank
   without an order takes part only above 10 € expected; a pool with no
   expected income keeps its orders (no proposal). A bank's pool is the
   joint pool under joint assessment, else the owner of its largest order,
   a bank without an order the caller's own. Warnings: tax expected, at
   least 100 € unused, certificate or statements over the order, forecast
   incomplete, several orders at one bank (proposal not applied there).
   `GET /finance/exemption-orders/proposal?year=` in
   `finance/exemption-proposal-api.ts` loads summary and forecast, the
   Jahressteuerbescheinigungen of the year the caller may see
   (`document_tax_value`, `sparer_pauschbetrag` and `kapitalertragsteuer`;
   matched to a bank when sender and bank name contain one another,
   letters only; the rest listed as unmatched) and the allowance used per
   the year's statement readings of the bank's accounts. Section
   "Vergleich und Vorschlag" (`components/finance/ExemptionProposal.vue`):
   "Übernehmen" opens the order dialog with the proposed amount — the
   order itself when it starts in the year, "Ab {Jahr} ändern" when it is
   older, a new order with the bank's accounts when there is none. The
   over-allowance warning stays with the summary of stage 1.
5. **Assistant and worksheet** — done. `assistant/tools/exemption-orders.ts`:
   `exemption_orders(year)` (the summary — allowance, pools, orders per
   bank — and, from `/proposal`, the comparison with the expected income,
   the tax on the excess and the proposed distribution; without the
   proposal the orders still stand) and `capital_income_forecast(year)`
   (`/forecast` per bank with rates and notes). Home is the tax area, whose
   keywords now take Freistellung, Pauschbetrag, Kapitalertr… and Zinsen.
   Both return a block of the new kind `capital_income` (one row per bank,
   amounts in cents; `present.ts` shows the order, the expected income, the
   proposal and the tax or headroom). Two bench cases,
   `exemption-orders-proposal` and `capital-income-forecast`. The tax
   worksheet (`assistant/tax-worksheet.ts`) carries `exemptionOrders` and
   prints them under "Freistellungsaufträge (note for Anlage KAP, not a
   value)", in the PDF as "Hinweis zur Anlage KAP": the form asks for the
   allowance used as the annual tax certificates state it, never for the
   orders. Handbook FIN-FSA-07.
6. **Sharing with the household** — done. Migration 0334 adds `group_id`
   (the household group, `ON DELETE SET NULL`). Visibility in one place,
   `finance/exemption-order-access.ts`: `visibleOrdersWhere` (own or in one
   of the caller's groups), used by the list, the summary, the forecast,
   the proposal and the interest readings' bank match. `owner` is stored
   relative to the creator; `ownerFor` swaps `self` and `spouse` for the
   other spouse, `joint` stays — the household is the married couple the
   allowance belongs to. `shared` on create and update (default on create:
   the household, if there is one); the summary names `share_group`. An
   order carries `created_by` (when someone else entered it) and
   `may_manage`; editing keeps links to accounts the editor cannot read,
   and the forecast counts only accounts the viewer can read. The page has
   the switch "Mit Haushalt teilen" in the dialog and shows "eingetragen
   von …" or "mit Haushalt geteilt" under the owner; edit buttons only with
   `may_manage`. Handbook FIN-FSA-08.
7. **Church tax and joint accounts** — done. Migration 0335.
   Church tax is a person's: `user_subject_persons.church_tax_pct` (8 or 9,
   null = none) for `self` and `spouse`, set on the page per person
   (`PUT /finance/exemption-orders/church-tax`, the person must exist
   under Bezugspersonen). The rate withheld above an order is
   `withholdingRate` in `finance/tax-household.ts`: § 32d Abs. 1 EStG
   lowers the Kapitalertragsteuer by the church tax, income × (1.055 + k)
   / (4 + k) — 26.375 % without, 27.82 % at 8 %, 28.00 % at 9 %. A joint
   order's income is half each spouse's, so `poolRate` takes the mean of
   the two rates; each bank's rate follows the owner of its order. A
   joint account of spouses is `finance_account.holder = 'joint'` (stage
   8). Only a joint order covers it: at a bank whose orders are all for
   one spouse, the income of its joint accounts (the forecast's sources on
   those accounts) is `uncovered_cents`, taxed in full, left out of the
   proposal's weights, and the bank gets the warning
   `joint_account_single_order`. Handbook FIN-FSA-09.
8. **Accounts without FinTS** — done. Migration 0336. A spouse's accounts
   (or any account) that no bank connection updates still earn interest.
   They are manual accounts with three fields in the account dialog:
   `bank_name` (the bank of an account without a bank connection; groups
   it in the forecast when no order lists it), `expected_interest_cents`
   (the interest expected for a year, by hand; nobody keeps balances or
   bookings of such an account) and `holder` (`self` / `spouse` / `joint`
   as the user in `holder_set_by` sees it, read through `holderFor` like
   an order's owner; replaces `joint_account`). The forecast takes the
   estimate over balance × rate: still expected is the estimate minus the
   interest already found on the account in the year — statements under
   Dokumente are read as before and matched by IBAN or by the accounts of
   the bank's order — never below zero; past years count only what was
   found. Coverage: a single order covers only its holder's accounts, a
   joint order every account, a joint account only a joint order; income
   of an account the bank's orders do not cover is `uncovered_cents`, and
   the bank gets `joint_account_single_order` (joint account) or
   `holder_not_covered` (the other spouse's account). An account without
   a holder counts as covered. Handbook FIN-FSA-10.

## Open questions

- Fixed-term deposits pay at maturity, not per year; a reading with a
  period that ends next year is expected income of next year. Stage 3
  attributes interest to the year the period ends in, which is what the
  bank's certificate will do; the plan notes it so nobody "fixes" it.
