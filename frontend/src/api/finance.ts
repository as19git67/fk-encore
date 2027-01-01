/**
 * Typed client for the `finance` backend service.
 *
 * All endpoints are gated server-side by `finance.view` or a stricter
 * permission (see finance-service-layout.md §3). The types here mirror
 * the DTOs in finance/*.ts.
 */

import { apiFetch, API_BASE_URL } from './client'

// ----------------------------------------------------------------------
// Bankcontacts
// ----------------------------------------------------------------------

export interface Bankcontact {
  id: number
  name: string
  blz: string
  login: string
  server_url: string
  tan_method: string | null
  credentials_set: boolean
  last_sync_at: string | null
  last_sync_status: string | null
  created_at: string | null
  /**
   * Cached list of TAN methods the bank advertises for this user,
   * populated by the most recent probeTanMethods call. Empty array
   * when the user has never probed this bankcontact — the UI picker
   * shows a "TAN-Verfahren abrufen"-hint in that case.
   */
  available_tan_methods: TanMethodOption[]
  /**
   * UI-configured cron-like sync slots. Empty array when the user
   * hasn't set up any schedule yet. Used by the BankcontactsView
   * overview widget to compute the next sync moment.
   */
  sync_times: SyncSlot[]
}

export interface CreateBankcontactInput {
  name: string
  blz: string
  login: string
  server_url: string
  tan_method?: string
}

export interface UpdateBankcontactInput {
  name?: string
  blz?: string
  login?: string
  server_url?: string
  tan_method?: string | null
}

export async function listBankcontacts(): Promise<{ items: Bankcontact[] }> {
  return apiFetch('/finance/bankcontacts')
}

export async function getBankcontact(id: number): Promise<Bankcontact> {
  return apiFetch(`/finance/bankcontacts/${id}`)
}

export async function createBankcontact(
  input: CreateBankcontactInput,
): Promise<Bankcontact> {
  return apiFetch('/finance/bankcontacts', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function updateBankcontact(
  id: number,
  input: UpdateBankcontactInput,
): Promise<Bankcontact> {
  return apiFetch(`/finance/bankcontacts/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ id, ...input }),
  })
}

export interface DeleteBankcontactResponse {
  deleted: true
  /** Number of finance_account rows that lost their bank link (set
   *  to manual) as a side effect of this delete. Transactions are
   *  preserved. */
  accounts_unlinked: number
}

export async function deleteBankcontact(
  id: number,
): Promise<DeleteBankcontactResponse> {
  return apiFetch(`/finance/bankcontacts/${id}`, { method: 'DELETE' })
}

export async function setBankcontactCredentials(
  id: number,
  pin: string,
): Promise<{ credentials_set: true }> {
  return apiFetch(`/finance/bankcontacts/${id}/credentials`, {
    method: 'POST',
    body: JSON.stringify({ id, pin }),
  })
}

// ----------------------------------------------------------------------
// TAN-method probe (first-sync lookup for the UI picker)
// ----------------------------------------------------------------------

export interface TanMethodOption {
  id: number
  name: string
  isDecoupled: boolean
}

export type ProbeTanMethodsResponse =
  | { state: 'ok'; methods: TanMethodOption[] }
  | { state: 'tan-required'; errorCode: string; errorMessage: string }
  | { state: 'error'; errorCode: string; errorMessage: string }

export async function probeTanMethods(
  id: number,
): Promise<ProbeTanMethodsResponse> {
  return apiFetch(`/finance/bankcontacts/${id}/tan-methods`, {
    method: 'POST',
    // Two FinTS round-trips possible (retry on transport error), so
    // allow more than the default 30s.
    timeoutMs: 60_000,
  })
}

// ----------------------------------------------------------------------
// Sync / TAN flow
// ----------------------------------------------------------------------

export interface UnknownBankAccount {
  accountNumber: string
  iban: string | null
  accountKind: string
  currency: string
  label: string
}

export type SyncResponse =
  | {
      state: 'idle'
      /** Total accounts the bank reported. */
      accounts_seen?: number
      /** Accounts matched to a linked finance_account (data written). */
      accounts_matched?: number
      /** Matched accounts skipped because they are closed. */
      accounts_closed?: number
      /** Accounts the bank reported that are not linked yet. */
      accounts_unknown?: number
      /** Bank-side account snapshots waiting for link/import in the UI. */
      unknown_accounts?: UnknownBankAccount[]
      /** Rows inserted into finance_transaction (new only; duplicates skipped silently). */
      transactions_inserted?: number
      /** Rows inserted into finance_account_balance. */
      balances_written?: number
      /** Holding rows written/upserted for depot accounts. */
      holdings_written?: number
      /** True when any per-account fetch hit a mid-flight TAN we skipped. */
      partial?: boolean
      /** Per-account bank answers/exceptions when partial=true. Format
       *  "account <num>: <kind>:<code> <text>" — e.g.
       *  "account 12345: statements-error:3010 Keine Buchungen vorhanden". */
      errors?: string[]
    }
  | {
      state: 'tan-required'
      tanReference: string
      challenge: string
      tanMediaName?: string
      /** photoTAN / Flicker-TAN matrix mime type, e.g. "image/png". */
      tanPhotoMime?: string
      /** photoTAN / Flicker-TAN matrix as base64 — UI builds a data URI. */
      tanPhotoBase64?: string
    }
  | { state: 'error'; errorCode: string; errorMessage: string }

/**
 * `from` (YYYY-MM-DD) asks the bank for all bookings since that date
 * instead of only the newest ones — refills a gap further back.
 * Bookings already stored are skipped server-side.
 */
export async function triggerSync(
  bankcontactId: number,
  from?: string,
): Promise<SyncResponse> {
  return apiFetch('/finance/statements', {
    method: 'POST',
    body: JSON.stringify(from ? { bankcontactId, from } : { bankcontactId }),
  })
}

export async function completeTan(
  tanReference: string,
  tan?: string,
): Promise<SyncResponse> {
  return apiFetch('/finance/tan-sessions/complete', {
    method: 'POST',
    body: JSON.stringify({ tanReference, tan }),
  })
}

// ----------------------------------------------------------------------
// Sync schedule
// ----------------------------------------------------------------------

export interface SyncSlot {
  weekdays: number[]
  time: string
  tz: string
}

export async function getSchedule(id: number): Promise<{
  bankcontact_id: number
  slots: SyncSlot[]
}> {
  return apiFetch(`/finance/bankcontacts/${id}/schedule`)
}

export async function putSchedule(
  id: number,
  slots: SyncSlot[],
): Promise<{ bankcontact_id: number; slots: SyncSlot[] }> {
  return apiFetch(`/finance/bankcontacts/${id}/schedule`, {
    method: 'PUT',
    body: JSON.stringify({ id, slots }),
  })
}

// ----------------------------------------------------------------------
// Accounts
// ----------------------------------------------------------------------

export interface Account {
  id: number
  /** null for manual accounts. */
  bankcontact_id: number | null
  /** null when bankcontact_id is null. */
  bankcontact_name: string | null
  /** lib-fints accountNumber of the linked bank-side account, null
   *  when the account is manual. */
  fints_account_number: string | null
  type_kind: string
  type_label: string
  currency_code: string
  currency_symbol: string
  iban: string | null
  account_number: string
  label: string
  /** Interest rate entered by hand, in basis points (225 = 2,25 %); the
   *  forecast prefers the rate of the newest statement. */
  interest_rate_bp?: number | null
  interest_rate_note?: string | null
  /** Who holds the account, as the caller reads it: a single exemption
   *  order covers only its holder's accounts, a joint account (`joint`)
   *  only a joint order. null = not said. */
  holder?: AccountHolder | null
  /** Bank of a manual account (no bank connection). */
  bank_name?: string | null
  /** Interest expected for a year in cents, entered by hand for accounts
   *  without FinTS; the forecast takes it over balance × rate. */
  expected_interest_cents?: number | null
  /** Non-null timestamp when the account is closed. Closed accounts are
   *  read-only — sync skips them and the manual booking endpoint refuses
   *  inserts. Patch with `closed_at: null` to reopen. */
  closed_at: string | null
  created_at: string | null
  /** Number of users with an explicit ACL entry (read/write) on this
   *  account. 0 means non-admin users can't see it yet — surfaced so
   *  the admin assignment view can flag accounts that still need to
   *  be wired up after a bulk data import. */
  access_count: number
}

export interface CreateAccountInput {
  /** Optional: omit for a manual account. */
  bankcontact_id?: number
  /** Required iff bankcontact_id is set — lib-fints accountNumber. */
  fints_account_number?: string
  type_kind: string
  currency_code: string
  iban?: string
  account_number: string
  label: string
}

export interface LinkAccountInput {
  bankcontact_id: number
  fints_account_number: string
}

export interface UpdateAccountInput {
  label?: string
  iban?: string | null
  /** ISO timestamp → close as of that moment. null → reopen. Omit to
   *  leave the close-state untouched. */
  closed_at?: string | null
  type_kind?: string
  currency_code?: string
  account_number?: string
  interest_rate_bp?: number | null
  interest_rate_note?: string | null
  holder?: AccountHolder | null
  bank_name?: string | null
  expected_interest_cents?: number | null
}

export type AccountHolder = 'self' | 'spouse' | 'joint'

export async function listAccounts(): Promise<{ items: Account[] }> {
  return apiFetch('/finance/accounts')
}

export async function getAccount(id: number): Promise<Account> {
  return apiFetch(`/finance/accounts/${id}`)
}

export async function createAccount(input: CreateAccountInput): Promise<Account> {
  return apiFetch('/finance/accounts', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function updateAccount(
  id: number,
  input: UpdateAccountInput,
): Promise<Account> {
  return apiFetch(`/finance/accounts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ id, ...input }),
  })
}

export interface DeleteAccountResponse {
  deleted: true
  transactions_deleted: number
  balances_deleted: number
}

export async function deleteAccount(
  id: number,
): Promise<DeleteAccountResponse> {
  return apiFetch(`/finance/accounts/${id}`, { method: 'DELETE' })
}

export async function linkAccount(
  id: number,
  input: LinkAccountInput,
): Promise<Account> {
  return apiFetch(`/finance/accounts/${id}/link`, {
    method: 'POST',
    body: JSON.stringify({ id, ...input }),
  })
}

