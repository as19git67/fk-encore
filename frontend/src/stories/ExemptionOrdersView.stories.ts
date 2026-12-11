import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import ExemptionOrdersView from '../views/finance/ExemptionOrdersView.vue'
import { defaultHandlers } from './handlers'
import { routeFromParameters } from './storyRoute'
import { MOCK_ACCOUNTS } from './finance-mock-data'
import type { CapitalIncomeForecast, ExemptionOrder, ExemptionProposal, ExemptionSummary, InterestReading } from '../api/finance'

/** Finanzen › Freistellungsaufträge (#1549, stage 1). Synthetic banks and amounts. */

function order(p: Partial<ExemptionOrder> & Pick<ExemptionOrder, 'id' | 'bank_name' | 'owner' | 'amount_cents'>): ExemptionOrder {
  return {
    user_id: 1, bankcontact_id: null, bankcontact_name: null, valid_from_tax_year: 2023, valid_to_tax_year: null,
    note: null, document_id: null, document_title: null, accounts: [],
    group_id: 5, group_name: 'Haushalt Muster', created_by: null, may_manage: true, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
    ...p,
  }
}

const A = order({ id: 1, bank_name: 'Beispielbank', owner: 'joint', amount_cents: 150000, document_id: 11, document_title: 'Bestätigung Freistellungsauftrag', accounts: [{ id: 1, label: 'Girokonto', iban: null }, { id: 2, label: 'Depot', iban: null }] })
const B = order({ id: 2, bank_name: 'Musterbank', amount_cents: 50000, valid_from_tax_year: 2024, note: 'Tagesgeld', user_id: 2, owner: 'spouse', created_by: 'Erika Muster', may_manage: false })
const OLD = order({ id: 3, bank_name: 'Altbank', owner: 'joint', amount_cents: 30000, valid_from_tax_year: 2019, valid_to_tax_year: 2022 })

function summary(over = false): ExemptionSummary {
  const orders = over ? [A, { ...B, amount_cents: 80000 }] : [A, B]
  const used = orders.reduce((s, o) => s + o.amount_cents, 0)
  return {
    year: 2025,
    household: { year: 2025, assessment: 'zusammen', joint: true, persons: [{ role: 'self', name: 'Max Muster', church_tax_pct: 9 }, { role: 'spouse', name: 'Erika Muster', church_tax_pct: null }] },
    allowance: { valid_from_tax_year: 2023, single_cents: 100000, joint_cents: 200000 },
    pools: [{ key: 'joint', limit_cents: 200000, used_cents: used, remaining_cents: 200000 - used, order_ids: orders.map((o) => o.id) }],
    limit_cents: 200000,
    used_cents: used,
    remaining_cents: 200000 - used,
    banks: orders.map((o) => ({ bank_name: o.bank_name, amount_cents: o.amount_cents, orders: [o] })),
    warnings: over ? [{ code: 'over_allowance', pool: 'joint', message: 'Die Aufträge des Haushalts übersteigen den Sparer-Pauschbetrag um 300,00 €.' }] : [],
    share_group: { id: 5, name: 'Haushalt Muster' },
  }
}

const READINGS: InterestReading[] = [
  {
    id: 1, document_id: 21, document_title: 'Rechnungsabschluss Tagesgeld', doc_date: '2026-01-02', account_id: 2, account_label: 'Tagesgeld',
    iban: 'DE00000000000000000000', bank_name: 'Musterbank', period_from: '2025-10-01', period_to: '2025-12-31', interest_cents: 12345,
    rate_bp: 225, tax_withheld_cents: 0, allowance_used_cents: 12345, year_total_cents: 45678, method: 'regex', status: 'proposed',
    transaction_id: 5, transaction_date: '2026-01-02', quote: 'Habenzinsen 2,25 % 123,45 EUR', page: 1,
  },
  {
    id: 2, document_id: 22, document_title: 'Zinsabrechnung Festgeld', doc_date: '2025-06-30', account_id: null, account_label: null,
    iban: null, bank_name: 'Beispielbank', period_from: '2025-01-01', period_to: '2025-06-30', interest_cents: 4210,
    rate_bp: 150, tax_withheld_cents: 1110, allowance_used_cents: null, year_total_cents: null, method: 'llm', status: 'accepted',
    transaction_id: null, transaction_date: null, quote: 'Ihre Zinsen: 42,10 EUR', page: null,
  },
]

