import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import PrimeVue from 'primevue/config'
import AssistantPhotoViewer from './AssistantPhotoViewer.vue'

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('../../stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('../../utils/sharePhotos', () => ({ sharePhotos: vi.fn() }))
const getPhotoDetailsBatch = vi.hoisted(() => vi.fn())
const updatePhotoCuration = vi.hoisted(() => vi.fn())
vi.mock('../../api/photos', () => ({ getPhotoDetailsBatch, updatePhotoCuration }))

type P = { id: number; curation_status: string }
// The overlay as a stand-in: it shows which photo is on screen and the
// neighbours it was handed, and its buttons emit what the real one does.
vi.mock('../FullscreenOverlay.vue', () => ({
  default: defineComponent({
    props: ['photo', 'prevPhoto', 'nextPhoto', 'startPlaying', 'currentIndex', 'totalCount'],
    emits: ['close', 'prev', 'next', 'toggle-favorite', 'hide', 'restore', 'share'],
    render() {
      const p = this.photo as P
      return h('div', {
        class: 'overlay',
        'data-id': String(p.id),
        'data-status': p.curation_status,
        'data-prev': String((this.prevPhoto as P | null)?.id ?? ''),
        'data-next': String((this.nextPhoto as P | null)?.id ?? ''),
        'data-play': String(this.startPlaying),
        'data-pos': `${this.currentIndex}/${this.totalCount}`,
      }, [
        h('button', { class: 'next', onClick: () => this.$emit('next') }),
        h('button', { class: 'fav', onClick: () => this.$emit('toggle-favorite', p.id, p.curation_status) }),
      ])
    },
  }),
}))

function photo(id: number) {
  return { id, filename: `${id}.jpg`, curation_status: 'visible' }
}

function mount(ids: number[], start = 0, play = false): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  createApp({ render: () => h(AssistantPhotoViewer, { ids, start, play }) })
    .use(PrimeVue)
    .directive('tooltip', {})
    .mount(el)
  return el
}

const overlay = (el: HTMLElement) => el.querySelector<HTMLElement>('.overlay')

beforeEach(() => {
  document.body.innerHTML = ''
  getPhotoDetailsBatch.mockReset()
  updatePhotoCuration.mockReset()
})

describe('AssistantPhotoViewer', () => {
  it('opens at the tapped photo with its neighbours, loading only those around it', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => i + 1)
    getPhotoDetailsBatch.mockImplementation(async (want: number[]) => ({ photos: want.map(photo) }))
    const el = mount(ids, 19, true)
    await vi.waitFor(() => expect(overlay(el)?.dataset.id).toBe('20'))
    expect(overlay(el)!.dataset).toMatchObject({ prev: '19', next: '21', play: 'true', pos: '20/40' })
    expect(getPhotoDetailsBatch.mock.calls[0]![0]).toEqual(ids.slice(9, 30))
  })

  it('skips a photo that is gone', async () => {
    getPhotoDetailsBatch.mockResolvedValue({ photos: [photo(3), photo(27)] })
    const el = mount([3, 9, 27])
    await vi.waitFor(() => expect(overlay(el)?.dataset.id).toBe('3'))
    el.querySelector<HTMLButtonElement>('button.next')!.click()
    await nextTick()
    expect(overlay(el)!.dataset.id).toBe('27')
  })

  it('marks a photo as favourite and takes it back when that fails', async () => {
    getPhotoDetailsBatch.mockResolvedValue({ photos: [photo(3)] })
    updatePhotoCuration.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('kaputt'))
    const el = mount([3])
    await vi.waitFor(() => expect(overlay(el)).not.toBeNull())
    el.querySelector<HTMLButtonElement>('button.fav')!.click()
    await vi.waitFor(() => expect(overlay(el)!.dataset.status).toBe('favorite'))
    expect(updatePhotoCuration).toHaveBeenCalledWith(3, 'favorite')
    el.querySelector<HTMLButtonElement>('button.fav')!.click()
    await vi.waitFor(() => expect(updatePhotoCuration).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(overlay(el)!.dataset.status).toBe('favorite'))
  })
})