export async function unlinkAccount(id: number): Promise<Account> {
  return apiFetch(`/finance/accounts/${id}/unlink`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

// closeAccount / reopenAccount removed — both flows are now expressed
// as `updateAccount(id, { closed_at: <iso> | null })`.

// ----------------------------------------------------------------------
// Holdings (depot accounts)
// ----------------------------------------------------------------------

export type CostBasisSource = 'bank' | 'tx-fifo' | null

export interface Holding {
  id: number
  account_id: number
  as_of: string
  isin: string | null
  wkn: string | null
  name: string | null
  amount: string | null
  price: string | null
  value: string | null
  currency: string | null
  acquisition_date: string | null
  acquisition_price: string | null
  /** "bank": the FinTS sync · "document": read from a depot statement (`document_id`). */
  source?: 'bank' | 'document'
  document_id?: number | null
  cost_basis_per_unit: string | null
  cost_basis: string | null
  cost_basis_source: CostBasisSource
  unrealized_gain: string | null
  unrealized_gain_pct: string | null
  /** Sum of realized G/V from past sells, WAC-based (scale 2, signed). null when no sells. */
  realized_gain: string | null
  /** False when some buy/sell txs lacked qty/price/net_amount data. */
  realized_gain_complete: boolean
}

export interface ListHoldingsResponse {
  items: Holding[]
  as_of: string | null
}

export async function listHoldings(
  accountId: number,
  opts: { asOf?: string } = {},
): Promise<ListHoldingsResponse> {
  const params = new URLSearchParams()
  if (opts.asOf) params.set('asOf', opts.asOf)
  const qs = params.toString()
  return apiFetch(`/finance/accounts/${accountId}/holdings${qs ? '?' + qs : ''}`)
}

// Realized G/V per tax year

export interface RealizedYearBucket {
  year: number
  realized: string
  sell_count: number
  /** False if any contributing position had incomplete buy/sell data. */
  complete: boolean
}

export interface RealizedByYearResponse {
  years: RealizedYearBucket[]
  complete: boolean
  currency: string
}

export async function getRealizedByYear(
  accountId: number,
): Promise<RealizedByYearResponse> {
  return apiFetch(`/finance/accounts/${accountId}/realized-by-year`)
}

// Holdings history (Phase 1 of #439 / #428)

export interface HoldingsHistoryPoint {
  as_of: string
  amount: string | null
  price: string | null
  value: string | null
}

export interface HoldingsHistoryPosition {
  key: string
  isin: string | null
  wkn: string | null
  name: string | null
  currency: string | null
  points: HoldingsHistoryPoint[]
}

export interface HoldingsHistoryTotal {
  as_of: string
  total_value: string
  currency: string | null
}

export interface HoldingsHistoryResponse {
  totals: HoldingsHistoryTotal[]
  positions: HoldingsHistoryPosition[]
  from: string | null
  to: string | null
}

export async function getHoldingsHistory(
  accountId: number,
  opts: { from?: string; to?: string } = {},
): Promise<HoldingsHistoryResponse> {
  const params = new URLSearchParams()
  if (opts.from) params.set('from', opts.from)
  if (opts.to) params.set('to', opts.to)
  const qs = params.toString()
  return apiFetch(
    `/finance/accounts/${accountId}/holdings/history${qs ? '?' + qs : ''}`,
  )
}

// Depot transactions (Phase 2 of #439 / #428)

export type DepotTransactionKind =
  | 'buy'
  | 'sell'
  | 'in'
  | 'out'
  | 'dividend'
  | 'split'
  | 'corp_action'
  /** Tax charged on income a fund kept (Thesaurierung, Vorabpauschale): money out, no shares. */
  | 'tax'

export interface DepotTransaction {
  id: number
  account_id: number
  isin: string | null
  wkn: string | null
  name: string | null
  kind: string
  executed_at: string
  amount: string | null
  price: string | null
  gross_amount: string | null
  fees: string | null
  tax: string | null
  net_amount: string | null
  currency: string | null
  source: string
  linked_transaction_id: number | null
  note: string | null
  created_at: string | null
}

export interface CreateDepotTransactionInput {
  isin?: string | null
  wkn?: string | null
  name?: string | null
  kind: DepotTransactionKind
  executed_at: string
  amount?: number | string | null
  price?: number | string | null
  gross_amount?: number | string | null
  fees?: number | string | null
  tax?: number | string | null
  net_amount?: number | string | null
  currency?: string | null
  note?: string | null
}

export async function listDepotTransactions(
  accountId: number,
  opts: { isin?: string; wkn?: string } = {},
): Promise<{ items: DepotTransaction[] }> {
  const params = new URLSearchParams()
  if (opts.isin) params.set('isin', opts.isin)
  if (opts.wkn) params.set('wkn', opts.wkn)
  const qs = params.toString()
  return apiFetch(
    `/finance/accounts/${accountId}/depot-transactions${qs ? '?' + qs : ''}`,
  )
}

export async function createDepotTransaction(
  accountId: number,
  input: CreateDepotTransactionInput,
): Promise<DepotTransaction> {
  return apiFetch(`/finance/accounts/${accountId}/depot-transactions`, {
    method: 'POST',
    body: JSON.stringify({ id: accountId, ...input }),
  })
}

export async function deleteDepotTransaction(
  txId: number,
): Promise<{ deleted: true }> {
  return apiFetch(`/finance/depot-transactions/${txId}`, { method: 'DELETE' })
}

export interface DeriveFromBookingsResponse {
  /** Transactions derived anew from bookings. */
  derived: number
  /** Bookings attached to a transaction a document created first. */
  merged: number
  duplicates: number
  /** Bookings that looked like securities bookings and were examined. */
  candidates: number
  skipped_not_classified: number
  skipped_no_identifier: number
  skipped_no_holding: number
  skipped_unconfirmed: number
  /** Depots in scope without a bank contact. */
  depots_without_bank: number
  errors: string[]
}

/** Attach the account bookings of the depots in scope to their transactions. */
export async function deriveFromBookings(accounts: number[] = []): Promise<DeriveFromBookingsResponse> {
  const qs = accounts.length > 0 ? `?accounts=${accounts.join(',')}` : ''
  return apiFetch(`/finance/portfolio/derive${qs}`, { method: 'POST', body: JSON.stringify({}) })
}

// ----------------------------------------------------------------------
// Portfolio — securities across every readable depot (issue #1336)
// ----------------------------------------------------------------------

export interface PortfolioAccount {
  id: number
  label: string
  currency_code: string
  /** Closed depots are left out unless asked for. */
  closed: boolean
}

export interface PortfolioPosition {
  /** COALESCE(isin, wkn, name) — stable identity across depots. */
  key: string
  isin: string | null
  wkn: string | null
  name: string | null
  currency: string | null
  account_ids: number[]
  /** False when no depot currently holds it (sold out / transferred). */
  open: boolean
  amount: string | null
  price: string | null
  price_as_of: string | null
  /** 'quote': today's price from the quote provider; 'bank': the bank's last snapshot. */
  price_source: 'quote' | 'bank' | null
  /** When the quote was priced (ISO timestamp); null for the bank's price. */
  price_at: string | null
  value: string | null
  cost_basis: string | null
  cost_basis_per_unit: string | null
  cost_basis_source: CostBasisSource
  unrealized_gain: string | null
  unrealized_gain_pct: string | null
  /** Share of the portfolio's market value, in percent. */
  weight_pct: string | null
  realized_gain: string | null
  realized_gain_complete: boolean
  /** Net dividends / distributions received. */
  income: string | null
  yield_on_cost_pct: string | null
  fees: string | null
  taxes: string | null
  /** unrealized + realized + income. */
  total_return: string | null
  total_return_pct: string | null
  buy_count: number
  sell_count: number
  dividend_count: number
  first_transaction_at: string | null
  last_transaction_at: string | null
}

export interface PortfolioYear {
  year: number
  realized: string
  sell_count: number
  realized_complete: boolean
  income: string
  dividend_count: number
  fees: string
  taxes: string
  /** Buys − sells by net amount. */
  net_invested: string
}

export interface PortfolioSummary {
  /** Date of the newest bank snapshot. */
  as_of: string | null
  /** Date of the newest price of an open position (quote or snapshot). */
  price_as_of: string | null
  /** When the newest quote used was priced; null when every price is the bank's. */
  quotes_at: string | null
  market_value: string
  cost_basis: string
  cost_basis_complete: boolean
  unrealized_gain: string
  unrealized_gain_pct: string | null
  realized_gain: string
  realized_gain_ytd: string
  realized_gain_complete: boolean
  income: string
  income_ytd: string
  fees: string
  taxes: string
  total_return: string
  total_return_pct: string | null
  open_positions: number
  closed_positions: number
  transaction_count: number
}

export interface PortfolioResponse {
  /** Every depot with data the caller may read, closed ones flagged — for the scope selector. */
  accounts: PortfolioAccount[]
  /** Closed depots left out of this view (no `closed` flag, no explicit selection). */
  closed_hidden: number
  /** Always EUR: amounts in other currencies are converted at the rate of their day. */
  currency: string
  /** Whether any amount was in another currency, and which had no rate for its day. */
  fx: { converted: boolean; missing: FxMissingRate[] }
  summary: PortfolioSummary
  positions: PortfolioPosition[]
  years: PortfolioYear[]
}

export interface FxMissingRate {
  currency: string
  day: string
}

export async function getPortfolio(
  opts: { accounts?: number[]; closed?: boolean } = {},
): Promise<PortfolioResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  const qs = params.toString()
  return apiFetch(`/finance/portfolio${qs ? '?' + qs : ''}`)
}

// ── Performance over time (#1700) ────────────────────────────────────

export type PerformancePeriod = '1M' | 'YTD' | '1Y' | '3Y' | 'max'

export interface PerformancePoint {
  day: string
  /** Market value; null on a day a security held had no recent price. */
  value: string | null
  /** Net invested capital. */
  invested: string
  /** Time-weighted return since the period's start, percent. */
  twr_pct: string | null
}

export interface PerformanceFigures {
  from: string
  to: string
  /** The history does not reach back to the period's start. */
  shortened: boolean
  start_value: string
  end_value: string
  net_flow: string
  income: string
  gain: string
  twr_pct: string | null
  twr_pa_pct: string | null
  xirr_pct: string | null
  mwr_pct: string | null
  unvalued_days: number
}

export interface PositionPerformance extends PerformanceFigures {
  key: string
}

export interface PerformanceGroup extends PerformanceFigures {
  currency: string
  account_ids: number[]
  points: PerformancePoint[]
  gaps: Array<{ from: string; to: string }>
  unvalued_flows: number
  implied_inflow: string
  positions: PositionPerformance[]
}

export interface PortfolioPerformanceResponse {
  period: PerformancePeriod
  today: string
  price_stale_days: number
  mixed_currency: boolean
  groups: PerformanceGroup[]
}

export async function getPortfolioPerformance(
  opts: { accounts?: number[]; closed?: boolean; period?: PerformancePeriod; position?: string } = {},
): Promise<PortfolioPerformanceResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  if (opts.period) params.set('period', opts.period)
  if (opts.position) params.set('position', opts.position)
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/performance${qs ? '?' + qs : ''}`)
}

// ── Allocation, income over time, savings plans (#1700) ─────────────

export interface AllocationSlice {
  key: string
  label: string
  value: string
  weight_pct: string
  positions: number
}

export interface PortfolioAnalysisGroup {
  currency: string
  account_ids: number[]
  market_value: string
  by_security: AllocationSlice[]
  by_type: AllocationSlice[]
  concentrated: AllocationSlice[]
  unvalued_positions: number
  income: {
    months: Array<{ month: string; income: string; payouts: number }>
    years: Array<{ year: number; income: string; payouts: number }>
    ttm: string
    ttm_from: string
    current_yield_pct: string | null
    yield_on_cost_pct: string | null
  }
}

export interface PortfolioSavingsPlan extends PositionSavingsPlan {
  key: string
  name: string | null
  currency: string
}

export interface PortfolioAnalysisResponse {
  today: string
  mixed_currency: boolean
  concentration_threshold_pct: number
  groups: PortfolioAnalysisGroup[]
  by_currency: Array<{ currency: string; value: string; positions: number }>
  savings_plans: PortfolioSavingsPlan[]
}

export async function getPortfolioAnalysis(
  opts: { accounts?: number[]; closed?: boolean } = {},
): Promise<PortfolioAnalysisResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/analysis${qs ? '?' + qs : ''}`)
}

// ── Tax view (#1701) ─────────────────────────────────────────────

export type TaxPot = 'stock' | 'other'
export type TaxKind = 'kapitalertragsteuer' | 'solidaritaetszuschlag' | 'kirchensteuer' | 'quellensteuer' | 'sonstige' | 'unsplit'

export interface TaxPotFigures {
  gains: string
  losses: string
  net: string
  sale_count: number
  unknown_count: number
}

export interface TaxSale {
  transaction_id: number
  account_id: number
  account_label: string
  key: string
  name: string | null
  executed_at: string
  pot: TaxPot
  pot_guessed: boolean
  quantity: string
  proceeds: string | null
  cost: string | null
  gain: string | null
}

export interface TaxCertificate {
  document_id: number
  title: string | null
  owner: string
  values: Record<string, string>
}

export interface TaxCrossCheckLine {
  field: string
  label: string
  certificates: string | null
  depots: string | null
}

export interface PortfolioTaxResponse {
  currency: string
  years: number[]
  year: number
  accounts: PortfolioAccount[]
  account_ids: number[]
  pots: Record<TaxPot, TaxPotFigures>
  income: string
  income_count: number
  income_unknown_count: number
  accumulation_tax: string
  accumulation_count: number
  carry_in: Record<TaxPot, string>
  carry_out: Record<TaxPot, string>
  taxable: string
  taxes: Record<TaxKind, string>
  taxes_total: string
  sales: TaxSale[]
  complete: boolean
  fx_missing: FxMissingRate[]
  certificates: TaxCertificate[] | null
  cross_check: TaxCrossCheckLine[]
}

