import type { Account, AnomalyItem, Bankcontact, OverviewResponse, PerformancePeriod, PortfolioAnalysisResponse, PortfolioPerformanceResponse, PortfolioPositionResponse, PortfolioResponse, PortfolioReviewResponse, PortfolioTaxResponse, PortfolioTransaction, PositionHistoryPoint, PositionNewsResponse, QuotesResponse, SettlementInspection, Tag, Transaction } from '../api/finance'

/**
 * Fixtures for the finance stories (issue #1281).
 *
 * Everything here is invented: the repo keeps no personal data, so an IBAN
 * is `DE00 …`, a counterparty is a shop that does not exist, and an amount
 * is a round number nobody could recognise.
 */

export const MOCK_ACCOUNTS: Account[] = [
  {
    id: 1,
    bankcontact_id: 1,
    bankcontact_name: 'Beispielbank',
    fints_account_number: '1000000000',
    type_kind: 'giro',
    type_label: 'Girokonto',
    currency_code: 'EUR',
    currency_symbol: '€',
    iban: 'DE00000000001000000000',
    account_number: '1000000000',
    label: 'Girokonto',
    closed_at: null,
    created_at: '2024-01-01T00:00:00.000Z',
    access_count: 2,
  },
  {
    id: 2,
    bankcontact_id: null,
    bankcontact_name: null,
    fints_account_number: null,
    type_kind: 'cash',
    type_label: 'Bargeld',
    currency_code: 'EUR',
    currency_symbol: '€',
    iban: null,
    account_number: 'bar-1',
    label: 'Haushaltskasse',
    closed_at: null,
    created_at: '2024-01-01T00:00:00.000Z',
    access_count: 1,
  },
]

export const MOCK_FINANCE_TAGS: Tag[] = [
  { id: 1, name: 'Lebensmittel', source: 'user', created_at: '2024-02-01T00:00:00.000Z' },
  { id: 2, name: 'Strom', source: 'user', created_at: '2024-02-01T00:00:00.000Z' },
  { id: 3, name: 'Versicherung', source: 'ai', created_at: '2024-02-01T00:00:00.000Z' },
]

/**
 * The fields every booking has; a story overrides only what it cares about.
 * The return type is `Transaction` with no cast on purpose — a cast here
 * would hide a field the view reads, which is exactly how a first version of
 * these fixtures shipped without `tags` and every story crashed on
 * `tx.tags.length`.
 */
function transaction(overrides: Partial<Transaction> & Pick<Transaction, 'id' | 'amount'>): Transaction {
  return {
    account_id: 1,
    booking_date: '2026-03-02',
    value_date: '2026-03-02',
    currency_code: 'EUR',
    purpose: null,
    counterparty: null,
    counterparty_iban: null,
    counterparty_bic: null,
    end_to_end_ref: null,
    mandate_ref: null,
    creditor_id: null,
    bank_ref: null,
    originator_name: null,
    recipient_name: null,
    funds_code: null,
    transaction_type: null,
    transaction_code: null,
    entry_text: null,
    prima_nota_no: null,
    original_amount: null,
    original_currency_code: null,
    exchange_rate: null,
    notice: null,
    reviewed_at: null,
    is_tax_relevant: false,
    has_tax_relevant_split: false,
    tags: [],
    created_at: '2026-03-02T06:00:00.000Z',
    ...overrides,
  }
}

export const MOCK_TRANSACTIONS: Transaction[] = [
  transaction({
    id: 101,
    amount: '-42.50',
    booking_date: '2026-03-02',
    counterparty: 'Supermarkt Musterstadt',
    purpose: 'Wocheneinkauf',
    entry_text: 'Kartenzahlung',
    tags: [{ name: 'Lebensmittel', source: 'user', confidence: null }],
  }),
  transaction({
    id: 102,
    amount: '-118.00',
    booking_date: '2026-03-01',
    counterparty: 'Stadtwerke Musterstadt',
    purpose: 'Abschlag Strom März',
    tags: [
      { name: 'Strom', source: 'user', confidence: null },
      { name: 'Versicherung', source: 'ai', confidence: 0.72 },
    ],
    is_tax_relevant: true,
    reviewed_at: '2026-03-01T10:00:00.000Z',
  }),
  transaction({
    id: 103,
    amount: '2450.00',
    booking_date: '2026-02-28',
    counterparty: 'Musterfirma GmbH',
    purpose: 'Gehalt Februar',
    entry_text: 'Überweisung',
  }),
  transaction({
    id: 104,
    amount: '-9.99',
    booking_date: '2026-02-27',
    counterparty: 'Beispiel-Abo',
    purpose: 'Monatsbeitrag',
    notice: 'Kündigen prüfen',
  }),
]

export const MOCK_OVERVIEW: OverviewResponse = {
  user_email: 'nutzer@beispiel.test',
  is_default: false,
  sections: [
    {
      name: 'Alltag',
      accounts: [
        {
          id: 1,
          label: 'Girokonto',
          type_kind: 'giro',
          type_label: 'Girokonto',
          currency_code: 'EUR',
          currency_symbol: '€',
          balance: '3250.75',
          balance_as_of: '2026-03-02T06:00:00.000Z',
          pending_count: 2,
          sync_attention: 'tan-required',
          bankcontact_id: 1,
          bankcontact_name: 'Musterbank',
        },
        {
          id: 2,
          label: 'Haushaltskasse',
          type_kind: 'cash',
          type_label: 'Bargeld',
          currency_code: 'EUR',
          currency_symbol: '€',
          balance: '120.00',
          balance_as_of: '2026-03-01T06:00:00.000Z',
          pending_count: 0,
          sync_attention: null,
          bankcontact_id: null,
          bankcontact_name: null,
        },
      ],
    },
  ],
  unassigned: [],
}

