import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxWorksheetForm from '../components/documents/TaxWorksheet.vue'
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
    businesses: [], sections: [], documentCount: 3, bookingCount: 0, depot: null, hints: [],
  }
}

const NOT_CHECKED = { year: 2024, requested_at: null, values: [], documents: [], accepted: 0, flagged: 0, pending: 0, missing: [] }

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
    http.get('/api/documents/tax/check', () => HttpResponse.json(NOT_CHECKED)),
    http.post('/api/documents/tax/check', () => HttpResponse.json({ ...NOT_CHECKED, requested_at: '2025-03-01T10:00:00Z', accepted: 0, flagged: 3, pending: 3 })),
    http.get('/api/documents/:id/file', () =>
      new HttpResponse(makeInvoicePdf(), { headers: { 'Content-Type': 'application/pdf' } }),
    ),
    http.get('/api/documents/:id/text-boxes', () =>
      HttpResponse.json({ status: 'ok', boxes: [INVOICE_AMOUNT_BOX], pages: [1] }),
    ),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof TaxWorksheetForm> = {
  title: 'Components/TaxWorksheet',
  component: TaxWorksheetForm,
  args: { year: 2024, personId: null, canStore: false, canEdit: true, canProof: false },
  parameters: { msw: { handlers: handlers() } },
}

export default meta
type Story = StoryObj<typeof TaxWorksheetForm>

export const UngepruefteWerte: Story = { name: 'Ungeprüfte Werte' }

/**
 * What a real year brings onto a phone: places without a Kennzahl, last
 * year's column, file names as titles, quotes and skipped values. The
 * overflow check runs on it at 360px — nothing may push the page sideways.
 */
function fullWorksheet(): TaxWorksheet {
  const long = (id: number): TaxFormContribution => ({
    ...contribution(id, 'Beiträge zur Haftpflichtversicherung', 18_734),
    document_title: `Versicherungsbeitragsbescheinigung_Haftpflichtversicherung_2024_${id}.pdf`,
    evidence_kind_name: 'Versicherungsbeitragsbescheinigung',
    quote: 'Gesamtbeitrag für den Zeitraum 01.01.2024–31.12.2024 einschließlich Versicherungsteuer',
    cents: 9_367,
    basis: 'Summe von 12 Abbuchungen 2024; ab 01.07.2024 monatlich 15,61 €',
  })
  const value = (key: string, place: string, label: string): TaxFormValue => ({
    key,
    anlage: 'vorsorgeaufwand',
    anlage_name: 'Anlage Vorsorgeaufwand',
    label,
    owner: 'joint',
    owner_label: 'Person A und Person B (gemeinsam)',
    line: 50,
    kennzahl: null,
    place,
    checked: false,
    source: 'Beispiel',
    form_note: 'Beiträge zu Haftpflicht-, Unfall- und Risikolebensversicherungen gemeinsam mit den übrigen sonstigen Vorsorgeaufwendungen',
    prefilled: true,
    unit: 'cents',
    cents: 18_734,
    contributions: [long(11), long(12)],
    notes: ['Höchstbetrag nach § 10 Abs. 4 EStG: 1.900 € je Person, bei Zusammenveranlagung gemeinsam 3.800 €'],
    open: 2,
    previous_cents: 1_234_567,
  })
  return {
    year: 2024,
    form: {
      year: 2024, catalogue_year: 2024, exact: false, joint: true,
      values: [
        value('vorsorge.haftpflicht', 'Zeile 50 (ohne Kennzahl)', 'Haftpflichtversicherungen (ohne Kfz-Haftpflicht)'),
        value('vorsorge.unfall', 'Kennzahl prüfen', 'Unfallversicherungen'),
      ],
      skipped: [{
        value_id: 30, document_id: 130, field_key: 'betrag',
        document_title: 'Kassenbon_Baumarkt_Beispielstadt_2024-03-14_Gartenbedarf.pdf',
        evidence_kind_name: 'Handwerkerrechnung', field_label: 'Arbeitskosten', field_help: null, part_of: null,
        form_label: null, value_cents: 4_500, printed: '45,00 EUR', quote: null, status: 'rejected',
        reason: 'bar bezahlt — nach § 35a Abs. 5 EStG nicht begünstigt', note: null, cash_flag_value_id: 31,
      }],
      documents_read: 3, documents_unread: 0,
      previous: {
        year: 2023,
        missing: [{
          key: 'kind.kindergeld', anlage_name: 'Anlage Kind', label: 'Kindergeld für das gesamte Kalenderjahr',
          owner_label: 'Kind 1', place: 'Zeile 6 · Kz 15', unit: 'cents', previous_cents: 300_000,
          previous_documents: [{ document_id: 140, document_title: 'Kindergeldbescheid_Familienkasse_Beispielstadt_2023.pdf', issuer: null }],
          kinds: [],
        }],
      },
    },
    businesses: [],
    sections: [{
      slug: 'vorsorgeaufwand', name: 'Anlage Vorsorgeaufwand', group: 'Vorsorge',
      documents: [{ id: 111, title: 'Versicherungsbeitragsbescheinigung_Haftpflichtversicherung_2024.pdf', date: '2024-01-15', from: 'Beispiel Versicherung AG', confidence: 0.9 }],
    }],
    documentCount: 3,
    bookingCount: 12, depot: null,
    hints: ['Ohne_Leerzeichen_geschriebene_sehr_lange_Hinweise_wie_Dateinamen_2024_Steuerbescheinigung.pdf dürfen die Seite nicht verbreitern.'],
  }
}

export const AufDemHandy: Story = {
  name: 'Auf dem Handy',
  parameters: {
    msw: { handlers: [http.get('/api/assistant/tax-worksheet', () => HttpResponse.json(fullWorksheet())), ...handlers()] },
    viewport: { defaultViewport: 'mobile1' },
  },
}

/**
 * After the check: one value went through as "von der App geprüft" and the
 * row that rests on it is marked; another stays open with the reason.
 */
function checkedWorksheet(): TaxWorksheet {
  const sheet = worksheet(new Map())
  const [value] = sheet.form!.values
  value!.contributions = value!.contributions.map((c, i) => ({
    ...c,
    app_check: i === 0
      ? { accepted: true, findings: [] }
      : { accepted: false, findings: ['KI-Modell: fraglich – Das Dokument ist eine Mahnung, keine Rechnung.'] },
  }))
  value!.open = 2
  value!.app_checked = 1
  return sheet
}

export const NachDerPruefung: Story = {
  name: 'Nach der Prüfung',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/assistant/tax-worksheet', () => HttpResponse.json(checkedWorksheet())),
        http.get('/api/documents/tax/check', () =>
          HttpResponse.json({ ...NOT_CHECKED, requested_at: '2025-03-01T10:00:00Z', accepted: 1, flagged: 2, pending: 0 })),
        ...handlers(),
      ],
    },
  },
}
