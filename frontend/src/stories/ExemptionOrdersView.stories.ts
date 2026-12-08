import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import ExemptionOrdersView from '../views/finance/ExemptionOrdersView.vue'
import { defaultHandlers } from './handlers'
import { routeFromParameters } from './storyRoute'
import { MOCK_ACCOUNTS } from './finance-mock-data'
import type { ExemptionOrder, ExemptionSummary } from '../api/finance'

/** Finanzen › Freistellungsaufträge (#1549, stage 1). Synthetic banks and amounts. */

function order(p: Partial<ExemptionOrder> & Pick<ExemptionOrder, 'id' | 'bank_name' | 'owner' | 'amount_cents'>): ExemptionOrder {
  return {
    user_id: 1, bankcontact_id: null, bankcontact_name: null, valid_from_tax_year: 2023, valid_to_tax_year: null,
    note: null, document_id: null, document_title: null, accounts: [], created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
    ...p,
  }
}

const A = order({ id: 1, bank_name: 'Beispielbank', owner: 'joint', amount_cents: 150000, document_id: 11, document_title: 'Bestätigung Freistellungsauftrag', accounts: [{ id: 1, label: 'Girokonto', iban: null }, { id: 2, label: 'Depot', iban: null }] })
const B = order({ id: 2, bank_name: 'Musterbank', owner: 'self', amount_cents: 50000, valid_from_tax_year: 2024, note: 'Tagesgeld' })
const OLD = order({ id: 3, bank_name: 'Altbank', owner: 'joint', amount_cents: 30000, valid_from_tax_year: 2019, valid_to_tax_year: 2022 })

function summary(over = false): ExemptionSummary {
  const orders = over ? [A, { ...B, amount_cents: 80000 }] : [A, B]
  const used = orders.reduce((s, o) => s + o.amount_cents, 0)
  return {
    year: 2025,
    household: { year: 2025, assessment: 'zusammen', joint: true, persons: [{ role: 'self', name: 'Max Muster' }, { role: 'spouse', name: 'Erika Muster' }] },
    allowance: { valid_from_tax_year: 2023, single_cents: 100000, joint_cents: 200000 },
    pools: [{ key: 'joint', limit_cents: 200000, used_cents: used, remaining_cents: 200000 - used, order_ids: orders.map((o) => o.id) }],
    limit_cents: 200000,
    used_cents: used,
    remaining_cents: 200000 - used,
    banks: orders.map((o) => ({ bank_name: o.bank_name, amount_cents: o.amount_cents, orders: [o] })),
    warnings: over ? [{ code: 'over_allowance', pool: 'joint', message: 'Die Aufträge des Haushalts übersteigen den Sparer-Pauschbetrag um 300,00 €.' }] : [],
  }
}

function handlers(s: ExemptionSummary) {
  return [
    http.get('/api/finance/exemption-orders/summary', () => HttpResponse.json(s)),
    http.get('/api/finance/exemption-orders', () => HttpResponse.json({ items: [...s.banks.flatMap((b) => b.orders), OLD] })),
    http.get('/api/finance/accounts', () => HttpResponse.json({ items: MOCK_ACCOUNTS })),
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