export async function getPortfolioTax(opts: { year?: number; accounts?: number[] } = {}): Promise<PortfolioTaxResponse> {
  const params = new URLSearchParams()
  if (opts.year) params.set('year', String(opts.year))
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/tax${qs ? '?' + qs : ''}`)
}

export interface PortfolioSettings {
  concentration_threshold_pct: number
}

export async function savePortfolioSettings(settings: PortfolioSettings): Promise<PortfolioSettings> {
  return apiFetch('/finance/portfolio/settings', { method: 'PUT', body: JSON.stringify(settings) })
}

export interface PortfolioTransaction extends Omit<DepotTransaction, 'created_at'> {
  account_label: string
  position_key: string
  /** Settlement documents this row was read from or confirmed by. */
  document_ids: number[]
}

export type DepotEnrichOutcome =
  | 'created'
  | 'enriched'
  | 'linked'
  | 'already_linked'
  | 'not_settlement'
  | 'no_holding'
  | 'conflict'
  /** Rules and model disagree and the figures do not settle it: nothing was booked. */
  | 'unverified'
  /** A tax statement with no transaction of the same security, kind and quantity to add its tax to. */
  | 'no_transaction'
  /** Executed before the depot's start day: nothing was booked. */
  | 'before_watch'

export interface DepotEnrichResult {
  document_id: number
  outcome: DepotEnrichOutcome
  depot_transaction_id: number | null
  account_id: number | null
  detail: string | null
  /** Net amount read from the statement. */
  statement_net: string | null
  /** Net amount of the matched transaction. */
  transaction_net: string | null
  /** What the statement identified itself by — the reason when no depot matched. */
  isin: string | null
  wkn: string | null
  depot_number: string | null
  /** How the depot was found; null when none was. */
  matched_by: 'holding' | 'depot_number' | 'transactions' | 'booking' | null
  /** Where the execution date came from. */
  date_source: 'statement' | 'document_date' | null
  /** What happened with the language model for this read. */
  llm_status: SettlementLlmStatus | null
  /** Rules and model disagreed and the booking's net decided between them. */
  checked_against_booking?: boolean
}

/** used = asked now · cached = earlier answer · unavailable = service down · skipped / off = not asked */
export type SettlementLlmStatus = 'used' | 'cached' | 'unavailable' | 'skipped' | 'off'

export type SettlementFieldSource = 'both' | 'rules' | 'llm' | 'derived' | null

export interface SettlementFieldSourceInfo {
  rules: string | null
  llm: string | null
  source: SettlementFieldSource
  disagree: boolean
  /** The taxes' sign was turned because only that way the figures add up. */
  sign_turned?: boolean
  /** Snapped to a security the app already knows: what was read. */
  known_from?: string
}

export interface SettlementCheck {
  name: 'net_equation' | 'quantity_price' | 'isin_checksum' | 'date_plausible'
  result: 'ok' | 'failed' | 'skipped'
  detail: string | null
}

// What the parser read from one document

export type SettlementRejection =
  | 'no_text'
  | 'insurance'
  | 'cost_info'
  | 'tax_summary'
  | 'account_statement'
  | 'several_bookings'
  | 'depot_statement'
  | 'llm_other'
  | 'no_kind'
  | 'no_identifier'
  | 'no_date'
  | 'no_amount'

export interface SettlementInspectionFields {
  kind: string | null
  isin: string | null
  wkn: string | null
  name: string | null
  depot_number: string | null
  executed_at: string | null
  quantity: string | null
  price: string | null
  gross: string | null
  fees: string | null
  tax: string | null
  net: string | null
  currency: string | null
}

export interface SettlementInspectionLink {
  depot_transaction_id: number
  account_id: number
  account_label: string
  position_key: string
  kind: string
  executed_at: string
  net_amount: string | null
}

export interface SettlementInspection {
  document_id: number
  title: string | null
  doc_date: string | null
  /** 'rules' without a model answer, 'rules+llm' with one. */
  method: 'rules' | 'rules+llm'
  /** True when the model's answer took part in this reading. */
  llm_fallback_used: boolean
  llm_status: SettlementLlmStatus
  /** Per field: what each source read and which one was used. */
  sources: Record<keyof SettlementInspectionFields, SettlementFieldSourceInfo>
  /** Arithmetic and format checks the used reading was put through. */
  checks: SettlementCheck[]
  /** 'unverified': rules and model disagree and the figures do not settle it. */
  verdict: 'ok' | 'unverified'
  is_settlement: boolean
  /** A tax statement on its own: it only adds the tax to an existing transaction. */
  tax_statement?: boolean
  /** A credit note whose amount is before taxes: a separate tax statement completes it. */
  tax_pending?: boolean
  /** Accumulated income or a Vorabpauschale: only the tax charged is booked. */
  accumulation?: boolean
  /** Which kind of paper: its fields, checks and matching follow from it. */
  paper_type?: 'trade' | 'dividend' | 'tax_statement' | 'accumulation' | null
  rejection: SettlementRejection | null
  fields: SettlementInspectionFields
  /** Printed label each field was read after. */
  labels: Partial<Record<keyof SettlementInspectionFields, string>>
  /** What enrichment would do now (dry run). */
  depot: (DepotEnrichResult & { account_label: string | null }) | null
  links: SettlementInspectionLink[]
  /** A depot statement: the positions it lists and whether each went into the holdings. */
  statement: StatementInspection | null
}

export interface StatementInspectionPosition {
  isin: string | null
  wkn: string | null
  name: string | null
  quantity: string | null
  price: string | null
  value: string | null
  currency: string | null
  checked: boolean | null
  source: 'llm' | 'rules' | 'both'
  /** A holdings row for this security was stored from this paper. */
  stored: boolean
  /** The depot's word on the security; "ignored" when the user took it out of the depot. */
  security_status: 'confirmed' | 'proposed' | 'ignored' | null
}

export interface StatementInspection {
  as_of: string | null
  depot_number: string | null
  account_label: string | null
  result: {
    outcome: string
    account_id: number | null
    positions_found: number
    positions_stored: number
    positions_proposed: number
    positions_ignored: number
    positions_unreadable: number
    detail: string | null
    ignored: boolean
    llm_status: string | null
  }
  positions: StatementInspectionPosition[]
  /** Holdings rows stored from this paper that the reading no longer lists. */
  stored_only: Array<{ isin: string | null; wkn: string | null; name: string | null; quantity: string | null }>
}

export async function inspectSettlementDocument(documentId: number): Promise<SettlementInspection> {
  return apiFetch(`/finance/portfolio/documents/${documentId}/inspection`)
}

// What needs a look (#1336, stage 4)

export interface PortfolioReviewConflict {
  document_id: number
  document_title: string | null
  account_id: number
  account_label: string
  depot_transaction_id: number
  position_key: string
  name: string | null
  kind: string
  executed_at: string
  statement_net: string | null
  transaction_net: string | null
  /** Marked "ignore for depots" (listed only with `ignored: true`). */
  ignored?: boolean
}

export interface PortfolioReviewDocument {
  document_id: number
  document_title: string | null
  doc_date: string | null
  /** What the statement identified itself by — why no depot matched. */
  isin: string | null
  wkn: string | null
  depot_number: string | null
  /** Marked "ignore for depots" (listed only with `ignored: true`). */
  ignored?: boolean
}

export interface HoldingGap {
  account_id: number
  position_key: string
  from: string
  to: string
  /** The depot statements the two stands were read from (null: the bank's sync). */
  from_document_id: number | null
  to_document_id: number | null
  amount_before: string
  amount_after: string
  delta: string
  explained: string
  /** Shares no transaction accounts for (signed). */
  unexplained: string
  transaction_count: number
  /** New shares per old one of a split nobody booked that makes the change add up; null otherwise. */
  split_ratio: number | null
}

export interface PortfolioReviewHoldingGap extends HoldingGap {
  account_label: string
  name: string | null
}

/** A security met in bookings or papers that the depot's master has not confirmed. */
export interface PortfolioReviewSecurity {
  id: number
  account_id: number
  account_label: string
  isin: string | null
  wkn: string | null
  name: string | null
  status: 'confirmed' | 'proposed' | 'ignored'
  source: 'bank' | 'booking' | 'document' | 'user'
  first_seen_at: string
  /** Bookings and papers it was met in. */
  bookings: number
  documents: number
  document_ids: number[]
  /** Ignored by the user (listed only with `ignored: true`). */
  ignored: boolean
}

export interface PortfolioReviewResponse {
  conflicts: PortfolioReviewConflict[]
  unmatched_documents: PortfolioReviewDocument[]
  /** Rules and model read different figures that do not add up: nothing was booked. */
  unverified_documents: PortfolioReviewDocument[]
  holding_gaps: PortfolioReviewHoldingGap[]
  unverifiable_changes: number
  /** Ignored documents that fall into none of the groups (only with `ignored: true`). */
  ignored_other?: PortfolioReviewDocument[]
  /** How many documents are marked "ignore for depots". */
  ignored_count?: number
  /** How many securities the depots ignore (taken out, or a proposal turned down). */
  ignored_securities_count?: number
  /** Dividends booked from a notice of accumulated income or a Vorabpauschale. */
  misbooked_accumulations?: PortfolioMisbookedAccumulation[]
  /** Securities proposed by bookings or papers, for the user to take in or ignore. */
  new_securities?: PortfolioReviewSecurity[]
  /** Depot statements and reportings that could not be placed in a depot. */
  unplaced_statements?: PortfolioReviewStatement[]
}

/** A depot statement no depot could be found for. */
export interface PortfolioReviewStatement {
  document_id: number
  document_title: string | null
  doc_date: string | null
  /** The day the statement states the holdings for. */
  as_of: string | null
  depot_number: string | null
  /** Positions with an identifier the statement lists. */
  positions: number
  /** The identifiers listed (ISIN, else WKN), at most five. */
  identifiers: string[]
  /** Marked "ignore for depots" (listed only with `ignored: true`). */
  ignored?: boolean
}

export interface PortfolioMisbookedAccumulation {
  depot_transaction_id: number
  account_id: number
  account_label: string
  document_id: number
  isin: string | null
  wkn: string | null
  name: string | null
  executed_at: string
  net_amount: string | null
  /** Tax the notice says was charged, or null when none was. */
  tax: string | null
}

/** Turn a dividend booked from an accumulation notice into the tax it charged (or remove it). */
export async function correctAccumulationTransaction(
  depotTransactionId: number,
): Promise<{ depot_transaction_id: number; result: 'rebooked_as_tax' | 'removed' | 'unlinked' | 'not_found' }> {
  return apiFetch(`/finance/portfolio/transactions/${depotTransactionId}/correct-accumulation`, {
    method: 'POST',
    body: JSON.stringify({ depotTransactionId }),
  })
}

export async function getPortfolioReview(
  opts: { accounts?: number[]; closed?: boolean; ignored?: boolean } = {},
): Promise<PortfolioReviewResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  if (opts.ignored) params.set('ignored', 'true')
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/review${qs ? '?' + qs : ''}`)
}

/** Mark a document as irrelevant to the depots, or take that back. */
export interface SecurityDecisionResult {
  security_id: number
  status: 'confirmed' | 'proposed' | 'ignored'
  rederived: number
  documents_read: number
}

/** The user's word on a proposed security: take it in, ignore it, or undo a decision. */
export async function decideDepotSecurity(
  securityId: number,
  decision: 'confirm' | 'ignore' | 'propose',
): Promise<SecurityDecisionResult> {
  return apiFetch(`/finance/portfolio/securities/${securityId}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  })
}

/** A depot with the day it is looked at from (null: the whole history). */
export interface DepotWatchFrom {
  account_id: number
  label: string
  closed: boolean
  watch_from: string | null
}

export async function listDepotWatchFrom(): Promise<{ depots: DepotWatchFrom[] }> {
  return apiFetch('/finance/portfolio/watch-from')
}

export interface SetDepotWatchFromResponse {
  account_id: number
  watch_from: string | null
  holdings_removed: number
  transactions_removed: number
}

/** Set the day a depot is looked at from; what was read in before it is deleted. */
export async function setDepotWatchFrom(accountId: number, watchFrom: string | null): Promise<SetDepotWatchFromResponse> {
  return apiFetch(`/finance/portfolio/depots/${accountId}/watch-from`, {
    method: 'PUT',
    body: JSON.stringify({ watch_from: watchFrom }),
  })
}

export async function setSettlementDocumentIgnored(documentId: number, ignored: boolean): Promise<void> {
  await apiFetch(
    `/finance/portfolio/documents/${documentId}/ignore`,
    ignored ? { method: 'POST', body: JSON.stringify({ documentId }) } : { method: 'DELETE' },
  )
}

export interface ResetDocumentReadingsResponse {
  /** Transactions deleted (created or completed from documents). */
  removed: number
  /** Manual transactions that only lost their link to a document. */
  unlinked: number
  /** Stored model answers cleared. */
  answers_cleared: number
  /** Transactions derived again from account bookings. */
  rederived: number
}

/** Take back everything documents put into the depots, so they can be read in afresh. */
export async function resetDocumentReadings(accounts: number[] = []): Promise<ResetDocumentReadingsResponse> {
  const qs = accounts.length > 0 ? `?accounts=${accounts.join(',')}` : ''
  return apiFetch(`/finance/portfolio/documents/reset${qs}`, { method: 'POST', body: JSON.stringify({}) })
}

/** Resolve a conflict in the statement's favour. */
export async function applySettlementDocument(documentId: number): Promise<DepotEnrichResult> {
  return apiFetch(`/finance/portfolio/documents/${documentId}/apply`, {
    method: 'POST',
    body: JSON.stringify({ documentId }),
  })
}

export interface EnrichDepotDocumentsResponse {
  documents_examined: number
  created: number
  enriched: number
  linked: number
  already_linked: number
  skipped_not_settlement: number
  skipped_no_holding: number
  conflicts: number
  unverified: number
  /** Tax statements without a transaction to add their tax to. */
  skipped_no_transaction?: number
  errors: string[]
  results: DepotEnrichResult[]
  /** Pass as `before` to examine the next page; null once every pending document was examined. */
  next_before: number | null
}

export interface EnrichRunTotals {
  documents_examined: number
  created: number
  enriched: number
  linked: number
  conflicts: number
  unverified: number
  skipped_no_holding: number
  skipped_no_transaction: number
  /** Papers about a security the depot's master has not confirmed. */
  skipped_unknown_security?: number
  /** Papers the model could not read yet: nothing booked, read again later. */
  waiting_for_model?: number
  /** Depot statements and reportings read into holdings snapshots. */
  statements_stored?: number
  /** Statements no depot could be found for — listed on the review page. */
  statements_unplaced?: number
  /** Positions on statements about securities the master has not confirmed: proposed. */
  statement_positions_proposed?: number
  /** Papers the rules did not recognise that the model took for a settlement or a statement. */
  papers_recognized?: number
}

/** A read of the settlement documents running (or run) on the server. */
export interface EnrichRun {
  id: number
  status: 'running' | 'done' | 'failed'
  started_at: string
  finished_at: string | null
  account_ids: number[]
  totals: EnrichRunTotals
  error: string | null
}

/** Start reading the documents on the server; a run already going is answered instead. */
export async function startDocumentEnrichRun(accounts: number[] = []): Promise<{ run: EnrichRun }> {
  return apiFetch('/finance/portfolio/documents/enrich/start', {
    method: 'POST',
    body: JSON.stringify(accounts.length > 0 ? { accounts: accounts.join(',') } : {}),
  })
}

/** The caller's running or last run, null when none since the app started. */
export async function getDocumentEnrichRun(): Promise<{ run: EnrichRun | null }> {
  return apiFetch('/finance/portfolio/documents/enrich/status')
}

/** Read every unlinked settlement document into the depots the caller may write to. */
export async function enrichDepotTransactionsFromDocuments(
  opts: { accounts?: number[]; limit?: number; before?: number | null } = {},
): Promise<EnrichDepotDocumentsResponse> {
  const body: Record<string, unknown> = {}
  if (opts.accounts && opts.accounts.length > 0) body.accounts = opts.accounts.join(',')
  if (opts.limit !== undefined) body.limit = opts.limit
  if (opts.before != null) body.before = opts.before
  return apiFetch('/finance/portfolio/documents/enrich', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export type PortfolioTxSortField = 'account' | 'executed_at' | 'net_amount' | 'name'

export interface ListPortfolioTransactionsOptions {
  accounts?: number[]
  /** Include closed depots when no `accounts` are given. */
  closed?: boolean
  position?: string
  kind?: string
  q?: string
  from?: string
  to?: string
  sortBy?: PortfolioTxSortField
  sortDir?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

export interface PortfolioTransactionsResponse {
  items: PortfolioTransaction[]
  total: number
  /** Sums over the whole filtered set, not just this page. */
  sums: { net_amount: string; fees: string; taxes: string }
}

export async function listPortfolioTransactions(
  opts: ListPortfolioTransactionsOptions = {},
): Promise<PortfolioTransactionsResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  if (opts.position) params.set('position', opts.position)
  if (opts.kind) params.set('kind', opts.kind)
  if (opts.q) params.set('q', opts.q)
  if (opts.from) params.set('from', opts.from)
  if (opts.to) params.set('to', opts.to)
  if (opts.sortBy) params.set('sortBy', opts.sortBy)
  if (opts.sortDir) params.set('sortDir', opts.sortDir)
  if (opts.limit !== undefined) params.set('limit', String(opts.limit))
  if (opts.offset !== undefined) params.set('offset', String(opts.offset))
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/transactions${qs ? '?' + qs : ''}`)
}

// One position in detail (#1336, stage 3)

export interface PositionAccountShare {
  account_id: number
  account_label: string
  amount: string | null
  value: string | null
  cost_basis: string | null
  cost_basis_source: CostBasisSource
  as_of: string | null
}

export interface PositionHistoryPoint {
  as_of: string
  amount: string | null
  price: string | null
  value: string | null
  /** 'bank': a snapshot; 'quote': a close or today's quote after the last snapshot. */
  source: 'bank' | 'quote'
}

export interface PositionSale {
  transaction_id: number
  account_id: number
  executed_at: string
  quantity: string
  proceeds: string
  /** Null when a buy before it has no quantity or price. */
  cost: string | null
  cost_per_unit: string | null
  gain: string | null
  /** The lots the sale consumed, oldest first (FIFO). */
  lots: Array<{ acquired_at: string; quantity: string; cost: string | null }>
}

export interface PositionYear {
  year: number
  realized: string
  /** False when a sale that year has unknown costs (left out of `realized`). */
  realized_complete: boolean
  sell_count: number
  income: string
  dividend_count: number
  fees: string
  taxes: string
}

export interface PortfolioPositionResponse {
  currency: string
  position: PortfolioPosition
  accounts: PositionAccountShare[]
  /** Day series summed over the depots in scope, oldest first. */
  history: PositionHistoryPoint[]
  /** Every transaction of the position, newest first. */
  transactions: PortfolioTransaction[]
  /** Each evaluated sale with the cost it was matched against, newest first. */
  sales: PositionSale[]
  years: PositionYear[]
  /** Share changes between snapshots no transaction accounts for. */
  holding_gaps: HoldingGap[]
  /** Share changes that could not be checked (a transaction lacks its quantity). */
  unverifiable_changes: number
  /** Per depot: the security in the master, and what taking it out would delete. */
  depots?: PositionDepotSecurity[]
  /** Buys at a regular interval and a steady amount, per depot (#1700). */
  savings_plans?: PositionSavingsPlan[]
}

export type SavingsPlanInterval = 'monthly' | 'bimonthly' | 'quarterly' | 'semiannual' | 'annual'

