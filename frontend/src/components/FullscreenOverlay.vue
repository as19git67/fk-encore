<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, useSlots } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import Button from 'primevue/button'
import Select from 'primevue/select'
import Menu from 'primevue/menu'
import HeicImage from './HeicImage.vue'
import PhotoTransformEditor from './PhotoTransformEditor.vue'
import PhotoTextLayer from './PhotoTextLayer.vue'
import { useFocusTrap } from '../composables/useFocusTrap'
import { useShareLink } from '../composables/useShareLink'
import { getPhotoOcrCached } from '../composables/usePhotoMetaCache'
import type { ViewTransform } from '../utils/ocrLayout'
import { getPhotoUrl, type Photo, type CurationStatus, type PhotoLinkVisibility, type PhotoOcrBlock } from '../api/photos'
import {
  isVisibleViaLink,
  nextLinkVisibility,
  linkVisibilityIcon as iconForLinkVisibility,
  linkVisibilityTooltip as tooltipForLinkVisibility,
} from '../utils/linkVisibility'
import { useUserPhotoTransform, invalidateUserTransform } from '../composables/useUserPhotoTransform'
import { photoThumbnailSrc } from '../composables/useTransformedPhotosIndex'
import { useAuthStore } from '../stores/auth'
import type { GalleryGridGroup } from '../api/gallery'
import { formatPhotoDateCompact, formatLocationLabel, toLocalIsoDate } from '../utils/dateFormat'
import { hasActiveTextSelection, isFullscreenInteractiveTarget, isFullscreenToolbarTarget } from '../utils/fullscreenInteractive'
import { sideLabel } from '../utils/orientationVariants'
import {
  shouldArmSlideshow,
  slideshowReachedEnd,
  isDayChange,
  shouldShowCaption,
  mouseReallyMoved,
  MOUSE_REST_MS,
  type SlideshowState,
} from '../utils/slideshow'
import { useScreenWakeLock } from '../composables/useScreenWakeLock'
import {
  SLIDESHOW_INTERVAL_OPTIONS_MS,
  loadSlideshowIntervalMs,
  saveSlideshowIntervalMs,
  formatSlideshowIntervalLabel,
  hasSeenSlideshowLongPressHint,
  markSlideshowLongPressHintSeen,
  DEFAULT_SLIDESHOW_INTERVAL_MS,
} from '../utils/slideshowInterval'

const props = withDefaults(defineProps<{
  photo: Photo
  prevPhoto: Photo | null
  nextPhoto: Photo | null
  canDelete?: boolean
  /** Control visibility of the details (ⓘ) button. Default: true. */
  showDetailsButton?: boolean
  /**
   * Offer the share button for the photo on screen (#1048). Off by default:
   * the guest view of a shared album has no session to fetch originals with,
   * so only the signed-in views turn it on.
   */
  canShare?: boolean
  /** True while the host is fetching/handing over the photo. */
  sharing?: boolean
  /**
   * Route of this photo's internal link ("Link teilen"): the gallery or the
   * album with `?photoId=`. The link opens the app for another signed-in
   * user; nothing is made public. Absent, the button is not shown (the guest
   * view of a shared album has no in-app route to offer).
   */
  linkTo?: ((id: number) => RouteLocationRaw) | null
  /**
   * Offer the selectable text layer (#1029): recognised text laid over the
   * photo, with a text-mode toggle and copy-all in the toolbar. Off by
   * default — the guest view of a shared album has no session to load the
   * recognition result with, so only the signed-in views turn it on.
   */
  textLayer?: boolean
  /** When true the details icon switches to a close icon (✕). Default: false. */
  detailsActive?: boolean
  /**
   * When true, briefly slide in a date banner whenever navigation crosses
   * into a different day (e.g. the map slideshow running through a whole
   * trip), so the day change is recognisable. Default: false.
   */
  markDayChanges?: boolean
  /** 1-based index of the current photo in the navigated set. When
   *  provided together with `totalCount > 0`, the overlay renders an
   *  "X / N" pill between the prev/next nav buttons. */
  currentIndex?: number
  totalCount?: number
  /**
   * Similar-photo-group context for the currently shown photo, when
   * the photo is part of a group. Drives the `+N`-marker that tells
   * the user that more siblings exist and offers a one-click jump
   * to the review dialog (Track I, see documentation/ai-auto-pick.md).
   * Null/undefined → no marker rendered.
   */
  group?: GalleryGridGroup | null
  /** Optional slot content rendered inside the fullscreen image (e.g. face box) */
  /**
   * The other side of the current photo's portrait/landscape format group
   * (documentation/plans/orientierungs-varianten.md), when there is one. Shows the
   * "Querformat" / "Hochformat" button (`R`) and preloads that image so the
   * switch is instant. The host swaps the two on `toggle-variant`.
   */
  variantPhoto?: Photo | null
  /**
   * When > 0, the slideshow is available (play/pause button + `S` shortcut).
   * The value is the *default* interval; the actual gap between photos is the
   * user's per-browser setting, adjustable via the toolbar interval button
   * (see utils/slideshowInterval). 0 (default) disables the slideshow.
   */
  autoAdvanceMs?: number
  /**
   * Start the slideshow as soon as the overlay opens ("Diashow" on a set of
   * photos); needs `autoAdvanceMs` > 0. Without it the user presses play.
   */
  startPlaying?: boolean
}>(), {
  // Vue 3 coerces a Boolean prop that the parent didn't pass to `false`
  // (NOT `undefined`), which collapses `props.showDetailsButton !== false`
  // — so an unbound `showDetailsButton` would silently hide the ⓘ button
  // and mute the I keyboard shortcut. Defaulting to `true` here makes the
  // useful behaviour the default; callers wanting the icon hidden still
  // pass `:show-details-button="false"` explicitly.
  showDetailsButton: true,
  autoAdvanceMs: 0,
  startPlaying: false,
  currentIndex: 0,
  totalCount: 0,
  markDayChanges: false,
  variantPhoto: null,
})

// "Link teilen": share sheet on mobile, clipboard (check-mark feedback) else.
const { copied: linkCopied, shareLink } = useShareLink()
function sharePhotoLink() {
  const to = props.linkTo?.(props.photo.id)
  if (to) void shareLink(to, 'Foto')
}

// "Foto teilen" or "Link teilen" (#1048): both behind one button.
const shareMenu = ref<{ toggle: (e: Event) => void } | null>(null)
const shareButtonLabel = computed(() => {
  if (linkCopied.value) return 'Link kopiert'
  if (props.canShare && props.linkTo) return 'Teilen'
  return props.canShare ? 'Foto teilen' : 'Link teilen'
})
const shareMenuItems = computed(() => [
  { label: 'Foto teilen', icon: 'pi pi-image', command: () => emit('share', props.photo.id) },
  { label: 'Link teilen', icon: 'pi pi-link', command: sharePhotoLink },
])
function onShareClick(event: Event) {
  if (props.canShare && props.linkTo) shareMenu.value?.toggle(event)
  else if (props.canShare) emit('share', props.photo.id)
  else sharePhotoLink()
}

/** Label of the side the `R` button switches to. */
const variantLabel = computed(() => {
  const o = props.variantPhoto?.orientation
  return o === 'portrait' || o === 'landscape' ? sideLabel(o) : 'Andere Seite'
})

const showCounter = computed(() => props.totalCount > 0 && props.currentIndex > 0)

const slots = useSlots()
const hasActionBar = computed(() => {
  if (slots['actions'] || slots['actions-before']) return true
  if (props.showDetailsButton !== false) return true
  if (props.canDelete) return true
  if (props.canShare) return true
  if (props.linkTo) return true
  if (props.variantPhoto) return true
  if (props.textLayer) return true
  if (canEditTransform.value) return true
  if (canSlideshow.value) return true
  return fullscreenSupported.value
})

// ── Split-detail layout (Track AF / #434) ───────────────────────────────────
// The details never overlay the photo. Whenever a details panel is provided
// and toggled open we split the screen — in every orientation and on every
// device, no desktop/phone distinction:
//   • portrait  → photo on the upper half (object-fit: contain) with the
//                 metadata flowing below it; the whole pane scrolls as one.
//   • landscape → photo on the left, metadata on the right (width capped at
//                 ~an iPhone 16 Pro screen) scrolling independently.
// Portrait vs. landscape is handled entirely in CSS via the size-independent
// `(orientation: …)` media query, so no JS viewport tracking is needed.
const hasDetailsSlot = computed(() => Boolean(slots['details-flyout']))
const splitMode = computed(() => props.detailsActive && hasDetailsSlot.value)

// Touch navigation inside the split photo pane. A horizontal swipe or a tap
// on the left/right half of the image navigates to the prev/next photo;
// vertical gestures fall through so the pane keeps scrolling natively.
const photoTouchStartX = ref(0)
const photoTouchStartY = ref(0)

function handlePhotoTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1) return
  photoTouchStartX.value = e.touches[0]!.clientX
  photoTouchStartY.value = e.touches[0]!.clientY
}

function handlePhotoTouchEnd(e: TouchEvent) {
  if (!e.changedTouches.length) return
  // Text mode (#1029): a double-tap selects a word and dragging a selection
  // handle looks exactly like a swipe — never navigate from a gesture here.
  if (textMode.value) return
  const t = e.changedTouches[0]!
  const dx = t.clientX - photoTouchStartX.value
  const dy = t.clientY - photoTouchStartY.value
  const movement = Math.hypot(dx, dy)

  // Tap (no real movement): use the half of the photo pane the user
  // touched — left half = previous, right half = next.
  if (movement < 10) {
    // Suppress the synthetic click the browser fires for this tap so the
    // pane's @click handler (for mouse users) doesn't navigate twice.
    suppressNextClickUntil = performance.now() + 500
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    if (t.clientX < rect.left + rect.width / 2) {
      if (props.prevPhoto) emit('prev')
    } else {
      if (props.nextPhoto) emit('next')
    }
    return
  }

  // Horizontal-dominant swipe of at least 40 px → prev/next.
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 40) {
    if (dx > 0 && props.prevPhoto) emit('prev')
    else if (dx < 0 && props.nextPhoto) emit('next')
  }
}