const FORECAST: CapitalIncomeForecast = {
  year: 2025,
  as_of: '2025-08-15',
  fx_missing: 0,
  realised_cents: 103955,
  expected_cents: 52600,
  total_cents: 156555,
  order_cents: 200000,
  banks: [
    {
      bank_name: 'Beispielbank', has_order: true, order_cents: 150000,
      accounts: [
        { account_id: 1, label: 'Girokonto', kind: 'cash', balance_cents: 250000, balance_as_of: '2025-08-14', rate_bp: 150, rate_source: 'reading', rate_reading_id: 2, interest_rate_note: null, projected_cents: 1400, expected_interest_cents: null, holder: null, incomplete: false },
        { account_id: 3, label: 'Depot', kind: 'depot', balance_cents: null, balance_as_of: null, rate_bp: null, rate_source: null, rate_reading_id: null, interest_rate_note: null, projected_cents: 0, expected_interest_cents: null, holder: null, incomplete: false },
      ],
      interest_cents: 4210, interest_projected_cents: 1400, dividends_cents: 61245, dividends_expected_cents: 38000,
      gains_net_cents: 30000, depot_taxable_cents: 91245, accumulation_tax_cents: 0,
      realised_cents: 95455, expected_cents: 39400, total_cents: 134855, tax_withheld_cents: 1110, headroom_cents: 15145,
      incomplete: false,
      notes: ['Auf thesaurierende Fonds wurde Steuer einbehalten; die Vorabpauschale selbst steht nicht in den Belegen und fehlt in der Summe.'],
      sources: [
        { kind: 'dividend', id: 41, account_id: 3, account_label: 'Depot', date: '2025-03-14', amount_cents: 61245, document_id: null, reading_id: null, label: 'Welt-Indexfonds' },
        { kind: 'reading', id: 2, account_id: 1, account_label: 'Girokonto', date: '2025-06-30', amount_cents: 4210, document_id: 22, reading_id: 2, label: null },
        { kind: 'sale', id: 42, account_id: 3, account_label: 'Depot', date: '2025-07-01', amount_cents: 30000, document_id: null, reading_id: null, label: 'Europa-Indexfonds' },
        { kind: 'expected_dividend', id: 40, account_id: 3, account_label: 'Depot', date: '2025-09-15', amount_cents: 38000, document_id: null, reading_id: null, label: 'Welt-Indexfonds' },
        { kind: 'projection', id: null, account_id: 1, account_label: 'Girokonto', date: '2025-12-31', amount_cents: 1400, document_id: null, reading_id: null, label: null },
      ],
    },
    {
      bank_name: 'Musterbank', has_order: true, order_cents: 50000,
      accounts: [
        { account_id: 2, label: 'Tagesgeld', kind: 'cash', balance_cents: 1500000, balance_as_of: '2025-08-14', rate_bp: 225, rate_source: 'manual', rate_reading_id: null, interest_rate_note: 'Aktionszins bis 31.12.', projected_cents: 13200, expected_interest_cents: null, holder: null, incomplete: false },
      ],
      interest_cents: 8500, interest_projected_cents: 13200, dividends_cents: 0, dividends_expected_cents: 0,
      gains_net_cents: 0, depot_taxable_cents: 0, accumulation_tax_cents: 0,
      realised_cents: 8500, expected_cents: 13200, total_cents: 21700, tax_withheld_cents: 0, headroom_cents: 28300,
      incomplete: false, notes: [],
      sources: [
        { kind: 'booking', id: 5, account_id: 2, account_label: 'Tagesgeld', date: '2025-06-30', amount_cents: 8500, document_id: 21, reading_id: 1, label: null },
        { kind: 'projection', id: null, account_id: 2, account_label: 'Tagesgeld', date: '2025-12-31', amount_cents: 13200, document_id: null, reading_id: null, label: null },
      ],
    },
  ],
}

