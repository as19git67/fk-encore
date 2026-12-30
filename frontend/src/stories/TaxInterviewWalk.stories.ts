import type { Meta, StoryObj } from '@storybook/vue3'
import { http, HttpResponse } from 'msw'
import TaxInterviewWalk from '../components/documents/TaxInterviewWalk.vue'
import type { InterviewBlock, InterviewItem, InterviewStep, InterviewValue, InterviewWorth, TaxInterview } from '../api/documents'
import { defaultHandlers } from './handlers'

/**
 * The guided tax return, one question per screen. The mocked server knows a
 * small part of the catalogue and keeps what is answered, so a round —
 * a proposal picked in advance, a gate, an amount, "Weiß ich noch nicht", the closing
 * list — can be played through in the story. Synthetic data only.
 */

const BLOCKS: InterviewBlock[] = [
  {
    key: 'haushalt', number: 1, title: 'Haushalt und Personen', scope: 'return', gate: null, evidenceKinds: [], anlagen: [],
    questions: [
      {
        key: 'haushalt.familienstand', label: 'Familienstand am 31.12.', kind: 'choice',
        options: [
          { value: 'ledig', label: 'ledig' },
          { value: 'verheiratet', label: 'verheiratet / eingetragene Lebenspartnerschaft' },
          { value: 'verwitwet', label: 'verwitwet' },
          { value: 'geschieden', label: 'geschieden' },
        ],
      },
      { key: 'haushalt.umzug', label: 'Umgezogen im Jahr?', kind: 'flag' },
    ],
  },
  {
    key: 'arbeit', number: 3, title: 'Arbeit (Anlage N)', scope: 'person', evidenceKinds: ['lohnsteuerbescheinigung'], anlagen: ['anlage-n'],
    gate: { key: 'arbeit.gate', label: 'Arbeitslohn bezogen?', kind: 'flag' },
    questions: [
      {
        key: 'n.alle_arbeitgeber', label: 'Sind das alle Arbeitgeber des Jahres?', kind: 'flag', shows: 'n.bruttoarbeitslohn',
        help: 'Jedes Arbeitsverhältnis im Jahr hat eine eigene Lohnsteuerbescheinigung.',
        onNo: 'Lade die fehlende Lohnsteuerbescheinigung unter Dokumente hoch.',
      },
      { key: 'n.arbeitstage', label: 'Arbeitstage an der ersten Tätigkeitsstätte', kind: 'count' },
      { key: 'n.weitere_werbungskosten', label: 'Weitere Werbungskosten', help: 'Je Posten eine Zeile, mit Beleg oder Buchung, wo es eine gibt. Die Kontoführungspauschale von 16 € erkennt das Finanzamt ohne Nachweis an.', kind: 'items', formKey: 'werbungskosten.sonstige' },
    ],
  },
  {
    key: 'kapital', number: 5, title: 'Kapitalerträge (Anlage KAP)', scope: 'return', evidenceKinds: [], anlagen: ['anlage-kap'],
    gate: { key: 'kapital.gate', label: 'Kapitalerträge ohne Steuerabzug oder zu viel bezahlte Abgeltungsteuer?', kind: 'flag' }, questions: [],
  },
  {
    key: 'vermietung', number: 6, title: 'Vermietung (Anlage V)', scope: 'return', evidenceKinds: [], anlagen: ['anlage-v'],
    gate: { key: 'vermietung.gate', label: 'Eine Wohnung vermietet?', kind: 'flag' }, questions: [],
  },
  {
    key: 'abschluss', number: 13, title: 'Abschluss', scope: 'return', gate: null, evidenceKinds: [], anlagen: [],
    questions: [{ key: 'abschluss.vollstaendig', label: 'Alles erfasst?', kind: 'flag' }],
  },
]

type Answers = Map<string, InterviewValue | null>
/** The posts of list answers, by `${question}|${scope}`. */
const posts = new Map<string, InterviewItem[]>()
const PAUSCHALE: InterviewItem = { text: 'Kontoführungspauschale', cents: 1600, date: null, document_id: null, transaction_id: null }