// Mouse click on the split photo pane (desktop): navigate by the touched
// half, mirroring the touch behaviour. Touch taps are filtered out via the
// suppression window set in handlePhotoTouchEnd.
function handlePhotoClick(e: MouseEvent) {
  if (performance.now() < suppressNextClickUntil) return
  if (textMode.value) return
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  if (e.clientX < rect.left + rect.width / 2) {
    if (props.prevPhoto) emit('prev')
  } else {
    if (props.nextPhoto) emit('next')
  }
}

const emit = defineEmits<{
  'close': []
  'prev': []
  'next': []
  'toggle-favorite': [id: number, status: CurationStatus]
  'hide': [id: number]
  'restore': [id: number]
  'show-details': []
  'toggle-cover': [id: number]
  /** Requested public-link visibility for the current photo (see utils/linkVisibility). */
  'toggle-link-visibility': [id: number, visibility: PhotoLinkVisibility]
  /** Share the photo on screen — the host owns the actual share/download. */
  'share': [id: number]
  /** Fired when the user clicks the +N marker → parent opens review. */
  'open-group-review': []
  /** Switch to the other side of the format group (button or `R`). */
  'toggle-variant': []
  /** Fired once the current photo's image is actually decoded on screen, so
   *  the host can warm neighbour metadata without competing with the image. */
  'current-loaded': [id: number]
}>()

// ── Public-link visibility ──────────────────────────────────────────────
// The overlay only reports the intent; the host owns the API call and the
// grid/entry refresh, exactly as it does for favourite and hide.
const shownViaLink = computed(() => isVisibleViaLink(props.photo))
const linkVisibilityIcon = computed(() => iconForLinkVisibility(props.photo))
const linkVisibilityTooltip = computed(() => tooltipForLinkVisibility(props.photo))
function emitLinkVisibility() {
  emit('toggle-link-visibility', props.photo.id, nextLinkVisibility(props.photo))
}

// Per-user photo recipe — applies the caller's exposure/contrast/gamma
// to the fullscreen image via CSS filter. Crop is NOT applied here for
// the same layout-coupling reasons as in the sidebar preview; the full
// transformed render is available via /photos/:id/render?v=user for
// download / share workflows.
const currentPhotoId = computed(() => props.photo?.id ?? null)
const {
  recipe: userRecipe,
  cssFilter: userPhotoFilter,
  svgFilterMarkup: userSvgMarkup,
  buildRenderedUrl: buildUserRenderedUrl,
} = useUserPhotoTransform(currentPhotoId)

// When the user has a saved recipe, route the visible image through the
// server-render so the crop is reflected. Face-box overlays in the
// <slot/> still draw against image-natural coords and will appear
// misaligned over a cropped view — accepted trade-off; face tagging
// typically precedes cropping, and the user can clear their crop to
// restore the original face-box layout.
const fsImageSrc = computed(() => {
  // No width param → full-resolution rendered image. The server caches
  // it on first request; subsequent loads hit the cache.
  return buildUserRenderedUrl() ?? getPhotoUrl(props.photo.filename)
})

const fsImageStyle = computed(() =>
  userRecipe.value || !userPhotoFilter.value
    ? undefined
    : { filter: userPhotoFilter.value },
)

// Prev / next prefetch URLs. Pick the right one per-neighbour so the
// neighbour's rendered version is warm by the time the user navigates
// to it. Imports `photoThumbnailSrc` from the shared composable.
function neighbourPreloadSrc(p: Photo): string {
  return photoThumbnailSrc({
    photoId: p.id,
    filename: p.filename,
    userId: auth.user?.id,
  })
}

// Editor trigger — accessible from inside the fullscreen view too, not
// just from the desktop sidebar's quick-actions row.
const auth = useAuthStore()
const canEditTransform = computed(() => auth.hasPermission('photos.upload'))
const transformEditorVisible = ref(false)
function onTransformSaved() {
  invalidateUserTransform(props.photo.id)
}

// ── Text in the photo (#1029, stage 5) ───────────────────────────────────
// The recognition result is loaded per photo through the shared meta cache
// (the sidebar reads the same entry, so opening details costs no second
// request). Text mode is a per-session toggle that outlives navigation: who
// turns it on for one sign wants it on for the next.
const ocrBlocks = ref<PhotoOcrBlock[]>([])
let ocrToken = 0
watch(() => [props.textLayer, props.photo.id] as const, async ([enabled, id]) => {
  const token = ++ocrToken
  ocrBlocks.value = []
  if (!enabled || !id) return
  try {
    const ocr = await getPhotoOcrCached(id)
    if (token !== ocrToken) return
    ocrBlocks.value = ocr?.blocks ?? []
  } catch {
    if (token === ocrToken) ocrBlocks.value = []
  }
}, { immediate: true })

const hasTextLayer = computed(() => props.textLayer === true && ocrBlocks.value.length > 0)
const textMode = ref(false)
const textLayerRef = ref<InstanceType<typeof PhotoTextLayer> | null>(null)

/**
 * What the image on screen was rendered with. With a saved recipe the server
 * shows crop-then-rotation of the original, and the text — stored against
 * the original — has to follow it; without one the layer maps 1:1.
 */
const textLayerView = computed<ViewTransform | null>(() => {
  const r = userRecipe.value
  if (!r) return null
  return { crop: r.crop ?? null, rotation: r.rotation ?? 0 }
})

function toggleTextMode() {
  if (!hasTextLayer.value) return
  textMode.value = !textMode.value
  if (!textMode.value) window.getSelection?.()?.removeAllRanges()
}

const textCopied = ref(false)
let textCopiedTimer: ReturnType<typeof setTimeout> | null = null
async function copyAllText() {
  const text = textLayerRef.value?.fullText ?? ocrBlocks.value.map(b => b.text).join('\n')
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    textCopied.value = true
    if (textCopiedTimer) clearTimeout(textCopiedTimer)
    textCopiedTimer = setTimeout(() => { textCopied.value = false }, 2000)
  } catch (err) {
    console.error('Failed to copy recognised text:', err)
  }
}

// Track-I marker semantics — mirrors VirtualGallery's badge logic. No
// confidence level hides siblings anymore (see
// documentation/auto-pick-face-relevance.md §6), so the badge is always just a
// prominent marker, never a claim that something is hidden.
const groupBadgeTitle = computed(() => {
  const g = props.group
  if (!g) return ''
  if (g.ai_confidence === 'high') return 'KI-Vorschlag mit hoher Sicherheit – bitte prüfen'
  if (g.ai_confidence === 'medium') return 'KI-Vorschlag mit mittlerer Sicherheit – bitte prüfen'
  if (g.ai_confidence === 'low') return 'KI-Vorschlag mit niedriger Sicherheit'
  return `${g.member_count} ähnliche Fotos`
})

// ── Preload erst nach Laden des aktuellen Bildes ────────────────────────────
const currentLoaded = ref(false)
const zoomWrapperRef = ref<HTMLElement | null>(null)

// Reveal the photo only once the NEW image is actually decoded.
//
// The `<img>` keeps displaying the *previous* photo until the new bytes
// arrive. A blind timer used to flip `currentLoaded` after a fixed grace
// period regardless — on slow transfers that fired before the new image
// loaded, so the wrapper faded back in showing the OLD image dimmed and
// then swapped to the new one (the "halb wieder erscheinen" glitch).
//
// Instead we poll the real <img>.complete state: this reveals the moment
// the new image is genuinely ready, never shows stale content, and still
// covers the cached-image race / occasionally-missed `load` event the old
// fallback was written for (those resolve on the first poll). A genuinely
// slow load just keeps the spinner up until the bytes arrive — which is
// the desired behaviour.
const LOAD_POLL_MS = 150
let loadPollTimer: ReturnType<typeof setTimeout> | null = null
function clearLoadFallback() {
  if (loadPollTimer !== null) { clearTimeout(loadPollTimer); loadPollTimer = null }
}
function mainImageDecoded(): boolean {
  const img = zoomWrapperRef.value?.querySelector('img')
  return !!img && img.complete && img.naturalWidth > 0
}
function armLoadFallback() {
  clearLoadFallback()
  const poll = () => {
    if (mainImageDecoded()) {
      loadPollTimer = null
      currentLoaded.value = true
      return
    }
    loadPollTimer = setTimeout(poll, LOAD_POLL_MS)
  }
  loadPollTimer = setTimeout(poll, LOAD_POLL_MS)
}

watch(() => props.photo.id, () => {
  currentLoaded.value = false
  armLoadFallback()
})
onMounted(armLoadFallback)
onUnmounted(clearLoadFallback)

function onCurrentImageLoad() {
  clearLoadFallback()
  currentLoaded.value = true
}

function onCurrentImageError() {
  // Stop waiting on a failed image so the overlay reveals whatever the
  // <img> ended up with instead of hanging on the spinner forever.
  clearLoadFallback()
  currentLoaded.value = true
}

// ── Pinch-to-zoom & Touch-Swipe ─────────────────────────────────────────────
const zoomLevel = ref(1)
const panX = ref(0)
const panY = ref(0)

const zoomTransformStyle = computed(() => {
  if (zoomLevel.value === 1 && panX.value === 0 && panY.value === 0) return {}
  return {
    transform: `translate(${panX.value}px, ${panY.value}px) scale(${zoomLevel.value})`,
  }
})

// State for swipe (1-finger)
const touchStartX = ref(0)
const touchStartY = ref(0)
const panStartX = ref(0)
const panStartY = ref(0)

// State for pinch (2-finger)
let pinchStartDist = 0
let pinchStartZoom = 1
let pinchStartCenterX = 0
let pinchStartCenterY = 0
let pinchStartPanX = 0
let pinchStartPanY = 0
let elemCenterX = 0
let elemCenterY = 0

// Double-tap to reset zoom
let lastTapTime = 0
let lastTapX = 0
let lastTapY = 0

function getDist(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY)
}

function getMid(t1: Touch, t2: Touch): { x: number; y: number } {
  return { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 }
}

function resetZoom() {
  zoomLevel.value = 1
  panX.value = 0
  panY.value = 0
}

// When the photo changes, reset zoom to show the full image.
watch(() => props.photo.id, resetZoom)

const contentRef = ref<HTMLElement | null>(null)