export interface PositionSavingsPlan {
  account_id: number
  account_label: string
  interval: SavingsPlanInterval
  /** Median cash per execution. */
  amount: string
  executions: number
  first: string
  last: string
  /** The next execution is not overdue by more than half an interval. */
  active: boolean
  next: string | null
}

/** The security in one depot's master, for "Aus Depot entfernen". */
export interface PositionDepotSecurity {
  account_id: number
  /** The master row a collection holds (#1548); null when the depot has no entry. */
  security_id: number | null
  account_label: string
  /** null: the depot has no entry yet (rows from before the master). */
  status: 'confirmed' | 'proposed' | 'ignored' | null
  /** The bank's latest snapshot lists it: it cannot be removed. */
  bank_held: boolean
  /** Day of the bank's latest snapshot when that lists it — current, or outdated by a newer statement. */
  bank_as_of: string | null
  writable: boolean
  removable_transactions: number
  removable_holdings: number
}

export interface RemovePositionResult {
  security_id: number
  transactions_removed: number
  holdings_removed: number
}

/** Take a security added by mistake out of one depot: ignored from now on, its read rows deleted. */
export async function removePositionFromDepot(key: string, accountId: number): Promise<RemovePositionResult> {
  return apiFetch(`/finance/portfolio/positions/${encodeURIComponent(key)}/remove`, {
    method: 'POST',
    body: JSON.stringify({ accountId }),
  })
}

export async function getPortfolioPosition(
  key: string,
  opts: { accounts?: number[]; closed?: boolean } = {},
): Promise<PortfolioPositionResponse> {
  const params = new URLSearchParams()
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  if (opts.closed) params.set('closed', 'true')
  const qs = params.toString()
  return apiFetch(`/finance/portfolio/positions/${encodeURIComponent(key)}${qs ? '?' + qs : ''}`)
}

// ----------------------------------------------------------------------
// Overview (configurable landing page)
// ----------------------------------------------------------------------

export interface OverviewAccount {
  id: number
  label: string
  type_kind: string
  type_label: string
  currency_code: string
  currency_symbol: string
  /** Latest balance (numeric as string) or null when none recorded yet. */
  balance: string | null
  /** ISO timestamp of the latest balance row, null when none. */
  balance_as_of: string | null
  /** Count of recent transactions still without a user-source tag. */
  pending_count: number
  /** The linked bankcontact's sync is stuck on a TAN (pending or
   *  expired). Set on every account of that bankcontact; null for
   *  manual accounts and after a sync that did not stop on a TAN. */
  sync_attention: 'tan-required' | 'tan-expired' | null
  bankcontact_id: number | null
  bankcontact_name: string | null
}

export interface OverviewSection {
  name: string
  accounts: OverviewAccount[]
}

export interface OverviewResponse {
  user_email: string
  sections: OverviewSection[]
  unassigned: OverviewAccount[]
  /** True when no user config is saved yet — UI surfaces a hint. */
  is_default: boolean
}

export interface SaveOverviewSection {
  name: string
  account_ids: number[]
}

export interface SaveOverviewResponse {
  saved: true
  sections_saved: number
  accounts_saved: number
}

export async function getOverview(): Promise<OverviewResponse> {
  return apiFetch('/finance/overview')
}

export async function saveOverview(
  sections: SaveOverviewSection[],
): Promise<SaveOverviewResponse> {
  return apiFetch('/finance/overview', {
    method: 'PUT',
    body: JSON.stringify({ sections }),
  })
}

// ----------------------------------------------------------------------
// Account access (ACL) — admin only
// ----------------------------------------------------------------------

export interface AccessEntry {
  user_id: number
  user_email: string
  user_name: string
  level: 'read' | 'write'
}

export async function listAccess(accountId: number): Promise<{
  items: AccessEntry[]
}> {
  return apiFetch(`/finance/admin/access/${accountId}`)
}

export async function putAccess(
  accountId: number,
  entries: Array<{ user_id: number; level: 'read' | 'write' }>,
): Promise<{
  items: AccessEntry[]
  diff: { inserted: number; updated: number; deleted: number }
}> {
  return apiFetch(`/finance/admin/access/${accountId}`, {
    method: 'PUT',
    body: JSON.stringify({ accountId, entries }),
  })
}

// ----------------------------------------------------------------------
// Transactions
// ----------------------------------------------------------------------

export interface TagOnTransaction {
  name: string
  source: 'user' | 'ai'
  confidence: number | null
}

export interface Transaction {
  id: number
  account_id: number
  booking_date: string
  value_date: string | null
  amount: string
  currency_code: string
  purpose: string | null
  counterparty: string | null
  counterparty_iban: string | null
  counterparty_bic: string | null
  end_to_end_ref: string | null
  mandate_ref: string | null
  creditor_id: string | null
  bank_ref: string | null
  originator_name: string | null
  recipient_name: string | null
  funds_code: string | null
  transaction_type: string | null
  transaction_code: string | null
  entry_text: string | null
  prima_nota_no: string | null
  original_amount: string | null
  original_currency_code: string | null
  exchange_rate: string | null
  notice: string | null
  reviewed_at?: string | null
  is_tax_relevant?: boolean
  /** True when at least one split of this booking is tax-relevant. */
  has_tax_relevant_split?: boolean
  tags: TagOnTransaction[]
  created_at: string | null
}

