<script setup lang="ts">
/**
 * What the reader can do with the photos or documents of one answer, at once
 * and without a selection mode: the set the block stands for (the picks the
 * answer named, else every hit the tool returned) goes into an album, the
 * basket or a Sammelmappe, a photo book or a collage, or opens in the gallery
 * or the document list. The same dialogs the gallery and the document list
 * use; nothing here writes on its own.
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { downloadPhotosZip, MAX_DOWNLOAD_PHOTOS, type MemberRef } from '../../api/collections'
import { updatePhotoCuration, type CurationStatus } from '../../api/photos'
import { sharePhotos } from '../../utils/sharePhotos'
import { useAuthStore } from '../../stores/auth'
import { canCollage } from '../../utils/collageLayouts'
import { PHOTO_IDS_QUERY_KEY, MAX_PINNED_PHOTO_IDS, pinnedPhotoIdsQuery } from '../../utils/photoIdsQuery'
import ResponsiveToolbar, { type ToolbarItem } from '../ResponsiveToolbar.vue'
import AddToCollectionDialog from '../collections/AddToCollectionDialog.vue'
import PhotoAlbumDialog from '../PhotoAlbumDialog.vue'
import PhotoBookCreateDialog from '../photobook/PhotoBookCreateDialog.vue'
import CollageDialog from '../CollageDialog.vue'
import AssistantPhotoViewer from './AssistantPhotoViewer.vue'

const props = defineProps<{
  kind: 'photos' | 'documents'
  /** The ids the actions work on, in the order of the answer. */
  ids: number[]
}>()

const auth = useAuthStore()
const router = useRouter()

const count = computed(() => props.ids.length)
const albumOpen = ref(false)
const fileOpen = ref(false)
const bookOpen = ref(false)
const collageOpen = ref(false)
const slideshow = ref(false)
/** What the last action did, or why it failed; read out by screen readers. */
const status = ref('')
const busy = ref(false)

/** More photos than the share sheet takes at once: it loads every original in the browser. */
const MAX_SHARE_PHOTOS = 30

const members = computed<MemberRef[]>(() => props.ids.map((id) => ({
  entity_type: props.kind === 'photos' ? 'photo' as const : 'document' as const,
  entity_id: id,
})))

/** "20 Fotos" / "1 Dokument", for the titles of the actions. */
const what = computed(() => (props.kind === 'photos'
  ? `${count.value} ${count.value === 1 ? 'Foto' : 'Fotos'}`
  : `${count.value} ${count.value === 1 ? 'Dokument' : 'Dokumente'}`))

const items = computed<ToolbarItem[]>(() => {
  if (!count.value) return []
  const list: ToolbarItem[] = []
  // Quiet buttons: the answer and its photos are what the eye goes to.
  const out = { push: (i: ToolbarItem) => list.push({ severity: 'secondary', outlined: true, ...i }) }
  if (props.kind === 'photos') {
    if (auth.hasPermission('photos.upload')) {
      out.push({ key: 'album', label: 'Album', title: `${what.value} in ein neues oder bestehendes Album`, icon: 'pi pi-book', command: () => (albumOpen.value = true) })
    }
    out.push({ key: 'file', label: 'Ablegen', title: `${what.value} in den Basket oder eine Sammelmappe legen`, icon: 'pi pi-file-import', command: () => (fileOpen.value = true) })
    out.push({ key: 'slideshow', label: 'Diashow', title: `${what.value} als Diashow`, icon: 'pi pi-play', command: () => (slideshow.value = true) })
    out.push({
      key: 'download',
      label: 'Herunterladen',
      title: count.value > MAX_DOWNLOAD_PHOTOS ? `Die ersten ${MAX_DOWNLOAD_PHOTOS} als ZIP herunterladen` : `${what.value} als ZIP herunterladen`,
      icon: 'pi pi-download',
      disabled: busy.value,
      command: () => void download(),
    })
    out.push({
      key: 'share',
      title: count.value > MAX_SHARE_PHOTOS ? `Teilen geht mit höchstens ${MAX_SHARE_PHOTOS} Fotos` : `${what.value} teilen`,
      icon: 'pi pi-share-alt',
      menuOnly: true,
      disabled: busy.value || count.value > MAX_SHARE_PHOTOS,
      command: () => void share(),
    })
    out.push({ key: 'gallery', menuOnly: true, label: 'In der Galerie', title: count.value > MAX_PINNED_PHOTO_IDS ? `Die ersten ${MAX_PINNED_PHOTO_IDS} in der Galerie öffnen` : `${what.value} in der Galerie öffnen`, icon: 'pi pi-images', command: openGallery })
    out.push({ key: 'photo-book', title: `Fotobuch aus ${what.value} gestalten`, icon: 'pi pi-print', menuOnly: true, command: () => (bookOpen.value = true) })
    if (canCollage(count.value)) {
      out.push({ key: 'collage', title: 'Collage erstellen', icon: 'pi pi-th-large', menuOnly: true, command: () => (collageOpen.value = true) })
    }
    if (auth.hasPermission('photos.delete')) {
      out.push({ key: 'favorite', title: 'Als Favorit markieren', icon: 'pi pi-heart', menuOnly: true, disabled: busy.value, command: () => void curate('favorite') })
      out.push({ key: 'hide', title: 'Ausblenden', icon: 'pi pi-thumbs-down', menuOnly: true, disabled: busy.value, command: () => void curate('hidden') })
    }
  } else {
    out.push({ key: 'file', label: 'Ablegen', title: `${what.value} in den Basket oder eine Sammelmappe legen`, icon: 'pi pi-file-import', command: () => (fileOpen.value = true) })
  }
  return list
})