function handleTouchStart(e: TouchEvent) {
  // In split mode the photo lives in its own pane and the panes scroll
  // natively — don't engage swipe-nav / pinch-zoom on the photo.
  if (splitMode.value) return
  if (e.touches.length === 1) {
    const t = e.touches[0]!
    touchStartX.value = t.clientX
    touchStartY.value = t.clientY
    panStartX.value = panX.value
    panStartY.value = panY.value

    // Double-tap to reset zoom. Not in text mode (#1029), where a double-tap
    // is the browser's "select this word" gesture on the text layer.
    const now = Date.now()
    const dx = t.clientX - lastTapX
    const dy = t.clientY - lastTapY
    if (textMode.value) {
      lastTapTime = 0
    } else if (now - lastTapTime < 300 && Math.hypot(dx, dy) < 40) {
      resetZoom()
      lastTapTime = 0
    } else {
      lastTapTime = now
      lastTapX = t.clientX
      lastTapY = t.clientY
    }
  } else if (e.touches.length === 2) {
    const t1 = e.touches[0]!
    const t2 = e.touches[1]!
    pinchStartDist = getDist(t1, t2)
    pinchStartZoom = zoomLevel.value
    pinchStartPanX = panX.value
    pinchStartPanY = panY.value
    const mid = getMid(t1, t2)
    pinchStartCenterX = mid.x
    pinchStartCenterY = mid.y

    // Compute element center for correct scale origin math
    const rect = contentRef.value?.getBoundingClientRect()
    elemCenterX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
    elemCenterY = rect ? rect.top + rect.height / 2 : window.innerHeight / 2
  }
}

function handleTouchMove(e: TouchEvent) {
  // Let native scrolling run inside the split panes (don't preventDefault).
  if (splitMode.value) return
  // Don't hijack gestures that started on an interactive control (toolbar
  // buttons, action bar, group badge). preventDefault() below cancels the
  // synthetic click, which made those buttons need a second or third tap —
  // most visibly in landscape, where the bars sit over the photo pane and the
  // tiniest finger movement during a tap reaches this handler.
  if (isFullscreenInteractiveTarget(e.target)) return
  // Text mode (#1029): while a selection exists, a one-finger drag is the
  // user moving a selection handle. The browser reports it on whatever sits
  // under the finger (usually the photo, not a text line), and preventDefault
  // would cancel the native handle drag — so leave it entirely to the browser.
  if (textMode.value && e.touches.length === 1 && hasActiveTextSelection()) return
  // Always prevent default so iOS Safari doesn't re-acquire the gesture.
  // The listener is registered { passive: false } so this call is permitted.
  // Without it, a 1-finger swipe at zoom=1 fires touchcancel instead of touchend.
  e.preventDefault()
  if (e.touches.length === 2) {
    const t1 = e.touches[0]!
    const t2 = e.touches[1]!
    const currentDist = getDist(t1, t2)
    const mid = getMid(t1, t2)

    const newZoom = Math.min(5, Math.max(1, pinchStartZoom * (currentDist / pinchStartDist)))
    zoomLevel.value = newZoom

    // Keep the pinch centre fixed: derive the pan that achieves this.
    // With transform translate(px,py) scale(z) and transformOrigin: center:
    //   screenPos = elemCenter + (localPos * z) + (px, py)
    // localPos of the initial pinch centre (accounting for the pan at pinch start):
    //   localPinchX = (pinchStartCenterX - elemCenterX - pinchStartPanX) / pinchStartZoom
    const localPinchX = (pinchStartCenterX - elemCenterX - pinchStartPanX) / pinchStartZoom
    const localPinchY = (pinchStartCenterY - elemCenterY - pinchStartPanY) / pinchStartZoom

    // New pan to make that local point appear at the current midpoint:
    panX.value = mid.x - elemCenterX - localPinchX * newZoom
    panY.value = mid.y - elemCenterY - localPinchY * newZoom
  } else if (e.touches.length === 1 && zoomLevel.value > 1) {
    // Pan when zoomed in
    const dx = e.touches[0]!.clientX - touchStartX.value
    const dy = e.touches[0]!.clientY - touchStartY.value
    panX.value = panStartX.value + dx
    panY.value = panStartY.value + dy
  }
}

function handleTouchEnd(e: TouchEvent) {
  if (splitMode.value) return
  // Don't swipe / tap-navigate between photos when zoomed in
  if (zoomLevel.value > 1) return
  if (!e.changedTouches.length) return
  // Text mode (#1029): taps select / deselect words and a selection-handle
  // drag is indistinguishable from a swipe — gestures never navigate here.
  // The arrow keys and the on-screen prev/next buttons still do.
  if (textMode.value) return

  const touch = e.changedTouches[0]!
  const dx = touch.clientX - touchStartX.value
  const dy = touch.clientY - touchStartY.value
  const movement = Math.hypot(dx, dy)

  // Tap (essentially no movement): treat the side of the screen as a
  // direction — left half = previous, right half = next. Skips the
  // emit when the target is interactive (button / link / topbar) so
  // toolbar taps don't double up as navigation.
  if (movement < 10) {
    if (isFullscreenInteractiveTarget(e.target)) return
    if (touch.clientX < window.innerWidth / 2) {
      if (props.prevPhoto) emit('prev')
    } else {
      if (props.nextPhoto) emit('next')
    }
    // Suppress the synthetic click event the browser is about to fire
    // for the same gesture — otherwise the click handler below would
    // advance the photo twice.
    suppressNextClickUntil = performance.now() + 500
    return
  }

  // Swipe: keep horizontal-dominant gestures with at least 40 px of
  // travel as the explicit prev/next signal — unless it started on an
  // interactive control, which owns its own drag semantics.
  if (isFullscreenInteractiveTarget(e.target)) return
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 40) {
    if (dx > 0 && props.prevPhoto) emit('prev')
    else if (dx < 0 && props.nextPhoto) emit('next')
  }
}

let suppressNextClickUntil = 0

function handleContentClick(e: MouseEvent) {
  if (splitMode.value) return
  if (zoomLevel.value > 1) return
  if (performance.now() < suppressNextClickUntil) return
  // Text mode (#1029): a mouse drag that selects text and ends on the photo
  // still fires a click on the common ancestor — that must not navigate,
  // and neither should the click that clears the selection afterwards.
  if (textMode.value) return
  // Skip the navigation when the click landed on an interactive
  // element — its own @click handler should take precedence.
  if (isFullscreenInteractiveTarget(e.target)) return
  if (e.clientX < window.innerWidth / 2) {
    if (props.prevPhoto) emit('prev')
  } else {
    if (props.nextPhoto) emit('next')
  }
}

function handleTouchCancel() {
  // Reset pinch state; keep whatever zoom the user had reached
  pinchStartDist = 0
}

// Attach touchmove with passive:false so preventDefault() works in iOS Safari.
onMounted(() => {
  document.body.style.overflow = 'hidden'
  const el = contentRef.value
  if (el) {
    el.addEventListener('touchmove', handleTouchMove, { passive: false })
  }
})
onUnmounted(() => {
  document.body.style.overflow = ''
  const el = contentRef.value
  if (el) {
    el.removeEventListener('touchmove', handleTouchMove)
  }
})

// ── Keyboard navigation ─────────────────────────────────────────────────────
function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Escape') {
    e.stopImmediatePropagation()
    e.preventDefault()
    if (e.key === 'ArrowLeft' && props.prevPhoto) emit('prev')
    else if (e.key === 'ArrowRight' && props.nextPhoto) emit('next')
    else if (e.key === 'Escape') {
      // Real-fullscreen exit fires its own keydown on some browsers; the
      // fullscreenchange handler set a short suppression window for that.
      if (performance.now() < suppressEscUntil) return
      // Close the details flyout first if it is open; otherwise close the
      // whole fullscreen overlay.
      if (props.detailsActive) emit('show-details')
      else void closeOverlay()
    }
  } else if (e.key === 'f' || e.key === 'F') {
    // Skip the hotkey while typing in an input (e.g. description textarea).
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    emit('toggle-favorite', props.photo.id, props.photo.curation_status)
  } else if (e.key === 'x' || e.key === 'X') {
    if (!props.canDelete) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    if (props.photo.curation_status === 'hidden') emit('restore', props.photo.id)
    else emit('hide', props.photo.id)
  } else if (e.key === 'i' || e.key === 'I') {
    if (props.showDetailsButton === false) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    emit('show-details')
  } else if (e.key === 'l' || e.key === 'L') {
    if (!props.canDelete || props.photo.link_visibility === undefined) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    emitLinkVisibility()
  } else if (e.key === 'c' || e.key === 'C') {
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    emit('toggle-cover', props.photo.id)
  } else if (e.key === 't' || e.key === 'T') {
    if (!hasTextLayer.value) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    toggleTextMode()
  } else if (e.key === 's' || e.key === 'S') {
    // Start / pause the slideshow (only where one is available).
    if (!canSlideshow.value) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    togglePlay()
  } else if (e.key === 'r' || e.key === 'R') {
    // Other side of the format group (portrait ↔ landscape).
    if (!props.variantPhoto) return
    const tag = (document.activeElement as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.stopImmediatePropagation()
    e.preventDefault()
    emit('toggle-variant')
  }
}
onMounted(() => window.addEventListener('keydown', handleKeydown, true))
onUnmounted(() => window.removeEventListener('keydown', handleKeydown, true))

// ── Slideshow (play / pause) ────────────────────────────────────────────────
// The slideshow never auto-starts. The user toggles it with the toolbar
// play/pause button (shown whenever `autoAdvanceMs` > 0). While `playing`, the
// overlay emits `next` every `autoAdvanceMs`; any pointer or keyboard
// interaction resets the interval (so it advances once the user is idle
// again), and it stops automatically once the last photo is reached.
let idleTimer: ReturnType<typeof setTimeout> | null = null
const playing = ref(false)
/** True when the slideshow can be offered at all (caller enabled it). */
const canSlideshow = computed(() => (props.autoAdvanceMs ?? 0) > 0)
/** True while a slideshow is actually running — the details flyout is rendered
 *  read-only in this state (editing resumes once the user pauses). */