export interface ListTransactionsQuery {
  accountId?: number
  /** Only the bookings in this collection (#1548). */
  collectionId?: number
  /** Multiple account ids — used by the overview's "Alle Buchungen"
   *  view to pool transactions across all accounts of a section. */
  accountIds?: number[]
  /** Free-text or amount search (matches counterparty/purpose, or
   *  exact |amount| when the value parses as a number). */
  q?: string
  /** Filter by tag names (any-of match across user + ai tags). */
  tags?: string[]
  /** `true` = only tax-relevant bookings or bookings with a
   *  tax-relevant split, `false` = only those without. */
  taxRelevant?: boolean
  /** Absolute amount bounds, inclusive (a 100 € expense matches 100). */
  amountMin?: number
  amountMax?: number
  /** `in` = money in (amount > 0), `out` = money out (amount < 0). */
  direction?: 'in' | 'out'
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export async function listTransactions(
  q: ListTransactionsQuery = {},
): Promise<{ items: Transaction[]; total: number }> {
  const params = new URLSearchParams()
  if (q.accountId !== undefined) params.set('accountId', String(q.accountId))
  if (q.collectionId !== undefined) params.set('collectionId', String(q.collectionId))
  if (q.accountIds && q.accountIds.length > 0) {
    params.set('accountIdsCsv', q.accountIds.join(','))
  }
  if (q.q && q.q.trim().length > 0) params.set('q', q.q.trim())
  if (q.tags && q.tags.length > 0) params.set('tagsCsv', q.tags.join(','))
  if (q.taxRelevant !== undefined) params.set('taxRelevant', String(q.taxRelevant))
  if (q.amountMin !== undefined) params.set('amountMin', String(q.amountMin))
  if (q.amountMax !== undefined) params.set('amountMax', String(q.amountMax))
  if (q.direction) params.set('direction', q.direction)
  if (q.from) params.set('from', q.from)
  if (q.to) params.set('to', q.to)
  if (q.limit !== undefined) params.set('limit', String(q.limit))
  if (q.offset !== undefined) params.set('offset', String(q.offset))
  const qs = params.toString()
  return apiFetch(`/finance/transactions${qs ? '?' + qs : ''}`)
}

export async function getTransaction(id: number): Promise<Transaction> {
  return apiFetch(`/finance/transactions/${id}`)
}

export interface CreateTransactionInput {
  account_id: number
  booking_date: string
  value_date?: string | null
  amount: number | string
  currency_code?: string
  purpose?: string
  notice?: string
  counterparty?: string
  counterparty_iban?: string
  tags?: string[]
  receipt_document_id?: number
}

export async function createTransaction(
  input: CreateTransactionInput,
): Promise<Transaction> {
  return apiFetch('/finance/transactions', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export interface UpdateTransactionInput {
  notice?: string | null
  booking_date?: string
  value_date?: string | null
  amount?: string | number
  counterparty?: string | null
  purpose?: string | null
}

export async function updateTransaction(
  id: number,
  input: UpdateTransactionInput,
): Promise<Transaction> {
  return apiFetch(`/finance/transactions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export async function deleteTransaction(id: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/finance/transactions/${id}`, { method: 'DELETE' })
}

export interface BatchNoticeInput {
  transaction_ids: number[]
  notice: string
  mode: 'replace' | 'append'
}

export interface BatchNoticeResponse {
  affected_transactions: number
  skipped_unauthorized: number
}

export async function batchNotice(
  input: BatchNoticeInput,
): Promise<BatchNoticeResponse> {
  return apiFetch('/finance/transactions/batch-notice', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export interface BatchMutationResponse {
  affected_transactions: number
  skipped_unauthorized: number
}

export function batchReview(transaction_ids: number[], value: boolean): Promise<BatchMutationResponse> {
  return apiFetch('/finance/transactions/batch-review', {
    method: 'POST', body: JSON.stringify({ transaction_ids, value }),
  })
}

export function batchTaxRelevant(transaction_ids: number[], value: boolean): Promise<BatchMutationResponse> {
  return apiFetch('/finance/transactions/batch-tax-relevant', {
    method: 'POST', body: JSON.stringify({ transaction_ids, value }),
  })
}

export function mergeCounterparties(input: {
  transaction_ids: number[]
  canonical_name: string
  set_iban?: string | null
  set_bic?: string | null
}): Promise<BatchMutationResponse> {
  return apiFetch('/finance/transactions/merge-counterparties', {
    method: 'POST', body: JSON.stringify(input),
  })
}

export interface BasketSnapshot {
  id: number
  name: string
  tx_ids: number[]
  created_at: string
  updated_at: string
}

export function listBasketSnapshots(): Promise<{ items: BasketSnapshot[] }> { return apiFetch('/finance/basket-snapshots') }
export function saveBasketSnapshot(name: string, transaction_ids: number[]): Promise<BasketSnapshot> {
  return apiFetch('/finance/basket-snapshots', { method: 'POST', body: JSON.stringify({ name, transaction_ids }) })
}
export function loadBasketSnapshot(id: number): Promise<BasketSnapshot & { transaction_ids: number[]; missing: number }> { return apiFetch(`/finance/basket-snapshot?id=${encodeURIComponent(String(id))}`) }
export function deleteBasketSnapshot(id: number): Promise<{ deleted: boolean }> { return apiFetch(`/finance/basket-snapshot?id=${encodeURIComponent(String(id))}`, { method: 'DELETE' }) }

export interface TransactionSplit {
  id?: number
  amount: string | number
  tags: string[]
  notice?: string | null
  is_tax_relevant?: boolean
}
export function getTransactionSplits(transactionId: number): Promise<{ items: TransactionSplit[] }> { return apiFetch(`/finance/transaction-splits?id=${encodeURIComponent(String(transactionId))}`) }
export function setTransactionSplits(transactionId: number, splits: TransactionSplit[]): Promise<{ saved: number }> {
  return apiFetch(`/finance/transaction-splits?id=${encodeURIComponent(String(transactionId))}`, { method: 'PUT', body: JSON.stringify({ splits }) })
}

/**
 * Fetches the CSV export for `ids` and triggers a browser download.
 * The endpoint streams text/csv with a UTF-8 BOM so Excel opens
 * umlauts correctly; we read it as a Blob, build an object URL, and
 * click a hidden anchor.
 */
export async function downloadTransactionsCsv(ids: number[]): Promise<void> {
  if (ids.length === 0) return
  const token = localStorage.getItem('auth_token')
  const url = `${API_BASE_URL}/finance/transactions/export?ids=${ids.join(',')}`
  const resp = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
  })
  if (!resp.ok) {
    throw new Error(`Export fehlgeschlagen (${resp.status})`)
  }
  const blob = await resp.blob()
  const disposition = resp.headers.get('Content-Disposition') ?? ''
  const match = /filename="([^"]+)"/.exec(disposition)
  const filename =
    match?.[1] ?? `basket-${new Date().toISOString().slice(0, 10)}.csv`
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(objectUrl)
}

export interface TransactionPdfExportOptions {
  title: string
  includeDate: boolean
  includeCounterparty: boolean
  includePurpose: boolean
  includeAmount: boolean
  includeNotice: boolean
  includeTags: boolean
}

export async function downloadTransactionsPdf(ids: number[], options: TransactionPdfExportOptions): Promise<void> {
  if (ids.length === 0) return
  const token = localStorage.getItem('auth_token')
  const params = new URLSearchParams({
    ids: ids.join(','),
    title: options.title,
    include_date: options.includeDate ? '1' : '0',
    include_counterparty: options.includeCounterparty ? '1' : '0',
    include_purpose: options.includePurpose ? '1' : '0',
    include_amount: options.includeAmount ? '1' : '0',
    include_notice: options.includeNotice ? '1' : '0',
    include_tags: options.includeTags ? '1' : '0',
  })
  const resp = await fetch(`${API_BASE_URL}/finance/transactions/export-pdf?${params.toString()}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
  })
  if (!resp.ok) throw new Error(`PDF-Export fehlgeschlagen (${resp.status})`)
  const blob = await resp.blob()
  const disposition = resp.headers.get('Content-Disposition') ?? ''
  const match = /filename="([^"]+)"/.exec(disposition)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = match?.[1] ?? `transaktionen-${new Date().toISOString().slice(0, 10)}.pdf`
  anchor.click()
  URL.revokeObjectURL(url)
}

export interface RecentRecipient {
  counterparty: string
  tags: string[]
}

export async function recentCashRecipients(): Promise<{ items: RecentRecipient[] }> {
  return apiFetch('/finance/transactions/recent-cash-recipients')
}

export async function searchRecipients(q: string): Promise<{ items: RecentRecipient[] }> {
  return apiFetch(`/finance/transactions/recipients?q=${encodeURIComponent(q)}`)
}

export async function promoteAiTag(
  id: number,
  tag: string,
): Promise<{ promoted: boolean; tags: TagOnTransaction[] }> {
  return apiFetch(`/finance/transactions/${id}/tags/promote`, {
    method: 'POST',
    body: JSON.stringify({ id, tag }),
  })
}

export async function rejectAiTag(
  id: number,
  tag: string,
): Promise<{ rejected: boolean; tags: TagOnTransaction[] }> {
  return apiFetch(`/finance/transactions/${id}/tags/reject`, {
    method: 'POST',
    body: JSON.stringify({ id, tag }),
  })
}

export interface BatchTagInput {
  transaction_ids: number[]
  add?: string[]
  remove?: string[]
  replace?: boolean
  promote_ai_tags?: boolean
}

export async function batchTag(input: BatchTagInput): Promise<{
  affected_transactions: number
  added_links: number
  removed_links: number
}> {
  return apiFetch('/finance/transactions/batch-tag', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

// ----------------------------------------------------------------------
// Tags
// ----------------------------------------------------------------------

export interface Tag {
  id: number
  name: string
  source: 'user' | 'ai'
  created_at: string | null
}

export async function listTags(
  source: 'user' | 'ai' | 'all' = 'user',
): Promise<{ items: Tag[] }> {
  return apiFetch(`/finance/tags?source=${source}`)
}

export async function suggestTagsBatch(
  q: { accountId?: number; from?: string; to?: string; limit?: number } = {},
): Promise<{ attempted: number; succeeded: number }> {
  return apiFetch('/finance/tags/suggest', {
    method: 'POST',
    body: JSON.stringify(q),
  })
}

// ----------------------------------------------------------------------
// Totals: subtotals by tag or period and a grand total
// ----------------------------------------------------------------------

export type TotalsGroupBy = 'none' | 'tag' | 'month' | 'quarter' | 'year'

export interface TotalsGroup {
  key: string
  label: string
  count: number
  /** Cents. */
  sum: number
}

export interface TransactionTotals {
  group_by: TotalsGroupBy
  currency: string
  count: number
  /** Cents. */
  total: number
  /** Each booking in exactly one group: the sums add up to `total`. */
  groups: TotalsGroup[]
  first_date: string | null
  last_date: string | null
  other_currencies: { currency: string; count: number; total: number }[]
}

/** Sums of the bookings of a transaction Sammelmappe the caller may read. */
export async function collectionTransactionTotals(params: {
  collectionId: number
  groupBy: TotalsGroupBy
  groupTags?: string[]
}): Promise<TransactionTotals> {
  return apiFetch('/finance/transactions/totals', {
    method: 'POST',
    body: JSON.stringify({
      collection_id: params.collectionId,
      group_by: params.groupBy,
      group_tags: params.groupTags?.length ? params.groupTags : undefined,
    }),
  })
}

// ----------------------------------------------------------------------
// Tag Queue (admin)
// ----------------------------------------------------------------------

export interface TagQueueServiceStatus {
  pending: number
  processing: number
  failed: number
  done: number
}

export interface TagQueueStatusResponse {
  status: TagQueueServiceStatus
}

export async function getFinanceTagQueueStatus(): Promise<TagQueueStatusResponse> {
  return apiFetch('/finance/tag-queue/status', { method: 'GET' })
}

export async function retryFailedFinanceTagJobs(): Promise<{ requeued: number }> {
  return apiFetch('/finance/tag-queue/retry-failed', { method: 'POST', body: '{}' })
}

export async function cancelPendingFinanceTagJobs(): Promise<{ cancelled: number }> {
  return apiFetch('/finance/tag-queue/cancel', { method: 'POST', body: '{}' })
}

export async function reenqueueAllFinanceTagJobs(): Promise<{ enqueued: number }> {
  return apiFetch('/finance/tag-queue/reenqueue', { method: 'POST', body: '{}' })
}

export interface AnomalyRunResult {
  accounts: number
  transactions_processed: number
  mandates_created: number
  mandates_updated: number
  anomalies_created: number
}

export async function runAnomalyDetection(reset = false): Promise<AnomalyRunResult> {
  return apiFetch('/finance/anomalies/run', {
    method: 'POST',
    body: JSON.stringify({ reset }),
  })
}

export interface DuplicateTransactionInfo {
  id: number
  booking_date: string
  amount: string
  purpose: string | null
}

export interface AnomalyItem {
  id: number
  type: 'amount_change' | 'duplicate' | 'new_mandate' | 'missing_transaction' | string
  score: number
  details: Record<string, unknown>
  created_at: string
  transaction_id: number | null
  mandate_id: number | null
  counterparty: string | null
  message: string
  duplicate_transactions?: DuplicateTransactionInfo[]
}

export interface ListAnomaliesResponse {
  anomalies: AnomalyItem[]
  total: number
}

export async function listAnomalies(): Promise<ListAnomaliesResponse> {
  return apiFetch('/finance/anomalies')
}

export async function acknowledgeAnomaly(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/finance/anomalies/${id}/acknowledge`, { method: 'POST', body: '{}' })
}

export interface MandateHistoryItem {
  id: number
  booking_date: string
  amount: string
  purpose: string | null
}

export interface MandateHistoryResponse {
  mandate_id: number
  counterparty: string | null
  items: MandateHistoryItem[]
}

export async function getMandateHistory(mandateId: number): Promise<MandateHistoryResponse> {
  return apiFetch(`/finance/mandates/${mandateId}/history`)
}

/** One booking a recurring series is still expected to make (#1526). */
export interface UpcomingDebit {
  mandate_id: number
  account_id: number
  account_label: string
  counterparty: string | null
  creditor_id: string | null
  mandate_ref: string | null
  payment_channel: string | null
  expected_date: string
  /** Due before today and not booked yet. */
  overdue: boolean
  /** Negative: money leaving the account. */
  typical_amount: string
  interval_days: number
  last_seen: string
  transaction_count: number
}

export interface UpcomingDebitsResponse {
  from: string
  until: string
  items: UpcomingDebit[]
  count: number
  total_amount: string
}

export type UpcomingChannel = 'all' | 'direct_debit' | 'transfer'

export async function listUpcomingDebits(params: { from?: string; until?: string; channel?: UpcomingChannel } = {}): Promise<UpcomingDebitsResponse> {
  const query = new URLSearchParams()
  if (params.from) query.set('from', params.from)
  if (params.until) query.set('until', params.until)
  if (params.channel && params.channel !== 'all') query.set('channel', params.channel)
  const qs = query.toString()
  return apiFetch(`/finance/mandates/upcoming${qs ? `?${qs}` : ''}`)
}

export interface RelatedRecurringResponse {
  /** null when the transaction is not part of any tracked recurring series. */
  mandate_id: number | null
  counterparty: string | null
  items: MandateHistoryItem[]
}

export async function getRelatedRecurringTransactions(
  transactionId: number,
): Promise<RelatedRecurringResponse> {
  return apiFetch(`/finance/transactions/${transactionId}/recurring`)
}

export interface DocumentMatchSuggestion {
  id: number
  transaction_id: number
  document_id: number
  score: number
  amount_score: number
  date_score: number
  text_score: number
  outcome: 'pending' | 'accepted' | 'rejected' | 'ignored'
  title: string | null
  original_filename: string
  sender: string | null
  doc_date: string | null
  summary: string | null
  extracted_text_preview: string | null
  tags: string[]
}
export async function suggestDocumentsForTransactions(transaction_ids: number[]) { const response = await apiFetch<{ items: DocumentMatchSuggestion[] }>('/finance/document-matches/suggest', { method: 'POST', body: JSON.stringify({ transaction_ids }) }); return response.items }
export async function decideDocumentMatch(id: number, outcome: 'accepted' | 'rejected' | 'ignored') { return apiFetch<{ ok: boolean }>(`/finance/document-matches/${id}/decision`, { method: 'POST', body: JSON.stringify({ outcome }) }) }
/**
 * A paper on a booking. `via: 'depot'` — linked by the portfolio to the
 * depot transaction derived from this booking, not to the booking itself.
 */
export interface TransactionDocumentLink { document_id: number; title: string | null; original_filename: string; via: 'manual' | 'depot' }
export async function getTransactionDocumentLinks(transactionId: number) { const response = await apiFetch<{ items: TransactionDocumentLink[] }>(`/finance/transactions/${transactionId}/documents`); return response.items }
export async function getDocumentTransactionLinks(documentId: number) { const response = await apiFetch<{ items: Array<{ transaction_id: number; booking_date: string; amount: string; counterparty: string | null; share?: string | null }> }>(`/finance/documents/${documentId}/transactions`); return response.items }
export async function getDocumentMatchMetrics() { return apiFetch<{ high: Record<string, number>; medium: Record<string, number>; low: Record<string, number> }>('/finance/document-matches/metrics') }

export interface ReceiptEnrichmentItem {
  transaction_id: number
  booking_date: string
  amount: string
  counterparty: string | null
  document_id: number
  doc_sender: string | null
  doc_date: string | null
  doc_amount: number | null
  doc_status: string
}

export async function getPendingReceiptEnrichments(): Promise<{ items: ReceiptEnrichmentItem[] }> {
  return apiFetch('/finance/receipt-enrichments/pending')
}

export async function dismissReceiptEnrichment(transactionId: number): Promise<{ ok: boolean }> {
  return apiFetch(`/finance/receipt-enrichments/${transactionId}/dismiss`, { method: 'POST', body: '{}' })
}

export async function unlinkTransactionDocument(transaction_id: number, document_id: number) { return apiFetch<{ ok: boolean }>('/finance/document-matches/unlink', { method: 'POST', body: JSON.stringify({ transaction_id, document_id }) }) }
/** Lets the server find and link the debits of an insurance premium Beleg. */
export async function linkPremiumDebits(documentId: number) { return apiFetch<{ via: string; linked: number }>(`/finance/documents/${documentId}/premium-links`, { method: 'POST' }) }
/** The same for all of the caller's premium Belege. */
export async function linkAllPremiumDebits() { return apiFetch<{ documents: number; linked: number }>('/finance/premium-links', { method: 'POST' }) }
export async function linkDocumentsToTransactions(transaction_ids: number[], document_ids: number[]) { return apiFetch<{ linked: number }>('/finance/document-matches/link', { method: 'POST', body: JSON.stringify({ transaction_ids, document_ids }) }) }

// ----------------------------------------------------------------------
// Retirement forecast (issue #1337) — mirrors finance/forecast.ts
// ----------------------------------------------------------------------

export type ForecastMilestoneKind =
  | 'leave_work'
  | 'statutory_pension'
  | 'company_pension'
  | 'private_pension'
  | 'life_insurance_maturity'
  | 'custom'

export type ForecastItemType =
  | 'salary'
  | 'income'
  | 'expense'
  | 'living_expense'
  | 'health_insurance'
  | 'asset'
  | 'life_insurance'
  | 'pension'

export type ForecastPot = 'cash' | 'depot' | 'real_estate' | 'other' | 'insurance'

export type ForecastTimeRef =
  | { kind: 'milestone'; milestoneId: number }
  | { kind: 'date'; date: string }
  | { kind: 'age'; personId: number; age: number }

export interface ForecastPerson {
  id: number
  label: string
  birthDate: string
  sortOrder: number
}

export interface ForecastMilestone {
  id: number
  personId: number
  kind: ForecastMilestoneKind
  label: string
  date: string | null
  age: number | null
}

export interface ForecastItem {
  id: number
  personId: number | null
  type: ForecastItemType
  label: string
  data: Record<string, unknown>
  linkedAccountId: number | null
  linkedAccountBalance: number | null
  sortOrder: number
}

export interface ForecastScenarioConfig {
  inflationRate: number
  defaultReturnRate: number
  capitalGainsTaxRate: number
  depotGainShare: number
  minLiquidWealth: number
  endAge: number
  milestoneOverrides: Record<string, { date?: string | null; age?: number | null }>
  withdrawalOrder: Array<Exclude<ForecastPot, 'insurance'>>
  allowSurrender: boolean
  spendingCurve: {
    referencePersonId: number | null
    phases: Array<{ fromAge: number; factor: number }>
    careFromAge: number | null
    careMonthly: number
  }
  healthInsurance: { rate: number; careRate: number; minMonthly: number; maxMonthlyIncome: number }
  offsetDeductions: number[]
  /** Stress test (#1339): the depot loses `crashSize` at the start of `crashYear`; null = no crash. */
  stress: { crashYear: number | null; crashSize: number }
  /** Survivor scenario (#1341): who dies at which age, and what changes for the household. */
  survivor: { personId: number | null; age: number | null; expenseFactor: number; incomeOffsetRate: number; incomeAllowance: number }
}

export interface ForecastScenario {
  id: number
  name: string
  config: ForecastScenarioConfig
  updatedAt: string
}

export interface ForecastLinkableAccount {
  id: number
  label: string
  balance: number | null
  /** finance_account_kind: giro, tagesgeld, festgeld, depot, bausparen, … */
  kind: string
}

export type ForecastHouseholdRole = 'owner' | 'edit' | 'view'

export interface ForecastBundle {
  /** Whose forecast this is: the caller's own, or one shared with them. */
  household: { role: ForecastHouseholdRole; ownerName: string | null }
  persons: ForecastPerson[]
  milestones: ForecastMilestone[]
  items: ForecastItem[]
  scenarios: ForecastScenario[]
  accounts: ForecastLinkableAccount[]
  defaultScenario: ForecastScenarioConfig
}

export interface ForecastFlowSource {
  key: string
  label: string
  personId: number | null
  kind: ForecastItemType | 'care' | 'tax' | 'surrender'
}

export interface ForecastYearRow {
  year: number
  ages: Record<string, number>
  income: Record<string, number>
  expenses: Record<string, number>
  contributions: number
  returns: number
  taxes: number
  withdrawals: Record<string, number>
  pots: Record<string, number>
  wealthEnd: number
  liquidEnd: number
  totalIncome: number
  totalExpenses: number
  deficit: boolean
}

export interface ForecastBridge {
  personId: number | null
  fromYear: number
  toYear: number
  need: number
  liquidAtStart: number
  covered: boolean
}

export interface ForecastResolvedMilestone {
  id: number
  personId: number
  /** 'death' only in a survivor scenario's result (#1341). */
  kind: ForecastMilestoneKind | 'death'
  label: string
  date: string
  year: number
  age: number
}

export interface ForecastSimulation {
  startYear: number
  /** First simulated month, 1–12: the first year is a partial year unless this is 1. */
  startMonth: number
  /** The death a survivor scenario simulated (#1341), if any. */
  death: { personId: number; year: number; age: number } | null
  endYear: number
  years: ForecastYearRow[]
  sources: ForecastFlowSource[]
  pots: ForecastPot[]
  milestones: ForecastResolvedMilestone[]
  bridges: ForecastBridge[]
  ok: boolean
  failYear: number | null
  potDryYear: Record<string, number | null>
  finalWealth: number
}

export interface ForecastMatrixCell {
  ageA: number
  ageB: number
  ok: boolean
  finalWealth: number
  failYear: number | null
}

export interface ForecastSensitivityCell {
  returnRate: number
  inflationRate: number
  /** Earliest leave-work age under these rates; null when no age works. */
  age: number | null
}

export interface ForecastSensitivity {
  personId: number
  baseReturnRate: number
  baseInflationRate: number
  returnRates: number[]
  inflationRates: number[]
  cells: ForecastSensitivityCell[]
}

export type ForecastLeverKey = 'return' | 'inflation' | 'spending' | 'crash'

export interface ForecastLever {
  key: ForecastLeverKey
  label: string
  age: number | null
  /** Years the earliest age moves (positive = later); null when either side has no age. */
  deltaYears: number | null
}

export interface ForecastLevers {
  personId: number
  baseAge: number | null
  levers: ForecastLever[]
  biggest: ForecastLeverKey | null
}

export type ForecastReverseLeverKey = 'savings' | 'spending' | 'return' | 'one_off'

export interface ForecastReverseLever {
  key: ForecastReverseLeverKey
  /** The value that just makes the target age work; null when nothing within `bound` does. */
  value: number | null
  /** For "spending": the monthly amount the share means in today's money. */
  monthlyAmount: number | null
  bound: number
}

export interface ForecastReverse {
  personId: number
  targetAge: number
  reachable: boolean
  /** When reachable: how much more could be spent per month (today's money). */
  bufferMonthly: number | null
  /** When not reachable: each lever on its own. */
  levers: ForecastReverseLever[]
}

export interface ForecastSimulateRequest {
  scenarioId?: number
  scenario?: ForecastScenarioConfig
  earliestFor?: number
  matrix?: { personA: number; personB: number; fromAge: number; toAge: number }
  compareScenarioIds?: number[]
  /** Sensitivity table and levers for `earliestFor` (#1339). */
  robustness?: boolean
  /** "What does it take to leave at this age?" for `earliestFor` (#1340). */
  targetAge?: number
  /** Simulate the death of this person at every age from now on (#1341). */
  survivorFor?: number
}

export interface ForecastSimulateResponse {
  result: ForecastSimulation
  earliest: { personId: number; age: number | null } | null
  matrix: ForecastMatrixCell[] | null
  comparisons: Array<{ scenarioId: number; name: string; result: ForecastSimulation }>
  sensitivity: ForecastSensitivity | null
  levers: ForecastLevers | null
  reverse: ForecastReverse | null
  survivor: ForecastSurvivorCheck | null
}

export interface ForecastSurvivorRow {
  age: number
  year: number
  ok: boolean
  failYear: number | null
  finalWealth: number
}

export interface ForecastSurvivorCheck {
  personId: number
  rows: ForecastSurvivorRow[]
  /** The age at which the death hurts most; null without rows. */
  worstAge: number | null
}

export async function getForecast(): Promise<ForecastBundle> {
  return apiFetch('/finance/forecast')
}

export async function simulateForecast(req: ForecastSimulateRequest): Promise<ForecastSimulateResponse> {
  return apiFetch('/finance/forecast/simulate', { method: 'POST', body: JSON.stringify(req) })
}

export async function createForecastPerson(body: { label: string; birthDate: string }): Promise<ForecastPerson> {
  return apiFetch('/finance/forecast/persons', { method: 'POST', body: JSON.stringify(body) })
}

export async function updateForecastPerson(
  id: number,
  body: Partial<{ label: string; birthDate: string; sortOrder: number }>,
): Promise<ForecastPerson> {
  return apiFetch(`/finance/forecast/persons/${id}`, { method: 'PUT', body: JSON.stringify(body) })
}

export async function deleteForecastPerson(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/persons/${id}`, { method: 'DELETE' })
}

export async function createForecastMilestone(body: {
  personId: number
  kind: ForecastMilestoneKind
  label?: string
  date?: string | null
  age?: number | null
}): Promise<ForecastMilestone> {
  return apiFetch('/finance/forecast/milestones', { method: 'POST', body: JSON.stringify(body) })
}

export async function updateForecastMilestone(
  id: number,
  body: Partial<{ kind: ForecastMilestoneKind; label: string; date: string | null; age: number | null }>,
): Promise<ForecastMilestone> {
  return apiFetch(`/finance/forecast/milestones/${id}`, { method: 'PUT', body: JSON.stringify(body) })
}

export async function deleteForecastMilestone(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/milestones/${id}`, { method: 'DELETE' })
}