export const MOCK_BANKCONTACTS: Bankcontact[] = [
  {
    id: 1,
    name: 'Beispielbank',
    blz: '00000000',
    login: 'beispiel-login',
    server_url: 'https://fints.beispiel.test/',
    tan_method: '942',
    credentials_set: true,
    last_sync_at: '2026-03-02T05:30:00.000Z',
    last_sync_status: 'ok',
    created_at: '2024-01-01T00:00:00.000Z',
    available_tan_methods: [{ id: 942, name: 'Beispiel-TAN (Push)', isDecoupled: true }],
    sync_times: [{ weekdays: [1, 3, 5], time: '06:00', tz: 'Europe/Berlin' }],
  },
  {
    id: 2,
    name: 'Zweitbank',
    blz: '00000001',
    login: 'zweit-login',
    server_url: 'https://fints.zweitbank.test/',
    tan_method: null,
    credentials_set: false,
    last_sync_at: null,
    last_sync_status: null,
    created_at: '2025-06-01T00:00:00.000Z',
    available_tan_methods: [],
    sync_times: [],
  },
]

/**
 * Anomalies as the detector reports them — one of each kind the list draws
 * differently: a standing order that got dearer, a duplicate booking, a
 * mandate seen for the first time, and one that failed to show up at all.
 */
export const MOCK_ANOMALIES: AnomalyItem[] = [
  {
    id: 1,
    type: 'amount_change',
    score: 0.92,
    details: { previous_amount: '-48.90', current_amount: '-79.90' },
    created_at: '2025-06-10T06:00:00.000Z',
    transaction_id: 1,
    mandate_id: 11,
    counterparty: 'Beispiel Energie GmbH',
    message: 'Der Betrag ist von 48,90 € auf 79,90 € gestiegen.',
  },
  {
    id: 2,
    type: 'duplicate',
    score: 0.81,
    details: {},
    created_at: '2025-06-09T06:00:00.000Z',
    transaction_id: 2,
    mandate_id: null,
    counterparty: 'Musterladen KG',
    message: 'Zwei Buchungen am selben Tag über denselben Betrag.',
    duplicate_transactions: [
      { id: 2, booking_date: '2025-06-08', amount: '-24.99', purpose: 'Einkauf' },
      { id: 3, booking_date: '2025-06-08', amount: '-24.99', purpose: 'Einkauf' },
    ],
  },
  {
    id: 3,
    type: 'new_mandate',
    score: 0.5,
    details: {},
    created_at: '2025-06-08T06:00:00.000Z',
    transaction_id: 4,
    mandate_id: 12,
    counterparty: 'Beispiel Streaming BV',
    message: 'Ein neues Lastschriftmandat wurde zum ersten Mal eingelöst.',
  },
  {
    id: 4,
    type: 'missing_transaction',
    score: 0.74,
    details: { expected_on: '2025-06-01' },
    created_at: '2025-06-07T06:00:00.000Z',
    transaction_id: null,
    mandate_id: 13,
    counterparty: 'Beispiel Versicherung AG',
    message: 'Die monatliche Buchung ist im Juni ausgeblieben.',
  },
]

// ── Portfolio (issue #1336) ─────────────────────────────────────────────
// Two invented securities in two invented depots; ISINs with a made-up
// national part so they could never match a real paper.

const PF_ISIN_A = 'DE0000000AAA1'
const PF_ISIN_B = 'DE0000000BBB2'

export const MOCK_PORTFOLIO: PortfolioResponse = {
  accounts: [
    { id: 11, label: 'Depot Beispielbank', currency_code: 'EUR', closed: false },
    { id: 12, label: 'Depot Musterbroker', currency_code: 'EUR', closed: false },
    { id: 13, label: 'Depot Altbank', currency_code: 'EUR', closed: true },
  ],
  closed_hidden: 1,
  currency: 'EUR',
  fx: { converted: false, missing: [] },
  summary: {
    as_of: '2026-09-30',
    price_as_of: '2026-10-02',
    quotes_at: '2026-10-02T13:05:00.000Z',
    market_value: '14250.00',
    cost_basis: '12000.00',
    cost_basis_complete: true,
    unrealized_gain: '2250.00',
    unrealized_gain_pct: '18.75',
    realized_gain: '310.00',
    realized_gain_ytd: '190.00',
    realized_gain_complete: true,
    income: '242.50',
    income_ytd: '122.50',
    fees: '47.00',
    taxes: '68.20',
    total_return: '2802.50',
    total_return_pct: '23.35',
    open_positions: 2,
    closed_positions: 1,
    transaction_count: 9,
  },
  positions: [
    {
      key: PF_ISIN_A,
      isin: PF_ISIN_A,
      wkn: 'AAA111',
      name: 'Alpha Industries AG',
      currency: 'EUR',
      account_ids: [11, 12],
      open: true,
      amount: '60.00000000',
      price: '150.000000',
      price_as_of: '2026-10-02',
      price_source: 'quote',
      price_at: '2026-10-02T13:05:00.000Z',
      value: '9000.00',
      cost_basis: '7200.00',
      cost_basis_per_unit: '120.000000',
      cost_basis_source: 'bank',
      unrealized_gain: '1800.00',
      unrealized_gain_pct: '25.00',
      weight_pct: '63.16',
      realized_gain: '190.00',
      realized_gain_complete: true,
      income: '180.00',
      yield_on_cost_pct: '2.50',
      fees: '30.00',
      taxes: '52.70',
      total_return: '2170.00',
      total_return_pct: '30.14',
      buy_count: 3,
      sell_count: 1,
      dividend_count: 2,
      first_transaction_at: '2024-02-15',
      last_transaction_at: '2026-05-12',
    },
    {
      key: PF_ISIN_B,
      isin: PF_ISIN_B,
      wkn: null,
      name: 'Beispiel World ETF',
      currency: 'EUR',
      account_ids: [12],
      open: true,
      amount: '100.00000000',
      price: '52.500000',
      price_as_of: '2026-09-29',
      price_source: 'bank',
      price_at: null,
      value: '5250.00',
      cost_basis: '4800.00',
      cost_basis_per_unit: '48.000000',
      cost_basis_source: 'tx-fifo',
      unrealized_gain: '450.00',
      unrealized_gain_pct: '9.38',
      weight_pct: '36.84',
      realized_gain: null,
      realized_gain_complete: true,
      income: '62.50',
      yield_on_cost_pct: '1.30',
      fees: '12.00',
      taxes: '15.50',
      total_return: '512.50',
      total_return_pct: '10.68',
      buy_count: 2,
      sell_count: 0,
      dividend_count: 1,
      first_transaction_at: '2025-01-10',
      last_transaction_at: '2026-04-20',
    },
    {
      key: 'Gamma Beteiligungen',
      isin: null,
      wkn: null,
      name: 'Gamma Beteiligungen',
      currency: 'EUR',
      account_ids: [11],
      open: false,
      amount: null,
      price: null,
      price_as_of: null,
      price_source: null,
      price_at: null,
      value: null,
      cost_basis: null,
      cost_basis_per_unit: null,
      cost_basis_source: null,
      unrealized_gain: null,
      unrealized_gain_pct: null,
      weight_pct: null,
      realized_gain: '120.00',
      realized_gain_complete: false,
      income: null,
      yield_on_cost_pct: null,
      fees: '5.00',
      taxes: null,
      total_return: '120.00',
      total_return_pct: null,
      buy_count: 1,
      sell_count: 1,
      dividend_count: 0,
      first_transaction_at: '2024-06-01',
      last_transaction_at: '2025-03-01',
    },
  ],
  years: [
    { year: 2026, realized: '190.00', sell_count: 1, realized_complete: true, income: '122.50', dividend_count: 2, fees: '10.00', taxes: '38.20', net_invested: '-1710.00' },
    { year: 2025, realized: '120.00', sell_count: 1, realized_complete: false, income: '120.00', dividend_count: 1, fees: '17.00', taxes: '30.00', net_invested: '2900.00' },
    { year: 2024, realized: '0.00', sell_count: 0, realized_complete: true, income: '0.00', dividend_count: 0, fees: '20.00', taxes: '0.00', net_invested: '6000.00' },
  ],
}