const slideshowActive = computed(() => canSlideshow.value && playing.value)
// User-specific interval between photos (localStorage, default 5 s). The
// `autoAdvanceMs` prop only switches the slideshow on; the actual delay is
// this stored value, adjustable via the toolbar.
const intervalMs = ref(
  loadSlideshowIntervalMs(
    (props.autoAdvanceMs ?? 0) > 0 ? props.autoAdvanceMs : DEFAULT_SLIDESHOW_INTERVAL_MS,
  ),
)
/** Dropdown options: [{ label: '5s', value: 5000 }, …]. */
const intervalOptions = SLIDESHOW_INTERVAL_OPTIONS_MS.map((ms) => ({
  label: formatSlideshowIntervalLabel(ms),
  value: ms,
}))
// Only surfaced in the tooltip / aria-label — the value isn't shown inline.
const intervalLabel = computed(() => formatSlideshowIntervalLabel(intervalMs.value))

// True while the auto-advance timer is actually counting down towards the
// next photo. Drives the countdown progress ring around the play/pause
// button; `slideshowCycle` bumps on each (re)arm so the ring animation
// restarts from empty.
const slideshowArmed = ref(false)
const slideshowCycle = ref(0)

// Moving the mouse holds a running slideshow — whoever reaches for the mouse
// wants to look or click, not have the photo change under the pointer. Once
// the mouse rests for `MOUSE_REST_MS` it runs on with a full interval. Only a
// real mouse counts; touch and pen keep the tap-resets-the-interval rule.
const heldByMouse = ref(false)
let mouseRestTimer: ReturnType<typeof setTimeout> | null = null
let lastMousePos: { x: number; y: number } | null = null

function clearMouseHold() {
  if (mouseRestTimer !== null) { clearTimeout(mouseRestTimer); mouseRestTimer = null }
  heldByMouse.value = false
}

function onMouseMove(e: PointerEvent) {
  if (e.pointerType !== 'mouse') return
  const pos = { x: e.screenX, y: e.screenY }
  const moved = mouseReallyMoved(lastMousePos, pos)
  lastMousePos = pos
  if (!moved || !slideshowActive.value) return
  if (mouseRestTimer !== null) clearTimeout(mouseRestTimer)
  mouseRestTimer = setTimeout(() => {
    mouseRestTimer = null
    heldByMouse.value = false
  }, MOUSE_REST_MS)
  if (!heldByMouse.value) heldByMouse.value = true
}

// The screen must not dim while the slideshow runs on its own.
useScreenWakeLock(slideshowActive)

function clearIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  slideshowArmed.value = false
}

function scheduleIdleAdvance() {
  clearIdleTimer()
  const state: SlideshowState = {
    playing: playing.value,
    autoAdvanceMs: canSlideshow.value ? intervalMs.value : 0,
    hasNext: props.nextPhoto != null,
    currentLoaded: currentLoaded.value,
    heldByMouse: heldByMouse.value,
  }
  // No more photos ahead → stop and flip the button back to "play".
  if (slideshowReachedEnd(state)) { playing.value = false; return }
  if (!shouldArmSlideshow(state)) return
  slideshowArmed.value = true
  slideshowCycle.value++
  idleTimer = setTimeout(() => {
    idleTimer = null
    slideshowArmed.value = false
    if (props.nextPhoto) emit('next')
  }, intervalMs.value)
}

function togglePlay() {
  playing.value = !playing.value
}
onMounted(() => { if (props.startPlaying && canSlideshow.value) playing.value = true })

/** Apply a chosen slideshow interval and persist it (per browser). */
function selectInterval(ms: number) {
  intervalMs.value = ms
  saveSlideshowIntervalMs(ms)
}

// On touch / no-hover devices the inline caret dropdown is dropped; instead a
// long-press on the play button opens the interval menu (a kurzer Tap toggles
// play as usual). On desktop the caret stays and long-press is inactive.
const isCoarsePointer = ref(
  typeof window !== 'undefined' &&
    window.matchMedia('(hover: none), (pointer: coarse)').matches,
)
let pointerMql: MediaQueryList | null = null
function onPointerMqlChange(e: MediaQueryListEvent) { isCoarsePointer.value = e.matches }
onMounted(() => {
  pointerMql = window.matchMedia('(hover: none), (pointer: coarse)')
  isCoarsePointer.value = pointerMql.matches
  pointerMql.addEventListener('change', onPointerMqlChange)
})
onUnmounted(() => pointerMql?.removeEventListener('change', onPointerMqlChange))

const playBtnRef = ref<{ $el?: HTMLElement } | null>(null)
const intervalMenu = ref<{ show: (e: unknown, target?: HTMLElement) => void } | null>(null)
/** Menu items for the long-press interval picker; the current value is ticked. */
const intervalMenuItems = computed(() =>
  intervalOptions.map((o) => ({
    label: o.label,
    icon: o.value === intervalMs.value ? 'pi pi-check' : undefined,
    command: () => selectInterval(o.value),
  })),
)

const LONG_PRESS_MS = 450
const LONG_PRESS_MOVE_TOLERANCE = 10
let longPressTimer: number | null = null
let longPressStart: { x: number; y: number } | null = null
const longPressFired = ref(false)

function clearLongPress() {
  if (longPressTimer !== null) { clearTimeout(longPressTimer); longPressTimer = null }
  longPressStart = null
}
function onPlayPointerDown(e: PointerEvent) {
  if (!isCoarsePointer.value) return
  dismissLongPressHint()
  longPressFired.value = false
  longPressStart = { x: e.clientX, y: e.clientY }
  clearLongPress()
  const anchor = playBtnRef.value?.$el ?? (e.currentTarget as HTMLElement)
  longPressTimer = window.setTimeout(() => {
    longPressTimer = null
    longPressFired.value = true
    intervalMenu.value?.show({ currentTarget: anchor, preventDefault() {} }, anchor)
  }, LONG_PRESS_MS)
}
function onPlayPointerMove(e: PointerEvent) {
  if (longPressStart === null) return
  if (
    Math.abs(e.clientX - longPressStart.x) > LONG_PRESS_MOVE_TOLERANCE ||
    Math.abs(e.clientY - longPressStart.y) > LONG_PRESS_MOVE_TOLERANCE
  ) {
    clearLongPress()
  }
}
function onPlayPointerUp() { clearLongPress() }
/** Tap toggles play; a fired long-press is swallowed so it doesn't also toggle. */
function onPlayClick() {
  if (longPressFired.value) { longPressFired.value = false; return }
  togglePlay()
}

// One-time hint: long-press is invisible, so on touch the first time the
// slideshow is available we surface a dismissible bubble explaining it.
const showLongPressHint = ref(false)
let hintTimer: number | null = null
function dismissLongPressHint() {
  if (!showLongPressHint.value) return
  showLongPressHint.value = false
  if (hintTimer !== null) { clearTimeout(hintTimer); hintTimer = null }
}
onMounted(() => {
  if (canSlideshow.value && isCoarsePointer.value && !hasSeenSlideshowLongPressHint()) {
    showLongPressHint.value = true
    markSlideshowLongPressHintSeen()
    hintTimer = window.setTimeout(dismissLongPressHint, 5000)
  }
})
onUnmounted(() => { if (hintTimer !== null) clearTimeout(hintTimer) })

function bumpIdleTimer(e?: Event) {
  if (!canSlideshow.value) return
  // Taps on the toolbar action controls (details toggle, favorite, hide, …)
  // should NOT restart the countdown — the user is acting on the current photo
  // and the slideshow should keep running uninterrupted. Editing pauses via its
  // own watch on `transformEditorVisible`. Taps inside the open details flyout,
  // keyboard and wheel still count as activity and reset the timer.
  if (e?.type === 'pointerdown' && isFullscreenToolbarTarget(e.target)) return
  scheduleIdleAdvance()
}

watch(intervalMs, () => scheduleIdleAdvance())
watch(playing, (on) => {
  if (!on) clearMouseHold()
  scheduleIdleAdvance()
})
watch(heldByMouse, () => scheduleIdleAdvance())
watch(() => props.photo.id, () => scheduleIdleAdvance())
watch(() => props.autoAdvanceMs, () => scheduleIdleAdvance())
watch(() => props.nextPhoto, () => scheduleIdleAdvance())
// Editing a photo stops the slideshow (so the play/pause icon stays correct);
// the user restarts it after closing the editor. The details flyout, by
// contrast, lets the slideshow keep running.
watch(transformEditorVisible, (open) => { if (open) playing.value = false })
// Start the countdown only once the current photo is fully loaded.
watch(currentLoaded, (loaded) => {
  scheduleIdleAdvance()
  // Tell the host the image is on screen so it can prefetch neighbour metadata.
  if (loaded) emit('current-loaded', props.photo.id)
})

onMounted(() => {
  scheduleIdleAdvance()
  window.addEventListener('pointerdown', bumpIdleTimer, true)
  window.addEventListener('keydown', bumpIdleTimer, true)
  window.addEventListener('wheel', bumpIdleTimer, true)
  window.addEventListener('pointermove', onMouseMove, true)
})

onUnmounted(() => {
  clearIdleTimer()
  clearMouseHold()
  window.removeEventListener('pointermove', onMouseMove, true)
  window.removeEventListener('pointerdown', bumpIdleTimer, true)
  window.removeEventListener('keydown', bumpIdleTimer, true)
  window.removeEventListener('wheel', bumpIdleTimer, true)
})

// ── Day-change banner (map slideshow) ───────────────────────────────────────
// When `markDayChanges` is set, briefly slide a date label in whenever
// navigation moves into a different day, so a slideshow running across a whole
// trip makes the day boundary recognisable — without pausing the playback.
const dayBannerText = ref('')
const dayBannerVisible = ref(false)
let dayBannerTimer: ReturnType<typeof setTimeout> | null = null
let lastDayKey: string | null = null

function dayKeyOf(photo: Photo): string {
  return toLocalIsoDate(new Date(photo.taken_at || photo.created_at))
}

function showDayBanner(photo: Photo) {
  dayBannerText.value = new Date(photo.taken_at || photo.created_at).toLocaleDateString('de-DE', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  })
  dayBannerVisible.value = true
  if (dayBannerTimer !== null) clearTimeout(dayBannerTimer)
  dayBannerTimer = setTimeout(() => {
    dayBannerVisible.value = false
    dayBannerTimer = null
  }, 2500)
}

