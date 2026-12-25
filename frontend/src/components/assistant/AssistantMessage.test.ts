import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import PrimeVue from 'primevue/config'
import AssistantMessage from './AssistantMessage.vue'
import type { ResultBlock } from '../../api/assistant'

vi.mock('./ProposalCard.vue', () => ({ default: defineComponent({ render: () => h('div', { class: 'proposal-stub' }) }) }))
vi.mock('./AssistantBlockActions.vue', () => ({
  default: defineComponent({ props: ['kind', 'ids'], render() { return h('div', { class: 'actions-stub', 'data-kind': this.kind, 'data-ids': (this.ids as number[]).join(',') }) } }),
}))
vi.mock('./AssistantPhotoViewer.vue', () => ({
  default: defineComponent({ props: ['ids', 'start'], render() { return h('div', { class: 'viewer-stub', 'data-ids': (this.ids as number[]).join(','), 'data-start': String(this.start) }) } }),
}))
vi.mock('../DocumentThumbnail.vue', () => ({ default: defineComponent({ render: () => h('span') }) }))
vi.mock('../../api/gallery', () => ({ getThumbUrl: (name: string) => `/thumb/${name}` }))
const getPhotoDetailsBatch = vi.hoisted(() => vi.fn())
vi.mock('../../api/photos', () => ({ getPhotoDetailsBatch }))
const giveFeedback = vi.hoisted(() => vi.fn(async () => ({ id: 1, verdict: 'down' })))
vi.mock('../../api/assistant', () => ({ giveFeedback }))

// A RouterLink that renders an anchor: the row's attributes and click land
// on it like on the real link.
const RouterLink = defineComponent({
  props: { to: { type: [String, Object], required: true } },
  setup: (props, { slots, attrs }) => () => h('a', { href: '#', 'data-to': typeof props.to === 'string' ? props.to : JSON.stringify(props.to), ...attrs }, slots.default?.()),
})

function docs(tool: string, ids: number[], subtitle?: string): ResultBlock {
  return {
    kind: 'documents', tool, subtitle,
    rows: ids.map((id) => ({ id, title: `Dokument ${id}`, doc_date: '2026-01-01', from: 'Beispiel GmbH' })),
  } as ResultBlock
}

function mount(blocks: ResultBlock[], messageId?: number, content = 'Antwort'): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  createApp({ render: () => h(AssistantMessage, { role: 'assistant', content, blocks, messageId }) })
    .use(PrimeVue)
    .component('RouterLink', RouterLink)
    .mount(el)
  return el
}

/** Opens every list under the answer; they start folded to their header. */
async function openAll(el: HTMLElement): Promise<void> {
  for (const b of el.querySelectorAll<HTMLButtonElement>('button.block-toggle[aria-expanded="false"]')) b.click()
  await nextTick()
}

beforeEach(() => {
  getPhotoDetailsBatch.mockReset()
  giveFeedback.mockClear()
  document.body.innerHTML = ''
  sessionStorage.clear()
})