export interface ForecastItemInput {
  personId?: number | null
  type: ForecastItemType
  label: string
  data: Record<string, unknown>
  linkedAccountId?: number | null
  sortOrder?: number
}

export async function createForecastItem(body: ForecastItemInput): Promise<ForecastItem> {
  return apiFetch('/finance/forecast/items', { method: 'POST', body: JSON.stringify(body) })
}

export async function updateForecastItem(id: number, body: Partial<ForecastItemInput>): Promise<ForecastItem> {
  return apiFetch(`/finance/forecast/items/${id}`, { method: 'PUT', body: JSON.stringify(body) })
}

export async function deleteForecastItem(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/items/${id}`, { method: 'DELETE' })
}

export async function createForecastScenario(body: {
  name: string
  config: ForecastScenarioConfig
}): Promise<ForecastScenario> {
  return apiFetch('/finance/forecast/scenarios', { method: 'POST', body: JSON.stringify(body) })
}

export async function updateForecastScenario(
  id: number,
  body: Partial<{ name: string; config: ForecastScenarioConfig }>,
): Promise<ForecastScenario> {
  return apiFetch(`/finance/forecast/scenarios/${id}`, { method: 'PUT', body: JSON.stringify(body) })
}

export async function deleteForecastScenario(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/scenarios/${id}`, { method: 'DELETE' })
}

// Retirement forecast — insurer statements as the source of values (#1343,
// finance/forecast-statements.ts)

export interface ForecastStatementValues {
  referenceDate: string | null
  surrenderValue: number | null
  contractValue: number | null
  guaranteedPayout: number | null
  projectedPayout: number | null
  premiumMonthly: number | null
  premiumYearly: number | null
  premiumEndDate: string | null
  maturityDate: string | null
  guaranteedMonthlyPension: number | null
  projectedMonthlyPension: number | null
  currentMonthlyPension: number | null
  lumpSum: number | null
  pensionStartDate: string | null
}

export interface ForecastStatementLink {
  id: number
  documentId: number
  title: string | null
  docDate: string | null
  documentType: string | null
  matchKind: 'tag' | 'text' | 'user'
  status: 'suggested' | 'confirmed' | 'rejected'
  kind: ForecastDocKind
  kindByUser: boolean
  /** False for a partner's private document in a shared forecast: title and date only. */
  canOpen: boolean
}

export type ForecastDocKind = 'statement' | 'dynamic_increase' | 'dynamic_declined' | 'premium_invoice' | 'policy' | 'other'

export interface ForecastDocumentCandidate {
  id: number
  title: string | null
  docDate: string | null
  documentType: string | null
}

export interface ForecastStatement {
  id: number
  documentId: number
  referenceDate: string | null
  values: ForecastStatementValues
  method: 'regex' | 'llm' | 'user'
  status: 'proposed' | 'accepted' | 'rejected' | 'no_change'
  extractedAt: string
}

export interface ForecastStatementProposal {
  field: string
  label: string
  kind: 'amount' | 'date'
  current: number | string | null
  proposed: number | string
}

export interface ForecastValuesSource {
  kind: 'import' | 'manual' | 'statement' | 'booking'
  referenceDate?: string | null
  documentId?: number | null
  updatedAt: string
}

export interface ForecastItemStatements {
  itemId: number
  contractNo: string | null
  links: ForecastStatementLink[]
  latest: ForecastStatement | null
  proposals: ForecastStatementProposal[]
  history: ForecastStatement[]
  valuesSource: ForecastValuesSource | null
  overdue: boolean
  reading: boolean
  notes: string[]
  declinedWithoutDocument: string[]
  bookings: ForecastItemBookings
}

export interface ForecastBookingLink {
  id: number
  transactionId: number
  date: string
  amount: number
  counterparty: string | null
  purpose: string | null
  matchKind: 'contract' | 'document' | 'counterparty' | 'user'
  status: 'suggested' | 'confirmed' | 'rejected'
}

export interface ForecastBookingSummary {
  rhythm: 'monthly' | 'quarterly' | 'halfyearly' | 'yearly' | 'irregular'
  perYearCount: number
  lastAmount: number
  lastDate: string
  perYear: number
  count: number
}

export interface ForecastItemBookings {
  bookings: ForecastBookingLink[]
  summary: ForecastBookingSummary | null
  proposal: ForecastStatementProposal | null
  contractNoSuggestion: string | null
}

export interface ForecastScanSummary {
  itemsWithContract: number
  linkedByTag: number
  suggestedByText: number
  queued: number
  bookingsLinked: number
  bookingsSuggested: number
}

// ---- plan vs. actual (#1342) ------------------------------------------------------

export interface ForecastSeriesPoint {
  year: number
  wealth: number
  liquid: number
}

export interface ForecastSnapshot {
  id: number
  takenAt: string
  scenarioId: number | null
  scenarioName: string
  source: 'manual' | 'cron'
  startLiquid: number
  startWealth: number
  series: ForecastSeriesPoint[]
  /** What this snapshot expected for today; null when today lies outside it. */
  plannedNow: { liquid: number; wealth: number } | null
}

export interface ForecastActualFlows {
  months: number
  inflowMonthly: number
  outflowMonthly: number
  savingsMonthly: number
  transfersExcluded: number
}

export interface ForecastActuals {
  flows: ForecastActualFlows
  plannedSpending: number
  plannedSavings: number | null
  livingItemId: number | null
  since: string
}

export interface ForecastPlanActual {
  snapshots: ForecastSnapshot[]
  now: { date: string; liquid: number; wealth: number }
  actuals: ForecastActuals | null
}

export async function getForecastPlanActual(): Promise<ForecastPlanActual> {
  return apiFetch('/finance/forecast/plan-actual')
}

export async function createForecastSnapshot(scenarioId: number | null): Promise<ForecastSnapshot> {
  return apiFetch('/finance/forecast/snapshots', { method: 'POST', body: JSON.stringify(scenarioId == null ? {} : { scenarioId }) })
}

export async function deleteForecastSnapshot(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/snapshots/${id}`, { method: 'DELETE' })
}

export async function adoptForecastActuals(itemId: number, monthly: number): Promise<void> {
  return apiFetch('/finance/forecast/actuals/adopt', { method: 'POST', body: JSON.stringify({ itemId, monthly }) })
}

export async function getForecastStatements(): Promise<{ items: ForecastItemStatements[] }> {
  return apiFetch('/finance/forecast/statements')
}

export async function scanForecastStatements(itemIds?: number[]): Promise<ForecastScanSummary> {
  return apiFetch('/finance/forecast/statements/scan', { method: 'POST', body: JSON.stringify({ itemIds }) })
}

export async function decideForecastStatementLink(
  id: number,
  status: 'confirmed' | 'rejected',
): Promise<ForecastStatementLink> {
  return apiFetch(`/finance/forecast/statement-links/${id}/decision`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  })
}

export async function rereadForecastStatementLink(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/statement-links/${id}/reread`, { method: 'POST' })
}

export async function acceptForecastStatement(id: number, fields?: string[]): Promise<ForecastStatement> {
  return apiFetch(`/finance/forecast/statements/${id}/accept`, { method: 'POST', body: JSON.stringify({ fields }) })
}

export async function rejectForecastStatement(id: number): Promise<ForecastStatement> {
  return apiFetch(`/finance/forecast/statements/${id}/reject`, { method: 'POST' })
}

export async function setForecastStatementLinkKind(id: number, kind: ForecastDocKind): Promise<ForecastStatementLink> {
  return apiFetch(`/finance/forecast/statement-links/${id}/kind`, { method: 'POST', body: JSON.stringify({ kind }) })
}

export async function searchForecastStatementDocuments(q: string): Promise<{ documents: ForecastDocumentCandidate[] }> {
  return apiFetch(`/finance/forecast/statement-documents?q=${encodeURIComponent(q)}`)
}

export async function linkForecastStatementDocument(itemId: number, documentId: number): Promise<void> {
  return apiFetch(`/finance/forecast/items/${itemId}/statement-links`, {
    method: 'POST',
    body: JSON.stringify({ documentId }),
  })
}

export async function setForecastDeclinedIncrease(
  itemId: number,
  date: string,
  remove = false,
): Promise<{ declinedWithoutDocument: string[] }> {
  return apiFetch(`/finance/forecast/items/${itemId}/declined-increases`, {
    method: 'POST',
    body: JSON.stringify({ date, remove }),
  })
}

export async function correctForecastStatementValues(id: number, values: ForecastStatementValues): Promise<ForecastStatement> {
  return apiFetch(`/finance/forecast/statements/${id}/values`, { method: 'POST', body: JSON.stringify({ values }) })
}

// Retirement forecast — savings and depot accounts as asset items

export async function getForecastAccountSuggestions(): Promise<{ accounts: ForecastLinkableAccount[] }> {
  return apiFetch('/finance/forecast/account-suggestions')
}

export async function createForecastAccountItems(
  accounts: Array<{ accountId: number; personId: number | null }>,
): Promise<{ created: number }> {
  return apiFetch('/finance/forecast/account-items', { method: 'POST', body: JSON.stringify({ accounts }) })
}

// Retirement forecast — sharing within the household (finance/forecast-sharing.ts)

export interface ForecastShare {
  id: number
  userId: number | null
  userName: string | null
  groupId: number | null
  groupName: string | null
  level: 'edit' | 'view'
}

export interface ForecastShareOffer {
  shareId: number
  ownerId: number
  ownerName: string
  level: 'edit' | 'view'
  groupName: string | null
}

export interface ForecastSharingState {
  role: ForecastHouseholdRole
  ownerName: string | null
  shares: ForecastShare[]
  offers: ForecastShareOffer[]
  hasOwnForecast: boolean
}

export interface ForecastShareCandidates {
  users: Array<{ id: number; name: string }>
  groups: Array<{ id: number; name: string }>
}

export async function getForecastSharing(): Promise<ForecastSharingState> {
  return apiFetch('/finance/forecast/sharing')
}

export async function getForecastShareCandidates(): Promise<ForecastShareCandidates> {
  return apiFetch('/finance/forecast/share-candidates')
}

export async function createForecastShare(body: {
  userId?: number
  groupId?: number
  level: 'edit' | 'view'
}): Promise<ForecastShare> {
  return apiFetch('/finance/forecast/shares', { method: 'POST', body: JSON.stringify(body) })
}

export async function updateForecastShare(id: number, level: 'edit' | 'view'): Promise<ForecastShare> {
  return apiFetch(`/finance/forecast/shares/${id}`, { method: 'PUT', body: JSON.stringify({ level }) })
}

export async function deleteForecastShare(id: number): Promise<void> {
  return apiFetch(`/finance/forecast/shares/${id}`, { method: 'DELETE' })
}

export async function joinForecastShare(ownerId: number): Promise<ForecastSharingState> {
  return apiFetch('/finance/forecast/sharing/join', { method: 'POST', body: JSON.stringify({ ownerId }) })
}