watch(() => props.photo.id, () => {
  if (!props.markDayChanges) return
  const key = dayKeyOf(props.photo)
  // Announce only a *change* — never the photo the overlay opened on.
  if (isDayChange(lastDayKey, key)) showDayBanner(props.photo)
  lastDayKey = key
})

onMounted(() => {
  if (props.markDayChanges) lastDayKey = dayKeyOf(props.photo)
})
onUnmounted(() => {
  if (dayBannerTimer !== null) clearTimeout(dayBannerTimer)
})

function formatDate(photo: Photo) {
  // Same compact format the detail sidebar uses (e.g. "14.01.2026, 09:38")
  // — the long-weekday form was overflowing the topbar on narrow viewports.
  return formatPhotoDateCompact(photo.taken_at || photo.created_at)
}

/** The photo's description, trimmed — shown as the slideshow caption. */
const descriptionText = computed(() => (props.photo.description ?? '').trim())

function locationLabel(photo: Photo) {
  return formatLocationLabel(photo)
}

// ── Keyboard shortcuts ─────────────────────────────────────────────────────
// `F` = toggle favorite, `X` = hide / restore, `I` = toggle details flyout,
// `C` = toggle album cover. All implemented in the window-level
// capture-phase `handleKeydown` above so they work regardless of which
// element currently has focus — users don't have to Tab to the toolbar to
// trigger the action. The native Space/Enter activation of the focused
// toolbar buttons (@click handlers) also continues to work.

// ── Real browser fullscreen (Track N / #80) ────────────────────────────────
// The CSS overlay above is a "fake" fullscreen — it still leaves the
// browser chrome (URL bar, OS taskbar) visible. The Fullscreen API lifts
// the element to the real screen, hiding everything else. We toggle it
// on the outer overlay element so the toolbar / nav stays inside.
const overlayRef = ref<HTMLElement | null>(null)

/**
 * The viewer covers the page, so the keyboard belongs to it while it is open
 * (issue #1281). No `onEscape` here: this component already handles Escape
 * itself, together with the arrows and its hotkeys, and closes the details
 * flyout first when that is open. The trap starts on the close button rather
 * than the first control — that is the one a reader arriving by keyboard
 * wants, and it is the way back out.
 */
const overlayOpen = ref(true) // this component only exists while open
useFocusTrap(overlayRef, overlayOpen, {
  initialFocus: () => overlayRef.value?.querySelector<HTMLElement>('.fs-topbar button') ?? null,
})
const isRealFullscreen = ref(false)
const fullscreenSupported = ref(detectFullscreenSupport())

function detectFullscreenSupport(): boolean {
  if (typeof HTMLElement === 'undefined') return false
  const proto = HTMLElement.prototype as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void>
    msRequestFullscreen?: () => Promise<void>
  }
  return Boolean(
    proto.requestFullscreen || proto.webkitRequestFullscreen || proto.msRequestFullscreen,
  )
}

function getFullscreenElement(): Element | null {
  const d = document as Document & {
    webkitFullscreenElement?: Element
    msFullscreenElement?: Element
  }
  return d.fullscreenElement || d.webkitFullscreenElement || d.msFullscreenElement || null
}

// Real fullscreen lifts the whole page, not the overlay element. Only the
// fullscreen element and what lies inside it is drawn in fullscreen, and
// PrimeVue puts its tooltips, menus, dropdowns and dialogs at the end of
// `<body>` — outside the overlay. With the overlay as the fullscreen element
// every one of them opened invisibly behind it: no tooltips, and the share
// menu, the interval dropdown and the editor did nothing visible. The overlay
// is `position: fixed; inset: 0` and covers the page either way.
function fullscreenTarget(): HTMLElement {
  return document.documentElement
}

/** Whether this overlay put the page into real fullscreen (and still is). */
let enteredFullscreen = false

async function enterRealFullscreen() {
  const el = fullscreenTarget() as (HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void>
    msRequestFullscreen?: () => Promise<void>
  })
  try {
    enteredFullscreen = true
    if (el.requestFullscreen) await el.requestFullscreen()
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen()
    else if (el.msRequestFullscreen) await el.msRequestFullscreen()
  } catch (err) {
    enteredFullscreen = false
    console.warn('[FullscreenOverlay] requestFullscreen failed', err)
  }
}

async function exitRealFullscreen() {
  // Guard against calling exitFullscreen when there's nothing to exit —
  // the browser auto-exits when the fullscreen element leaves the DOM, so
  // by the time the component tears down the fullscreen stack is already
  // empty. Calling exitFullscreen() on a non-fullscreen document throws
  // "Document not active" in Chrome and can leave the browser in a
  // half-torn-down state that blocks input.
  if (!getFullscreenElement()) return
  const d = document as Document & {
    webkitExitFullscreen?: () => Promise<void>
    msExitFullscreen?: () => Promise<void>
  }
  try {
    if (d.exitFullscreen) await d.exitFullscreen()
    else if (d.webkitExitFullscreen) await d.webkitExitFullscreen()
    else if (d.msExitFullscreen) await d.msExitFullscreen()
  } catch (err) {
    console.warn('[FullscreenOverlay] exitFullscreen failed', err)
  }
}

async function toggleRealFullscreen() {
  if (isRealFullscreen.value) await exitRealFullscreen()
  else await enterRealFullscreen()
}

/**
 * Close the overlay, exiting real fullscreen first when active. Awaiting
 * the exit before emitting `close` keeps the unmount sequence ordered:
 * browser exits fullscreen → fullscreenchange fires → state settles →
 * parent unmounts us. Without this, the parent could remove the element
 * mid-exit and trip the browser's fullscreen state machine.
 */
async function closeOverlay() {
  if (isRealFullscreen.value) {
    try {
      await Promise.race([
        exitRealFullscreen(),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ])
    } catch {
      // ignored — we're closing anyway
    }
  }
  emit('close')
}

// When the browser leaves real fullscreen because the user pressed ESC,
// it still dispatches the keydown to JS on some browsers. Suppress the
// next ESC briefly so the overlay-close handler doesn't piggy-back on
// the same key press.
let suppressEscUntil = 0

function onFullscreenChange() {
  const wasFullscreen = isRealFullscreen.value
  isRealFullscreen.value = getFullscreenElement() === fullscreenTarget()
  if (!isRealFullscreen.value) enteredFullscreen = false
  if (wasFullscreen && !isRealFullscreen.value) {
    suppressEscUntil = performance.now() + 300
  }
}

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange)
  document.addEventListener('msfullscreenchange', onFullscreenChange)
})

onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.removeEventListener('webkitfullscreenchange', onFullscreenChange)
  document.removeEventListener('msfullscreenchange', onFullscreenChange)
  // The page stays in the DOM, so the browser does not leave fullscreen by
  // itself when the overlay goes (a route change, the host closing it). Leave
  // it here if this overlay entered it and nothing has left it yet;
  // `closeOverlay()` already did on the explicit close paths.
  if (enteredFullscreen && getFullscreenElement() === fullscreenTarget()) {
    void exitRealFullscreen()
  }
  enteredFullscreen = false
})
</script>

