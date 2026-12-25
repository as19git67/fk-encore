<script setup lang="ts">
/**
 * The full-screen view of the photos of an assistant answer: a tap on a
 * thumbnail opens it at that photo, "Diashow" opens it playing. The gallery's
 * own viewer (`FullscreenOverlay`), so keys, swipe, favourite, hide, share and
 * the slideshow work as everywhere else; only the list it walks is the answer's.
 *
 * The answer holds ids, the viewer needs whole photos: they are loaded in
 * small batches around the current one, never the whole list at once.
 */
import { computed, ref, watch } from 'vue'
import { getPhotoDetailsBatch, updatePhotoCuration, type CurationStatus, type Photo } from '../../api/photos'
import { useRouter } from 'vue-router'
import Button from 'primevue/button'
import { useAuthStore } from '../../stores/auth'
import { sharePhotos } from '../../utils/sharePhotos'
import { PHOTO_IDS_QUERY_KEY, pinnedPhotoIdsQuery } from '../../utils/photoIdsQuery'
import FullscreenOverlay from '../FullscreenOverlay.vue'

const props = withDefaults(defineProps<{
  /** The photos to walk, in order. */
  ids: number[]
  /** Where to start. */
  start?: number
  /** Start the slideshow at once. */
  play?: boolean
  /**
   * What the list already knows of its photos (id, file name, date): the
   * photo shows from its file at once, before its details have arrived.
   */
  seed?: Record<string, unknown>[]
}>(), { start: 0, play: false, seed: () => [] })

const emit = defineEmits<{
  close: []
  /** A photo's state changed here (favourite, hidden). */
  changed: [id: number, status: CurationStatus]
}>()

const auth = useAuthStore()
const router = useRouter()

/** The photo in the gallery, with the answer's photos as the grid. */
function openInGallery(id: number) {
  emit('close')
  void router.push({ name: 'fotos-gallery', query: { photoId: String(id), [PHOTO_IDS_QUERY_KEY]: pinnedPhotoIdsQuery(props.ids) } })
}
const canCurate = computed(() => auth.hasPermission('photos.delete'))

/** How many photos are loaded around the current one, each way. */
const AROUND = 10

const index = ref(Math.min(Math.max(props.start, 0), Math.max(props.ids.length - 1, 0)))
const loaded = ref(new Map<number, Photo>())
/** Being loaded, so a second call does not ask again. */
const missing = new Set<number>()
/** Not returned: deleted since, or not visible to this user. Skipped. */
const gone = new Set<number>()
const sharing = ref(false)

async function ensure(at: number): Promise<void> {
  const wanted = props.ids
    .slice(Math.max(0, at - AROUND), at + AROUND + 1)
    .filter((id) => !loaded.value.has(id) && !missing.has(id))
  if (!wanted.length) return
  for (const id of wanted) missing.add(id)
  try {
    const { photos } = await getPhotoDetailsBatch(wanted)
    const next = new Map(loaded.value)
    for (const p of photos) {
      next.set(p.id, p)
      missing.delete(p.id)
    }
    for (const id of wanted) if (!next.has(id)) { missing.delete(id); gone.add(id) }
    loaded.value = next
    skipGone()
  } catch {
    for (const id of wanted) missing.delete(id)
  }
}
watch(index, (at) => void ensure(at), { immediate: true })

/** On a photo that is gone, go on to the next one, else back; with none left, close. */
function skipGone() {
  if (!gone.has(props.ids[index.value]!)) return
  const after = props.ids.findIndex((id, i) => i > index.value && !gone.has(id))
  let before = index.value - 1
  while (before >= 0 && gone.has(props.ids[before]!)) before--
  if (after >= 0) index.value = after
  else if (before >= 0) index.value = before
  else emit('close')
}

/** A photo from the list's own row, until its details are loaded. Not curated: its state is not known yet. */
const seeded = computed(() => {
  const m = new Map<number, Photo>()
  for (const r of props.seed) {
    const id = Number(r.id)
    if (Number.isSafeInteger(id) && typeof r.filename === 'string' && r.filename) {
      m.set(id, { id, filename: r.filename, taken_at: (r.taken_at as string | null) ?? null, curation_status: 'visible' } as unknown as Photo)
    }
  }
  return m
})
function photoAt(at: number): Photo | null {
  const id = props.ids[at]
  if (id === undefined || gone.has(id)) return null
  return loaded.value.get(id) ?? seeded.value.get(id) ?? null
}
const photo = computed(() => photoAt(index.value))
const prev = computed(() => (index.value > 0 ? photoAt(index.value - 1) : null))
const next = computed(() => photoAt(index.value + 1))
/** Favourite and hide wait for the details: the seeded state is a guess. */
const known = computed(() => loaded.value.has(props.ids[index.value]!))

function go(step: number) {
  let to = index.value + step
  while (to >= 0 && to < props.ids.length && gone.has(props.ids[to]!)) to += step
  if (to >= 0 && to < props.ids.length) index.value = to
}

async function setStatus(id: number, status: CurationStatus) {
  const before = loaded.value.get(id)
  if (!before) return
  const put = (s: CurationStatus) => {
    const m = new Map(loaded.value)
    m.set(id, { ...before, curation_status: s })
    loaded.value = m
  }
  put(status)
  try {
    await updatePhotoCuration(id, status)
    emit('changed', id, status)
  } catch {
    put(before.curation_status)
  }
}

async function share(id: number) {
  if (sharing.value) return
  sharing.value = true
  try {
    await sharePhotos([id])
  } catch {
    // The share sheet says nothing went out; the photo stays on screen.
  } finally {
    sharing.value = false
  }
}
</script>

<template>
  <FullscreenOverlay
    v-if="photo"
    :photo="photo"
    :prev-photo="prev"
    :next-photo="next"
    :can-delete="canCurate && known"
    :show-details-button="false"
    :can-share="true"
    :sharing="sharing"
    :link-to="(id: number) => ({ name: 'fotos-gallery', query: { photoId: String(id) } })"
    :auto-advance-ms="5000"
    :start-playing="play"
    :current-index="index + 1"
    :total-count="ids.length"
    @close="emit('close')"
    @prev="go(-1)"
    @next="go(1)"
    @toggle-favorite="(id: number, s: CurationStatus) => setStatus(id, s === 'favorite' ? 'visible' : 'favorite')"
    @hide="(id: number) => setStatus(id, 'hidden')"
    @restore="(id: number) => setStatus(id, 'visible')"
    @share="share"
  >
    <template #actions-before>
      <Button
        icon="pi pi-images"
        rounded
        text
        severity="secondary"
        aria-label="In der Galerie öffnen"
        v-tooltip.top="'In der Galerie öffnen'"
        @click="openInGallery(photo.id)"
      />
    </template>
  </FullscreenOverlay>
</template>