// Retirement forecast — bookings that pay a premium (finance/forecast-statements.ts)

export async function decideForecastBookingLink(id: number, status: 'confirmed' | 'rejected'): Promise<void> {
  return apiFetch(`/finance/forecast/booking-links/${id}/decision`, { method: 'POST', body: JSON.stringify({ status }) })
}

export async function acceptForecastBookingPremium(itemId: number): Promise<void> {
  return apiFetch(`/finance/forecast/items/${itemId}/booking-premium`, { method: 'POST' })
}

export async function setForecastItemContractNo(itemId: number, contractNo: string): Promise<ForecastScanSummary> {
  return apiFetch(`/finance/forecast/items/${itemId}/contract-no`, { method: 'POST', body: JSON.stringify({ contractNo }) })
}

// ── Quotes of the held securities ──────────────────────────────────────

export type QuoteRange = '1d' | '1w' | '1m' | '1y' | 'max'

export interface QuotePoint {
  at: string
  price: string
}

export interface QuoteTile {
  key: string
  /** The depot the tile is listed under: the first of the depots holding it, by label. */
  depot: string
  isin: string | null
  wkn: string | null
  name: string | null
  /** Shares across the depots in scope (scale 8). */
  amount: string
  currency: string | null
  /** The newest price known, whatever the range. */
  last: QuotePoint | null
  /** Value of the shares at the last price (scale 2). */
  value: string | null
  /** Change over the range: last against the first point in it. */
  change: { absolute: string; percent: string } | null
  points: QuotePoint[]
  /** Why there is nothing: no symbol found, or no prices yet. */
  status: 'ok' | 'unresolved' | 'pending'
  /** News that came in since the user last opened the position's news. */
  news_unread: number
}

export interface QuotesResponse {
  range: QuoteRange
  tiles: QuoteTile[]
  /** When the newest price in the answer was fetched. */
  as_of: string | null
}

export interface QuoteRefreshStats {
  positions: number
  resolved: number
  unresolved: number
  fetched: number
  points: number
  rate_limited: boolean
  errors: string[]
}

export async function getQuotes(opts: { range: QuoteRange; accounts?: number[] }): Promise<QuotesResponse> {
  const params = new URLSearchParams({ range: opts.range })
  if (opts.accounts && opts.accounts.length > 0) params.set('accounts', opts.accounts.join(','))
  return apiFetch(`/finance/quotes?${params.toString()}`)
}

export interface PositionNewsItem {
  id: number
  url: string
  title: string
  source: string | null
  at: string
  summary: string | null
  /** -1 (negative) … 1 (positive), where the provider gives one. */
  sentiment: number | null
  provider: string
}

export interface PositionNewsResponse {
  items: PositionNewsItem[]
  /** When the news of this security were last fetched; null when never. */
  checked_at: string | null
  /** When the user last looked at them; items newer are new to them. */
  seen_at: string | null
}

export async function getPositionNews(key: string, limit = 20): Promise<PositionNewsResponse> {
  const params = new URLSearchParams({ key, limit: String(limit) })
  return apiFetch(`/finance/quotes/news?${params.toString()}`)
}

export async function markPositionNewsSeen(key: string): Promise<void> {
  await apiFetch('/finance/quotes/news/seen', { method: 'POST', body: JSON.stringify({ key }) })
}

export async function refreshQuotes(opts: { accounts?: number[] } = {}): Promise<QuoteRefreshStats> {
  return apiFetch('/finance/quotes/refresh', {
    method: 'POST',
    body: JSON.stringify(opts.accounts && opts.accounts.length > 0 ? { accounts: opts.accounts.join(',') } : {}),
  })
}

// ─── Businesses (Betriebe): register, assets with AfA, parcels ───────────
// documentation/plans/betriebe-euer.md, stage 1.

export type BusinessKind = 'landwirtschaft' | 'photovoltaik' | 'gewerbe' | 'vermietung'
export type BusinessTaxSection = 'anlage-l' | 'anlage-g' | 'anlage-v'
export type BusinessAssetKind = 'gebaeude' | 'flaeche' | 'maschine' | 'pv_anlage' | 'sonstiges'
export type ParcelUsage = 'acker' | 'gruenland' | 'wald' | 'hof' | 'sonstiges'

export type EuerLineKind = 'income' | 'expense'
export type PvTaxOverride = 'exempt' | 'taxable'

export interface PvTaxStatus {
  /** null: no capacity entered and no override. */
  exempt: boolean | null
  reason: string
  source: 'override' | 'rule' | 'unknown'
}

export interface PvView {
  capacity_kwp: string | null
  capacity_source: 'business' | 'meters' | null
  commissioned_on: string | null
  tax_override: PvTaxOverride | null
  status: PvTaxStatus
  /** The year's feed-in from the meters' energy report; null without meters or tariffs. */
  feed_in: { revenue_eur: number | null; exported_kwh: number | null; complete: boolean } | null
}

/** One line of the Anlage EÜR; a booking goes to the first line one of its tags names. */
export interface EuerLineDefinition {
  name: string
  kind: EuerLineKind
  tags: string[]
  /** Free text from before the lines had a position. */
  form_line?: string | null
  /** Position of the Anlage EÜR (`listEuerPositions`); null lets the app suggest one. */
  position?: string | null
}

/** Who runs the business: the tax return takes the profit there. */
export type BusinessOperator = 'self' | 'spouse' | 'joint'

/** A line of the Anlage EÜR a business's own line can go to. */
export interface EuerPosition {
  key: string
  kind: EuerLineKind
  label: string
  line: number
  kennzahl: string
}

/** A Wirtschaftsjahr, named by the calendar year it begins in. */
export interface FiscalPeriod {
  year: number
  /** YYYY-MM-DD, both inclusive. */
  from: string
  to: string
  /** "2025" or "2025/2026". */
  label: string
}

/** A farm's Beleg against the bookings that pay it. */
export interface BusinessBeleg {
  document_id: number
  title: string
  doc_date: string | null
  kind_name: string
  label: string
  direction: EuerLineKind
  /** As read off the Beleg, in cents. */
  cents: number
  checked: boolean
  state: 'booked' | 'partly' | 'open'
  booked_cents: number
  booking_ids: number[]
}

export interface BusinessBelege {
  year: number
  belege: BusinessBeleg[]
  /** Belege that could belong to any of several farms. */
  unassigned: number
}

export interface Business {
  id: number
  owner_user_id: number
  name: string
  kind: BusinessKind
  tax_section: BusinessTaxSection
  notes: string | null
  /** The user tag that marks a booking as this business's. */
  booking_tag: string | null
  /** The document category (slug) its receipts are classified into. */
  document_category: string | null
  euer_lines: EuerLineDefinition[]
  /** PV only: capacity in kWp as entered, commissioning date, exemption override. */
  pv_capacity_kwp: string | null
  pv_commissioned_on: string | null
  pv_tax_override: PvTaxOverride | null
  /** First month of the Wirtschaftsjahr: 1 = calendar year, 7 = July to June. */
  fiscal_year_start: number
  operator: BusinessOperator
  /** Kleinunternehmer (§ 19 UStG); null = not said yet. */
  small_business: boolean | null
  asset_count: number
  parcel_count: number
  created_at: string
  updated_at: string
}

export interface BusinessInput {
  name: string
  kind: BusinessKind
  tax_section?: BusinessTaxSection
  notes?: string | null
  booking_tag?: string | null
  document_category?: string | null
  euer_lines?: EuerLineDefinition[]
  pv_capacity_kwp?: string | number | null
  pv_commissioned_on?: string | null
  pv_tax_override?: PvTaxOverride | null
  fiscal_year_start?: number
  operator?: BusinessOperator
  small_business?: boolean | null
}

export interface EuerBooking {
  id: number
  booking_date: string
  counterparty: string | null
  purpose: string | null
  amount: string
  tags: string[]
  is_tax_relevant: boolean
}

export interface EuerLine {
  name: string
  kind: EuerLineKind
  form_line: string | null
  position: string | null
  position_suggested: boolean
  tags: string[]
  count: number
  /** Cents, positive in the line's direction. */
  sum: number
  bookings: EuerBooking[]
  /** "Sonstige": what no line claimed, by sign. */
  other: boolean
}

/** The amounts by line of the Anlage EÜR. */
export interface EuerForm {
  /** The year of the Vordruck the numbers come from. */
  year: number
  exact: boolean
  source: string
  rows: { position: string; kind: EuerLineKind; label: string; line: number; kennzahl: string; cents: number; parts: string[] }[]
  /** Lines with bookings and no position yet. */
  open: { name: string; cents: number }[]
  total_income: { line: number; kennzahl: string }
  total_expenses: { line: number; kennzahl: string }
  result: { line: number; kennzahl: string }
}

export interface EuerReport {
  /** The calendar year the Wirtschaftsjahr begins in. */
  year: number
  from: string
  to: string
  label: string
  /** The Wirtschaftsjahr has not ended yet. */
  provisional: boolean
  form: EuerForm
  business: string
  tag: string | null
  income: EuerLine[]
  expenses: EuerLine[]
  afa: { sum: number; assets: { asset_id: number; name: string; afa: number }[] }
  /** Cents. */
  total_income: number
  total_expenses: number
  result: number
  booking_count: number
  unflagged: number
  hints: string[]
  /** PV only: the § 3 Nr. 72 EStG status; an exempt system's EÜR is for information. */
  tax_exempt?: { exempt: boolean | null; reason: string }
}

/** One year of an asset's schedule; money as decimal strings. */
export interface DepreciationYear {
  year: number
  months: number
  afa: string
  accumulated: string
  book_value: string
  disposal_result: string | null
}

export interface BusinessAsset {
  id: number
  business_id: number
  name: string
  kind: BusinessAssetKind
  acquisition_date: string
  acquisition_cost: string
  afa_rate_pct: string
  afa_start_date: string | null
  disposal_date: string | null
  disposal_proceeds: string | null
  notes: string | null
  /** The requested year's row of the schedule. */
  depreciation: DepreciationYear
}

export interface BusinessAssetInput {
  name: string
  kind: BusinessAssetKind
  acquisition_date: string
  acquisition_cost: string | number
  afa_rate_pct?: string | number
  afa_start_date?: string | null
  disposal_date?: string | null
  disposal_proceeds?: string | number | null
  notes?: string | null
}

export interface BusinessParcel {
  id: number
  business_id: number
  asset_id: number | null
  gemarkung: string
  flur: string | null
  flurstueck: string
  area_m2: number | null
  usage: ParcelUsage
  lessee: string | null
  lease_from: string | null
  lease_to: string | null
  annual_rent: string | null
  notes: string | null
}

export interface BusinessParcelInput {
  asset_id?: number | null
  gemarkung: string
  flur?: string | null
  flurstueck: string
  area_m2?: number | null
  usage?: ParcelUsage
  lessee?: string | null
  lease_from?: string | null
  lease_to?: string | null
  annual_rent?: string | number | null
  notes?: string | null
}

export interface BusinessDetail {
  business: Business
  year: number
  period: FiscalPeriod
  assets: BusinessAsset[]
  parcels: BusinessParcel[]
  totals: { acquisition_cost: string; afa: string; book_value: string; annual_rent: string; area_m2: number }
  /** For a PV business; null otherwise. */
  pv: PvView | null
}

export async function listEuerPositions(): Promise<{ year: number; items: EuerPosition[] }> {
  return apiFetch('/finance/euer-positions')
}

export async function getBusinessBelege(id: number, year?: number): Promise<BusinessBelege> {
  return apiFetch(`/finance/businesses/${id}/belege${year ? `?year=${year}` : ''}`)
}

export async function listBusinesses(): Promise<{ items: Business[] }> {
  return apiFetch('/finance/businesses')
}

export async function getBusiness(id: number, year?: number): Promise<BusinessDetail> {
  return apiFetch(`/finance/businesses/${id}${year ? `?year=${year}` : ''}`)
}

export async function createBusiness(input: BusinessInput): Promise<Business> {
  return apiFetch('/finance/businesses', { method: 'POST', body: JSON.stringify(input) })
}

export async function updateBusiness(id: number, input: Partial<BusinessInput>): Promise<Business> {
  return apiFetch(`/finance/businesses/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deleteBusiness(id: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/finance/businesses/${id}`, { method: 'DELETE' })
}

export async function getBusinessEuer(id: number, year?: number): Promise<EuerReport> {
  return apiFetch(`/finance/businesses/${id}/euer${year ? `?year=${year}` : ''}`)
}

