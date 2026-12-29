import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxWorksheetDialog from '../components/documents/TaxWorksheetDialog.vue'
import type { TaxFormContribution, TaxFormValue, TaxValueStatus, TaxWorksheet } from '../api/assistant'
import { defaultHandlers } from './handlers'
import { INVOICE_AMOUNT_BOX, makeInvoicePdf } from './mock-pdf'

/**
 * The Ausfüllhilfe with values still to check. The mocked server keeps what
 * is confirmed and corrected, so the whole round — open a value, confirm,
 * go on to the next — can be played through in the story.
 */

const contribution = (id: number, field: string, valueCents: number): TaxFormContribution => ({
  value_id: id,
  document_id: 100 + id,
  field_key: 'arbeitskosten',
  document_title: `Rechnung Beispiel ${id}`,
  evidence_kind: 'handwerkerrechnung',
  evidence_kind_name: 'Handwerkerrechnung',
  field_label: field,
  field_help: null,
  part_of: null,
  cents: valueCents,
  value_cents: valueCents,
  printed: null,
  quote: null,
  page: 1,
  status: 'read',
  note: null,
  basis: null,
})

function worksheet(state: Map<number, { status: TaxValueStatus; cents: number }>): TaxWorksheet {
  const contributions = [
    contribution(1, 'Arbeitskosten', 123450),
    contribution(2, 'Arbeitskosten', 50000),
    contribution(3, 'Arbeitskosten', 8000),
  ].map((c) => {
    const s = state.get(c.value_id)
    return s ? { ...c, status: s.status, cents: s.cents, value_cents: s.cents } : c
  })
  const value: TaxFormValue = {
    key: 'beispiel.handwerker',
    anlage: 'beispiel',
    anlage_name: 'Anlage Haushaltsnahe Aufwendungen',
    label: 'Handwerkerleistungen',
    owner: 'self',
    owner_label: 'Person A (Sie)',
    line: 6,
    kennzahl: null,
    place: 'Zeile 6',
    checked: true,
    source: 'Beispiel',
    form_note: null,
    prefilled: false,
    unit: 'cents',
    cents: contributions.reduce((n, c) => n + c.cents, 0),
    contributions,
    notes: [],
    open: contributions.filter((c) => c.status === 'read').length,
    previous_cents: null,
  }
  // A count from the guided walk: days, entered as the bare number.
  const days: TaxFormValue = {
    key: 'werbungskosten.homeoffice_tage',
    anlage: 'werbungskosten-n',
    anlage_name: 'Werbungskosten (Anlage N)',
    label: 'Kalendertage ganz oder überwiegend im Homeoffice',
    owner: 'self',
    owner_label: 'Person A (Sie)',
    line: 58,
    kennzahl: '335',
    place: 'Zeile 58 · Kz 335',
    checked: true,
    source: 'Beispiel',
    form_note: null,
    prefilled: false,
    unit: 'count',
    cents: 96,
    contributions: [],
    notes: [],
    open: 0,
    previous_cents: 110,
    answers: [{ question: 'n.homeoffice_tage', label: 'An wie vielen Tagen hast du überwiegend zu Hause gearbeitet?', cents: 96 }],
  }
  return {
    year: 2024,
    form: {
      year: 2024, catalogue_year: 2024, exact: true, joint: false, values: [value, days], skipped: [],
      documents_read: 3, documents_unread: 0,
      previous: {
        year: 2023,
        missing: [{
          key: 'sonder.spenden', anlage_name: 'Sonderausgaben', label: 'Zuwendungen an steuerbegünstigte Organisationen',
          owner_label: 'Erklärung', place: 'Zeile 5 · Kz 123', unit: 'cents', previous_cents: 20000,
          previous_documents: [{ document_id: 201, document_title: 'Zuwendungsbestätigung 2023', issuer: 'Beispielverein e.V.' }],
          kinds: [{ key: 'zuwendungsbestaetigung', name: 'Zuwendungsbestätigung (Spendenquittung)' }],
        }],
      },
    },
    businesses: [], sections: [], documentCount: 3, tags: [], bookingCount: 0, bookingTotal: 0, depot: null, hints: [],
  }
}

function handlers() {
  const state = new Map<number, { status: TaxValueStatus; cents: number }>()
  const original = new Map([[1, 123450], [2, 50000], [3, 8000]])
  return [
    http.get('/api/assistant/tax-worksheet', () => HttpResponse.json(worksheet(state))),
    http.post('/api/documents/tax/values/:id/confirm', ({ params }) => {
      const id = Number(params.id)
      const cents = original.get(id) ?? 0
      state.set(id, { status: 'confirmed', cents })
      return HttpResponse.json({ id, status: 'confirmed', value_cents: cents })
    }),
    http.post('/api/documents/tax/values/:id/correct', async ({ params, request }) => {
      const id = Number(params.id)
      const { value_cents } = (await request.json()) as { value_cents: number }
      state.set(id, { status: 'corrected', cents: value_cents })
      return HttpResponse.json({ id, status: 'corrected', value_cents })
    }),
    http.get('/api/documents/:id/file', () =>
      new HttpResponse(makeInvoicePdf(), { headers: { 'Content-Type': 'application/pdf' } }),
    ),
    http.get('/api/documents/:id/text-boxes', () =>
      HttpResponse.json({ status: 'ok', boxes: [INVOICE_AMOUNT_BOX], pages: [1] }),
    ),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof TaxWorksheetDialog> = {
  title: 'Components/TaxWorksheetDialog',
  component: TaxWorksheetDialog,
  args: { visible: true, year: 2024, personId: null, canStore: false, canEdit: true, canProof: false },
  parameters: { msw: { handlers: handlers() } },
}

export default meta
type Story = StoryObj<typeof TaxWorksheetDialog>

export const UngepruefteWerte: Story = { name: 'Ungeprüfte Werte' }
