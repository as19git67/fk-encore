import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import OAuthConsentView from '../views/OAuthConsentView.vue'
import { defaultHandlers } from './handlers'
import { routeFromParameters } from './storyRoute'

// Verbindung erlauben (Haus › Anlagen, stage 7): an AI client asks to connect
// over OAuth. Client, address and request values are invented.
const REQUEST =
  '/verbindung-erlauben?response_type=code&client_id=f4mil_client_beispiel' +
  '&redirect_uri=https%3A%2F%2Fchat.beispiel.test%2Fcallback&code_challenge=' +
  'a'.repeat(43) +
  '&code_challenge_method=S256&state=xyz'

const scopes = [
  { scope: 'home:read', label: 'Anlagen und Ersatzteile lesen', available: true },
  { scope: 'home:write', label: 'Notizen, Ersatzteile, Anleitungen und Anlagen schreiben', available: true },
  { scope: 'meters:read', label: 'Messwerte und Zählerstände lesen', available: true },
  { scope: 'meters:read_entry', label: 'Messwerte und Zählerstände erfassen', available: false },
]

const meta: Meta<typeof OAuthConsentView> = {
  title: 'Profile/OAuthConsentView',
  component: OAuthConsentView,
  decorators: [routeFromParameters(REQUEST)],
}

export default meta
type Story = StoryObj<typeof OAuthConsentView>

export const Anfrage: Story = {
  name: 'Client fragt an',
  parameters: {
    msw: {
      handlers: [
        http.post('/api/oauth/consent/info', () =>
          HttpResponse.json({ clientName: 'Chat-App', redirectHost: 'chat.beispiel.test', scopes })),
        ...defaultHandlers,
      ],
    },
  },
}

export const Abgelaufen: Story = {
  name: 'Anfrage abgelaufen',
  parameters: {
    msw: {
      handlers: [
        http.post('/api/oauth/consent/info', () =>
          HttpResponse.json({ code: 'invalid_argument', message: 'unknown or expired client' }, { status: 400 })),
        ...defaultHandlers,
      ],
    },
  },
}