export const MOCK_PORTFOLIO_EMPTY: PortfolioResponse = {
  accounts: [],
  closed_hidden: 0,
  currency: 'EUR',
  fx: { converted: false, missing: [] },
  summary: {
    as_of: null,
    price_as_of: null,
    quotes_at: null,
    market_value: '0.00',
    cost_basis: '0.00',
    cost_basis_complete: true,
    unrealized_gain: '0.00',
    unrealized_gain_pct: null,
    realized_gain: '0.00',
    realized_gain_ytd: '0.00',
    realized_gain_complete: true,
    income: '0.00',
    income_ytd: '0.00',
    fees: '0.00',
    taxes: '0.00',
    total_return: '0.00',
    total_return_pct: null,
    open_positions: 0,
    closed_positions: 0,
    transaction_count: 0,
  },
  positions: [],
  years: [],
}

function portfolioTx(
  overrides: Partial<PortfolioTransaction> & Pick<PortfolioTransaction, 'id' | 'kind' | 'executed_at'>,
): PortfolioTransaction {
  return {
    account_id: 11,
    account_label: 'Depot Beispielbank',
    position_key: PF_ISIN_A,
    isin: PF_ISIN_A,
    wkn: 'AAA111',
    name: 'Alpha Industries AG',
    amount: null,
    price: null,
    gross_amount: null,
    fees: null,
    tax: null,
    net_amount: null,
    currency: 'EUR',
    source: 'manual',
    linked_transaction_id: null,
    note: null,
    document_ids: [],
    ...overrides,
  }
}

export const MOCK_PORTFOLIO_TRANSACTIONS: PortfolioTransaction[] = [
  portfolioTx({ id: 901, kind: 'dividend', executed_at: '2026-05-12', gross_amount: '120.00', tax: '31.65', net_amount: '88.35', source: 'giro-derived+document', linked_transaction_id: 4711, document_ids: [301] }),
  portfolioTx({ id: 902, kind: 'dividend', executed_at: '2026-04-20', account_id: 12, account_label: 'Depot Musterbroker', position_key: PF_ISIN_B, isin: PF_ISIN_B, wkn: null, name: 'Beispiel World ETF', gross_amount: '78.00', tax: '15.50', net_amount: '62.50' }),
  portfolioTx({ id: 903, kind: 'sell', executed_at: '2026-02-03', amount: '10', price: '145.00', gross_amount: '1450.00', fees: '10.00', tax: '21.05', net_amount: '1418.95', source: 'document', document_ids: [302] }),
  portfolioTx({ id: 904, kind: 'buy', executed_at: '2025-11-05', account_id: 12, account_label: 'Depot Musterbroker', position_key: PF_ISIN_B, isin: PF_ISIN_B, wkn: null, name: 'Beispiel World ETF', amount: '50', price: '49.00', gross_amount: '2450.00', fees: '7.00', net_amount: '-2457.00' }),
  portfolioTx({ id: 905, kind: 'dividend', executed_at: '2025-05-14', gross_amount: '150.00', tax: '30.00', net_amount: '120.00' }),
  portfolioTx({ id: 906, kind: 'sell', executed_at: '2025-03-01', position_key: 'Gamma Beteiligungen', isin: null, wkn: null, name: 'Gamma Beteiligungen', amount: '20', net_amount: '620.00', fees: '5.00' }),
  portfolioTx({ id: 907, kind: 'buy', executed_at: '2025-01-10', account_id: 12, account_label: 'Depot Musterbroker', position_key: PF_ISIN_B, isin: PF_ISIN_B, wkn: null, name: 'Beispiel World ETF', amount: '50', price: '47.00', gross_amount: '2350.00', fees: '5.00', net_amount: '-2355.00' }),
  portfolioTx({ id: 908, kind: 'buy', executed_at: '2024-06-01', position_key: 'Gamma Beteiligungen', isin: null, wkn: null, name: 'Gamma Beteiligungen', amount: '20', net_amount: '-500.00' }),
  portfolioTx({ id: 909, kind: 'buy', executed_at: '2024-02-15', amount: '70', price: '120.00', gross_amount: '8400.00', fees: '20.00', net_amount: '-8420.00', source: 'fints-mt536' }),
]

