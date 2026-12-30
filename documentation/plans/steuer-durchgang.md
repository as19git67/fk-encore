# Guided tax return: one question at a time

Status: all five stages implemented. Concept with the question tree in the Claude Doc
"Geführte Steuererklärung: Fragenbaum" (28.12.2026).

## Idea

A walk through the tax return asks one question after the other. Every answer
lands in the values the Ausfüllhilfe already shows, so there is no second
form: the Ausfüllhilfe stays the result, the walk is the way there.

- Every question shows what the app already knows, with its origin: a Beleg
  that was read, linked bookings, a setting, last year's answer. Mostly the
  answer is "Stimmt".
- A gate question in front of a block skips the whole block with all its side
  branches on "nein". Where the app knows the answer (a Beleg of that kind in
  the year), the gate is filled in and says why.
- "Weiß ich noch nicht" puts the question into the bar "Noch offen" and the
  walk goes on.
- This year's answers are next year's proposals.

The walk is the second view of the one tax page of stage 4 in
`steuer-ablauf.md`, next to the worksheet.

## Decisions (28.12.2026)

1. The order of the 13 blocks below stays.
2. Gate questions with neither last year's answer nor a Beleg are asked
   together at the end (block 13) as one list, not one by one in their place.
3. All 13 blocks come in one go, also those for which the app has no
   proposals yet.
4. Values without a Beleg (distance to work, home office days) are stored as
   values of their own per year, person and field, with the source
   "Angabe im Durchgang", and the worksheet reads them.
5. After the walk the app checks the return; values it accepts go through
   without a question, and the worksheet marks every form value that rests on
   one of them by colour, sums included.

## Order

The answer that decides the most later questions comes first.

1. Who before what: marital status, assessment and children decide for whom
   every later block runs. Blocks "per person" run twice for a joint
   assessment.
2. Income before expenses: Werbungskosten belong to their kind of income.
3. What reaches the Finanzamt electronically (wage tax certificate, pension
   notice, health insurance contributions) is only confirmed.
4. Where a block only pays above a threshold the app computes first and
   proposes "nein" with the reason: illness costs below the reasonable burden,
   further insurance when the cap is used up, Anlage KAP without unused
   allowance.
5. Last year as the guide rail: what existed last year is asked in its place,
   what never existed goes to the list in block 13 (decision 2).
6. Alike things together: all donations as one list, all craftsmen's bills as
   one list.

## The blocks

Always asked: 1, 9, 10, 13. The others sit behind one gate each.

| Block | Gate | Asks | Side branches |
| --- | --- | --- | --- |
| 1 Household and persons | – | marital status in the year, assessment, spouse, church tax per person | marriage or separation in the year |
| 2 Children, per child | children in the year? | Kindergeld months and Familienkasse, childcare under 14, school fees | from 18: education, living away |
| 3 Anlage N, per person | wages? | confirm the wage tax certificate, commute, home office days, work equipment, training | second household, wage replacement benefits |
| 4 Anlage R and R-AV/bAV | pension? | pension notice, Riester and company pension benefits | – |
| 5 Anlage KAP, per person | KAP pays? | only with unused allowance, foreign tax or losses | – |
| 6 Anlage V, per property | letting? | rents, allocations, interest, AfA, maintenance, running costs | maintenance spread over up to 5 years |
| 7 Businesses, per business | business, lease? | EÜR, leased land, asset register with AfA | PV up to 30 kWp tax free: confirm only |
| 8 Anlage SO | other income? | sale of property or crypto within the holding period | maintenance received (Realsplitting) |
| 9 Pension and insurance, per person | – | health and care insurance statutory or private, supplementary tariffs, refunds, Basisrente, Riester | liability, accident, disability only when the cap is not used up |
| 10 Special expenses | – | church tax paid and refunded, donations and parties, maintenance to a former spouse | – |
| 11 Household services | household costs? | service charge statement, craftsmen (labour share), household help | payment to an account is required: link the booking |
| 12 Extraordinary burdens | illness, care? | illness, care, disability, support of persons in need | illness costs only above the reasonable burden |
| 13 Closing | – | list of topics that never occurred, "Noch offen", Belege of last year missing now | – |

## Check after the walk

1. Rules first: sums, caps, tax year of the Beleg, person, payment to an
   account, deviation from last year above a threshold.
2. The local model judges only what rules cannot (is this bill a craftsman's
   service, does the Beleg fit its kind). It says per value "schlüssig",
   "fraglich" or "fehlt" with one sentence and the Beleg it rests on. It never
   sets a number.
3. A value is accepted when every rule passes, the model says "schlüssig" and
   the reading of the Beleg was certain. It carries "von der App geprüft",
   apart from "von dir bestätigt".
4. Completeness from last year and the household: a missing value that existed
   last year, or a block that does not fit the household, becomes a question
   in "Noch offen".
5. The threshold is measured on values the user already confirmed or
   corrected; the app accepts only in fields where the check was practically
   never wrong there, and a correction lowers it for that field again.

## Stages

1. **Answers and questions as data** (implemented). The 13 blocks with
   gates, questions, conditions (`when`) and, for an amount, the form field
   it feeds (`formKey`) are data in `documents/tax-interview/questions.ts`;
   the order is the pure `walkSteps` in `walk.ts` (unknown gates go to the
   closing list, a "ja" brings the block back in its place). Answers in
   `tax_return_answer` (migration 0343) per user, Steuerakte, year, question
   and scope (`return`, `self`, `spouse`, `child:<id>`); `GET
   /documents/tax/interview` returns the catalogue, answers, proposals with
   their reason (last year's answer, a Beleg of the block's kinds, spouse and
   children of the subject persons, age from the birth date) and the steps,
   `POST /documents/tax/interview/answer` stores one, checked against the
   question's kind and scope (`documents/tax-interview-api.ts`). Amounts with
   a `formKey` feed the worksheet as "Angabe im Durchgang"
   (`tax-interview/form-answers.ts`, `answers` on `TaxFormValue`), also as
   last year's value. Properties and businesses are asked once per return
   until the app knows them as things of their own.
