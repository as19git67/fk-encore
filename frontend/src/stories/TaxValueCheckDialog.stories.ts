import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxValueCheckDialog from '../components/documents/TaxValueCheckDialog.vue'
import type { TaxValueCheckItem } from '../utils/taxFormValues'
import { defaultHandlers } from './handlers'
import { INVOICE_AMOUNT_BOX, makeInvoicePdf } from './mock-pdf'

/**
 * Checking a value of the Ausfüllhilfe against its Beleg: the invoice opens
 * with the amount read off it marked, and the value is confirmed or
 * corrected below — then on to the next open value.
 */

const ITEM: TaxValueCheckItem = {
  value_id: 1,
  document_id: 101,
  document_title: 'Rechnung Beispiel Handwerk',
  evidence_kind_name: 'Handwerkerrechnung',
  field_label: 'Arbeitskosten',
  value_cents: 123450,
  printed: '1.234,50',
  quote: 'Arbeitskosten (Lohn, Anfahrt) 1.234,50 EUR',
  page: 1,
  status: 'read',
  basis: null,
}

const invoice = http.get('/api/documents/:id/file', () => {
  const pdf = makeInvoicePdf()
  return new HttpResponse(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) } })
})

const meta: Meta<typeof TaxValueCheckDialog> = {
  title: 'Components/TaxValueCheckDialog',
  component: TaxValueCheckDialog,
  args: { item: ITEM, remaining: 4, saving: false },
  parameters: {
    msw: {
      handlers: [
        invoice,
        http.get('/api/documents/:id/text-boxes', () =>
          HttpResponse.json({ status: 'ok', boxes: [INVOICE_AMOUNT_BOX], pages: [1] }),
        ),
        ...defaultHandlers,
      ],
    },
  },
}

export default meta
type Story = StoryObj<typeof TaxValueCheckDialog>

export const BetragMarkiert: Story = { name: 'Betrag markiert' }

export const LetzterOffenerWert: Story = {
  name: 'Letzter offener Wert',
  args: { remaining: 0 },
}

export const NichtGefunden: Story = {
  name: 'Betrag nicht gefunden',
  parameters: {
    msw: {
      handlers: [
        invoice,
        http.get('/api/documents/:id/text-boxes', () => HttpResponse.json({ status: 'ok', boxes: [], pages: [] })),
        ...defaultHandlers,
      ],
    },
  },
}
