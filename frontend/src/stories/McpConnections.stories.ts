import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import McpConnections from '../components/profile/McpConnections.vue'
import { defaultHandlers } from './handlers'

// Profil › Verbindungen (Haus › Anlagen, stages 6 and 7). Invented tokens and writes.
const scopes = [
  { scope: 'home:read', label: 'Anlagen und Ersatzteile lesen', available: true },
  { scope: 'home:write', label: 'Notizen, Ersatzteile, Anleitungen und Anlagen schreiben', available: true },
  { scope: 'meters:read', label: 'Messwerte und Zählerstände lesen', available: true },
  { scope: 'meters:read_entry', label: 'Messwerte und Zählerstände erfassen', available: false },
]

const tokens = [
  { id: 3, name: 'Chat-App', scopes: ['home:read', 'home:write', 'meters:read'], createdAt: '2026-11-30T08:00:00Z', expiresAt: null, lastUsedAt: '2026-11-30T08:10:00Z', revokedAt: null, viaOAuth: true },
  { id: 2, name: 'Telefon', scopes: ['home:read', 'home:write'], createdAt: '2026-11-20T08:00:00Z', expiresAt: '2027-11-20T08:00:00Z', lastUsedAt: '2026-11-29T17:12:00Z', revokedAt: null, viaOAuth: false },
  { id: 1, name: 'Alter Laptop', scopes: ['home:read'], createdAt: '2026-10-01T08:00:00Z', expiresAt: null, lastUsedAt: '2026-10-03T09:00:00Z', revokedAt: '2026-11-01T10:00:00Z', viaOAuth: false },
]

const changes = [
  { id: 12, tokenId: 2, clientName: 'Telefon', tool: 'add_system_note', targetKind: 'note', targetId: 31, summary: 'Notiz an „Enthärtungsanlage“ vom 29.11.2026 gespeichert.', createdAt: '2026-11-29T17:12:00Z', undoneAt: null, route: '/haus/anlagen/3' },
  { id: 11, tokenId: 2, clientName: 'Telefon', tool: 'update_part_stock', targetKind: 'part', targetId: 61, summary: 'Bestand von „Perlator M24“: 3 → 2.', createdAt: '2026-11-28T09:00:00Z', undoneAt: '2026-11-28T09:05:00Z', route: '/haus/ersatzteile/61' },
]

const meta: Meta<typeof McpConnections> = {
  title: 'Profile/McpConnections',
  component: McpConnections,
}

export default meta
type Story = StoryObj<typeof McpConnections>

export const MitVerbindungen: Story = {
  name: 'Mit Verbindungen',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/mcp/tokens', () => HttpResponse.json({ tokens, scopes, endpointPath: '/mcp' })),
        http.get('/api/mcp/changes', () => HttpResponse.json({ changes })),
        ...defaultHandlers,
      ],
    },
  },
}

export const Leer: Story = {
  name: 'Noch keine Verbindung',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/mcp/tokens', () => HttpResponse.json({ tokens: [], scopes, endpointPath: '/mcp' })),
        http.get('/api/mcp/changes', () => HttpResponse.json({ changes: [] })),
        ...defaultHandlers,
      ],
    },
  },
}