export const MOCK_PORTFOLIO_POSITION: PortfolioPositionResponse = {
  currency: 'EUR',
  position: MOCK_PORTFOLIO.positions[0]!,
  accounts: [
    { account_id: 11, account_label: 'Depot Beispielbank', amount: '40.00000000', value: '6000.00', cost_basis: '4800.00', cost_basis_source: 'bank', as_of: '2026-09-30' },
    { account_id: 12, account_label: 'Depot Musterbroker', amount: '20.00000000', value: '3000.00', cost_basis: '2400.00', cost_basis_source: 'tx-fifo', as_of: '2026-09-30' },
  ],
  history: ([
    ['2024-03-01', '70', '118.000000', '8260.00'],
    ['2024-06-01', '70', '124.500000', '8715.00'],
    ['2024-09-01', '70', '121.000000', '8470.00'],
    ['2024-12-01', '70', '131.000000', '9170.00'],
    ['2025-03-01', '70', '128.000000', '8960.00'],
    ['2025-06-01', '70', '136.000000', '9520.00'],
    ['2025-09-01', '70', '141.500000', '9905.00'],
    ['2025-12-01', '70', '139.000000', '9730.00'],
    ['2026-03-01', '60', '146.000000', '8760.00'],
    ['2026-06-01', '60', '143.000000', '8580.00'],
    ['2026-09-30', '60', '150.000000', '9000.00'],
  ] as Array<[string, string, string, string]>)
    .map(([as_of, amount, price, value]): PositionHistoryPoint => ({ as_of, amount, price, value, source: 'bank' }))
    .concat([{ as_of: '2026-10-02', amount: '60', price: '150.000000', value: '9000.00', source: 'quote' as const }]),
  transactions: MOCK_PORTFOLIO_TRANSACTIONS.filter((t) => t.position_key === PF_ISIN_A),
  sales: [
    { transaction_id: 903, account_id: 11, executed_at: '2026-02-03', quantity: '10.00000000', proceeds: '1418.95', cost: '1200.00', cost_per_unit: '120.000000', gain: '218.95', lots: [{ acquired_at: '2025-03-12', quantity: '10.00000000', cost: '1200.00' }] },
  ],
  holding_gaps: [
    { account_id: 12, position_key: PF_ISIN_A, from: '2025-06-01', to: '2025-09-01', amount_before: '10.00000000', amount_after: '20.00000000', delta: '10.00000000', explained: '0.00000000', unexplained: '10.00000000', transaction_count: 0, from_document_id: null, to_document_id: null, split_ratio: null },
  ],
  unverifiable_changes: 1,
  depots: [
    { account_id: 11, security_id: 101, account_label: 'Depot Beispielbank', status: 'confirmed', bank_held: true, bank_as_of: '2026-09-30', writable: true, removable_transactions: 2, removable_holdings: 0 },
    { account_id: 12, security_id: 102, account_label: 'Depot Musterbroker', status: 'confirmed', bank_held: false, bank_as_of: null, writable: true, removable_transactions: 3, removable_holdings: 1 },
  ],
  years: [
    { year: 2026, realized: '218.95', realized_complete: true, sell_count: 1, income: '88.35', dividend_count: 1, fees: '10.00', taxes: '52.70', },
    { year: 2025, realized: '0.00', realized_complete: true, sell_count: 0, income: '120.00', dividend_count: 1, fees: '0.00', taxes: '30.00' },
    { year: 2024, realized: '0.00', realized_complete: true, sell_count: 0, income: '0.00', dividend_count: 0, fees: '20.00', taxes: '0.00' },
  ],
  savings_plans: [
    { account_id: 12, account_label: 'Depot Musterbroker', interval: 'monthly', amount: '150.00', executions: 14, first: '2025-08-01', last: '2026-09-01', active: true, next: '2026-10-01' },
    { account_id: 11, account_label: 'Depot Beispielbank', interval: 'quarterly', amount: '300.00', executions: 4, first: '2024-01-15', last: '2024-10-15', active: false, next: null },
  ],
}

export const MOCK_PORTFOLIO_REVIEW: PortfolioReviewResponse = {
  conflicts: [
    {
      document_id: 305,
      document_title: 'Wertpapierabrechnung Kauf Beispiel World ETF',
      account_id: 12,
      account_label: 'Depot Musterbroker',
      depot_transaction_id: 904,
      position_key: PF_ISIN_B,
      name: 'Beispiel World ETF',
      kind: 'buy',
      executed_at: '2025-11-05',
      statement_net: '-2459.50',
      transaction_net: '-2457.00',
    },
  ],
  unverified_documents: [
    { document_id: 307, document_title: 'Wertpapierabrechnung Verkauf Alpha Industries AG', doc_date: '2026-02-03', isin: 'DE000000AAA1', wkn: null, depot_number: null },
  ],
  unmatched_documents: [
    { document_id: 306, document_title: 'Dividendengutschrift Gamma Beteiligungen', doc_date: '2026-06-15', isin: 'DE000000GGG7', wkn: null, depot_number: '9900000001' },
  ],
  holding_gaps: [
    {
      account_id: 12, account_label: 'Depot Musterbroker', position_key: PF_ISIN_A, name: 'Alpha Industries AG',
      from: '2025-06-01', to: '2025-09-01', amount_before: '10.00000000', amount_after: '20.00000000',
      delta: '10.00000000', explained: '0.00000000', unexplained: '10.00000000', transaction_count: 0, from_document_id: null, to_document_id: null, split_ratio: null,
    },
  ],
  unverifiable_changes: 2,
  ignored_other: [],
  ignored_count: 2,
  ignored_securities_count: 1,
  new_securities: [
    {
      id: 41, account_id: 12, account_label: 'Depot Musterbroker', isin: 'DE000000DDD4', wkn: 'DDD444', name: 'Delta Holding SE',
      status: 'proposed', source: 'document', first_seen_at: '2026-04-02T09:00:00.000Z', bookings: 2, documents: 1, document_ids: [309], ignored: false,
    },
  ],
  unplaced_statements: [
    {
      document_id: 310, document_title: 'Depotauszug per 31.12.2025', doc_date: '2026-01-08', as_of: '2025-12-31',
      depot_number: '9900000002', positions: 3, identifiers: ['DE000000EEE2', 'LU000000FFF3', 'DE000000GGG7'], ignored: false,
    },
  ],
}

