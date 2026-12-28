import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxValueCheckDialog from '../components/documents/TaxValueCheckDialog.vue'
import type { TaxValueCheckItem } from '../utils/taxFormValues'
import { defaultHandlers } from './handlers'
import { BANK_GAINS_BOX, INVOICE_AMOUNT_BOX, makeBankCertificatePdf, makeInvoicePdf } from './mock-pdf'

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
  field_help: 'Nur Arbeits-, Fahrt- und Maschinenkosten mit Umsatzsteuer. Material zählt nicht.',
  part_of: { label: 'Rechnungsbetrag brutto', cents: 184129, own_line: false },
  value_cents: 123450,
  printed: '1.234,50',
  quote: 'Arbeitskosten (Lohn, Anfahrt) 1.234,50 EUR',
  page: 1,
  status: 'read',
  basis: null,
  note: null,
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

/** A "davon" value: the dialog says what is meant and what it is part of. */
const GAINS: TaxValueCheckItem = {
  ...ITEM,
  value_id: 2,
  document_id: 102,
  document_title: 'Jahressteuerbescheinigung Beispielbank',
  evidence_kind_name: 'Jahressteuerbescheinigung der Bank',
  field_label: 'Davon: Gewinn aus Aktienveräußerungen',
  field_help:
    'Gemeint ist nur der Gewinn aus dem Verkauf von Aktien, nicht die gesamte Höhe der Kapitalerträge. '
    + 'Er steht in einer eigenen Zeile darunter („davon: Gewinne aus der Veräußerung von Aktien im Sinne des '
    + '§ 20 Abs. 2 Satz 1 Nr. 1 EStG“). Fehlt die Zeile oder ist sie leer, trage 0 ein.',
  part_of: { label: 'Höhe der Kapitalerträge', cents: 150000, own_line: true },
  value_cents: 30000,
  printed: '300,00',
  quote: null,
}

const certificate = http.get('/api/documents/:id/file', () => {
  const pdf = makeBankCertificatePdf()
  return new HttpResponse(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) } })
})

export const DavonWert: Story = {
  name: 'Davon-Wert (Aktiengewinn)',
  args: { item: GAINS },
  parameters: {
    msw: {
      handlers: [
        certificate,
        http.get('/api/documents/:id/text-boxes', () => HttpResponse.json({ status: 'ok', boxes: [BANK_GAINS_BOX], pages: [1] })),
        ...defaultHandlers,
      ],
    },
  },
}

/** Read with the total's amount: the dialog warns that it may be the wrong line. */
export const FalscheZeile: Story = {
  name: 'Betrag der falschen Zeile',
  args: { item: { ...GAINS, value_cents: 150000, printed: '1.500,00' } },
  parameters: {
    msw: {
      handlers: [
        certificate,
        http.get('/api/documents/:id/text-boxes', () =>
          HttpResponse.json({ status: 'ok', boxes: [{ ...BANK_GAINS_BOX, x: 438 / 595, y: 190 / 842, w: 72 / 595 }], pages: [1] })),
        ...defaultHandlers,
      ],
    },
  },
}