function save(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

async function download() {
  busy.value = true
  status.value = 'ZIP wird erstellt …'
  try {
    save(await downloadPhotosZip(props.ids))
    status.value = count.value > MAX_DOWNLOAD_PHOTOS ? `Die ersten ${MAX_DOWNLOAD_PHOTOS} Fotos heruntergeladen.` : `${what.value} heruntergeladen.`
  } catch (err) {
    status.value = `Herunterladen fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    busy.value = false
  }
}

async function share() {
  busy.value = true
  status.value = ''
  try {
    await sharePhotos(props.ids)
  } catch (err) {
    status.value = `Teilen fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    busy.value = false
  }
}

/** Favourite or hide, one photo after another like the gallery's selection bar; stops at the first failure. */
async function curate(target: CurationStatus) {
  busy.value = true
  const verb = target === 'favorite' ? 'als Favorit markiert' : 'ausgeblendet'
  let done = 0
  try {
    for (const id of props.ids) {
      status.value = `${done} von ${count.value} ${verb} …`
      await updatePhotoCuration(id, target)
      done++
    }
    status.value = `${what.value} ${verb}.`
  } catch (err) {
    status.value = `Nach ${done} von ${count.value} abgebrochen: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    busy.value = false
  }
}

function openGallery() {
  void router.push({
    name: 'fotos-gallery',
    query: { photoId: String(props.ids[0]), [PHOTO_IDS_QUERY_KEY]: pinnedPhotoIdsQuery(props.ids) },
  })
}
</script>

<template>
  <div v-if="items.length" class="block-actions" data-testid="assistant-block-actions">
    <span class="block-actions-what">{{ what }}:</span>
    <ResponsiveToolbar :items="items" />
    <p v-if="status" class="block-actions-status" role="status">{{ status }}</p>

    <PhotoAlbumDialog v-if="kind === 'photos'" v-model:visible="albumOpen" :photo-ids="ids" />
    <AddToCollectionDialog v-model:visible="fileOpen" :members="members" />
    <PhotoBookCreateDialog v-if="kind === 'photos'" v-model:visible="bookOpen" :photo-ids="ids" />
    <AssistantPhotoViewer v-if="kind === 'photos' && slideshow" :ids="ids" play @close="slideshow = false" />
    <CollageDialog v-if="kind === 'photos' && canCollage(count)" v-model:visible="collageOpen" :photo-ids="ids" />
  </div>
</template>

<style scoped>
.block-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-top: 1px solid var(--p-content-border-color);
  min-width: 0;
}

.block-actions-what {
  flex: none;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.block-actions-status {
  flex-basis: 100%;
  margin: 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.block-actions > :deep(*:nth-child(2)) {
  flex: 1;
  min-width: 0;
}
</style>