<template>
  <Teleport to="body">
  <div
    ref="overlayRef"
    class="fullscreen-overlay"
    :class="{ 'fullscreen-overlay--real': isRealFullscreen }"
    role="dialog"
    aria-modal="true"
    aria-label="Foto im Vollbild"
    tabindex="-1"
    @click="closeOverlay"
  >
    <!-- Preload neighbours only after current image has loaded -->
    <div v-if="currentLoaded" style="display: none">
      <HeicImage v-if="prevPhoto" :src="neighbourPreloadSrc(prevPhoto)" />
      <HeicImage v-if="nextPhoto" :src="neighbourPreloadSrc(nextPhoto)" />
      <HeicImage v-if="variantPhoto" :src="neighbourPreloadSrc(variantPhoto)" />
    </div>

    <!-- Top-centre overlay stack, above the image: the (transient) day-change
         banner and, while the slideshow runs, the photo's description as a
         single ellipsised line. Stacked so they never overlap. -->
    <div class="fs-top-overlays">
      <Transition name="fs-top-overlay">
        <div v-if="markDayChanges && dayBannerVisible" class="fs-day-banner" aria-live="polite">
          {{ dayBannerText }}
        </div>
      </Transition>
      <Transition name="fs-top-overlay">
        <div
          v-if="shouldShowCaption(playing, splitMode, photo.description)"
          class="fs-caption"
          :title="descriptionText"
        >
          {{ descriptionText }}
        </div>
      </Transition>
    </div>

    <div
      ref="contentRef"
      class="fullscreen-content"
      :class="{ 'fullscreen-content--split': splitMode }"
      @click.stop="handleContentClick"
      @touchstart="handleTouchStart"
      @touchend="handleTouchEnd"
      @touchcancel="handleTouchCancel"
    >
      <!-- Split layout (Track AF / #434): photo + metadata side by
           side (landscape) or stacked (portrait), no overlay. Used on every
           device when the details are open. -->
      <div v-if="splitMode" class="fs-split">
        <div
          class="fs-split-photo"
          @touchstart="handlePhotoTouchStart"
          @touchend="handlePhotoTouchEnd"
          @click="handlePhotoClick"
        >
          <svg v-if="userSvgMarkup && !userRecipe" width="0" height="0" style="position: absolute; pointer-events: none">
            <defs v-html="userSvgMarkup"></defs>
          </svg>
          <HeicImage
            :src="fsImageSrc"
            :alt="photo.original_name"
            objectFit="contain"
            :staticSlot="false"
            :imageStyle="fsImageStyle"
            @load="onCurrentImageLoad"
          >
            <slot />
            <PhotoTextLayer
              v-if="hasTextLayer"
              ref="textLayerRef"
              :blocks="ocrBlocks"
              :view="textLayerView"
              :active="textMode"
            />
          </HeicImage>
        </div>
        <div
          class="fs-split-details"
          @click.stop
          @touchstart.stop
          @touchend.stop
          @touchmove.stop
          @wheel.stop
        >
          <slot name="details-flyout" :read-only="slideshowActive" :details-open="props.detailsActive" :image-ready="currentLoaded" />
        </div>
      </div>

      <!-- Zoom wrapper: CSS transform applied here so the face box (in the
           HeicImage slot) scales together with the image. Hidden until the
           current photo has decoded so the previously shown image doesn't
           linger on screen during navigation (#371). -->
      <div
        v-if="!splitMode"
        ref="zoomWrapperRef"
        class="fs-zoom-wrapper"
        :class="{ 'fs-zoom-wrapper--loading': !currentLoaded }"
        :style="zoomTransformStyle"
      >
        <svg v-if="userSvgMarkup && !userRecipe" width="0" height="0" style="position: absolute; pointer-events: none">
          <defs v-html="userSvgMarkup"></defs>
        </svg>
        <div
          @load.capture="onCurrentImageLoad"
          @error.capture="onCurrentImageError"
          style="display: contents"
        >
          <HeicImage
            :src="fsImageSrc"
            :alt="photo.original_name"
            objectFit="contain"
            :staticSlot="true"
            :imageStyle="fsImageStyle"
          >
            <!-- Allow caller to inject overlays (e.g. face box) -->
            <slot />
            <PhotoTextLayer
              v-if="hasTextLayer"
              ref="textLayerRef"
              :blocks="ocrBlocks"
              :view="textLayerView"
              :active="textMode"
            />
          </HeicImage>
        </div>
      </div>

      <!-- Loading spinner shown while the current photo decodes (#371). -->
      <div v-if="!currentLoaded && !splitMode" class="fs-loading" aria-hidden="true">
        <i class="pi pi-spin pi-spinner" />
      </div>

      <!-- Group marker (Track I): shown when the current photo is part
           of a similar-photo group that the user hasn't reviewed yet.
           Once the group is reviewed the marker disappears — mirrors
           VirtualGallery's `slot.group && !slot.group.reviewed` gate.
           Tap → open review dialog. -->
      <button
        v-if="group && !group.reviewed"
        class="fs-stack-badge"
        :class="{
          'fs-stack-badge--ai-high': group.ai_confidence === 'high',
          'fs-stack-badge--ai-medium': group.ai_confidence === 'medium',
          'fs-stack-badge--ai-low': group.ai_confidence === 'low',
        }"
        :title="groupBadgeTitle"
        @click.stop="emit('open-group-review')"
      >
        <i class="pi pi-images" />
        <span class="fs-stack-badge-count">+{{ group.member_count - 1 }}</span>
      </button>

      <!-- Top bar: back + date/location (centered) + counter -->
      <div class="fs-topbar" @click.stop>
        <Button icon="pi pi-arrow-left" aria-label="Vollbild schließen" rounded text @click="closeOverlay" />

        <div class="fs-center">
          <!-- Slot for custom center content (e.g. person name + rename btn) -->
          <slot name="topbar-center">
            <div class="fs-info-center">
              <div class="fs-date-bar">{{ formatDate(photo) }}</div>
              <div v-if="locationLabel(photo)" class="fs-location-bar">
                <i class="pi pi-map-marker" />
                {{ locationLabel(photo) }}
              </div>
            </div>
          </slot>
        </div>

        <!-- Action bar: an iOS-style icon row. In portrait it floats
             centered at the bottom of the overlay (position: fixed). In
             landscape (split or normal) it instead flows inline here in the
             topbar — only the buttons, dropping its own pill so the topbar
             background shows through (see `.fs-actions-bar` styles). Hidden
             when there are no actions to show (e.g. unauthenticated shared
             album). -->
        <div
          v-if="hasActionBar"
          class="fs-actions-bar"
          @click.stop
        >
          <!-- Slot for extra action buttons placed before the default ones
               (e.g. "set as cover" in the map-mode fullscreen). -->
          <slot name="actions-before" />
          <slot name="actions">
            <Button
              v-if="props.showDetailsButton !== false"
              icon="pi pi-info-circle"
              rounded text
              :severity="props.detailsActive ? 'primary' : 'secondary'"
              :class="{ 'fs-toolbar-btn--active': props.detailsActive }"
              @click="emit('show-details')"
              v-tooltip.top="(props.detailsActive ? 'Details schließen' : 'Details') + ' (I)'"
            />
            <Button
              v-if="canDelete"
              :icon="photo.curation_status === 'hidden' ? 'pi pi-thumbs-down-fill' : 'pi pi-thumbs-down'"
              rounded text
              :severity="photo.curation_status === 'hidden' ? 'danger' : 'secondary'"
              @click="photo.curation_status === 'hidden' ? emit('restore', photo.id) : emit('hide', photo.id)"
              v-tooltip.top="(photo.curation_status === 'hidden' ? 'Wiederherstellen' : 'Ausblenden') + ' (X)'"
            />
            <Button
              v-if="canDelete"
              :icon="photo.curation_status === 'favorite' ? 'pi pi-heart-fill' : 'pi pi-heart'"
              rounded text
              :severity="photo.curation_status === 'favorite' ? 'warn' : 'secondary'"
              @click="emit('toggle-favorite', photo.id, photo.curation_status)"
              v-tooltip.top="(photo.curation_status === 'favorite' ? 'Favorit entfernen' : 'Als Favorit markieren') + ' (F)'"
            />
            <!-- Same toggle as the detail sidebar, on the same icon: a plain
                 link when a public-link visitor sees this photo, a struck-out
                 one when it is withheld. Absent while the photo's link fields
                 have not been hydrated yet, so it never shows a guessed state. -->
            <Button
              v-if="canDelete && photo.link_visibility !== undefined"
              :icon="linkVisibilityIcon"
              rounded text
              :severity="shownViaLink ? 'secondary' : 'danger'"
              @click="emitLinkVisibility"
              v-tooltip.top="linkVisibilityTooltip + ' (L)'"
            />
            <!-- Other side of the format group (documentation/plans/orientierungs-
                 varianten.md): swaps portrait and landscape of the same motif
                 in place, the list index stays. Turning the device does the
                 same automatically unless the user chose a side here. -->
            <Button
              v-if="variantPhoto"
              icon="pi pi-sync"
              rounded text
              severity="secondary"
              :aria-label="variantLabel + ' (R)'"
              @click="emit('toggle-variant')"
              v-tooltip.top="variantLabel + ' (R)'"
            />
            <!-- One share button (#1048): with both a file share and an
                 internal link it asks which one — "Foto" hands over the
                 image file, "Link" the app's URL for another signed-in
                 user. With only one of them it does that one directly. -->
            <Button
              v-if="canShare || props.linkTo"
              :icon="linkCopied ? 'pi pi-check' : 'pi pi-share-alt'"
              rounded text
              severity="secondary"
              :loading="props.sharing"
              :aria-label="shareButtonLabel"
              aria-haspopup="menu"
              @click="onShareClick"
              v-tooltip.top="shareButtonLabel"
            />
            <Menu
              v-if="canShare && props.linkTo"
              ref="shareMenu"
              :model="shareMenuItems"
              :popup="true"
            />
            <!-- Text mode (#1029): only offered when the photo has recognised
                 text, so the button never promises a layer that is empty. -->
            <Button
              v-if="hasTextLayer"
              icon="pi pi-align-left"
              rounded text
              :severity="textMode ? 'primary' : 'secondary'"
              :class="{ 'fs-toolbar-btn--active': textMode }"
              @click="toggleTextMode"
              v-tooltip.top="(textMode ? 'Textauswahl beenden' : 'Text im Bild auswählen') + ' (T)'"
            />
            <Button
              v-if="hasTextLayer && textMode"
              :icon="textCopied ? 'pi pi-check' : 'pi pi-copy'"
              rounded text
              severity="secondary"
              @click="copyAllText"
              v-tooltip.top="textCopied ? 'Kopiert' : 'Gesamten Text kopieren'"
            />
            <Button
              v-if="canEditTransform"
              icon="pi pi-sliders-h"
              rounded text
              severity="secondary"
              @click="transformEditorVisible = true"
              v-tooltip.top="'Schnitt &amp; Belichtung bearbeiten'"
            />
          </slot>
          <!-- Slideshow interval (per-browser): caret-only dropdown of 3–30 s.
               The chosen value shows in the tooltip / open menu, not inline.
               Desktop only — on touch the long-press on play replaces it. -->
          <Select
            v-if="canSlideshow && !isCoarsePointer"
            :model-value="intervalMs"
            :options="intervalOptions"
            option-label="label"
            option-value="value"
            class="fs-interval-select"
            :aria-label="`Diashow-Intervall: ${intervalLabel}`"
            v-tooltip.top="`Diashow-Intervall: ${intervalLabel}`"
            @update:model-value="selectInterval"
          />
          <!-- Slideshow play/pause. Outside the `actions` slot so caller
               overrides still get it. The icon always shows what the click
               does: ▶ to start, ⏸ while running. Never auto-starts. On touch
               a long-press opens the interval menu (instead of the caret).
               While running, a progress ring around the button counts down
               the pause until the next photo. -->
          <span v-if="canSlideshow" class="fs-play-wrap">
            <Button
              ref="playBtnRef"
              :icon="playing ? 'pi pi-pause' : 'pi pi-play'"
              rounded text
              :severity="playing ? 'primary' : 'secondary'"
              :class="{ 'fs-toolbar-btn--active': playing }"
              class="fs-play-btn"
              :aria-pressed="playing"
              :aria-label="(playing ? 'Diashow pausieren' : 'Diashow starten') + ' (S)'"
              @click="onPlayClick"
              @pointerdown="onPlayPointerDown"
              @pointerup="onPlayPointerUp"
              @pointercancel="onPlayPointerUp"
              @pointermove="onPlayPointerMove"
              @contextmenu.prevent
              v-tooltip.top="(playing ? 'Diashow pausieren' : 'Diashow starten') + ' (S)'"
            />
            <svg
              v-if="playing && slideshowArmed"
              :key="slideshowCycle"
              class="fs-play-progress"
              viewBox="0 0 36 36"
              aria-hidden="true"
            >
              <circle class="fs-play-progress__track" cx="18" cy="18" r="16" />
              <circle
                class="fs-play-progress__bar"
                cx="18"
                cy="18"
                r="16"
                :style="{ animationDuration: intervalMs + 'ms' }"
              />
            </svg>
          </span>
          <!-- Long-press target for the interval picker on touch devices. -->
          <Menu
            v-if="canSlideshow"
            ref="intervalMenu"
            :model="intervalMenuItems"
            :popup="true"
          />
          <!-- One-time hint (touch only): explains the otherwise invisible
               long-press gesture for choosing the slideshow interval. -->
          <div
            v-if="showLongPressHint"
            class="fs-longpress-hint"
            role="status"
            @click="dismissLongPressHint"
          >
            Play lange drücken, um das Diashow-Intervall zu wählen
          </div>
          <!-- Real browser fullscreen toggle (Track N / #80). Sits outside
               the `actions` slot so caller overrides still get it. -->
          <Button
            v-if="fullscreenSupported"
            :icon="isRealFullscreen ? 'pi pi-window-minimize' : 'pi pi-window-maximize'"
            rounded text
            severity="secondary"
            :class="{ 'fs-toolbar-btn--active': isRealFullscreen }"
            :aria-pressed="isRealFullscreen"
            :aria-label="isRealFullscreen ? 'Vollbild beenden' : 'Vollbild'"
            @click="toggleRealFullscreen"
            v-tooltip.top="isRealFullscreen ? 'Vollbild beenden (ESC)' : 'Vollbild'"
          />
        </div>

        <div class="fs-topbar-right">
          <span v-if="showCounter" class="fs-counter" aria-live="polite">
            {{ currentIndex }} / {{ totalCount }}
          </span>
        </div>
      </div>

      <!-- Details flyout (right side). Stays mounted across photo changes so
           the embedded content's state (scroll position etc.) is preserved;
           only the data reactively updates. Leaves room for the right nav
           arrow so it remains clickable while the flyout is open. -->
      <div
        v-if="$slots['details-flyout'] && !splitMode"
        class="fs-details-flyout"
        :class="{ 'fs-details-flyout--open': props.detailsActive }"
        @click.stop
        @touchstart.stop
        @touchend.stop
        @touchmove.stop
        @wheel.stop
      >
        <slot name="details-flyout" :read-only="slideshowActive" :details-open="props.detailsActive" :image-ready="currentLoaded" />
      </div>

      <!-- Vertical-centered prev/next arrows. Hidden on touch-only
           devices (mobile, tablet) where tap-half + swipe handle
           navigation; visible on hover-capable devices (desktop). -->
      <Button
        v-if="prevPhoto"
        icon="pi pi-chevron-left"
        aria-label="Vorheriges Foto"
        class="fs-nav fs-nav-left"
        rounded text
        @click.stop="emit('prev')"
      />
      <Button
        v-if="nextPhoto"
        icon="pi pi-chevron-right"
        aria-label="Nächstes Foto"
        class="fs-nav fs-nav-right"
        rounded text
        @click.stop="emit('next')"
      />

      <!-- Optional bottom bar slot (e.g. location info in shared albums) -->
      <slot name="bottom-bar" />
    </div>
  </div>
  </Teleport>

  <!-- Editor dialog — hosted here so it works from inside fullscreen
       even though the sidebar's quick-actions row is hidden there. -->
  <PhotoTransformEditor
    v-if="canEditTransform"
    v-model:visible="transformEditorVisible"
    :photo-id="photo.id"
    :photo-filename="photo.filename"
    @saved="onTransformSaved"
    @deleted="onTransformSaved"
  />
</template>

<style scoped>
.fullscreen-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.92);
  z-index: var(--z-fullscreen);
  display: flex;
  align-items: center;
  justify-content: center;
}

/* In real fullscreen (Track N / #80) the page underneath would show through
   the rgba background. Force opaque black so the photo sits on a solid
   background. The page, not this element, is the fullscreen element (see
   `fullscreenTarget`), so the state comes in as a class. */
.fullscreen-overlay.fullscreen-overlay--real {
  background: #000; /* audit-ok: the photo stage is black in both themes */
}

.fullscreen-content {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Prevent iOS from consuming touch events for native scroll/zoom.
     The flyout sets touch-action: auto to opt back in for scrolling. */
  touch-action: none;
  /* Prevent the iOS long-press image context menu which cancels touch sequences. */
  -webkit-touch-callout: none;
  user-select: none;
}

/* ── Split-detail layout (Track AF / #434) ──────────────────────────────── */
/* Re-enable native scrolling/selection: the split panes scroll and the
   metadata contains editable fields, so the overlay's touch lock is lifted. */
.fullscreen-content--split {
  touch-action: auto;
  -webkit-touch-callout: default;
  user-select: auto;
}

.fs-split {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  /* Portrait: the whole pane scrolls as one so the photo can be pushed
     off-screen to reveal more metadata (#434). */
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  background: var(--p-content-background);
  /* Stop mobile WebKit/Blink "text auto-inflation": in a tall scroll
     container it otherwise scales up individual text blocks (description
     placeholder, location label, filename/size) to inconsistent sizes. */
  text-size-adjust: 100%;
  -webkit-text-size-adjust: 100%;
}

.fs-split-photo {
  flex: 0 0 50vh;
  height: 50vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #000; /* audit-ok: letterbox around the photo, black in both themes */
  /* Keep the image clear of the overlaid topbar. */
  padding-top: 2.75em;
  box-sizing: border-box;
  /* Let vertical scrolling fall through to the pane while we capture
     horizontal swipes for prev/next navigation. Suppress the iOS
     long-press image menu and text selection so taps/swipes stay clean. */
  touch-action: pan-y;
  -webkit-touch-callout: none;
  user-select: none;
  -webkit-user-select: none;
}

/* Make HeicImage's contain box fill the photo pane. */
.fs-split-photo :deep(.heic-image-container),
.fs-split-photo :deep(.image-wrapper) {
  width: 100%;
  height: 100%;
}
.fs-split-photo :deep(.image-content-wrapper) {
  max-height: 100%;
}

.fs-split-details {
  flex: 1 0 auto;
  background: var(--p-content-background);
  color: var(--p-text-color);
  /* Clear the floating action bar pinned to the bottom of the overlay. */
  padding-bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
}

/* Navigation in split mode is via swipe / tap-half (touch) or the keyboard
   arrows (desktop), so hide the on-screen prev/next chevrons that would
   otherwise overlap the metadata column. */
.fullscreen-content--split .fs-nav {
  display: none;
}

/* Landscape (size-independent): photo on the left, metadata scrolls
   independently on the right with a capped width. */
@media (orientation: landscape) {
  .fullscreen-content--split .fs-split {
    flex-direction: row;
    overflow: hidden;
  }
  .fullscreen-content--split .fs-split-photo {
    flex: 1 1 0;
    width: auto;
    height: 100%;
    min-width: 0;
  }
  .fullscreen-content--split .fs-split-details {
    flex: 1 1 0;
    /* Cap the metadata column at roughly an iPhone 16 Pro screen width so it
       doesn't sprawl on wide/desktop landscape viewports; the photo absorbs
       the freed space. */
    max-width: 402px;
    height: 100%;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    /* Clear the overlaid topbar that spans the full width. */
    padding-top: 2.75em;
  }
  /* Move the action buttons up into the topbar: drop the floating pill and
     flow them inline as a flex item between the date (center) and the counter
     (right). The topbar already supplies a background, so only the buttons
     move — matching the rest of the topbar.

     Applies in landscape to both normal and split fullscreen views. The
     floating bottom pill wastes horizontal space and overlaps wide photos,
     whereas the topbar has room to spare. Portrait keeps the floating pill
     everywhere — the selector is scoped to `(orientation: landscape)` by
     the enclosing media query. */
  .fullscreen-content--split .fs-actions-bar,
  .fullscreen-content .fs-actions-bar {
    position: static;
    transform: none;
    flex: 0 0 auto;
    padding: 0;
    background: none;
    backdrop-filter: none;
    border-radius: 0;
    max-width: none;
    overflow: visible;
  }
  /* The pill-icon colour is white for the dark floating bar; on the (light in
     light theme) topbar background that would be invisible, so fall back to
     the themed text colour like the back button. */
  .fullscreen-content--split .fs-actions-bar :deep(.p-button-rounded:not(.fs-toolbar-btn--active)),
  .fullscreen-content .fs-actions-bar :deep(.p-button-rounded:not(.fs-toolbar-btn--active)) {
    color: var(--p-text-color);
  }
  .fullscreen-content--split .fs-actions-bar :deep(.fs-toolbar-btn--active),
  .fullscreen-content .fs-actions-bar :deep(.fs-toolbar-btn--active) {
    color: var(--p-primary-color);
    background: var(--p-content-hover-background);
  }
}

/* ── Group marker (Track I) ───────────────────────────────────────────── */
.fs-stack-badge {
  position: absolute;
  top: 64px;
  left: 12px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(0,0,0,0.65);
  color: #fff; /* audit-ok: badge on its own dark pill over the photo */
  font-size: var(--text-base);
  font-weight: 700;
  padding: 6px 12px;
  border: none;
  border-radius: 14px;
  cursor: pointer;
  transition: background 0.15s;
}
.fs-stack-badge:hover,
.fs-stack-badge:focus-visible {
  background: rgba(0,0,0,0.85);
}
.fs-stack-badge--ai-high {
  background: var(--p-red-500);
}
.fs-stack-badge--ai-high:hover {
  background: var(--p-red-600);
}
.fs-stack-badge--ai-medium {
  background: var(--p-orange-500);
}
.fs-stack-badge--ai-medium:hover {
  background: var(--p-orange-600);
}
.fs-stack-badge--ai-low {
  background: rgba(0,0,0,0.5);
  box-shadow: 0 0 0 1px rgba(255,255,255,0.25);
}
.fs-stack-badge-count {
  line-height: 1;
}

/* ── Zoom wrapper ───────────────────────────────────────────────────────── */
.fs-zoom-wrapper {
  position: absolute;
  /* Offset below the opaque topbar (height 2.75em) so it never covers the
     photo — the wrapper otherwise spans the full viewport (inset: 0) and the
     top of the image disappears behind the bar. Especially visible in
     landscape where the photo fills the full height. Mirrors the split view's
     `padding-top: 2.75em`; using `top` (not padding) keeps the offset fixed
     while the wrapper is zoom-scaled. */
  top: 2.75em;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* transform applied via :style binding */
  transform-origin: center center;
  will-change: transform;
  /* Fades in once the photo has loaded; see .fs-zoom-wrapper--loading. */
  transition: opacity 0.2s ease;
}

/* While the current photo decodes the wrapper is hidden instantly (no
   transition on the way out) so the stale image never flashes; the
   fade-in transition above runs only when the loading class is removed. */
.fs-zoom-wrapper--loading {
  opacity: 0;
  transition: none;
}

.fs-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 5;
  color: #fff; /* audit-ok: spinner over the black photo stage */
  font-size: var(--text-6xl);
  pointer-events: none;
}

/* ── Top bar ────────────────────────────────────────────────────────────── */
.fs-topbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2.75em;
  display: flex;
  align-items: center;
  justify-content: space-between;
  /* Keep the back button / counter clear of rounded corners, the notch and
     the Dynamic Island. In landscape iOS reports a non-zero left/right safe
     area; max() keeps the default 1rem everywhere else. Requires
     viewport-fit=cover (set in index.html). */
  padding-left: max(1rem, env(safe-area-inset-left, 0px));
  padding-right: max(1rem, env(safe-area-inset-right, 0px));
  background: var(--p-dialog-background);
  z-index: 10;
  gap: 0.5rem;
}

.fs-center {
  display: flex;
  align-items: center;
  gap: 0.5em;
  flex: 1;
  min-width: 0;
  justify-content: center;
}

.fs-info-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1.3;
  min-width: 0;
  max-width: 100%;
}

