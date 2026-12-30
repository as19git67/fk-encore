import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxPropertiesView from '../views/finance/TaxPropertiesView.vue'
import { defaultHandlers } from './handlers'
import { routeFromParameters } from './storyRoute'
import type { TaxProperty } from '../api/documents'

/** Finanzen › Steuer › Vermietete Objekte (steuer-vermietung, stages 2 and 3). Synthetic names and amounts. */

const FULL: TaxProperty = {
  id: 1, name: 'Wohnung Beispielstraße', documents: 4,
  street: 'Beispielstraße 1', postal_city: '12345 Musterstadt',
  acquired_on: '2020-04-15', completed_year: 1995, building_cost_cents: 24_000_000, afa_rate_bp: null,
  booking_tag: 'Miete Beispielstraße', rent_cold_cents: 80_000, rent_utilities_cents: 20_000, relatives: false,
}

const BARE: TaxProperty = {
  id: 2, name: 'Wohnung Musterweg', documents: 0,
  street: null, postal_city: null, acquired_on: null, completed_year: null, building_cost_cents: null, afa_rate_bp: null,
  booking_tag: null, rent_cold_cents: null, rent_utilities_cents: null, relatives: true,
}

function handlers(properties: TaxProperty[]) {
  return [
    http.get('/api/documents/tax/properties', () => HttpResponse.json({ properties })),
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
