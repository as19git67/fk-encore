import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import BusinessesView from '../views/finance/BusinessesView.vue'
import { FARM_PROPOSALS } from './businessProposalsFixture'
import { defaultHandlers } from './handlers'
import { MOCK_USER } from './mock-data'
import { pressButton } from './pressButton'
import { withPermissions } from './storyPermissions'
import { routeFromParameters } from './storyRoute'

/** Finanzen › Betriebe without a farm yet: the documents may speak for one (steuer-landwirtschaft). */
const meta: Meta<typeof BusinessesView> = {
  title: 'Views/BusinessesView',
  component: BusinessesView,
  decorators: [routeFromParameters('/finanzen/betriebe'), withPermissions([...MOCK_USER.permissions, 'module.documents'])],
  parameters: {
    msw: {
      handlers: [
        http.get('/api/finance/businesses', () => HttpResponse.json({ items: [] })),
        http.get('/api/documents/tax/business-proposals', () => HttpResponse.json(FARM_PROPOSALS)),
        http.post('/api/documents/tax/business-proposals', () => HttpResponse.json({ queued: 0 })),
        ...defaultHandlers,
      ],
    },
  },
}

export default meta
type Story = StoryObj<typeof BusinessesView>

export const Leer: Story = { name: 'Noch kein Betrieb' }

export const AusDokumenten: Story = { name: 'Landwirtschaft aus Dokumenten', play: pressButton('Landwirtschaft aus Dokumenten') }
