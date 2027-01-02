import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { BUSINESS_PROPOSALS, FARM_PROPOSALS } from '../../stories/businessProposalsFixture'

const api = vi.hoisted(() => ({
  readBusinessDocuments: vi.fn(),
  getBusinessProposals: vi.fn(),
  takeBusinessProposals: vi.fn(),
  dismissBusinessProposal: vi.fn(),
}))
vi.mock('../../api/documents', () => api)

/** The fields as last rendered, by id: the test sets them like the control does. */
const fields = vi.hoisted(() => new Map<string, Record<string, unknown>>())
async function fieldStub() {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      inheritAttrs: false,
      setup: (_, { attrs }) => () => {
        fields.set(String(attrs.inputId ?? attrs['input-id'] ?? attrs.id), { ...attrs })
        return vue.h('i')
      },
    }),
  }
}
async function slotStub() {
  const vue = await import('vue')
  return { default: vue.defineComponent({ inheritAttrs: false, setup: (_, { slots }) => () => vue.h('div', [slots.default?.(), slots.footer?.()]) }) }
}
vi.mock('primevue/checkbox', fieldStub)
vi.mock('primevue/datepicker', fieldStub)
vi.mock('primevue/inputnumber', fieldStub)
vi.mock('primevue/inputtext', fieldStub)
vi.mock('primevue/select', fieldStub)
vi.mock('primevue/dialog', slotStub)
vi.mock('primevue/message', slotStub)
vi.mock('primevue/button', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({ props: ['label', 'loading', 'icon'], setup: (p) => () => vue.h('button', p.label) }) }
})
vi.mock('../documents/DocumentPreviewDialog.vue', () => ({ default: { render: () => null } }))

import BusinessProposalsDialog from './BusinessProposalsDialog.vue'

let app: App | undefined
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await nextTick()
}
async function open(businessId: number | null) {
  const host = document.createElement('div')
  const taken = vi.fn()
  app = createApp({ render: () => h(BusinessProposalsDialog, { visible: true, businessId, onTaken: taken }) })
  app.directive('tooltip', {})
  app.mount(host)
  await settle()
  const set = async (id: string, value: unknown) => {
    // v-model plus a listener of its own arrive as a list.
    for (const handler of [fields.get(id)!['onUpdate:modelValue']].flat()) (handler as (v: unknown) => void)(value)
    await settle()
  }
  const primary = () => [...host.querySelectorAll('button')].find((b) => /übernehmen|anlegen/i.test(b.textContent ?? ''))!
  return { host, taken, set, primary }
}

describe('BusinessProposalsDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    api.readBusinessDocuments.mockResolvedValue({ queued: 0 })
    api.takeBusinessProposals.mockResolvedValue({ business_id: 7, assets: 2, parcels: 1 })
    api.dismissBusinessProposal.mockResolvedValue({ ok: true })
  })
  afterEach(() => {
    app?.unmount()
    fields.clear()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('enters only the chosen rows, with what the user added', async () => {
    api.getBusinessProposals.mockResolvedValue({ ...BUSINESS_PROPOSALS, pending: 0 })
    const { taken, set, primary } = await open(3)
    expect(primary().textContent).toBe('3 übernehmen')
    await set('take-a1', true)
    // The barn has no date in any document: nothing goes out without it.
    expect(primary().disabled).toBe(true)
    await set('date-a1', new Date(2001, 6, 1))
    await set('take-a3', false)
    primary().click()
    await settle()
    expect(api.takeBusinessProposals).toHaveBeenCalledWith({
      business_id: 3,
      assets: [{ key: 'a1', acquisition_date: '2001-07-01' }, { key: 'a2' }],
      parcels: [{ key: 'p1' }],
    })
    expect(taken).toHaveBeenCalledWith(7)
  })

  it('enters one Gemarkung for all parcels that name none', async () => {
    const bare = BUSINESS_PROPOSALS.parcels.find((p) => p.gemarkung === null)!
    api.getBusinessProposals.mockResolvedValue({ ...BUSINESS_PROPOSALS, pending: 0, assets: [], parcels: [bare, { ...bare, key: 'p9', flurstueck: '78' }] })
    const { host, set, primary } = await open(3)
    await set('gemarkung-alle', ' Musterfeld ')
    host.querySelector('form.shared')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    primary().click()
    expect(api.takeBusinessProposals).toHaveBeenCalledWith({
      business_id: 3, assets: [], parcels: [{ key: bare.key, gemarkung: 'Musterfeld' }, { key: 'p9', gemarkung: 'Musterfeld' }],
    })
  })

  it('creates the proposed farm with its name and Wirtschaftsjahr', async () => {
    api.getBusinessProposals.mockResolvedValue({ ...FARM_PROPOSALS, assets: [], parcels: [] })
    const { set, primary } = await open(null)
    await set('farm-name', ' Hof Beispielheim ')
    primary().click()
    expect(api.takeBusinessProposals).toHaveBeenCalledWith({ business_id: null, name: 'Hof Beispielheim', fiscal_year_start: 7, assets: [], parcels: [] })
  })

  it('keeps the choices while more documents are read', async () => {
    api.getBusinessProposals.mockResolvedValue(BUSINESS_PROPOSALS)
    const { set } = await open(3)
    await set('take-a2', false)
    await vi.advanceTimersByTimeAsync(5000)
    await settle()
    expect(api.getBusinessProposals).toHaveBeenCalledTimes(2)
    expect(api.readBusinessDocuments).toHaveBeenCalledTimes(1)
    expect(fields.get('take-a2')!.modelValue).toBe(false)
  })
})