/** The same review with "show ignored" on: ignored documents in their groups, and one in none. */
export const MOCK_PORTFOLIO_REVIEW_WITH_IGNORED: PortfolioReviewResponse = {
  ...MOCK_PORTFOLIO_REVIEW,
  unmatched_documents: [
    ...MOCK_PORTFOLIO_REVIEW.unmatched_documents,
    { document_id: 308, document_title: 'Fondsgebundene Versicherung Jahresmitteilung', doc_date: '2026-01-15', isin: 'DE000000HHH5', wkn: null, depot_number: null, ignored: true },
  ],
  ignored_other: [
    { document_id: 309, document_title: 'Kosteninformation zum Wertpapiergeschäft Alpha Industries AG', doc_date: '2026-03-14', isin: null, wkn: null, depot_number: null, ignored: true },
  ],
  ignored_count: 2,
}

export const MOCK_PORTFOLIO_REVIEW_EMPTY: PortfolioReviewResponse = {
  conflicts: [],
  unmatched_documents: [],
  unverified_documents: [],
  holding_gaps: [],
  unverifiable_changes: 0,
}

export const MOCK_SETTLEMENT_INSPECTION: SettlementInspection = {
  document_id: 305,
  title: 'Wertpapierabrechnung Kauf Beispiel World ETF',
  doc_date: '2025-11-05',
  method: 'rules+llm',
  llm_fallback_used: true,
  llm_status: 'cached',
  verdict: 'ok',
  is_settlement: true,
  rejection: null,
  fields: {
    kind: 'buy',
    isin: PF_ISIN_B,
    wkn: null,
    name: 'Beispiel World ETF',
    depot_number: '9900000002',
    executed_at: '2025-11-05',
    quantity: '50.00000000',
    price: '49.000000',
    gross: '2450.00',
    fees: '9.50',
    tax: null,
    net: '-2459.50',
    currency: 'EUR',
  },
  sources: {
    kind: { rules: 'buy', llm: 'buy', source: 'both', disagree: false },
    isin: { rules: PF_ISIN_B, llm: PF_ISIN_B, source: 'both', disagree: false },
    wkn: { rules: null, llm: null, source: null, disagree: false },
    name: { rules: 'Beispiel World ETF', llm: 'Beispiel World ETF', source: 'both', disagree: false },
    depot_number: { rules: null, llm: '9900000002', source: 'llm', disagree: false },
    executed_at: { rules: '2025-11-05', llm: '2025-11-05', source: 'both', disagree: false },
    quantity: { rules: '50.00000000', llm: '50.00000000', source: 'both', disagree: false },
    price: { rules: '49.000000', llm: '49.000000', source: 'both', disagree: false },
    gross: { rules: '2450.00', llm: '2450.00', source: 'both', disagree: false },
    fees: { rules: '7.00', llm: '9.50', source: 'llm', disagree: true },
    tax: { rules: null, llm: null, source: null, disagree: false },
    net: { rules: '-2459.50', llm: '-2459.50', source: 'both', disagree: false },
    currency: { rules: 'EUR', llm: 'EUR', source: 'both', disagree: false },
  },
  checks: [
    { name: 'net_equation', result: 'ok', detail: '2450.00 + 9.50 + 0.00 = 2459.50 ↔ 2459.50' },
    { name: 'quantity_price', result: 'ok', detail: '50 × 49 = 2450.00 ↔ 2450.00' },
    { name: 'isin_checksum', result: 'failed', detail: PF_ISIN_B },
    { name: 'date_plausible', result: 'ok', detail: '2025-11-05' },
  ],
  labels: {
    quantity: 'Stück',
    price: 'Ausführungskurs',
    gross: 'Kurswert',
    fees: 'Provision + Handelsplatzgebühr',
    net: 'Ausmachender Betrag',
    executed_at: 'Schlusstag',
  },
  depot: {
    document_id: 305,
    outcome: 'conflict',
    depot_transaction_id: 904,
    account_id: 12,
    account_label: 'Depot Musterbroker',
    detail: null,
    statement_net: '-2459.50',
    transaction_net: '-2457.00',
    isin: PF_ISIN_B,
    wkn: null,
    depot_number: '9900000002',
    matched_by: 'holding',
    date_source: 'statement',
    llm_status: 'cached',
  },
  links: [],
  statement: null,
}

export const MOCK_SETTLEMENT_INSPECTION_REJECTED: SettlementInspection = {
  ...MOCK_SETTLEMENT_INSPECTION,
  document_id: 306,
  title: 'Depotauszug 2025',
  method: 'rules',
  llm_fallback_used: false,
  llm_status: 'skipped',
  verdict: 'ok',
  checks: [],
  is_settlement: false,
  rejection: 'no_kind',
  fields: {
    kind: null, isin: PF_ISIN_A, wkn: null, name: null, depot_number: '9900000001',
    executed_at: null, quantity: null, price: null, gross: null, fees: null, tax: null, net: null, currency: 'EUR',
  },
  labels: {},
  depot: null,
}

