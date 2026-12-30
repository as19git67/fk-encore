import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxBelegDialog from '../components/documents/TaxBelegDialog.vue'
import type { BelegField, TaxBeleg } from '../api/documents'
import { defaultHandlers } from './handlers'
import { INVOICE_AMOUNT_BOX, makeInvoicePdf } from './mock-pdf'

/**
 * The Beleg dialog: an invoice the model read as the wrong kind. Choosing
 * "Handwerkerrechnung" reads it again; the values can then be confirmed,
 * corrected or stated, and the payment linked — all over the page it was
 * opened from. Synthetic data only.
 */

const KINDS: TaxBeleg['kinds'] = [
  { key: 'lohnsteuerbescheinigung', name: 'Lohnsteuerbescheinigung', payment: null, amount_from: null },
  { key: 'handwerkerrechnung', name: 'Handwerkerrechnung', payment: 'required', amount_from: null },
  { key: 'dienstleistungsrechnung', name: 'Rechnung haushaltsnahe Dienstleistung', payment: 'required', amount_from: null },
  { key: 'versicherungsbeitrag', name: 'Versicherungsbeitrag', payment: null, amount_from: 'bookings' },
  { key: 'weg_jahresabrechnung', name: 'WEG-Jahresabrechnung (Hausgeld)', payment: null, amount_from: null },
]

const value = (id: number, cents: number, status: NonNullable<BelegField['value']>['status'], printed: string | null): BelegField['value'] => ({
  id, value: cents, status, printed, quote: null, page: 1, note: null,
})

const HANDWERK_FIELDS: BelegField[] = [
  {
    key: 'arbeitskosten', label: 'Arbeits-, Fahrt- und Maschinenkosten (Lohnanteil)', kind: 'amount',
    help: 'Nur Arbeits-, Fahrt- und Maschinenkosten mit Umsatzsteuer. Material zählt nicht.', hint: null,
    form: 'Haushaltsnahe Aufwendungen · Handwerkerleistungen · Zeile 9', part_of: { key: 'rechnungsbetrag', label: 'Rechnungsbetrag brutto', own_line: false },
    value: value(11, 123450, 'read', '1.234,50'),
  },
  { key: 'material', label: 'Materialkosten', kind: 'amount', help: null, hint: null, form: null, part_of: null, value: null },
  { key: 'rechnungsbetrag', label: 'Rechnungsbetrag brutto', kind: 'amount', help: null, hint: null, form: null, part_of: null, value: value(12, 184129, 'confirmed', '1.841,29') },
  { key: 'bargeld', label: 'Barzahlung', kind: 'flag', help: null, hint: null, form: null, part_of: null, value: value(13, 0, 'read', null) },
]

const LOHN_FIELDS: BelegField[] = [
  {
    key: 'bruttoarbeitslohn', label: 'Bruttoarbeitslohn', kind: 'amount', help: null, hint: 'Zeile 3',
    form: 'Anlage N · Bruttoarbeitslohn · Zeile 6', part_of: null, value: value(21, 184129, 'rejected', '1.841,29'),
  },
  { key: 'lohnsteuer', label: 'Lohnsteuer', kind: 'amount', help: null, hint: null, form: 'Anlage N · Lohnsteuer · Zeile 7', part_of: null, value: null },
]

const WEG_FIELDS: BelegField[] = [
  { key: 'gesamtkosten', label: 'Gesamtkosten der Einheit laut Einzelabrechnung', kind: 'amount', help: null, hint: null, form: null, part_of: null, value: value(31, 290000, 'read', '2.900,00') },
  {
    key: 'umlagefaehig', label: 'Umlagefähige Kosten der Einheit', kind: 'amount',
    help: 'Die Betriebskosten, die du auf den Mieter umlegen kannst. Die Vorauszahlungen des Mieters darauf sind Einnahmen (Umlagen).', hint: null,
    form: 'Werbungskosten (Anlage V) · Umlagefähige Betriebskosten · Zeile 73', part_of: { key: 'gesamtkosten', label: 'Gesamtkosten der Einheit laut Einzelabrechnung', own_line: true },
    value: value(32, 180000, 'read', '1.800,00'),
  },
  {
    key: 'nicht_umlagefaehig', label: 'Nicht umlagefähige Kosten der Einheit', kind: 'amount', help: null, hint: null,
    form: 'Werbungskosten (Anlage V) · Verwaltungs- und andere nicht umgelegte Kosten · Zeile 76', part_of: { key: 'gesamtkosten', label: 'Gesamtkosten der Einheit laut Einzelabrechnung', own_line: true },
    value: value(33, 60000, 'read', '600,00'),
  },
  {
    key: 'zufuehrung_ruecklage', label: 'Zuführung zur Erhaltungsrücklage (Instandhaltungsrücklage)', kind: 'amount',
    help: 'Zählt nicht als Werbungskosten, solange das Geld in der Rücklage liegt. Abziehbar wird es erst, wenn die Gemeinschaft es für eine Erhaltung ausgibt.', hint: null,
    form: null, part_of: null, value: value(34, 50000, 'read', '500,00'),
  },
]

const base = (over: Partial<TaxBeleg>): TaxBeleg => ({
  document_id: 101,
  title: 'Rechnung Beispiel Sanitär',
  sender: 'Beispiel Sanitär GmbH',
  doc_date: '2025-04-12',
  tax_role: 'beleg',
  tax_year: 2025,
  tax_reviewed: false,
  confidence: 0.62,
  sections: ['anlage-n'],
  subject_person_ids: [],
  kind: { key: 'lohnsteuerbescheinigung', name: 'Lohnsteuerbescheinigung', chosen_by: 'model' },
  reading: 'done',
  read_at: '2026-02-01T10:00:00Z',
  kinds: KINDS,
  fields: LOHN_FIELDS,
  property: null,
  ...over,
})