.fs-date-bar {
  font-size: 0.9em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.fs-location-bar {
  opacity: 0.7;
  font-size: 0.75em;
  display: flex;
  align-items: center;
  gap: 0.3em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.fs-topbar :deep(.p-button-rounded) {
  width: 2em;
  height: 2em;
}

/* Top-centre overlay stack, just under the topbar, over the image. Holds the
   day-change banner and the slideshow description caption, centred and
   stacked so they never overlap. Non-interactive so it never blocks taps. */
.fs-top-overlays {
  position: absolute;
  top: 4.25em;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5em;
  max-width: calc(100vw - 2em);
  pointer-events: none;
}

/* Shared pill look for both top overlays. Single line, ellipsised — the
   translucent backdrop keeps the text readable over any photo. */
.fs-day-banner,
.fs-caption {
  max-width: 100%;
  padding: 0.5em 1.1em;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(8px);
  color: #fff; /* audit-ok: pill text on its own translucent dark backdrop */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.4);
}
.fs-day-banner { font-size: 1em; font-weight: 600; }
.fs-caption { font-size: 0.95em; }

.fs-top-overlay-enter-active,
.fs-top-overlay-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.fs-top-overlay-enter-from,
.fs-top-overlay-leave-to {
  opacity: 0;
  transform: translateY(-0.6em);
}

/* Right side of the topbar — holds the counter pill (or nothing). The
   fixed min-width matches the back button on the left so the center
   stays visually centered even when the counter is absent. */
.fs-topbar-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 2em;
}

.fs-counter {
  font-size: 0.8em;
  /* Die Pille ist in beiden Themes dunkel, also gehört ihr Text nicht der
     Seitenfarbe: im hellen Theme wäre --p-text-color dunkel auf dunkel. */
  color: #fff; /* audit-ok: Text auf der festen dunklen Pille über dem Foto */
  background: rgba(0, 0, 0, 0.35);
  border-radius: 999px;
  padding: 0.2em 0.65em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* One-time long-press hint bubble, centred just above the bottom action bar. */
.fs-longpress-hint {
  position: fixed;
  left: 50%;
  bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px) + 3.5em);
  transform: translateX(-50%);
  max-width: min(20rem, calc(100vw - 2rem));
  padding: 0.5em 0.8em;
  background: rgba(0, 0, 0, 0.82);
  color: #fff; /* audit-ok: hint bubble on its own dark backdrop over the photo */
  font-size: 0.85em;
  line-height: 1.3;
  text-align: center;
  border-radius: 0.6em;
  z-index: 11;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  animation: fs-hint-in 0.2s ease-out;
}
.fs-longpress-hint::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -0.4em;
  transform: translateX(-50%);
  border: 0.4em solid transparent;
  border-bottom: 0;
  border-top-color: rgba(0, 0, 0, 0.82);
}
@keyframes fs-hint-in {
  from { opacity: 0; transform: translateX(-50%) translateY(0.4em); }
  to { opacity: 1; transform: translateX(-50%) translateY(0); }
}