describe('AssistantMessage', () => {
  it('folds the lists read on the way under a proposal card: the card holds the result', () => {
    const proposal = {
      kind: 'proposal', tool: 'add_photos_to_album',
      rows: [{ proposal_id: 1, tool: 'add_photos_to_album', summary: '3 Fotos zum Album „Beispielalbum“ hinzufügen', status: 'proposed', arguments: {} }],
    } as unknown as ResultBlock
    const el = mount([docs('search_documents', [1, 2]), proposal])
    const folded = el.querySelector<HTMLDetailsElement>('details.blocks-folded')
    expect(folded).not.toBeNull()
    expect(folded!.open).toBe(false)
    expect(folded!.querySelector('summary')?.textContent).toBe('Zwischenergebnis')
    expect(folded!.textContent).toContain('Dokumente')
    expect(el.querySelector('.proposal-stub')?.closest('details')).toBeNull()
  })

  it('keeps the lists open when nothing is proposed', () => {
    const el = mount([docs('search_documents', [1, 2])])
    expect(el.querySelector('details.blocks-folded')).toBeNull()
  })

  it('links an item the answer names by id to its page', () => {
    const el = mount([], undefined, 'Aus dem Dokument mit der ID 123, siehe auch **Buchung 4711**.')
    const links = [...el.querySelectorAll<HTMLAnchorElement>('.text--rich a.entity-link')]
    expect(links.map((a) => [a.textContent, a.dataset.to])).toEqual([
      ['Dokument mit der ID 123', '/dokumente/123'],
      ['Buchung 4711', '/finanzen/umsaetze/4711'],
    ])
    expect(links[1]!.querySelector('strong')).not.toBeNull()
  })

  it('renders a table in the answer as a real table, its cells as text', async () => {
    const el = mount([], undefined, 'Stand:\n\n| Konto | Saldo |\n|---|---:|\n| Giro | 1.234,56 € |\n| <img src=x onerror=alert(1)> | 2 |')
    await nextTick()
    const table = el.querySelector('table')
    expect(table).not.toBeNull()
    expect([...table!.querySelectorAll('th')].map((c) => c.textContent?.trim())).toEqual(['Konto', 'Saldo'])
    expect(table!.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(table!.querySelector('tbody td.align-right')?.textContent?.trim()).toBe('1.234,56 €')
    expect(el.querySelector('img')).toBeNull()
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('starts every list folded to its header, and the header opens and closes it', async () => {
    const el = mount([docs('tax_documents', [1, 2, 3], 'Steuer 2025'), docs('search_documents', [2, 4])], 5)
    const sections = [...el.querySelectorAll('section.block')]
    expect(sections).toHaveLength(2)
    expect(el.querySelectorAll('a.row')).toHaveLength(0)
    expect(sections[0]!.querySelector('.block-count')?.textContent).toBe('3')

    const toggle = sections[0]!.querySelector<HTMLButtonElement>('button.block-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(sections[0]!.querySelectorAll('a.row')).toHaveLength(3)
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull()
    expect(sections[1]!.querySelectorAll('a.row')).toHaveLength(0)
    toggle.click()
    await nextTick()
    expect(sections[0]!.querySelectorAll('a.row')).toHaveLength(0)
  })

  it('links an item the answer names as a Markdown link to its kind and id', () => {
    const el = mount([], undefined, 'Zuletzt [Beispielmarkt am 28.10. über 45,90 €](buchung:4711) vom [Kreditkartenkonto](konto:7), nicht [das](wohnung:3).')
    const links = [...el.querySelectorAll<HTMLAnchorElement>('.text--rich a.entity-link')]
    expect(links.map((a) => [a.textContent, a.dataset.to])).toEqual([
      ['Beispielmarkt am 28.10. über 45,90 €', '/finanzen/umsaetze/4711'],
      ['Kreditkartenkonto', '/finanzen/uebersicht/konto/7'],
    ])
    expect(el.textContent).toContain('nicht das.')
  })

  it('shows only the rows the answer names and leaves out the lists it only searched', async () => {
    const accounts = { kind: 'accounts', tool: 'list_accounts', rows: [1, 2, 3].map((id) => ({ id, label: `Konto ${id}`, route: `/finanzen/uebersicht/konto/${id}`, balance: '1.00' })) } as ResultBlock
    const transactions = { kind: 'transactions', tool: 'list_transactions', rows: [10, 11, 12].map((id) => ({ id, booking_date: '2026-10-28', counterparty: `Beispiel ${id}`, amount: '-1.00' })) } as ResultBlock
    const el = mount([accounts, transactions], 5, 'Die letzte Buchung war [Beispiel 11 am 28.10.](buchung:11).')
    await nextTick()
    const sections = [...el.querySelectorAll('section.block')]
    expect(sections.map((s) => s.querySelector('.block-title')?.textContent)).toEqual(['Buchungen'])
    expect(sections[0]!.querySelector('.block-count')?.textContent).toBe('1 aus 3')
    await openAll(el)
    expect([...el.querySelectorAll('a.row .row-title')].map((t) => t.textContent)).toEqual(['Beispiel 11'])

    const all = [...el.querySelectorAll<HTMLButtonElement>('.block-foot button')].find((b) => b.textContent?.includes('Alle 3 Treffer'))!
    all.click()
    await nextTick()
    expect([...el.querySelectorAll('a.row .row-title')].map((t) => t.textContent)).toEqual(['Beispiel 11', 'Beispiel 10', 'Beispiel 12'])
  })

  it('keeps every list when the answer links nothing', () => {
    const accounts = { kind: 'accounts', tool: 'list_accounts', rows: [{ id: 1, label: 'Konto 1', balance: '1.00' }] } as ResultBlock
    const el = mount([accounts, docs('search_documents', [2])], 5, 'Hier ist alles.')
    expect(el.querySelectorAll('section.block')).toHaveLength(2)
  })

  it('marks each row with an anchor of its own block and remembers the one opened', async () => {
    const transactions = { kind: 'transactions', tool: 'list_transactions', rows: [{ id: 2, booking_date: '2026-01-02', counterparty: 'Beispiel GmbH', amount: '-10.00' }] } as ResultBlock
    const el = mount([transactions, docs('get_document_summary', [2])], 5)
    await openAll(el)
    const rows = [...el.querySelectorAll<HTMLElement>('a.row')]
    // The same id in two blocks of different kinds: two different anchors.
    expect(rows.map((r) => r.dataset.anchor)).toEqual(['transactions@m5-0:2', 'documents@m5-1:2'])
    rows[1]!.click()
    expect(JSON.parse(sessionStorage.getItem('list_anchor:assistent') ?? 'null')).toEqual({ kind: 'documents@m5-1', id: 2 })
  })

  it('gives the rows of an answer that is not stored yet no anchor', async () => {
    const el = mount([docs('search_documents', [2])])
    await openAll(el)
    const row = el.querySelector<HTMLElement>('a.row')!
    expect(row.dataset.anchor).toBeUndefined()
    row.click()
    expect(sessionStorage.getItem('list_anchor:assistent')).toBeNull()
  })
})

describe('AssistantMessage photos', () => {
  it('shows a tapped photo full screen, walking the answer\'s photos', async () => {
    const photos = { kind: 'photos', tool: 'search_photos', rows: [{ id: 3, filename: 'a.jpg' }, { id: 9, filename: 'b.jpg' }, { id: 27, filename: 'c.jpg' }] } as ResultBlock
    const el = mount([photos], 5)
    await openAll(el)
    const thumbs = [...el.querySelectorAll<HTMLButtonElement>('button.photo')]
    expect(thumbs).toHaveLength(3)
    expect(thumbs[1]!.dataset.anchor).toBe('photos@m5-0:9')
    expect(el.querySelector('.viewer-stub')).toBeNull()
    thumbs[1]!.click()
    await nextTick()
    const viewer = el.querySelector<HTMLElement>('.viewer-stub')!
    expect(viewer.dataset.ids).toBe('3,9,27')
    expect(viewer.dataset.start).toBe('1')
  })

  it('takes a deselected photo out of the actions, and puts it back', async () => {
    const photos = { kind: 'photos', tool: 'search_photos', rows: [{ id: 3, filename: 'a.jpg' }, { id: 9, filename: 'b.jpg' }, { id: 27, filename: 'c.jpg' }] } as ResultBlock
    const el = mount([photos], 5)
    await nextTick()
    const ticks = [...el.querySelectorAll<HTMLButtonElement>('button.photo-tick')]
    ticks[1]!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.actions-stub')!.dataset.ids).toBe('3,27')
    expect(ticks[1]!.getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('1 abgewählt')
    ;[...el.querySelectorAll<HTMLButtonElement>('.block-deselected button')][0]!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.actions-stub')!.dataset.ids).toBe('3,9,27')
  })
})

describe('AssistantMessage picked photos', () => {
  const hits = { kind: 'photos', tool: 'list_photos', total: 500, rows: [{ id: 3, filename: 'a.jpg' }, { id: 9, filename: 'b.jpg' }, { id: 27, filename: 'c.jpg' }] } as ResultBlock
  const thumbs = (el: HTMLElement) => [...el.querySelectorAll<HTMLImageElement>('.photo img')].map((i) => i.getAttribute('src'))

  it('shows the photo the answer picked instead of the hits, the hits one click away', async () => {
    const el = mount([hits], 5, 'Das beste Foto ist das Bild mit der ID 9.')
    await nextTick()
    await openAll(el)
    expect(el.querySelector('.block-title')?.textContent).toBe('Ausgewähltes Foto')
    expect(el.querySelector('.block-count')?.textContent).toBe('1 aus 500')
    expect(thumbs(el)).toEqual(['/thumb/b.jpg'])
    expect(getPhotoDetailsBatch).not.toHaveBeenCalled()

    const all = [...el.querySelectorAll<HTMLButtonElement>('.block-foot button')].find((b) => b.textContent?.includes('Alle 500 Treffer'))!
    all.click()
    await nextTick()
    expect(thumbs(el)).toEqual(['/thumb/b.jpg', '/thumb/a.jpg', '/thumb/c.jpg'])
    expect(el.querySelector('.photo--picked img')?.getAttribute('src')).toBe('/thumb/b.jpg')
    expect(el.textContent).toContain('497 weitere')
  })

  it('loads a picked photo that is not among the first hits', async () => {
    getPhotoDetailsBatch.mockResolvedValueOnce({ photos: [{ id: 42, filename: 'z.jpg', taken_at: '2020-01-01T10:00:00Z' }] })
    const el = mount([hits], 5, 'Am schönsten sind Foto 42 und Foto 3.')
    await openAll(el)
    await vi.waitFor(() => expect(thumbs(el)).toEqual(['/thumb/z.jpg', '/thumb/a.jpg']))
    expect(getPhotoDetailsBatch).toHaveBeenCalledWith([42])
    expect(el.querySelector('.block-title')?.textContent).toBe('Ausgewählte Fotos')
    el.querySelector<HTMLButtonElement>('button.photo')!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.viewer-stub')!.dataset.ids).toBe('42,3')
  })

  it('keeps the hits when the answer names no photo', async () => {
    const el = mount([hits], 5, 'Hier sind die Treffer.')
    await nextTick()
    await openAll(el)
    expect(thumbs(el)).toEqual(['/thumb/a.jpg', '/thumb/b.jpg', '/thumb/c.jpg'])
    expect(el.querySelector('.block-title')?.textContent).toBe('Fotos')
  })
})

describe('AssistantMessage photo thumbnails and actions', () => {
  const thumbs = (el: HTMLElement) => el.querySelectorAll('.photo img').length
  const many = (n: number): ResultBlock => ({
    kind: 'photos', tool: 'list_photos', total: 900, ids: Array.from({ length: 900 }, (_, i) => i + 1),
    rows: Array.from({ length: n }, (_, i) => ({ id: i + 1, filename: `f${i + 1}.jpg` })),
  }) as ResultBlock

  it('shows a photo list open, as thumbnails a page at a time', async () => {
    const el = mount([many(150)], 5, 'Hier sind die Treffer.')
    await nextTick()
    expect(el.querySelector('button.block-toggle')?.getAttribute('aria-expanded')).toBe('true')
    expect(thumbs(el)).toBe(60)
    const more = [...el.querySelectorAll<HTMLButtonElement>('.block-foot button')].find((b) => b.textContent?.includes('Weitere 60 zeigen'))!
    more.click()
    await nextTick()
    expect(thumbs(el)).toBe(120)
    expect(el.textContent).toContain('Weitere 30 zeigen')
  })

  it('offers the actions on the whole result, or on the photos the answer picked', async () => {
    const el = mount([many(3)], 5, 'Hier sind die Treffer.')
    await nextTick()
    expect(el.querySelector<HTMLElement>('.actions-stub')!.dataset.ids!.split(',')).toHaveLength(900)

    const picked = mount([many(3)], 6, 'Am schönsten sind Foto 2 und Foto 3.')
    await vi.waitFor(() => expect(picked.querySelector<HTMLElement>('.actions-stub')?.dataset.ids).toBe('2,3'))
  })

  it('offers "Ablegen" for documents too', async () => {
    const el = mount([docs('search_documents', [1, 2])], 5)
    await openAll(el)
    expect(el.querySelector<HTMLElement>('.actions-stub')?.dataset.kind).toBe('documents')
    expect(el.querySelector<HTMLElement>('.actions-stub')?.dataset.ids).toBe('1,2')
  })

  it('shows the photos an answer names without a list of its own (a program went through them)', async () => {
    getPhotoDetailsBatch.mockResolvedValueOnce({ photos: [{ id: 42, filename: 'z.jpg' }, { id: 7, filename: 'y.jpg' }] })
    const el = mount([], 5, 'Die besten sind Foto 42 und Foto 7.')
    await vi.waitFor(() => expect(thumbs(el)).toBe(2))
    expect(getPhotoDetailsBatch).toHaveBeenCalledWith([42, 7])
    expect(el.querySelector('.block-title')?.textContent).toBe('Ausgewählte Fotos')
  })
})

describe('AssistantMessage copy', () => {
  it('copies an answer as its text and as the rendered table', async () => {
    const written: Record<string, Blob>[] = []
    // jsdom's Blob has no text(); FileReader reads it.
    const read = (blob: Blob) => new Promise<string>((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result))
      r.readAsText(blob)
    })
    class FakeItem {
      constructor(public parts: Record<string, Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeItem)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async (items: FakeItem[]) => {
          written.push(...items.map((i) => i.parts))
        },
        writeText: vi.fn(),
      },
    })
    const content = 'Stand:\n\n| Konto | Saldo |\n|---|---:|\n| Giro | 1,00 € |'
    const el = mount([], 5, content)
    await nextTick()
    const button = el.querySelector<HTMLButtonElement>('button[aria-label="Beitrag kopieren"]')
    expect(button).not.toBeNull()
    button!.click()
    await vi.waitFor(() => expect(written).toHaveLength(1))
    expect(await read(written[0]!['text/plain']!)).toBe(content)
    expect(await read(written[0]!['text/html']!)).toContain('<table')
    await nextTick()
    expect(el.querySelector('button[aria-label="Kopiert"]')).not.toBeNull()
    expect(el.querySelector('[role="status"]')?.textContent).toBe('Kopiert')
    vi.unstubAllGlobals()
  })

  it('copies the user\'s question as typed', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, { role: 'user', content: 'Wie hoch war **das**?' }) }).use(PrimeVue).mount(el)
    el.querySelector<HTMLButtonElement>('button[aria-label="Beitrag kopieren"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('Wie hoch war **das**?'))
  })

  it('offers no copy while the answer is still arriving', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, { role: 'assistant', content: 'Halb', pending: true }) }).use(PrimeVue).mount(el)
    expect(el.querySelector('button[aria-label="Beitrag kopieren"]')).toBeNull()
  })

  it('says it is still thinking between two rounds, once every step is done', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, {
      role: 'assistant', content: '', pending: true,
      steps: [{ tool: 'search_photos', label: 'Fotos nach Inhalt suchen', done: true, rowCount: 12 }],
    }) }).use(PrimeVue).mount(el)
    expect(el.querySelector('.text--waiting')?.textContent).toContain('Denkt nach')
  })

  it('shows no waiting line while a step runs, the spinner on the step says it', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, {
      role: 'assistant', content: '', pending: true,
      steps: [{ tool: 'search_photos', label: 'Fotos nach Inhalt suchen', done: false }],
    }) }).use(PrimeVue).mount(el)
    expect(el.querySelector('.text--waiting')).toBeNull()
  })

  it('keeps the lists of the rounds in between back until the answer is there', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, {
      role: 'assistant', content: '', pending: true, blocks: [docs('search_documents', [1, 2])],
      steps: [{ tool: 'search_documents', label: 'Dokumente durchsuchen', done: true, rowCount: 2 }],
    }) }).use(PrimeVue).component('RouterLink', RouterLink).mount(el)
    expect(el.querySelector('.blocks')).toBeNull()
    expect(mount([docs('search_documents', [1, 2])]).querySelector('.blocks')).not.toBeNull()
  })
})