/** The handlers keep the Beleg between calls, so the round can be played through. */
function handlers(start: TaxBeleg) {
  let beleg = structuredClone(start)
  let pendingReads = 0
  return [
    http.get('/api/documents/:id/file', () => {
      const pdf = makeInvoicePdf()
      return new HttpResponse(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) } })
    }),
    http.get('/api/documents/:id/text-boxes', () => HttpResponse.json({ status: 'ok', boxes: [INVOICE_AMOUNT_BOX], pages: [1] })),
    http.get('/api/documents/:id/tax/beleg', () => {
      if (beleg.reading === 'pending' && --pendingReads <= 0) {
        beleg = { ...beleg, reading: 'done', fields: structuredClone(HANDWERK_FIELDS) }
      }
      return HttpResponse.json(beleg)
    }),
    http.post('/api/documents/:id/tax/evidence-kind', async ({ request }) => {
      const body = await request.json() as { kind: string }
      const kind = KINDS.find((k) => k.key === body.kind)!
      beleg = { ...beleg, kind: { key: kind.key, name: kind.name, chosen_by: 'user' }, sections: ['haushaltsnahe'], tax_reviewed: true, reading: 'pending', fields: [] }
      pendingReads = 1
      return HttpResponse.json(beleg)
    }),
    http.post('/api/documents/:id/tax', () => {
      beleg = { ...beleg, tax_reviewed: true }
      return HttpResponse.json({ id: beleg.document_id })
    }),
    http.post('/api/documents/:id/tax/values', async ({ request }) => {
      const body = await request.json() as { field_key: string; value: number }
      const f = beleg.fields.find((x) => x.key === body.field_key)!
      f.value = { id: 900 + beleg.fields.indexOf(f), value: body.value, status: 'corrected', printed: f.value?.printed ?? null, quote: null, page: f.value?.page ?? null, note: null }
      return HttpResponse.json(f.value)
    }),
    http.post('/api/documents/tax/values/:vid/confirm', ({ params }) => {
      const f = beleg.fields.find((x) => x.value?.id === Number(params.vid))!
      f.value = { ...f.value!, status: 'confirmed' }
      return HttpResponse.json({ id: f.value.id, status: 'confirmed', value_cents: f.value.value })
    }),
    http.get('/api/documents/subject-persons', () => HttpResponse.json({
      items: [
        { id: 1, full_name: 'Max Beispiel', relation_tag: 'ich', relation_kind: 'self', birth_date: null, in_household: true, tax_cost_bearer: 'self', requires_tax_review: false },
        { id: 2, full_name: 'Erika Beispiel', relation_tag: 'ehefrau', relation_kind: 'spouse', birth_date: null, in_household: true, tax_cost_bearer: 'self', requires_tax_review: false },
      ],
    })),
    http.get('/api/finance/payment-proof/gaps', () => HttpResponse.json({
      year: 2025,
      documents_total: 1,
      documents_ok: 0,
      documents: [{
        document_id: 101, title: 'Rechnung Beispiel Sanitär', evidence_kind_name: 'Handwerkerrechnung', payment: 'required',
        paid_cents: 0, expected_cents: 184129,
        hints: [{ kind: 'no_payment', text: 'Keine Zahlung verknüpft. Das Finanzamt erkennt nur Zahlungen aufs Konto an.', serious: true, document_id: 101 }],
        suggestions: [],
      }],
      covered: [],
      bookings: [],
      unread: 0,
    })),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof TaxBelegDialog> = {
  title: 'Components/TaxBelegDialog',
  component: TaxBelegDialog,
  args: { documentId: 101, remaining: 3 },
}

export default meta
type Story = StoryObj<typeof TaxBelegDialog>

/** The model read the invoice as a Lohnsteuerbescheinigung: choose the right kind. */
export const FalscheBelegart: Story = {
  name: 'Falsche Belegart',
  parameters: { msw: { handlers: handlers(base({})) } },
}

/** Read as the right kind: one value to confirm, one never read, payment missing. */
export const Handwerkerrechnung: Story = {
  name: 'Handwerkerrechnung',
  args: { focusField: 'arbeitskosten' },
  parameters: {
    msw: {
      handlers: handlers(base({
        sections: ['haushaltsnahe'],
        confidence: 0.93,
        subject_person_ids: [1],
        kind: { key: 'handwerkerrechnung', name: 'Handwerkerrechnung', chosen_by: 'model' },
        fields: HANDWERK_FIELDS,
      })),
    },
  },
}

/** A WEG-Jahresabrechnung: two rented properties, the Beleg not yet assigned. */
export const WegAbrechnung: Story = {
  name: 'WEG-Abrechnung (Objekt wählen)',
  parameters: {
    msw: {
      handlers: handlers(base({
        title: 'Hausgeldabrechnung 2025',
        sender: 'Beispiel Hausverwaltung GmbH',
        sections: ['werbungskosten-v'],
        confidence: 0.91,
        kind: { key: 'weg_jahresabrechnung', name: 'WEG-Jahresabrechnung (Hausgeld)', chosen_by: 'model' },
        fields: WEG_FIELDS,
        property: { assigned: null, options: [{ id: 1, name: 'Wohnung Beispielstraße' }, { id: 2, name: 'Wohnung Musterstadt' }] },
      })),
    },
  },
}

/** Nothing fit the model: the kind is the first thing to say. */
export const NichtErkannt: Story = {
  name: 'Belegart nicht erkannt',
  args: { remaining: 0 },
  parameters: { msw: { handlers: handlers(base({ kind: null, fields: [] })) } },
}