2. **The walk** (implemented): `components/documents/TaxInterviewWalk.vue`,
   since stage 4 of `steuer-ablauf.md` the view "Durchgang" of Finanzen ›
   Steuer. One question per screen
   with block, person and help; the proposal with its reason and "Stimmt";
   Ja/Nein and choices store on the tap, amounts, counts and dates on
   "Weiter"; the gates without proposal come as one list "Zum Schluss" with
   "Alle übrigen: Nein"; "Alle Fragen" lists the blocks (skipped, done, open,
   later) and jumps to any question. "Weiß ich noch nicht" stores the
   question without a value (`source = 'later'`, migration 0344, `later` on
   the request and on each step); the walk passes it, and the tax page shows
   "n Fragen auf später" with "Fortsetzen". Reopening resumes at the first
   open question. Navigation rules in `frontend/src/utils/taxInterview.ts`.
3. **Missing fields** (implemented): the catalogue has kind `count` for
   values that are numbers, not euros. Commute and home office per person
   on Anlage N (Zeile 29 Kz 110 days, Zeile 30 Kz 111 kilometres, Zeile 58
   Kz 335 home-office days), the Grad der Behinderung on the Anlage
   Außergewöhnliche Belastungen (Zeile 4 Kz 105, Person B Zeile 7 Kz 155)
   and the Anlage SO side by side for both spouses (Zeile 5 Kz 146/147
   maintenance received laut Anlage U, Zeile 43 Kz 110/111 gain from selling
   land, Zeile 58 Kz 114/115 gain from crypto and other assets), each read
   off the 2025 print and named in `source`. The questions `n.entfernung_km`,
   `n.arbeitstage`, `n.homeoffice_tage` and `agb.gdb` (now per person) feed
   them, and the Anlage SO block has three new amount questions per person
   behind its flags. Counts reach the worksheet like amounts, with `unit:
   "count"` on the value; the worksheet, its PDF and the assistant print
   them as the bare number. The walk takes gains only: a loss goes onto the
   form with a minus. Left out on purpose: children's details (the Anlage
   Kind asks for facts, not values) and properties (Anlage V per property
   waits until the app knows properties as things of their own).
4. **"Lohnt sich" for gates** (implemented): the pure `worthHints` in
   `documents/tax-interview/worth.ts` reads the year's form values (amounts
   only) and returns, per question and scope, whether a block pays (`pays`
   true, false, or null for "what it takes") with the numbers in the reason;
   `GET /documents/tax/interview` returns them as `worth`, and the walk
   shows them as a line above the proposal. Anlage KAP per person: foreign
   tax not yet credited, a Verlustbescheinigung, or Kapitalertragsteuer
   while the Sparer-Pauschbetrag of the year (`finance_saver_allowance`,
   shared between spouses on a joint return) is not used up means it pays;
   used up without either means it does not, with the Günstigerprüfung
   named; for this gate the hint is also the proposal ("Belege <year>",
   ahead of last year's answer, never over an answer). Further insurances:
   the Basis-KV/PV against the Höchstbetrag (`vorsorgeCap` in
   `tax-form-mapping.ts`, the same rule as the worksheet's note). Illness
   costs (after refunds) against the zumutbare Belastung, stage by stage
   (`reasonableBurden`, BFH VI R 75/14), with the Gesamtbetrag der Einkünfte
   estimated from wages minus Werbungskosten (at least the Pauschbetrag):
   other income only raises the burden, so "wirkt sich nicht aus" holds;
   without costs the hint names the burden. Without values there is no
   hint: the app never guesses that something does not pay.
5. **Check after the walk** (implemented): asked for per return and year
   (`tax_return_check`, migration 0345) from the end of the walk or the
   worksheet, `POST`/`GET /documents/tax/check` in
   `documents/tax-check-api.ts`. Rules, threshold and the model's answer are
   pure in `documents/tax-check/rules.ts`: person resolved, amount anchored
   (unless the form takes the bookings), a "davon" not above its whole, the
   Beleg dated in the tax year or the year after, payment to an account where
   the kind says `payment: "required"`, and the form value within 50 % (at
   least 200 €, or 5 for a count) of last year. Caps are no finding: a capped
   value is read right, and the worksheet's notes say what the cap does. The
   model's verdict per Beleg and kind (`document_tax_check`, queue service
   `tax_check` after `tax_values`, `tax-check/verdict.ts`) is
   "schluessig"/"fraglich"/"fehlt" with one sentence and no amount; anything
   else is no verdict and the job fails. The threshold per kind and field is
   the user's own record: at least `MIN_DECISIONS` (10) confirmed or
   corrected values, and of the latest 20 at most 5 % corrected, so one new
   correction among few lowers it again. The outcome per value is stored in
   `document_tax_value_check` with the value it judged; it holds only while
   the value is still `read` and unchanged, so the user's word always wins.
   A verdict marks every check stale and the next look evaluates again
   (`refreshTaxCheckIfStale` in `GET /documents/tax/form-values`). Accepted
   values carry `app_check` and count as `app_checked`, not as `open`, also
   in "Noch offen"; the worksheet shades every row that rests on one
   ("von der App geprüft", apart from "bestätigt"), the PDF says it beside
   the value. Fields of last year without a value now are a line of their
   own in the bar ("Vom Vorjahr"). A block that does not fit the household
   is not checked yet.