/** Fetches the EÜR PDF with the bearer token and hands it to the browser as a download. */
export async function downloadBusinessEuerPdf(id: number, year: number): Promise<void> {
  const token = localStorage.getItem('auth_token')
  const resp = await fetch(`${API_BASE_URL}/finance/businesses/${id}/euer/pdf?year=${year}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
  })
  if (!resp.ok) throw new Error(`PDF konnte nicht erstellt werden (${resp.status})`)
  const blob = await resp.blob()
  const match = /filename="([^"]+)"/.exec(resp.headers.get('Content-Disposition') ?? '')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = match?.[1] ?? `euer-${year}.pdf`
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function createBusinessAsset(businessId: number, input: BusinessAssetInput): Promise<BusinessAsset> {
  return apiFetch(`/finance/businesses/${businessId}/assets`, { method: 'POST', body: JSON.stringify(input) })
}

export async function updateBusinessAsset(assetId: number, input: Partial<BusinessAssetInput>): Promise<BusinessAsset> {
  return apiFetch(`/finance/business-assets/${assetId}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deleteBusinessAsset(assetId: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/finance/business-assets/${assetId}`, { method: 'DELETE' })
}

export async function getBusinessAssetSchedule(assetId: number, untilYear?: number): Promise<{ asset: BusinessAsset; rows: DepreciationYear[] }> {
  return apiFetch(`/finance/business-assets/${assetId}/schedule${untilYear ? `?until_year=${untilYear}` : ''}`)
}

export async function createBusinessParcel(businessId: number, input: BusinessParcelInput): Promise<BusinessParcel> {
  return apiFetch(`/finance/businesses/${businessId}/parcels`, { method: 'POST', body: JSON.stringify(input) })
}

export async function updateBusinessParcel(parcelId: number, input: Partial<BusinessParcelInput>): Promise<BusinessParcel> {
  return apiFetch(`/finance/business-parcels/${parcelId}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deleteBusinessParcel(parcelId: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/finance/business-parcels/${parcelId}`, { method: 'DELETE' })
}

// ─── Documents of a business (stage 4) ───────────────────────────────────

export type BusinessDocumentTarget = 'business' | 'asset' | 'parcel'

export interface LinkedDocumentMeta {
  id: number
  title: string | null
  original_filename: string
  doc_date: string | null
  category_slug: string | null
  correspondent_display: string | null
  sender: string | null
}

export interface BusinessDocumentLink {
  id: number
  business_id: number
  document_id: number
  target_kind: BusinessDocumentTarget
  target_id: number | null
  target_name: string | null
  note: string | null
  created_at: string
  /** null when the document is gone or not readable by the caller. */
  document: LinkedDocumentMeta | null
}

export async function listBusinessDocuments(businessId: number): Promise<{ items: BusinessDocumentLink[] }> {
  return apiFetch(`/finance/businesses/${businessId}/documents`)
}

export async function linkBusinessDocument(
  businessId: number,
  input: { document_id: number; target_kind?: BusinessDocumentTarget; target_id?: number | null; note?: string | null },
): Promise<BusinessDocumentLink> {
  return apiFetch(`/finance/businesses/${businessId}/documents`, { method: 'POST', body: JSON.stringify(input) })
}

export async function unlinkBusinessDocument(linkId: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/finance/business-documents/${linkId}`, { method: 'DELETE' })
}

// ----------------------------------------------------------------------
// Exemption orders (Freistellungsaufträge, #1549)
// ----------------------------------------------------------------------

export type ExemptionOrderOwner = 'self' | 'spouse' | 'joint'

export interface ExemptionOrder {
  id: number
  user_id: number
  bank_name: string
  bankcontact_id: number | null
  bankcontact_name: string | null
  owner: ExemptionOrderOwner
  amount_cents: number
  valid_from_tax_year: number
  valid_to_tax_year: number | null
  note: string | null
  document_id: number | null
  document_title: string | null
  accounts: { id: number; label: string; iban: string | null }[]
  /** The household the order is shared with, null = only its creator sees it. */
  group_id: number | null
  group_name: string | null
  /** The creator's name when someone else entered the order, else null. */
  created_by: string | null
  /** Whether the caller may change or delete the order. */
  may_manage: boolean
  created_at: string
  updated_at: string
}

export interface ExemptionOrderInput {
  bank_name: string
  bankcontact_id?: number | null
  owner: ExemptionOrderOwner
  amount_cents: number
  valid_from_tax_year: number
  valid_to_tax_year?: number | null
  note?: string | null
  document_id?: number | null
  account_ids?: number[]
  /** Share with the caller's household (default on create: yes, if there is one). */
  shared?: boolean
}

export interface SaverAllowance {
  valid_from_tax_year: number
  single_cents: number
  joint_cents: number
}

export type AllowancePoolKey = 'joint' | 'self' | 'spouse'

export interface ExemptionSummary {
  year: number
  household: {
    year: number
    assessment: 'zusammen' | 'einzeln' | 'unknown'
    joint: boolean
    persons: { role: 'self' | 'spouse'; name: string | null; church_tax_pct: number | null }[]
  }
  allowance: SaverAllowance | null
  pools: { key: AllowancePoolKey; limit_cents: number; used_cents: number; remaining_cents: number; order_ids: number[] }[]
  limit_cents: number
  used_cents: number
  remaining_cents: number
  banks: { bank_name: string; amount_cents: number; orders: ExemptionOrder[] }[]
  warnings: { code: string; message: string; pool?: AllowancePoolKey; order_ids?: number[] }[]
  share_group: { id: number; name: string } | null
}

export async function listExemptionOrders(): Promise<{ items: ExemptionOrder[] }> {
  return apiFetch('/finance/exemption-orders')
}

export async function getExemptionSummary(year: number): Promise<ExemptionSummary> {
  return apiFetch(`/finance/exemption-orders/summary?year=${year}`)
}

export async function createExemptionOrder(input: ExemptionOrderInput): Promise<ExemptionOrder> {
  return apiFetch('/finance/exemption-orders', { method: 'POST', body: JSON.stringify(input) })
}

export async function updateExemptionOrder(id: number, input: Partial<ExemptionOrderInput>): Promise<ExemptionOrder> {
  return apiFetch(`/finance/exemption-orders/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deleteExemptionOrder(id: number): Promise<void> {
  return apiFetch(`/finance/exemption-orders/${id}`, { method: 'DELETE' })
}

// ─── Interest from bank statements (#1549, stage 2) ──────────────────────

export type InterestReadingStatus = 'proposed' | 'accepted' | 'rejected'

export interface InterestReading {
  id: number
  document_id: number
  document_title: string
  doc_date: string | null
  account_id: number | null
  account_label: string | null
  iban: string | null
  bank_name: string | null
  period_from: string | null
  period_to: string | null
  interest_cents: number
  rate_bp: number | null
  tax_withheld_cents: number | null
  allowance_used_cents: number | null
  year_total_cents: number | null
  method: 'regex' | 'llm' | 'user'
  status: InterestReadingStatus
  transaction_id: number | null
  transaction_date: string | null
  quote: string | null
  page: number | null
}

export interface InterestReadingCorrection {
  account_id?: number | null
  period_from?: string | null
  period_to?: string | null
  interest_cents?: number
  rate_bp?: number | null
  tax_withheld_cents?: number | null
  allowance_used_cents?: number | null
  year_total_cents?: number | null
}

export interface InterestRescanResult {
  scanned: number
  read: number
  next_before: number | null
}

export async function listInterestReadings(year: number): Promise<{ readings: InterestReading[] }> {
  return apiFetch(`/finance/interest-readings?year=${year}`)
}

export async function acceptInterestReading(id: number): Promise<InterestReading> {
  return apiFetch(`/finance/interest-readings/${id}/accept`, { method: 'POST' })
}

export async function rejectInterestReading(id: number): Promise<InterestReading> {
  return apiFetch(`/finance/interest-readings/${id}/reject`, { method: 'POST' })
}

export async function correctInterestReading(id: number, input: InterestReadingCorrection): Promise<InterestReading> {
  return apiFetch(`/finance/interest-readings/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function rescanInterestStatements(before: number | null = null): Promise<InterestRescanResult> {
  return apiFetch('/finance/interest-readings/rescan', { method: 'POST', body: JSON.stringify({ before }) })
}

// ─── Expected capital income per bank (#1549, stage 3) ───────────────────

export type ForecastSourceKind = 'booking' | 'reading' | 'projection' | 'dividend' | 'expected_dividend' | 'sale' | 'tax'

export interface ForecastSource {
  kind: ForecastSourceKind
  id: number | null
  account_id: number
  account_label: string
  date: string | null
  amount_cents: number
  document_id: number | null
  reading_id: number | null
  label: string | null
}

export interface ForecastAccount {
  account_id: number
  label: string
  kind: 'cash' | 'depot'
  balance_cents: number | null
  balance_as_of: string | null
  rate_bp: number | null
  rate_source: 'reading' | 'manual' | null
  rate_reading_id: number | null
  interest_rate_note: string | null
  projected_cents: number
  /** Interest expected for the year by hand, when the projection comes from it. */
  expected_interest_cents: number | null
  holder: AccountHolder | null
  incomplete: boolean
}

export interface BankForecast {
  bank_name: string
  has_order: boolean
  order_cents: number | null
  accounts: ForecastAccount[]
  interest_cents: number
  interest_projected_cents: number
  dividends_cents: number
  dividends_expected_cents: number
  gains_net_cents: number
  depot_taxable_cents: number
  accumulation_tax_cents: number
  realised_cents: number
  expected_cents: number
  total_cents: number
  tax_withheld_cents: number
  headroom_cents: number | null
  incomplete: boolean
  notes: string[]
  sources: ForecastSource[]
}

export interface CapitalIncomeForecast {
  year: number
  as_of: string
  banks: BankForecast[]
  realised_cents: number
  expected_cents: number
  total_cents: number
  order_cents: number
  fx_missing: number
}

export async function getCapitalIncomeForecast(year: number): Promise<CapitalIncomeForecast> {
  return apiFetch(`/finance/exemption-orders/forecast?year=${year}`)
}

// ─── Comparison and proposal (#1549, stage 4) ────────────────────────────

export type ProposalWarningCode =
  | 'tax_expected'
  | 'unused_allowance'
  | 'certificate_over_order'
  | 'reading_over_order'
  | 'projection_incomplete'
  | 'several_orders'
  | 'joint_account_single_order'
  | 'holder_not_covered'

export interface ProposalCertificate {
  document_id: number
  sender: string | null
  title: string | null
  allowance_used_cents: number | null
  withheld_cents: number | null
}

export interface ProposalBank {
  bank_name: string
  pool: AllowancePoolKey
  has_order: boolean
  order_id: number | null
  order_count: number
  order_cents: number
  expected_cents: number
  delta_cents: number
  tax_expected_cents: number
  proposed_cents: number | null
  change_cents: number | null
  certificates: ProposalCertificate[]
  readings_allowance_cents: number
  incomplete: boolean
  account_ids: number[]
  /** Share withheld above the order, church tax included. */
  rate: number
  /** Joint-account income no order of this bank covers. */
  uncovered_cents: number
}

export interface ExemptionProposal {
  year: number
  withholding_rate: number
  church_tax: { role: 'self' | 'spouse'; name: string | null; church_tax_pct: number | null }[]
  banks: ProposalBank[]
  tax_expected_cents: number
  tax_after_proposal_cents: number
  warnings: { code: ProposalWarningCode; bank_name: string | null; message: string }[]
  unmatched_certificates: ProposalCertificate[]
}

export async function getExemptionProposal(year: number): Promise<ExemptionProposal> {
  return apiFetch(`/finance/exemption-orders/proposal?year=${year}`)
}

/** Church tax of a person of the household: 8 or 9 (percent), null = none. */
export async function putChurchTax(role: 'self' | 'spouse', churchTaxPct: number | null): Promise<void> {
  await apiFetch('/finance/exemption-orders/church-tax', {
    method: 'PUT',
    body: JSON.stringify({ role, church_tax_pct: churchTaxPct }),
  })
}

// ── Umsatznachweis (documentation/plans/zahlungsnachweis.md) ─────────────

export type PaymentProofHintKind =
  | 'no_payment' | 'cash' | 'cash_required' | 'other_year' | 'turn_of_year' | 'shared_unsplit' | 'shares_exceed'
  | 'manual' | 'paid_differs' | 'form_differs' | 'spouse_account' | 'foreign_currency' | 'card' | 'amount_changed'

export interface PaymentProofHint {
  kind: PaymentProofHintKind
  serious: boolean
  text: string
  document_id: number | null
}

export interface PaymentProofRow {
  transaction_id: number
  document_ids: number[]
  refs: string[]
  booking_date: string
  value_date: string | null
  counterparty: string | null
  counterparty_iban: string | null
  purpose: string | null
  amount_cents: number
  counted_cents: number
  currency: string
  source: 'bank' | 'manual' | 'cash'
  share_note: string | null
}

export interface PaymentProofAccount {
  account_id: number
  label: string
  iban: string | null
  bank_name: string | null
  kind: string
  rows: PaymentProofRow[]
  sum_cents: number
}

export interface PaymentProof {
  year: number
  title: string
  subject: string | null
  documents: { ref: string; id: number; title: string; paid_cents: number; expected_cents: number | null; form_cents: number | null; form_label: string | null }[]
  accounts: PaymentProofAccount[]
  sum_cents: number
  turn_of_year: PaymentProofRow[]
  form_cents: number | null
  form_label: string | null
  hints: PaymentProofHint[]
  /** A Beleg paid in instalments (a premium): the server links its debits itself. */
  recurring?: boolean
}

export interface PaymentProofGaps {
  year: number
  documents_total: number
  documents_ok: number
  documents: {
    document_id: number
    title: string
    evidence_kind_name: string | null
    payment: 'required' | 'useful'
    paid_cents: number
    expected_cents: number | null
    hints: PaymentProofHint[]
    suggestions: { suggestion_id: number; transaction_id: number; booking_date: string; amount: string; counterparty: string | null; score: number }[]
  }[]
  /** Belege whose payment is in order. */
  covered: { document_id: number; paid_cents: number; bookings: number }[]
  bookings: { transaction_id: number; booking_date: string; amount: string; counterparty: string | null; purpose: string | null; account_label: string }[]
  unread: number
}

export async function getDocumentPaymentProof(documentId: number): Promise<PaymentProof> {
  return apiFetch(`/finance/payment-proof/documents/${documentId}`)
}

export interface FieldProofSummary {
  key: string
  owner: string
  /** Bookings of the tax year linked to the value's Belege. */
  bookings: number
  paid_cents: number
  /** Hints that weaken the proof. */
  serious: number
  /** The Finanzamt asks for the payment: by law, or often in practice. */
  payment: 'required' | 'useful'
}

/** Which worksheet values have linked bookings of the year, and so an Umsatznachweis. */
export async function getFieldPaymentProofs(year: number, personId?: number | null): Promise<FieldProofSummary[]> {
  const q = new URLSearchParams({ year: String(year) })
  if (personId) q.set('person_id', String(personId))
  const res = await apiFetch<{ fields: FieldProofSummary[] }>(`/finance/payment-proof/fields?${q}`)
  return res.fields
}

export async function getPaymentProofGaps(year: number, personId?: number | null): Promise<PaymentProofGaps> {
  const q = new URLSearchParams({ year: String(year) })
  if (personId) q.set('person_id', String(personId))
  return apiFetch(`/finance/payment-proof/gaps?${q}`)
}

export async function setDocumentLinkShare(transactionId: number, documentId: number, share: number | null): Promise<{ share: string | null }> {
  return apiFetch('/finance/document-matches/share', {
    method: 'POST',
    body: JSON.stringify({ transaction_id: transactionId, document_id: documentId, share }),
  })
}

/** Fetches a PDF with the bearer token and hands it to the browser as a download. */
async function downloadPdf(path: string, fallbackName: string): Promise<void> {
  const token = localStorage.getItem('auth_token')
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
  })
  if (!resp.ok) throw new Error(`PDF konnte nicht erstellt werden (${resp.status})`)
  const blob = await resp.blob()
  const match = /filename="([^"]+)"/.exec(resp.headers.get('Content-Disposition') ?? '')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = match?.[1] ?? fallbackName
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function downloadDocumentPaymentProofPdf(documentId: number): Promise<void> {
  return downloadPdf(`/finance/payment-proof/documents/${documentId}/pdf`, `Umsatznachweis-${documentId}.pdf`)
}

export async function downloadFieldPaymentProofPdf(year: number, key: string, owner: string, personId?: number | null): Promise<void> {
  const q = new URLSearchParams({ year: String(year), key, owner })
  if (personId) q.set('person_id', String(personId))
  return downloadPdf(`/finance/payment-proof/field/pdf?${q}`, `${year}_Umsatznachweis.pdf`)
}