/** A bank's report listing the whole depot; one row did not reach the holdings of its day. */
export const MOCK_STATEMENT_INSPECTION: SettlementInspection = {
  ...MOCK_SETTLEMENT_INSPECTION_REJECTED,
  document_id: 307,
  title: 'Finanzreport per 31.12.2025',
  rejection: 'insurance',
  statement: {
    as_of: '2025-12-31',
    depot_number: null,
    account_label: 'Depot Alpha',
    result: {
      outcome: 'stored', account_id: 1, positions_found: 5, positions_stored: 2, positions_proposed: 1,
      positions_ignored: 1, positions_unreadable: 1, detail: null, ignored: false, llm_status: 'cached',
    },
    positions: [
      { isin: PF_ISIN_A, wkn: 'ALP001', name: 'ALPHA AG NA O.N.', quantity: '8.00000000', price: '124.300000', value: '994.40', currency: 'EUR', checked: true, source: 'both', stored: true, security_status: 'confirmed' },
      { isin: PF_ISIN_B, wkn: 'BET002', name: 'BETA ETF', quantity: '25.00000000', price: '41.120000', value: '1028.00', currency: 'EUR', checked: true, source: 'rules', stored: true, security_status: 'confirmed' },
      { isin: null, wkn: 'GAM003', name: 'GAMMA SYSTEMS DL-,10', quantity: '12.00000000', price: '150.000000', value: '1800.00', currency: 'EUR', checked: true, source: 'rules', stored: false, security_status: 'proposed' },
      { isin: 'XX0000000005', wkn: 'EPS005', name: 'EPSILON CORP. CL.A', quantity: null, price: null, value: null, currency: null, checked: null, source: 'rules', stored: false, security_status: 'ignored' },
      { isin: 'XX0000000004', wkn: 'DEL004', name: '. RF', quantity: null, price: null, value: null, currency: null, checked: null, source: 'rules', stored: false, security_status: null },
    ],
    stored_only: [],
  },
}

// ── Quotes (invented securities and prices) ────────────────────────────

function quoteSeries(start: number, end: number, points: number, from: string, stepMs: number) {
  const out = []
  const t0 = new Date(from).getTime()
  for (let i = 0; i < points; i++) {
    const t = i / (points - 1)
    const wobble = Math.sin(i * 1.7) * (end - start) * 0.15
    out.push({ at: new Date(t0 + i * stepMs).toISOString(), price: (start + (end - start) * t + wobble).toFixed(6) })
  }
  return out
}

export const MOCK_QUOTES: QuotesResponse = {
  range: '1m',
  as_of: '2026-09-01T14:35:00.000Z',
  tiles: [
    {
      key: PF_ISIN_A,
      depot: 'Depot Alpha',
      isin: PF_ISIN_A,
      wkn: 'ALP001',
      name: 'Alpha AG',
      amount: '8.00000000',
      currency: 'EUR',
      last: { at: '2026-09-01T14:35:00.000Z', price: '124.300000' },
      value: '994.40',
      change: { absolute: '6.10', percent: '5.16' },
      points: quoteSeries(118.2, 124.3, 22, '2026-08-01T07:00:00Z', 24 * 60 * 60_000),
      status: 'ok',
      news_unread: 3,
    },
    {
      key: PF_ISIN_B,
      depot: 'Depot Alpha',
      isin: PF_ISIN_B,
      wkn: null,
      name: 'Beta ETF',
      amount: '25.00000000',
      currency: 'EUR',
      last: { at: '2026-09-01T14:30:00.000Z', price: '41.120000' },
      value: '1028.00',
      change: { absolute: '-1.38', percent: '-3.25' },
      points: quoteSeries(42.5, 41.12, 22, '2026-08-01T07:00:00Z', 24 * 60 * 60_000),
      status: 'ok',
      news_unread: 0,
    },
    {
      key: 'XF00GAMMA007',
      depot: 'Depot Alpha',
      isin: 'XF00GAMMA007',
      wkn: 'GAM007',
      name: 'Gamma Fonds Anteile',
      amount: '12.50000000',
      currency: 'EUR',
      last: { at: '2026-08-31T16:00:00.000Z', price: '88.000000' },
      value: '1100.00',
      change: null,
      points: [{ at: '2026-08-31T16:00:00.000Z', price: '88.000000' }],
      status: 'ok',
      news_unread: 1,
    },
    {
      key: 'XF00DELTA004',
      depot: 'Depot Beta',
      isin: 'XF00DELTA004',
      wkn: null,
      name: 'Delta Holding SE',
      amount: '3.00000000',
      currency: null,
      last: null,
      value: null,
      change: null,
      points: [],
      status: 'unresolved',
      news_unread: 0,
    },
    {
      key: 'XF00EPSIL001',
      depot: 'Depot Beta',
      isin: 'XF00EPSIL001',
      wkn: null,
      name: 'Epsilon Inc.',
      amount: '40.00000000',
      currency: null,
      last: null,
      value: null,
      change: null,
      points: [],
      status: 'pending',
      news_unread: 0,
    },
  ],
}

export const MOCK_QUOTES_EMPTY: QuotesResponse = { range: '1m', as_of: null, tiles: [] }

/** News about a security, invented throughout. */
export const MOCK_POSITION_NEWS: PositionNewsResponse = {
  checked_at: '2026-02-04T08:00:00.000Z',
  seen_at: '2026-02-03T12:00:00.000Z',
  items: [
    {
      id: 3,
      url: 'https://beispiel.test/nachrichten/3',
      title: 'Beispiel AG hebt die Prognose für das laufende Jahr an',
      source: 'beispiel.test',
      at: '2026-02-04T07:30:00.000Z',
      summary: 'Der Vorstand rechnet mit einem höheren Umsatz als bisher; als Grund nennt er eine stärkere Nachfrage in allen Regionen.',
      sentiment: 0.6,
      provider: 'eodhd',
    },
    {
      id: 2,
      url: 'https://beispiel.test/nachrichten/2',
      title: 'Analysten uneins über die Bewertung',
      source: 'nachrichten.beispiel.test',
      at: '2026-02-02T15:10:00.000Z',
      summary: null,
      sentiment: 0.05,
      provider: 'eodhd',
    },
    {
      id: 1,
      url: 'https://beispiel.test/nachrichten/1',
      title: 'Lieferengpässe belasten das Quartal',
      source: null,
      at: '2026-01-29T09:00:00.000Z',
      summary: 'Ein fehlendes Bauteil verzögert die Auslieferung; der Umsatz des Quartals fällt geringer aus als geplant.',
      sentiment: -0.45,
      provider: 'eodhd',
    },
  ],
}

