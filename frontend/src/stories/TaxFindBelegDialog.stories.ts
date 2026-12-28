import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxFindBelegDialog from '../components/documents/TaxFindBelegDialog.vue'
import type { TaxFindResponse } from '../api/documents'
import { defaultHandlers } from './handlers'

/**
 * Finding a missing Beleg: last year a donation receipt fed the form, this
 * year nothing does. The search starts with last year's sender and kind; a
 * found document is taken as that kind. Synthetic data only.
 */

const FOUND: TaxFindResponse = {
  year: 2025,
  kind: { key: 'zuwendungsbestaetigung', name: 'Zuwendungsbestätigung (Spendenquittung)' },
  candidates: [
    {
      document_id: 301, title: 'Spendenbescheinigung 2025', sender: 'Beispielverein e.V.', doc_date: '2026-02-03',
      tax_role: 'keine', tax_year: null, kind_name: null, reasons: ['gleicher Absender wie im Vorjahr', 'passende Dokumentart'],
    },
    {
      document_id: 302, title: 'Mitgliedsbeitrag 2025', sender: 'Beispielverein e.V.', doc_date: '2025-01-15',
      tax_role: 'beleg', tax_year: 2025, kind_name: 'Rechnung haushaltsnahe Dienstleistung', reasons: ['gleicher Absender wie im Vorjahr', 'Steuerjahr 2025'],
    },
    {
      document_id: 303, title: 'Brief Musterbank', sender: 'Musterbank', doc_date: '2025-11-20',
      tax_role: 'keine', tax_year: null, kind_name: null, reasons: [],
    },
  ],
}

const target = {
  year: 2025,
  previousYear: 2024,
  field: 'Sonderausgaben · Erklärung: Zeile 5 · Kz 123 Zuwendungen an steuerbegünstigte Organisationen',
  previousCents: 20000,
  kinds: [FOUND.kind],
  previousDocuments: [{ document_id: 201, document_title: 'Zuwendungsbestätigung 2024', issuer: 'Beispielverein e.V.' }],
}

const meta: Meta<typeof TaxFindBelegDialog> = {
  title: 'Components/TaxFindBelegDialog',
  component: TaxFindBelegDialog,
  args: { target, canEdit: true },
}

export default meta
type Story = StoryObj<typeof TaxFindBelegDialog>

export const Gefunden: Story = {
  name: 'Kandidaten gefunden',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax/find', () => HttpResponse.json(FOUND)),
        http.post('/api/documents/:id/tax/evidence-kind', () => HttpResponse.json({})),
        ...defaultHandlers,
      ],
    },
  },
}

export const NichtsDa: Story = {
  name: 'Noch nichts da',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax/find', () => HttpResponse.json({ ...FOUND, candidates: [] })),
        ...defaultHandlers,
      ],
    },
  },
}
