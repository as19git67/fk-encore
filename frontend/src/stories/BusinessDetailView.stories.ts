import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import BusinessDetailView from '../views/finance/BusinessDetailView.vue'
import type { Business, BusinessBelege, BusinessDetail, EuerPosition, EuerReport } from '../api/finance'
import { BUSINESS_PROPOSALS } from './businessProposalsFixture'
import { defaultHandlers } from './handlers'
import { MOCK_USER } from './mock-data'
import { pressButton } from './pressButton'
import { withPermissions } from './storyPermissions'
import { routeFromParameters } from './storyRoute'

/** Finanzen › Betriebe › a farm with its Wirtschaftsjahr (steuer-landwirtschaft). Synthetic names and amounts. */

const FARM: Business = {
  id: 1, owner_user_id: 1, name: 'Hof Beispielheim', kind: 'landwirtschaft', tax_section: 'anlage-l', notes: null,
  booking_tag: 'Landwirtschaft', document_category: 'landwirtschaft',
  euer_lines: [
    { name: 'Pacht', kind: 'income', tags: ['Pacht'], form_line: null, position: null },
    { name: 'Grundstücke', kind: 'expense', tags: ['Grundsteuer'], form_line: null, position: 'grundstuecke' },
  ],
  pv_capacity_kwp: null, pv_commissioned_on: null, pv_tax_override: null,
  fiscal_year_start: 7, operator: 'joint', small_business: false,
  asset_count: 1, parcel_count: 1, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
}

const DETAIL: BusinessDetail = {
  business: FARM, year: 2025, period: { year: 2025, from: '2025-07-01', to: '2026-06-30', label: '2025/2026' },
  assets: [{
    id: 1, business_id: 1, name: 'Maschinenhalle', kind: 'gebaeude', acquisition_date: '2015-07-01', acquisition_cost: '40000.00', afa_rate_pct: '3.000',
    afa_start_date: null, disposal_date: null, disposal_proceeds: null, notes: null,
    depreciation: { year: 2025, months: 12, afa: '1200.00', accumulated: '13200.00', book_value: '26800.00', disposal_result: null },
  }],
  parcels: [], pv: null,
  totals: { acquisition_cost: '40000.00', afa: '1200.00', book_value: '26800.00', annual_rent: '0.00', area_m2: 0 },
}

const EUER: EuerReport = {
  year: 2025, from: '2025-07-01', to: '2026-06-30', label: '2025/2026', provisional: true, business: FARM.name, tag: FARM.booking_tag,
  income: [{ name: 'Pacht', kind: 'income', form_line: null, position: 'einnahmen_steuerfrei', position_suggested: true, tags: ['Pacht'], count: 1, sum: 500000, other: false, bookings: [] }],
  expenses: [{ name: 'Grundstücke', kind: 'expense', form_line: null, position: 'grundstuecke', position_suggested: false, tags: ['Grundsteuer'], count: 2, sum: 30000, other: false, bookings: [] }],
  afa: { sum: 120000, assets: [{ asset_id: 1, name: 'Maschinenhalle', afa: 120000 }] },
  total_income: 500000, total_expenses: 150000, result: 350000, booking_count: 3, unflagged: 0,
  hints: ['Das Wirtschaftsjahr 2025/2026 läuft noch, die Werte sind vorläufig.'],
  form: {
    year: 2025, exact: true, source: 'Vordruck 2025',
    rows: [
      { position: 'einnahmen_steuerfrei', kind: 'income', label: 'Umsatzsteuerfreie Betriebseinnahmen', line: 16, kennzahl: '103', cents: 500000, parts: ['Pacht'] },
      { position: 'afa_unbeweglich', kind: 'expense', label: 'AfA auf unbewegliche Wirtschaftsgüter', line: 31, kennzahl: '136', cents: 120000, parts: ['Maschinenhalle'] },
      { position: 'grundstuecke', kind: 'expense', label: 'Sonstige Aufwendungen für betrieblich genutzte Grundstücke', line: 41, kennzahl: '151', cents: 30000, parts: ['Grundstücke'] },
    ],
    open: [],
    total_income: { line: 23, kennzahl: '159' }, total_expenses: { line: 75, kennzahl: '199' }, result: { line: 97, kennzahl: '219' },
  },
}

const BELEGE: BusinessBelege = {
  year: 2025, unassigned: 1,
  belege: [
    { document_id: 11, title: 'Grundsteuerbescheid Musterstadt 2026', doc_date: '2026-01-15', kind_name: 'Grundsteuerbescheid (Betrieb)', label: 'Grundsteuer', direction: 'expense', cents: 20000, checked: true, state: 'booked', booked_cents: 20000, booking_ids: [1, 2, 3, 4] },
    { document_id: 12, title: 'Beitragsbescheid der Beispiel-Berufsgenossenschaft', doc_date: '2025-08-01', kind_name: 'Berufsgenossenschaft', label: 'Beitrag', direction: 'expense', cents: 30000, checked: false, state: 'partly', booked_cents: 10000, booking_ids: [5] },
    { document_id: 13, title: 'Rechnung_Beispiel_Landtechnik_ohne_Leerzeichen_im_Dateinamen_2025.pdf', doc_date: '2025-10-02', kind_name: 'Betriebsrechnung', label: 'Rechnungsbetrag', direction: 'expense', cents: 15000, checked: false, state: 'open', booked_cents: 0, booking_ids: [] },
  ],
}

const POSITIONS: EuerPosition[] = [
  { key: 'einnahmen_steuerfrei', kind: 'income', label: 'Umsatzsteuerfreie Betriebseinnahmen', line: 16, kennzahl: '103' },
  { key: 'grundstuecke', kind: 'expense', label: 'Sonstige Aufwendungen für betrieblich genutzte Grundstücke', line: 41, kennzahl: '151' },
]

const meta: Meta<typeof BusinessDetailView> = {
  title: 'Views/BusinessDetailView',
  component: BusinessDetailView,
  decorators: [routeFromParameters('/finanzen/betriebe/1'), withPermissions([...MOCK_USER.permissions, 'module.documents'])],
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax/business-proposals', () => HttpResponse.json(BUSINESS_PROPOSALS)),
        http.post('/api/documents/tax/business-proposals', () => HttpResponse.json({ queued: 1 })),
        http.get('/api/finance/businesses/:id/documents', () => HttpResponse.json({ items: [] })),
        http.get('/api/finance/businesses/:id/euer', () => HttpResponse.json(EUER)),
        http.get('/api/finance/businesses/:id/belege', () => HttpResponse.json(BELEGE)),
        http.get('/api/finance/businesses/:id', () => HttpResponse.json(DETAIL)),
        http.get('/api/finance/euer-positions', () => HttpResponse.json({ year: 2025, items: POSITIONS })),
        ...defaultHandlers,
      ],
    },
  },
}

export default meta
type Story = StoryObj<typeof BusinessDetailView>

export const Hof: Story = { name: 'Hof mit Wirtschaftsjahr' }

export const Telefon: Story = { name: 'Telefon', parameters: { testViewport: { width: 360, height: 740 } } }

export const Zeilen: Story = { name: 'Zeilen bearbeiten', play: pressButton('Zeilen') }

export const Bearbeiten: Story = { name: 'Betrieb bearbeiten', play: pressButton('Betrieb bearbeiten') }

export const AusDokumenten: Story = { name: 'Aus Dokumenten', play: pressButton('Aus Dokumenten') }

export const AusDokumentenTelefon: Story = { name: 'Aus Dokumenten, Telefon', play: pressButton('Aus Dokumenten'), parameters: { testViewport: { width: 360, height: 740 } } }