const PROPOSAL: ExemptionProposal = {
  year: 2025,
  withholding_rate: 0.26375,
  church_tax: [{ role: 'self', name: 'Max Muster', church_tax_pct: 9 }, { role: 'spouse', name: 'Erika Muster', church_tax_pct: null }],
  tax_expected_cents: 0,
  tax_after_proposal_cents: 0,
  banks: [
    {
      bank_name: 'Beispielbank', pool: 'joint', has_order: true, order_id: 1, order_count: 1, order_cents: 150000, expected_cents: 134855,
      delta_cents: 15145, tax_expected_cents: 0, proposed_cents: 172000, change_cents: 22000, readings_allowance_cents: 0, incomplete: false,
      account_ids: [1, 3], rate: 0.2719, uncovered_cents: 0,
      certificates: [{ document_id: 31, sender: 'Beispielbank AG', title: 'Jahressteuerbescheinigung 2025', allowance_used_cents: 98000, withheld_cents: 0 }],
    },
    {
      bank_name: 'Musterbank', pool: 'joint', has_order: true, order_id: 2, order_count: 1, order_cents: 50000, expected_cents: 21700,
      delta_cents: 28300, tax_expected_cents: 0, proposed_cents: 28000, change_cents: -22000, readings_allowance_cents: 12345, incomplete: false,
      account_ids: [2], certificates: [], rate: 0.2719, uncovered_cents: 0,
    },
  ],
  warnings: [{ code: 'unused_allowance', bank_name: 'Musterbank', message: 'Musterbank: 283,00 € des Auftrags werden voraussichtlich nicht gebraucht.' }],
  unmatched_certificates: [],
}

function handlers(s: ExemptionSummary) {
  return [
    http.get('/api/finance/exemption-orders/summary', () => HttpResponse.json(s)),
    http.get('/api/finance/exemption-orders/forecast', () => HttpResponse.json(FORECAST)),
    http.get('/api/finance/exemption-orders/proposal', () => HttpResponse.json(PROPOSAL)),
    http.get('/api/finance/exemption-orders', () => HttpResponse.json({ items: [...s.banks.flatMap((b) => b.orders), OLD] })),
    http.get('/api/finance/accounts', () => HttpResponse.json({ items: MOCK_ACCOUNTS })),
    http.get('/api/finance/interest-readings', () => HttpResponse.json({ readings: READINGS })),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof ExemptionOrdersView> = {
  title: 'Views/ExemptionOrdersView',
  component: ExemptionOrdersView,
  decorators: [routeFromParameters('/finanzen/freistellungsauftraege?year=2025')],
  parameters: { msw: { handlers: handlers(summary()) } },
}

export default meta
type Story = StoryObj<typeof ExemptionOrdersView>

export const Passend: Story = { name: 'Passt in den Pauschbetrag' }

export const ZuViel: Story = {
  name: 'Zu viel erteilt',
  parameters: { msw: { handlers: handlers(summary(true)) } },
}

export const Leer: Story = {
  name: 'Noch kein Auftrag',
  parameters: {
    msw: {
      handlers: handlers({ ...summary(), pools: [{ key: 'joint', limit_cents: 200000, used_cents: 0, remaining_cents: 200000, order_ids: [] }], used_cents: 0, remaining_cents: 200000, banks: [] }),
    },
  },
}

export const Telefon: Story = {
  name: 'Telefon',
  parameters: { testViewport: { width: 360, height: 740 } },
}
