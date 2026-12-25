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
import type { MemberRef } from '../../api/collections'
import { useAuthStore } from '../../stores/auth'
import { canCollage } from '../../utils/collageLayouts'
import { PHOTO_IDS_QUERY_KEY, MAX_PINNED_PHOTO_IDS, pinnedPhotoIdsQuery } from '../../utils/photoIdsQuery'
import ResponsiveToolbar, { type ToolbarItem } from '../ResponsiveToolbar.vue'
import AddToCollectionDialog from '../collections/AddToCollectionDialog.vue'
import PhotoAlbumDialog from '../PhotoAlbumDialog.vue'
import PhotoBookCreateDialog from '../photobook/PhotoBookCreateDialog.vue'
import CollageDialog from '../CollageDialog.vue'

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
  const out: ToolbarItem[] = []
  if (props.kind === 'photos') {
    if (auth.hasPermission('photos.upload')) {
      out.push({ key: 'album', label: 'Album', title: `${what.value} in ein neues oder bestehendes Album`, icon: 'pi pi-book', command: () => (albumOpen.value = true) })
    }
    out.push({ key: 'file', label: 'Ablegen', title: `${what.value} in den Basket oder eine Sammelmappe legen`, icon: 'pi pi-file-import', command: () => (fileOpen.value = true) })
    out.push({ key: 'gallery', label: 'In der Galerie', title: count.value > MAX_PINNED_PHOTO_IDS ? `Die ersten ${MAX_PINNED_PHOTO_IDS} in der Galerie öffnen` : `${what.value} in der Galerie öffnen`, icon: 'pi pi-images', command: openGallery })
    out.push({ key: 'photo-book', title: `Fotobuch aus ${what.value} gestalten`, icon: 'pi pi-print', menuOnly: true, command: () => (bookOpen.value = true) })
    if (canCollage(count.value)) {
      out.push({ key: 'collage', title: 'Collage erstellen', icon: 'pi pi-th-large', menuOnly: true, command: () => (collageOpen.value = true) })
    }
  } else {
    out.push({ key: 'file', label: 'Ablegen', title: `${what.value} in den Basket oder eine Sammelmappe legen`, icon: 'pi pi-file-import', command: () => (fileOpen.value = true) })
  }
  return out
})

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

    <PhotoAlbumDialog v-if="kind === 'photos'" v-model:visible="albumOpen" :photo-ids="ids" />
    <AddToCollectionDialog v-model:visible="fileOpen" :members="members" />
    <PhotoBookCreateDialog v-if="kind === 'photos'" v-model:visible="bookOpen" :photo-ids="ids" />
    <CollageDialog v-if="kind === 'photos' && canCollage(count)" v-model:visible="collageOpen" :photo-ids="ids" />
  </div>
</template>

<style scoped>
.block-actions {
  display: flex;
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

.block-actions > :deep(*:nth-child(2)) {
  flex: 1;
  min-width: 0;
}
</style>