function walkOf(answers: Answers, worth: InterviewWorth[] = []): TaxInterview {
  const st = (block: string, question: string, scope = 'return', extra: Partial<InterviewStep> = {}): InterviewStep => {
    const key = `${question}|${scope}`
    const v = answers.get(key)
    const items = posts.get(key)
    return { block, question, scope, gate: false, deferred: false, value: v ?? null, later: answers.has(key) && v === null, ...(items && v != null ? { items } : {}), ...extra }
  }
  const steps: InterviewStep[] = [st('haushalt', 'haushalt.familienstand'), st('haushalt', 'haushalt.umzug')]
  const arbeit = st('arbeit', 'arbeit.gate', 'self', { gate: true })
  steps.push(arbeit)
  const employers = [
    { document_id: 501, title: 'Lohnsteuerbescheinigung 2025 Beispiel GmbH', label: 'Bruttoarbeitslohn', cents: 4200000 },
    { document_id: 502, title: 'Lohnsteuerbescheinigung 2025 Muster AG', label: 'Bruttoarbeitslohn', cents: 540000 },
  ]
  if (arbeit.value === true) steps.push(st('arbeit', 'n.alle_arbeitgeber', 'self', { documents: employers }), st('arbeit', 'n.arbeitstage', 'self'), st('arbeit', 'n.weitere_werbungskosten', 'self'))
  // A gate the app proposes from this year's values is asked in its place.
  const known = (d: InterviewStep) => d.value !== null || worth.some((w) => w.question === d.question && w.propose !== undefined)
  const deferred = ['kapital', 'vermietung'].map((b) => st(b, `${b}.gate`, 'return', { gate: true }))
  for (const d of deferred) if (known(d)) steps.push(d)
  steps.push(...deferred.filter((d) => !known(d)).map((d) => ({ ...d, deferred: true })))
  steps.push(st('abschluss', 'abschluss.vollstaendig'))
  const proposals = [
    { question: 'haushalt.familienstand', scope: 'return', value: 'ledig', reason: 'Antwort 2024' },
    { question: 'arbeit.gate', scope: 'self', value: true, reason: 'Beleg 2025: lohnsteuerbescheinigung' },
    { question: 'n.arbeitstage', scope: 'self', value: 210, reason: 'Antwort 2024' },
    { question: 'n.weitere_werbungskosten', scope: 'self', value: 1600, items: [PAUSCHALE], reason: 'ohne Nachweis anerkannt' },
    ...worth.flatMap((w) => (w.propose === undefined ? [] : [{ question: w.question, scope: w.scope, value: w.propose, reason: 'Belege 2025' }])),
  ].filter((p) => !answers.has(`${p.question}|${p.scope}`) || answers.get(`${p.question}|${p.scope}`) === null)
  return {
    year: 2025,
    persons: [{ scope: 'self', label: 'Du' }],
    children: [],
    blocks: BLOCKS,
    answers: [...answers].flatMap(([k, value]) => (value === null ? [] : [{ question: k.split('|')[0]!, scope: k.split('|')[1]!, value }])),
    later: [...answers].flatMap(([k, value]) => (value === null ? [{ question: k.split('|')[0]!, scope: k.split('|')[1]! }] : [])),
    proposals,
    worth,
    steps,
    next: steps.find((s) => s.value === null && !s.later) ?? null,
  }
}

function handlers(start: [string, InterviewValue | null][] = [], worth: InterviewWorth[] = []) {
  const answers: Answers = new Map(start)
  posts.clear()
  return [
    http.get('/api/documents/tax/interview', () => HttpResponse.json(walkOf(answers, worth))),
    http.post('/api/documents/tax/interview/answer', async ({ request }) => {
      const body = (await request.json()) as { question: string; scope: string; value: InterviewValue | null; later?: boolean; items?: InterviewItem[] }
      const key = `${body.question}|${body.scope}`
      if (body.items) {
        posts.set(key, body.items)
        answers.set(key, body.items.reduce((sum, i) => sum + i.cents, 0))
      } else if (body.value === null && !body.later) answers.delete(key)
      else answers.set(key, body.value)
      return HttpResponse.json(walkOf(answers, worth))
    }),
    ...defaultHandlers,
  ]
}

const meta: Meta<typeof TaxInterviewWalk> = {
  title: 'Components/TaxInterviewWalk',
  component: TaxInterviewWalk,
  args: { year: 2025, personId: null, canEdit: true },
  decorators: [() => ({ template: '<div style="max-width: 640px; padding: var(--space-4)"><story /></div>' })],
}
export default meta
type Story = StoryObj<typeof TaxInterviewWalk>

/** The first question, with last year's answer as the proposal. */
export const Start: Story = { parameters: { msw: { handlers: handlers() } } }

/** Two employers' Lohnsteuerbescheinigungen, asked whether that is all. */
export const Employers: Story = {
  parameters: {
    msw: {
      handlers: handlers([
        ['haushalt.familienstand|return', 'ledig'],
        ['haushalt.umzug|return', false],
        ['arbeit.gate|self', true],
      ]),
    },
  },
}

/** A list of posts, the Kontoführungspauschale already in it, in the middle of the walk. */
export const Amount: Story = {
  parameters: {
    msw: {
      handlers: handlers([
        ['haushalt.familienstand|return', 'ledig'],
        ['haushalt.umzug|return', false],
        ['arbeit.gate|self', true],
        ['n.alle_arbeitgeber|self', true],
        ['n.arbeitstage|self', 210],
      ]),
    },
  },
}

/** The closing list: gates the app knows nothing about, on one screen. */
export const ClosingList: Story = {
  parameters: {
    msw: {
      handlers: handlers([
        ['haushalt.familienstand|return', 'ledig'],
        ['haushalt.umzug|return', false],
        ['arbeit.gate|self', false],
      ]),
    },
  },
}

/** "Lohnt sich" from this year's values: the gate proposes "nein" and says why. */
export const NotWorth: Story = {
  parameters: {
    msw: {
      handlers: handlers(
        [
          ['haushalt.familienstand|return', 'ledig'],
          ['haushalt.umzug|return', false],
          ['arbeit.gate|self', false],
        ],
        [{
          question: 'kapital.gate', scope: 'return', pays: false, propose: false,
          reason: 'Der Sparer-Pauschbetrag (1.000 €) ist ausgeschöpft, es ist keine ausländische Steuer offen und keine Verlustbescheinigung da. Lohnt sich nur noch bei einem persönlichen Steuersatz unter 25 % (Günstigerprüfung).',
        }],
      ),
    },
  },
}

/** Through, with one question put off for later. */
export const Done: Story = {
  parameters: {
    msw: {
      handlers: handlers([
        ['haushalt.familienstand|return', 'ledig'],
        ['haushalt.umzug|return', null],
        ['arbeit.gate|self', false],
        ['kapital.gate|return', false],
        ['vermietung.gate|return', false],
        ['abschluss.vollstaendig|return', true],
      ]),
    },
  },
}

/** Read only: without the right to edit, the walk shows but takes no answer. */
export const ReadOnly: Story = { args: { canEdit: false }, parameters: { msw: { handlers: handlers() } } }
