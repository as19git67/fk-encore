import type { Meta, StoryObj } from '@storybook/vue3'
import TaxView from '../views/finance/TaxView.vue'
import { defaultHandlers } from './handlers'
import { http, HttpResponse, delay } from 'msw'
import { MOCK_DOCUMENTS } from './mock-data'
import { routeFromParameters } from './storyRoute'
import type { ListTaxDocumentsResponse, TaxOpenResponse } from '../api/documents'

/**
 * The Steuerakte (issue #1281): documents sorted into the sections of a tax
 * return. A year with nothing in it is what the page shows right after the
 * module is switched on, before a single document has been classified.
 */

const TAX: ListTaxDocumentsResponse = {
  year: 2024,
  total_documents: 3,
  sections: [
    {
      slug: 'handwerkerleistungen',
      name: 'Handwerkerleistungen',
      group: 'abzuege',
      documents: [
        { document: MOCK_DOCUMENTS[0]!, confidence: 0.91, source: 'ai' },
        { document: MOCK_DOCUMENTS[1]!, confidence: null, source: 'user' },
      ],
    },
    {
      slug: 'werbungskosten',
      name: 'Werbungskosten',
      group: 'abzuege',
      documents: [{ document: MOCK_DOCUMENTS[2]!, confidence: 0.44, source: 'ai' }],
    },
  ],
}

/** Stage 2 of the tax flow: two Belege still open in the year. */
const OPEN: TaxOpenResponse = {
  year: 2024,
  documents: [
    { document_id: MOCK_DOCUMENTS[0]!.id, title: 'Beleg', confidence: 0.91, uncertain: false, no_kind: false, unchecked: 2, missing: 1 },
    { document_id: MOCK_DOCUMENTS[2]!.id, title: 'Beleg', confidence: 0.44, uncertain: true, no_kind: false, unchecked: 0, missing: 0 },
  ],
  counts: { uncertain: 1, no_kind: 0, unchecked: 2, missing: 1 },
}

const taxHandlers = [
  http.get('/api/documents/tax/open', () => HttpResponse.json(OPEN)),
  http.get('/api/documents/tax/years', () =>
    HttpResponse.json({ years: [{ year: 2024, count: 3 }, { year: 2023, count: 8 }] }),
  ),
  http.get('/api/documents/tax', () => HttpResponse.json(TAX)),
  ...defaultHandlers,
]

const meta: Meta<typeof TaxView> = {
  title: 'Views/TaxView',
  component: TaxView,
  decorators: [routeFromParameters('/finanzen/steuer')],
  parameters: { msw: { handlers: taxHandlers } },
}

export default meta
type Story = StoryObj<typeof TaxView>

export const MitBelegen: Story = { name: 'Mit Belegen' }

export const NochNichtsZugeordnet: Story = {
  name: 'Noch nichts zugeordnet',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax/years', () => HttpResponse.json({ years: [] })),
        http.get('/api/documents/tax', () =>
          HttpResponse.json({ year: null, total_documents: 0, sections: [] }),
        ),
        ...taxHandlers,
      ],
    },
  },
}

/** Every value checked, every Beleg looked at: the bar says so quietly. */
export const AllesGeprueft: Story = {
  name: 'Alles geprüft',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax/open', () =>
          HttpResponse.json({ year: 2024, documents: [], counts: { uncertain: 0, no_kind: 0, unchecked: 0, missing: 0 } }),
        ),
        ...taxHandlers,
      ],
    },
  },
}

export const Laedt: Story = {
  name: 'Während des Ladens',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/documents/tax', async () => {
          await delay('infinite')
          return HttpResponse.json(TAX)
        }),
        ...taxHandlers,
      ],
    },
  },
}

export const Telefon: Story = {
  name: 'Telefonbreite',
  parameters: { testViewport: { width: 360, height: 740 } },
}