describe('feedback under an answer', () => {
  it('offers thumbs only under a stored answer, and sends a thumbs-down with its comment', async () => {
    const el = mount([], 42)
    const down = el.querySelector<HTMLButtonElement>('button[aria-label="Antwort war nicht hilfreich"]')
    expect(down).not.toBeNull()
    expect(el.querySelector('button[aria-label="Antwort war hilfreich"]')).not.toBeNull()
    down!.click()
    await nextTick()
    const input = el.querySelector<HTMLInputElement>('#feedback-comment')
    expect(input).not.toBeNull()
    input!.value = 'falsches Werkzeug'
    input!.dispatchEvent(new Event('input'))
    await nextTick()
    el.querySelector('form.feedback-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await nextTick()
    expect(giveFeedback).toHaveBeenCalledWith(42, 'down', 'falsches Werkzeug')
    await nextTick()
    expect(el.querySelector('form.feedback-form')).toBeNull()
    expect(el.querySelector('.copy-status')?.textContent).toBe('Danke')
  })

  it('offers no thumbs under a user message or an answer that is not stored', () => {
    expect(mount([]).querySelector('button[aria-label="Antwort war nicht hilfreich"]')).toBeNull()
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, { role: 'user', content: 'Frage', messageId: 7 }) }).use(PrimeVue).component('RouterLink', RouterLink).mount(el)
    expect(el.querySelector('button[aria-label="Antwort war hilfreich"]')).toBeNull()
  })

  it('shows the question the app asked after a card as a status line, not as a bubble', async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    createApp({ render: () => h(AssistantMessage, {
      role: 'user',
      content: 'Die Karte ist ausgeführt: Programm freigegeben, der Assistent führt es jetzt aus. Mach jetzt weiter: das freigegebene Programm ausführen und die Aufgabe abschließen',
    }) }).use(PrimeVue).component('RouterLink', RouterLink).mount(el)
    await nextTick()
    expect(el.querySelector('.bubble')).toBeNull()
    expect(el.querySelector('.note')?.textContent).toContain('Programm freigegeben – der Assistent führt es aus')
    expect(el.textContent).not.toContain('Mach jetzt weiter')
  })
})