// ── Portfolio performance (#1700) — synthetic series only ────────────

const PERF_TODAY = '2026-10-02'

function perfAddDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

const PERF_SPAN_DAYS: Record<PerformancePeriod, number> = { '1M': 30, YTD: 275, '1Y': 365, '3Y': 1095, max: 1400 }

/**
 * A made-up portfolio: a smooth wave on a slow rise, a monthly savings
 * plan in the invested line, and — with `gap` — three weeks without a
 * price, shown as a gap rather than a guessed value.
 */
export function mockPortfolioPerformance(
  period: PerformancePeriod = '1Y',
  opts: { gap?: boolean; mixed?: boolean; positions?: boolean; base?: number } = {},
): PortfolioPerformanceResponse {
  const base = opts.base ?? 12000
  const span = PERF_SPAN_DAYS[period]
  const from = perfAddDays(PERF_TODAY, -span)
  const gapFrom = perfAddDays(PERF_TODAY, -Math.round(span / 3))
  const gapTo = perfAddDays(gapFrom, 20)
  const step = span > 400 ? 7 : 1
  const points = []
  for (let d = 0; d <= span; d += step) {
    const day = perfAddDays(from, d)
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
    if (step === 1 && (weekday === 0 || weekday === 6)) continue
    const invested = base + Math.floor(d / 30) * (base / 48)
    const growth = 1 + (0.07 * d) / 365 + 0.04 * Math.sin(d / 23)
    const unvalued = opts.gap === true && day >= gapFrom && day <= gapTo
    points.push({
      day,
      value: unvalued ? null : (invested * growth).toFixed(2),
      invested: invested.toFixed(2),
      twr_pct: unvalued ? null : ((growth - 1) * 100).toFixed(2),
    })
  }
  const last = points[points.length - 1]!
  const first = points[0]!
  const years = span / 365
  const twr = Number(last.twr_pct) / 100
  const group = {
    currency: 'EUR',
    account_ids: [11, 12],
    from: first.day,
    to: last.day,
    shortened: period === 'max',
    start_value: first.value ?? '0.00',
    end_value: last.value ?? '0.00',
    net_flow: (Number(last.invested) - Number(first.invested) - 180).toFixed(2),
    income: '180.00',
    gain: (Number(last.value) - Number(first.value) - (Number(last.invested) - Number(first.invested) - 180)).toFixed(2),
    twr_pct: (twr * 100).toFixed(2),
    twr_pa_pct: years >= 1 ? ((Math.pow(1 + twr, 1 / years) - 1) * 100).toFixed(2) : null,
    xirr_pct: ((twr * 0.9) / Math.max(years, 1) * 100).toFixed(2),
    mwr_pct: (twr * 0.9 * 100).toFixed(2),
    unvalued_days: opts.gap ? points.filter((p) => p.value === null).length : 0,
    points,
    gaps: opts.gap ? [{ from: gapFrom, to: gapTo }] : [],
    unvalued_flows: 0,
    implied_inflow: '0.00',
    positions:
      opts.positions === false
        ? []
        : [
            { key: PF_ISIN_A, twr: '12.40', xirr: '10.85' },
            { key: PF_ISIN_B, twr: '-3.15', xirr: '-2.80' },
          ].map((p) => ({
            key: p.key,
            from: first.day,
            to: last.day,
            shortened: false,
            start_value: '5000.00',
            end_value: '5600.00',
            net_flow: '0.00',
            income: '0.00',
            gain: '600.00',
            twr_pct: p.twr,
            twr_pa_pct: null,
            xirr_pct: p.xirr,
            mwr_pct: p.xirr,
            unvalued_days: 0,
          })),
  }
  const groups = opts.mixed
    ? [
        group,
        {
          ...group,
          currency: 'USD',
          account_ids: [14],
          positions: [],
          points: group.points.map((p) => ({
            ...p,
            value: p.value === null ? null : (Number(p.value) / 4).toFixed(2),
            invested: (Number(p.invested) / 4).toFixed(2),
          })),
          start_value: (Number(group.start_value) / 4).toFixed(2),
          end_value: (Number(group.end_value) / 4).toFixed(2),
          gain: (Number(group.gain) / 4).toFixed(2),
          net_flow: (Number(group.net_flow) / 4).toFixed(2),
          income: '45.00',
        },
      ]
    : [group]
  return { period, today: PERF_TODAY, price_stale_days: 10, mixed_currency: opts.mixed === true, groups }
}

/**
 * Made-up allocation, income and savings plans for the portfolio page
 * (#1700). With `mixed`, a second depot in USD; with `concentrated`, one
 * position above the threshold.
 */