/* Play button: long-press (touch) opens the interval menu, so suppress the
   OS text-callout / double-tap zoom that a sustained press would trigger. */
.fs-play-btn {
  -webkit-touch-callout: none;
  user-select: none;
  touch-action: manipulation;
}

/* Countdown progress ring overlaid on the play/pause button. Fills up over
   the configured slideshow interval, showing how long until the next photo.
   Purely decorative, so it never intercepts pointer events on the button. */
.fs-play-wrap {
  position: relative;
  display: inline-flex;
}
.fs-play-progress {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  /* Start the arc at 12 o'clock and sweep clockwise. */
  transform: rotate(-90deg);
}
.fs-play-progress__track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.25);
  stroke-width: 2;
}
.fs-play-progress__bar {
  fill: none;
  stroke: var(--p-primary-color);
  stroke-width: 2;
  stroke-linecap: round;
  /* r=16 → circumference = 2·π·16 ≈ 100.53 */
  stroke-dasharray: 100.53;
  animation-name: fs-play-progress-fill;
  animation-timing-function: linear;
  animation-iteration-count: 1;
  animation-fill-mode: forwards;
}
@keyframes fs-play-progress-fill {
  from { stroke-dashoffset: 100.53; } /* empty */
  to   { stroke-dashoffset: 0; }      /* full */
}
@media (prefers-reduced-motion: reduce) {
  .fs-play-progress { display: none; }
}

/* Slideshow interval: caret-only dropdown that sits next to the play button.
   The selected value isn't shown inline — only the caret. */
.fs-interval-select {
  width: 2.25em;
  background: rgba(0, 0, 0, 0.35);
  border: none;
  border-radius: 999px;
}
.fs-interval-select :deep(.p-select-label) {
  display: none;
}
.fs-interval-select :deep(.p-select-dropdown) {
  width: 100%;
  color: var(--p-text-color);
}

/* ── Details flyout ─────────────────────────────────────────────────────── */
.fs-details-flyout {
  position: absolute;
  top: calc(2.75em + 0.5rem);
  /* Leave room for the right navigation button which sits at right:1rem
     and is ~2em wide, so the flyout stops before it. */
  right: calc(1rem + 2.5em + 0.5rem);
  bottom: 1rem;
  width: min(380px, calc(100vw - 1rem - 2.5em - 1rem));
  background: var(--p-content-background);
  color: var(--p-text-color);
  border: 1px solid var(--p-content-border-color, rgba(0, 0, 0, 0.1));
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  overflow-y: auto;
  overflow-x: hidden;
  z-index: 9;
  transform: translateX(12px);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: transform 0.18s ease, opacity 0.18s ease;
  /* Allow native scroll within the flyout despite touch-action:none on parent */
  touch-action: auto;
}

.fs-details-flyout--open {
  transform: translateX(0);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

@media (max-width: 767px) {
  .fs-details-flyout {
    /* Mobile: arrows are hidden (touch uses tap/swipe), so the flyout
       can stretch the full width. Keeps clear of the bottom action bar
       (height ~3.5rem + 0.75rem margin). */
    top: calc(2.75em + 0.25rem);
    right: 0.5rem;
    left: 0.5rem;
    bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
    width: auto;
    max-width: 480px;
    margin-left: auto;
  }
}

/* ── Prev/Next nav buttons ──────────────────────────────────────────────── */
/* Vertically centered at the image's left/right edge. Tap-half + swipe
   handle navigation on touch devices, so we hide the arrows there and
   only show them on hover-capable devices (desktop with a mouse). */
.fs-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  color: white !important;
  background: rgba(0, 0, 0, 0.4) !important;
  z-index: 10;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.fs-nav-left { left: 1rem; }
.fs-nav-right { right: 1rem; }

/* Reveal arrows on devices that can hover (typical desktop with mouse). */
@media (hover: hover) and (pointer: fine) {
  .fullscreen-content:hover .fs-nav,
  .fs-nav:focus-visible {
    opacity: 1;
  }
}

/* Always hide on coarse pointers / no-hover devices (phones, tablets). */
@media (hover: none), (pointer: coarse) {
  .fs-nav {
    display: none;
  }
}

/* ── Bottom action bar (iOS-style) ──────────────────────────────────────── */
.fs-actions-bar {
  /* Fixed (not absolute) so it stays pinned to the bottom of the viewport
     even though it now lives inside the topbar in the DOM. The overlay is
     teleported to <body> with no transformed ancestors, so fixed resolves
     against the viewport. In landscape split mode this is overridden to flow
     inline within the topbar. */
  position: fixed;
  left: 50%;
  bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 0.5em;
  padding: 0.4em 0.75em;
  background: rgba(0, 0, 0, 0.55);
  border-radius: 999px;
  backdrop-filter: blur(8px);
  z-index: 10;
  max-width: calc(100vw - 2rem);
  overflow-x: auto;
  scrollbar-width: none;
}
.fs-actions-bar::-webkit-scrollbar { display: none; }

.fs-actions-bar :deep(.p-button-rounded) {
  width: 2.5em;
  height: 2.5em;
  color: #fff; /* audit-ok: icons on the dark action bar over the photo */
}
/* Never let the flex row squeeze a button narrower than it is tall: the
   highlight of an active toggle (Details, Text, Play) would turn into an
   upright oval. When the row is wider than the screen it scrolls instead. */
.fs-actions-bar :deep(.p-button),
.fs-actions-bar :deep(.p-select) {
  flex: 0 0 auto;
}

/* Highlighted state for toggle buttons (e.g. Details when open). */
.fs-actions-bar :deep(.fs-toolbar-btn--active) {
  background: rgba(255, 255, 255, 0.18);
}

@media (max-width: 767px) {
  /* Datum in TopBar kürzer */
  .fs-date-bar { font-size: 0.8em; }
  /* A phone has room for about nine round buttons only when they sit
     tighter than on a desktop — otherwise the last ones scroll away. */
  .fs-actions-bar {
    gap: 0.125em;
    padding: 0.4em 0.5em;
  }
  .fs-actions-bar :deep(.p-button-rounded) {
    width: 2.25em;
    height: 2.25em;
  }
}
</style>
