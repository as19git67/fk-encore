# Portfolio: German tax view, FIFO cost basis and FX conversion

Issue #1701, follow-up to #1336. The portfolio reported realized G/L with
the weighted average cost, added depots of different currencies nominally
and summed the taxes withheld without saying which. This plan settles the
cost-basis method and adds a tax view per year.

## Decisions

| Question | Decision |
|---|---|
| Cost-basis method | **FIFO everywhere.** German law matches a sale against the shares bought first, per depot, for securities in collective custody (§ 20 Abs. 4 Satz 7 EStG) — that is every depot the app knows. One method for the portfolio, the position page, the holdings of an account and the tax view, so the figures agree; weighted average is not kept as an option (it would be a second truth beside the one the tax office uses). The walk lives in `finance/fifo.ts`; `computeRealizedForPosition` in `finance/holdings.ts` delegates to it, cost-basis source `tx-fifo` replaces `tx-wac`. |
| Lots per depot | A lot stays in its depot. A transfer (`out` in one depot, `in` of the same quantity in another within 14 days, `TRANSFER_WINDOW_DAYS`) takes its lots along with their acquisition days and costs; an `in` without a partner and without a price is a lot of unknown cost, and every sale that consumes it has an unknown gain. |
| Split, corporate action | A `split` row's amount is the change in the share count; every open lot is scaled, its cost kept. A `corp_action` has an unknown effect: the position is incomplete. |
| Proceeds | The portfolio keeps proceeds after fees and taxes (what arrived). The tax view takes proceeds after fees, before taxes (gross − fees, else net + tax, else amount × price − fees): that is the tax base. |
| Bank Einstandskurs | Still first for an open holding in euros — it is what the bank shows. For a holding converted from another currency the open lots come first, because they carry the rate of each acquisition day. |
| Pots | A security the quote provider calls `equity` goes to the stock pot (Aktientopf), everything else (ETF, fund, bond, certificate) to the other pot. Unknown kind: other pot, flagged per sale. A stock loss offsets only stock gains (§ 20 Abs. 6 Satz 4 EStG); a loss in the other pot offsets any capital income, stock gains included. Losses left over carry into the next year per pot, starting with the first year in the data. |
| Scope of the offset | The household's return across the selected depots, closed ones included. A bank offsets only within its own depot and passes losses on through a Verlustbescheinigung; the page says so. |
| Income | Dividends and distributions before taxes (gross, else net + tax). Fees on income are not deducted (Werbungskostenabzugsverbot). The base of a Vorabpauschale or kept income is not stored, only its tax: counted and named, not guessed. The Teilfreistellung of funds (§ 20 InvStG) is not applied — the app does not know a fund's equity ratio. |
| Taxes by kind | Read on demand from the single tax lines of each transaction's paper (`taxPartsOf` in `finance/depot-settlement-parser.ts`: Kapitalertragsteuer, Solidaritätszuschlag, Kirchensteuer, Quellensteuer, other). Kept only when the parts add up to the transaction's tax (± 2 ct per part); otherwise the tax stays "nicht aufgeteilt". No new column: the paper is the source, and a better parser improves every year at once. |
| Cross-check | The Jahressteuerbescheinigungen of the year the documents module read (`document_tax_value`, kind `jahressteuerbescheinigung`, not rejected, visible to the caller, only with `documents.view`) are summed field by field and shown beside the depots' figures. Informational: a bank's certificate also covers interest of accounts that are no depot. |
| FX source | ECB euro reference rates, stored per day in `finance_fx_rate` (migration 0330), fetched by the job `finance-fx-rates` daily at 16:30 Europe/Berlin (whole history on the first run, the last 90 days afterwards). A day without a rate takes the newest rate before it, at most 7 days old (`MAX_RATE_AGE_DAYS`). No rate is ever a number in the code. |
| FX conversion | Every money field of a transaction at the rate of its day, a holding at its snapshot day, a quote at its day (`finance/portfolio-fx.ts`). The portfolio, the position page and the tax view report in euros; `mixed_currency` is gone from the portfolio response, replaced by `fx: { converted, missing }`. An amount without a rate is dropped and listed, never added in its own currency. |

## Endpoints

- `GET /finance/portfolio` and `/finance/portfolio/positions/:key`: FIFO
  realized G/L and cost basis, in euros; a sale on the position page names
  the lots it consumed (`lots`).
- `GET /finance/portfolio/tax?year=&accounts=`: pots, carry-in/out,
  income, taxable capital income before the saver's allowance, taxes by
  kind, the year's sales, the certificates and the cross-check
  (`finance/portfolio-tax.ts`, calculation in `finance/portfolio-tax-calc.ts`).

## Web

Section „Steuersicht“ on Finanzen › Portfolio
(`components/finance/PortfolioTax.vue`), the year in `route.query.taxYear`;
handbook action `FIN-POR-10`.

## Open

- A user override for a security's kind where the provider does not know it.
- Interest from accounts (#1549 reads it) next to the depots in the
  cross-check.
- Teilfreistellung once a fund's equity ratio is known.