export function mockPortfolioAnalysis(opts: { mixed?: boolean; threshold?: number } = {}): PortfolioAnalysisResponse {
  const threshold = opts.threshold ?? 10
  const securities = [
    { key: PF_ISIN_A, label: 'Alpha Industries AG', value: 9000, type: 'equity' },
    { key: PF_ISIN_B, label: 'Beispiel World ETF', value: 5250, type: 'etf' },
  ]
  const total = securities.reduce((s, x) => s + x.value, 0)
  const slice = (key: string, label: string, value: number, positions: number) => ({
    key, label, value: value.toFixed(2), weight_pct: ((value / total) * 100).toFixed(2), positions,
  })
  const bySecurity = securities.map((x) => slice(x.key, x.label, x.value, 1))
  const types: Record<string, string> = { equity: 'Aktien', etf: 'ETFs', fund: 'Fonds' }
  const byType = Object.entries(types)
    .map(([type, label]) => {
      const of = securities.filter((x) => x.type === type)
      return slice(type, label, of.reduce((s, x) => s + x.value, 0), of.length)
    })
    .filter((t) => t.positions > 0)
    .sort((a, b) => Number(b.value) - Number(a.value))
  const months: Array<{ month: string; income: string; payouts: number }> = []
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2024, 4 + i, 1))
    const month = d.toISOString().slice(0, 7)
    const m = d.getUTCMonth() + 1
    const income = m === 5 ? 210 + i * 2 : m === 3 || m === 9 ? 45 : m === 12 ? 60 : m === 1 ? -12 : 0
    months.push({ month, income: income.toFixed(2), payouts: income > 0 ? 1 : 0 })
  }
  const years = [2024, 2025, 2026].map((year) => {
    const of = months.filter((m) => m.month.startsWith(String(year)))
    return { year, income: of.reduce((s, m) => s + Number(m.income), 0).toFixed(2), payouts: of.reduce((s, m) => s + m.payouts, 0) }
  })
  const ttm = months.slice(-12).reduce((s, m) => s + Number(m.income), 0)
  const group = {
    currency: 'EUR',
    account_ids: [11, 12],
    market_value: total.toFixed(2),
    by_security: bySecurity,
    by_type: byType,
    concentrated: bySecurity.filter((s) => Number(s.weight_pct) > threshold),
    unvalued_positions: 1,
    income: {
      months,
      years,
      ttm: ttm.toFixed(2),
      ttm_from: '2025-10-02',
      current_yield_pct: ((ttm / total) * 100).toFixed(2),
      yield_on_cost_pct: ((ttm / 12000) * 100).toFixed(2),
    },
  }
  const usd = {
    ...group,
    currency: 'USD',
    account_ids: [14],
    market_value: '2400.00',
    by_security: [{ key: 'US0000000EEE5', label: 'Example Corp', value: '2400.00', weight_pct: '100.00', positions: 1 }],
    by_type: [{ key: 'equity', label: 'Aktien', value: '2400.00', weight_pct: '100.00', positions: 1 }],
    concentrated: [{ key: 'US0000000EEE5', label: 'Example Corp', value: '2400.00', weight_pct: '100.00', positions: 1 }],
    unvalued_positions: 0,
    income: { ...group.income, months: [], years: [], ttm: '0.00', current_yield_pct: '0.00', yield_on_cost_pct: null },
  }
  return {
    today: PERF_TODAY,
    mixed_currency: opts.mixed === true,
    concentration_threshold_pct: threshold,
    groups: opts.mixed ? [group, usd] : [group],
    by_currency: opts.mixed
      ? [{ currency: 'EUR', value: total.toFixed(2), positions: 2 }, { currency: 'USD', value: '2400.00', positions: 1 }]
      : [{ currency: 'EUR', value: total.toFixed(2), positions: 2 }],
    savings_plans: [
      { account_id: 12, account_label: 'Depot Musterbroker', key: PF_ISIN_B, name: 'Beispiel World ETF', currency: 'EUR', interval: 'monthly', amount: '150.00', executions: 14, first: '2025-08-01', last: '2026-09-01', active: true, next: '2026-10-01' },
      { account_id: 11, account_label: 'Depot Beispielbank', key: PF_ISIN_A, name: 'Alpha Industries AG', currency: 'EUR', interval: 'quarterly', amount: '300.00', executions: 4, first: '2024-01-15', last: '2024-10-15', active: false, next: null },
    ],
  }
}

/** The tax view of the portfolio (#1701), synthetic figures. */
export function mockPortfolioTax(): PortfolioTaxResponse {
  return {
    currency: 'EUR',
    years: [2026, 2025],
    year: 2026,
    accounts: MOCK_PORTFOLIO.accounts,
    account_ids: [11, 12, 13],
    pots: {
      stock: { gains: '218.95', losses: '0.00', net: '218.95', sale_count: 1, unknown_count: 0 },
      other: { gains: '0.00', losses: '84.20', net: '-84.20', sale_count: 1, unknown_count: 0 },
    },
    income: '142.50',
    income_count: 3,
    income_unknown_count: 0,
    accumulation_tax: '4.12',
    accumulation_count: 1,
    carry_in: { stock: '0.00', other: '0.00' },
    carry_out: { stock: '0.00', other: '0.00' },
    taxable: '277.25',
    taxes: {
      kapitalertragsteuer: '54.74',
      solidaritaetszuschlag: '3.01',
      kirchensteuer: '0.00',
      quellensteuer: '6.30',
      sonstige: '0.00',
      unsplit: '4.12',
    },
    taxes_total: '68.17',
    sales: [
      { transaction_id: 903, account_id: 11, account_label: 'Depot Beispielbank', key: 'DE0000000001', name: 'Beispiel AG', executed_at: '2026-02-03', pot: 'stock', pot_guessed: false, quantity: '10.00000000', proceeds: '1418.95', cost: '1200.00', gain: '218.95' },
      { transaction_id: 904, account_id: 12, account_label: 'Depot Musterbroker', key: 'LU0000000002', name: 'Muster Welt ETF', executed_at: '2026-05-11', pot: 'other', pot_guessed: true, quantity: '4.00000000', proceeds: '315.80', cost: '400.00', gain: '-84.20' },
    ],
    complete: true,
    fx_missing: [],
    certificates: [{ document_id: 1, title: 'Jahressteuerbescheinigung', owner: 'self', values: { kapitalertragsteuer: '54.74' } }],
    cross_check: [
      { field: 'ertraege', label: 'Kapitalerträge', certificates: '277.25', depots: '277.25' },
      { field: 'kapitalertragsteuer', label: 'Kapitalertragsteuer', certificates: '54.74', depots: '54.74' },
      { field: 'solidaritaetszuschlag', label: 'Solidaritätszuschlag', certificates: '2.80', depots: '3.01' },
    ],
  }
}
