import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import AssistantBlockActions from './AssistantBlockActions.vue'
import type { ToolbarItem } from '../ResponsiveToolbar.vue'

const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
const permissions = vi.hoisted(() => new Set<string>())
vi.mock('../../stores/auth', () => ({ useAuthStore: () => ({ hasPermission: (p: string) => permissions.has(p) }) }))

// The toolbar renders each item as a button; the dialogs show whether they
// are open and with which ids.
vi.mock('../ResponsiveToolbar.vue', () => ({
  default: defineComponent({
    props: ['items'],
    render() {
      return h('div', (this.items as ToolbarItem[]).map((i) => h('button', { 'data-key': i.key, onClick: i.command }, i.title)))
    },
  }),
}))
function dialog(name: string, idsProp: 'photoIds' | 'members') {
  return {
    default: defineComponent({
      props: ['visible', 'photoIds', 'members'],
      render() {
        const ids = idsProp === 'members'
          ? (this.members as { entity_type: string; entity_id: number }[]).map((m) => `${m.entity_type}:${m.entity_id}`)
          : (this.photoIds as number[])
        return this.visible ? h('div', { class: 'dialog', 'data-name': name, 'data-ids': ids.join(',') }) : null
      },
    }),
  }
}
vi.mock('../PhotoAlbumDialog.vue', () => dialog('album', 'photoIds'))
vi.mock('../collections/AddToCollectionDialog.vue', () => dialog('file', 'members'))
vi.mock('../photobook/PhotoBookCreateDialog.vue', () => dialog('book', 'photoIds'))
vi.mock('../CollageDialog.vue', () => dialog('collage', 'photoIds'))
vi.mock('./AssistantPhotoViewer.vue', () => ({
  default: defineComponent({ props: { ids: Array, play: Boolean }, render() { return h('div', { class: 'viewer', 'data-ids': (this.ids as number[]).join(','), 'data-play': String(this.play) }) } }),
}))
const downloadPhotosZip = vi.hoisted(() => vi.fn())
vi.mock('../../api/collections', () => ({ downloadPhotosZip, MAX_DOWNLOAD_PHOTOS: 500 }))
const updatePhotoCuration = vi.hoisted(() => vi.fn())
vi.mock('../../api/photos', () => ({ updatePhotoCuration }))
const sharePhotos = vi.hoisted(() => vi.fn())
vi.mock('../../utils/sharePhotos', () => ({ sharePhotos }))

function mount(kind: 'photos' | 'documents', ids: number[]): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  createApp({ render: () => h(AssistantBlockActions, { kind, ids }) }).mount(el)
  return el
}

const keys = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.key)

beforeEach(() => {
  document.body.innerHTML = ''
  permissions.clear()
  push.mockReset()
  downloadPhotosZip.mockReset()
  updatePhotoCuration.mockReset()
  sharePhotos.mockReset()
})

describe('AssistantBlockActions', () => {
  it('offers every action for a few photos', async () => {
    permissions.add('photos.upload')
    permissions.add('photos.delete')
    const el = mount('photos', [3, 9, 27])
    expect(keys(el)).toEqual(['album', 'file', 'slideshow', 'download', 'share', 'gallery', 'photo-book', 'collage', 'favorite', 'hide'])
    expect(el.textContent).toContain('3 Fotos:')

    el.querySelector<HTMLButtonElement>('[data-key="album"]')!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.dialog[data-name="album"]')?.dataset.ids).toBe('3,9,27')

    el.querySelector<HTMLButtonElement>('[data-key="file"]')!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.dialog[data-name="file"]')?.dataset.ids).toBe('photo:3,photo:9,photo:27')

    el.querySelector<HTMLButtonElement>('[data-key="gallery"]')!.click()
    expect(push).toHaveBeenCalledWith({ name: 'fotos-gallery', query: { photoId: '3', ids: '3,9,27' } })
  })

  it('leaves out what the rights or the number of photos do not allow', () => {
    const el = mount('photos', Array.from({ length: 40 }, (_, i) => i + 1))
    expect(keys(el)).toEqual(['file', 'slideshow', 'download', 'share', 'gallery', 'photo-book'])
    expect(el.querySelector<HTMLButtonElement>('[data-key="share"]')!.textContent).toContain('höchstens 30')
  })

  it('plays the photos as a slideshow', async () => {
    const el = mount('photos', [3, 9])
    el.querySelector<HTMLButtonElement>('[data-key="slideshow"]')!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.viewer')?.dataset).toMatchObject({ ids: '3,9', play: 'true' })
  })

  it('downloads the photos as one ZIP', async () => {
    downloadPhotosZip.mockResolvedValueOnce(new File(['x'], 'Fotos (2).zip'))
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const el = mount('photos', [3, 9])
    el.querySelector<HTMLButtonElement>('[data-key="download"]')!.click()
    await vi.waitFor(() => expect(el.textContent).toContain('2 Fotos heruntergeladen.'))
    expect(downloadPhotosZip).toHaveBeenCalledWith([3, 9])
    expect(click).toHaveBeenCalledOnce()
    click.mockRestore()
  })

  it('shares the photos', async () => {
    sharePhotos.mockResolvedValueOnce({ shared: true, downloaded: false })
    const el = mount('photos', [3, 9])
    el.querySelector<HTMLButtonElement>('[data-key="share"]')!.click()
    await vi.waitFor(() => expect(sharePhotos).toHaveBeenCalledWith([3, 9]))
  })

  it('marks the photos as favourites one by one and stops at a failure', async () => {
    permissions.add('photos.delete')
    updatePhotoCuration.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('kaputt'))
    const el = mount('photos', [3, 9, 27])
    el.querySelector<HTMLButtonElement>('[data-key="favorite"]')!.click()
    await vi.waitFor(() => expect(el.textContent).toContain('Nach 1 von 3 abgebrochen: kaputt'))
    expect(updatePhotoCuration.mock.calls).toEqual([[3, 'favorite'], [9, 'favorite']])
  })

  it('files documents into the basket or a collection', async () => {
    const el = mount('documents', [5])
    expect(keys(el)).toEqual(['file'])
    expect(el.textContent).toContain('1 Dokument:')
    el.querySelector<HTMLButtonElement>('[data-key="file"]')!.click()
    await nextTick()
    expect(el.querySelector<HTMLElement>('.dialog[data-name="file"]')?.dataset.ids).toBe('document:5')
  })

  it('shows nothing without ids', () => {
    expect(mount('photos', []).querySelector('[data-testid="assistant-block-actions"]')).toBeNull()
  })
})
