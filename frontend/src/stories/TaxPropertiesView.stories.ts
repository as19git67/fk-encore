import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxPropertiesView from '../views/finance/TaxPropertiesView.vue'
import { defaultHandlers } from './handlers'
import { routeFromParameters } from './storyRoute'
import type { PropertyProposalsResponse, TaxProperty } from '../api/documents'

/** Finanzen › Steuer › Vermietete Objekte (steuer-vermietung, stages 2 and 3). Synthetic names and amounts. */

const FULL: TaxProperty = {
  id: 1, name: 'Wohnung Beispielstraße', documents: 4,
  street: 'Beispielstraße 1', postal_city: '12345 Musterstadt',
  acquired_on: '2020-04-15', completed_year: 1995, building_cost_cents: 24_000_000, afa_rate_bp: null,
  booking_tags: ['Miete', 'Beispielstraße'], rent_cold_cents: 80_000, rent_utilities_cents: 20_000, relatives: false,
}

const BARE: TaxProperty = {
  id: 2, name: 'Wohnung Musterweg', documents: 0,
  street: null, postal_city: null, acquired_on: null, completed_year: null, building_cost_cents: null, afa_rate_bp: null,
  booking_tags: [], rent_cold_cents: null, rent_utilities_cents: null, relatives: true,
}

const source = (year: number) => ({ document_id: year, title: `Steuererklärung ${year}`, tax_year: year })
const PROPOSALS: PropertyProposalsResponse = {
  pending: 1,
  properties: [{
    property_id: 2, name: 'Wohnung Musterweg', addresses: [], picked_address: null, notes: [], read: '5 Steuererklärungen mit Anlage V, 1 Kaufvertrag', gaps: [], unassigned: [],
    proposals: [
      { field: 'street', suggested: 'Musterweg 2', options: [{ value: 'Musterweg 2', note: null, sources: [2023, 2022, 2021, 2020, 2019].map(source) }] },
      { field: 'building_cost_cents', suggested: '15000000', options: [{ value: '15000000', note: 'gerechnet: AfA 3.000,00 € bei 2 %, auf den Euro gerundet', sources: [2023, 2022].map(source) }] },
      { field: 'completed_year', suggested: null, options: [
        { value: '1990', note: null, sources: [{ document_id: 1, title: 'Kaufvertrag Musterweg', tax_year: null }] },
        { value: '1991', note: null, sources: [{ document_id: 2, title: 'Gebäudeversicherung', tax_year: null }] },
      ] },
      { field: 'booking_tags', suggested: '["Miete","Musterweg"]', options: [
        { value: '["Miete","Musterweg"]', note: 'Mieteingänge in 12 Monaten tragen beide Tags', sources: [] },
        { value: '["Musterweg"]', note: 'Mieteingänge in 12 Monaten tragen diesen Tag', sources: [] },
      ] },
    ],
  }],
}

const entry = PROPOSALS.properties[0]!
const only = (e: Partial<typeof entry>): PropertyProposalsResponse => ({ pending: 0, properties: [{ ...entry, proposals: [], ...e }] })
const QUESTION = only({
  addresses: [
    { street: 'Musterweg 2', postal_city: '12345 Musterstadt', documents: 6 },
    { street: 'Beispielallee 7', postal_city: '12345 Musterstadt', documents: 1 },
  ],
})
const GAPS = only({
  picked_address: 'Musterweg 2',
  gaps: [
    { field: 'completed_year', reason: 'In keinem gelesenen Dokument steht das Baujahr lesbar. Eine Anlage V nennt bei einem Kauf oft nur das Kaufdatum.' },
    { field: 'building_cost_cents', reason: 'AfA von 3.000,00 € (2023) gefunden, aber kein lesbarer Prozentsatz. Sobald das Baujahr eingetragen ist, rechnet die App den Gebäudewert daraus.' },
  ],
  unassigned: [source(2018)],
})

function handlers(properties: TaxProperty[], proposals = PROPOSALS, picked = proposals) {
  return [
    http.get('/api/documents/tax/properties', () => HttpResponse.json({ properties })),
    http.get('/api/documents/tax/property-proposals', () => HttpResponse.json(proposals)),
    http.post('/api/documents/tax/property-proposals/:id/address', () => HttpResponse.json(picked)),
    http.post('/api/documents/tax/property-proposals', () => HttpResponse.json({ queued: 1 })),
    http.patch('/api/documents/tax/properties/:id', () => HttpResponse.json({ properties })),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof TaxPropertiesView> = {
  title: 'Views/TaxPropertiesView',
  component: TaxPropertiesView,
  decorators: [routeFromParameters('/finanzen/steuer/objekte')],
  parameters: { msw: { handlers: handlers([FULL, BARE]) } },
}

export default meta
type Story = StoryObj<typeof TaxPropertiesView>

export const Objekte: Story = { name: 'Zwei Objekte' }

export const Leer: Story = {
  name: 'Noch kein Objekt',
  parameters: { msw: { handlers: handlers([]) } },
}

export const Telefon: Story = {
  name: 'Telefon',
  parameters: { testViewport: { width: 360, height: 740 } },
}

const openProposals: Story['play'] = async ({ canvasElement }) => {
  for (let i = 0; i < 50; i++) {
    const button = canvasElement.querySelectorAll<HTMLButtonElement>('.prop-propose')[1]
    if (button) return button.click()
    await new Promise((r) => setTimeout(r, 100))
  }
}

export const AusBelegen: Story = { name: 'Vorschläge aus Belegen', play: openProposals }

export const AdresseWaehlen: Story = {
  name: 'Vorschläge: welche Adresse',
  parameters: { msw: { handlers: handlers([FULL, BARE], QUESTION, GAPS) } },
  play: openProposals,
}

export const NichtGefunden: Story = {
  name: 'Vorschläge: nicht gefunden',
  parameters: { msw: { handlers: handlers([FULL, BARE], GAPS) } },
  play: openProposals,
}

export const Bearbeiten: Story = {
  name: 'Objekt bearbeiten',
  play: async ({ canvasElement }) => {
    for (let i = 0; i < 50; i++) {
      const button = canvasElement.querySelector<HTMLButtonElement>('.prop-head button')
      if (button) return button.click()
      await new Promise((r) => setTimeout(r, 100))
    }
  },
}
