import { API_BASE_URL, apiFetch, withPhotoAccessParams } from './client'
import type { OrientationVariants } from './gallery'

export type CurationStatus = 'visible' | 'hidden' | 'favorite'

export interface Photo {
  id: number
  user_id: number
  filename: string
  original_name: string
  mime_type: string
  size: number
  hash?: string
  taken_at?: string
  created_at: string
  curation_status: CurationStatus
  latitude?: number
  longitude?: number
  location_name?: string
  location_city?: string
  location_country?: string
  location_short?: string
  ai_quality_score?: number
  ai_quality_details?: Record<string, number>
  /** Who wrote `clip_aesthetics`: none (CLIP prompts), `vith_head_v1`, `qalign_v1`, or `…:failed`. */
  aesthetic_model?: string
  auto_crop?: { x: number; y: number }
  description?: string
  /** IPTC Keywords / XMP dc:subject — tags imported from the file. Read-only in the UI. */
  keywords?: string[]
  /**
   * How the photo behaves in anonymous public-link views of its albums:
   * 'auto' (default) withholds it while a known face is on it, 'visible'
   * releases it, 'hidden' never shows it. Signed-in users are unaffected.
   */
  link_visibility?: PhotoLinkVisibility
  /** An album participant assigned one of this photo's faces to a named person. */
  has_known_face?: boolean
  /**
   * Portrait, landscape or square from the stored dimensions; null while
   * the dimensions are unknown (documentation/plans/orientierungs-varianten.md).
   */
  orientation?: PhotoOrientation | null
}

/** Orientation of a photo as derived from its pixel dimensions. */
export type PhotoOrientation = 'portrait' | 'landscape' | 'square'

/**
 * Which side of a portrait/landscape format group a list shows: `all` both,
 * `portrait` / `landscape` only the frames that fit that screen.
 */
export type VariantMode = 'all' | 'portrait' | 'landscape'

/**
 * The best-ranked photo on the other side of a format group, shipped next to
 * a photo by the recap and the stream so the viewer can show the side that
 * fits the screen (documentation/plans/orientierungs-varianten.md).
 */
export interface OrientationCounterpart {
  id: number
  filename: string
  width: number | null
  height: number | null
  orientation: PhotoOrientation | null
}

/** Per-photo public-link visibility. */
export type PhotoLinkVisibility = 'auto' | 'visible' | 'hidden'

/** What a link visitor sees for this photo, from the two fields above. */
export function isVisibleViaLink(photo: Pick<Photo, 'link_visibility' | 'has_known_face'>): boolean {
  const visibility = photo.link_visibility ?? 'auto'
  if (visibility === 'visible') return true
  if (visibility === 'hidden') return false
  return !photo.has_known_face
}

export interface ListPhotosResponse {
  photos: Photo[]
}

/**
 * Lightweight photo entry for the gallery index. Heavy fields
 * (location_*, ai_quality_*, description, hash, GPS) are omitted and must be
 * fetched on demand via getPhotoDetailsBatch.
 *
 * The shape is structurally compatible with `Photo` (just with several
 * optional fields undefined), so an index entry can be widened to `Photo`
 * without conversion — frontend code that reads e.g. `photo.location_name`
 * will simply see `undefined` until the details are hydrated.
 */
export interface PhotoIndexEntry {
  id: number
  user_id: number
  filename: string
  original_name: string
  mime_type: string
  size: number
  taken_at?: string
  created_at: string
  curation_status: CurationStatus
  auto_crop?: { x: number; y: number }
}

export interface ListPhotoIndexResponse {
  photos: PhotoIndexEntry[]
}

export interface LocationSuggestion {
  label: string
  latitude: number
  longitude: number
}

export interface PhotoDetailsBatchResponse {
  photos: Photo[]
}

export interface DeleteResponse {
  success: boolean
  message: string
}

export type HiddenMode = 'exclude' | 'include' | 'only'
export type MembershipMode = 'include' | 'exclude'
export type MediaType = 'photo' | 'video' | 'raw'

export interface PhotoFilter {
  /** Only the photos in this collection (#1548); `collection` in the URL. */
  collectionId?: number
  hiddenMode?: HiddenMode
  favorite?: boolean
  albumHighlight?: boolean
  groupHighlight?: boolean
  inGroup?: boolean
  othersFavorited?: boolean
  othersHidden?: boolean
  qualityMin?: number
  qualityMax?: number
  /** Bounds on the aesthetic score alone, 0–100. */
  aestheticMin?: number
  aestheticMax?: number
  notInAnyAlbum?: boolean
  albumIds?: number[]
  albumMode?: MembershipMode
  personIds?: number[]
  personMode?: MembershipMode
  mediaTypes?: MediaType[]
  hasGps?: boolean
  hasFaces?: boolean
  hasAssignedPerson?: boolean
  dateFrom?: string
  dateTo?: string
  importedDaysAgo?: number
  sizeMin?: number
  sizeMax?: number
  nearLat?: number
  nearLon?: number
  nearRadiusKm?: number
  ownerIds?: number[]
  // AI auto-pick visibility (Track I). false (default) → AI-hidden
  // photos are excluded from the grid; true → they are shown alongside
  // the AI picks. Maps to the backend `aiHiddenMode=include` query.
  showAiHidden?: boolean
  // Album-detail grid scope. When set, the gallery grid shows that
  // album's photos (with an access check) instead of the caller's own
  // library — so a shared album also renders for non-owner viewers.
  albumScopeId?: number
  /**
   * "Formatvarianten anzeigen": show both sides of every portrait/landscape
   * format group instead of only the side that fits the screen. Lives in the
   * URL like the other criteria; the grid turns it into `variantMode=all`.
   */
  showVariants?: boolean
  /**
   * The side the list asks for. Set by the grid from the screen orientation
   * (and forced to `all` in selection mode); never part of the URL.
   */
  variantMode?: VariantMode
}

function buildPhotoFilterQuery(filter: PhotoFilter | boolean | undefined): string {
  // Backwards-compat: legacy callers still pass a boolean `showHidden`.
  const f: PhotoFilter =
    typeof filter === 'boolean'
      ? { hiddenMode: filter ? 'include' : 'exclude' }
      : filter ?? {}

  const params = new URLSearchParams()
  const add = (k: string, v: string | number | boolean) => params.set(k, String(v))

  if (f.hiddenMode) add('hiddenMode', f.hiddenMode)
  if (f.favorite) add('favorite', true)
  if (f.albumHighlight) add('albumHighlight', true)
  if (f.groupHighlight) add('groupHighlight', true)
  if (f.inGroup) add('inGroup', true)
  if (f.othersFavorited) add('othersFavorited', true)
  if (f.othersHidden) add('othersHidden', true)
  if (f.qualityMin !== undefined) add('qualityMin', f.qualityMin)
  if (f.qualityMax !== undefined) add('qualityMax', f.qualityMax)
  if (f.aestheticMin !== undefined) add('aestheticMin', f.aestheticMin)
  if (f.aestheticMax !== undefined) add('aestheticMax', f.aestheticMax)
  if (f.notInAnyAlbum) add('notInAnyAlbum', true)
  if (f.albumIds && f.albumIds.length) add('albumIds', f.albumIds.join(','))
  if (f.albumMode) add('albumMode', f.albumMode)
  if (f.personIds && f.personIds.length) add('personIds', f.personIds.join(','))
  if (f.personMode) add('personMode', f.personMode)
  if (f.mediaTypes && f.mediaTypes.length) add('mediaTypes', f.mediaTypes.join(','))
  if (f.hasGps !== undefined) add('hasGps', f.hasGps)
  if (f.hasFaces !== undefined) add('hasFaces', f.hasFaces)
  if (f.hasAssignedPerson !== undefined) add('hasAssignedPerson', f.hasAssignedPerson)
  if (f.dateFrom) add('dateFrom', f.dateFrom)
  if (f.dateTo) add('dateTo', f.dateTo)
  if (f.importedDaysAgo !== undefined) add('importedDaysAgo', f.importedDaysAgo)
  if (f.sizeMin !== undefined) add('sizeMin', f.sizeMin)
  if (f.sizeMax !== undefined) add('sizeMax', f.sizeMax)
  if (f.nearLat !== undefined && f.nearLon !== undefined) {
    add('nearLat', f.nearLat)
    add('nearLon', f.nearLon)
    add('nearRadiusKm', f.nearRadiusKm ?? 10)
  }
  if (f.ownerIds && f.ownerIds.length) add('ownerIds', f.ownerIds.join(','))
  if (f.showAiHidden) add('showAiHidden', true)
  if (f.variantMode) add('variantMode', f.variantMode)
  else if (f.showVariants) add('variantMode', 'all')

  const s = params.toString()
  return s ? `?${s}` : ''
}

export function listPhotos(filter?: PhotoFilter | boolean) {
  return apiFetch<ListPhotosResponse>(`/photos${buildPhotoFilterQuery(filter)}`)
}

/**
 * Lightweight gallery index – returns just enough per photo to render the
 * grid (id, filename, dates, curation_status, auto_crop). Use this for the
 * initial gallery load, then call `getPhotoDetailsBatch` to hydrate the
 * heavy fields (location, GPS, AI quality, description) on demand.
 */
export function listPhotoIndex(filter?: PhotoFilter | boolean) {
  return apiFetch<ListPhotoIndexResponse>(`/photos/index${buildPhotoFilterQuery(filter)}`)
}

export function autocompletePhotoLocations(query: string) {
  return apiFetch<{ locations: LocationSuggestion[] }>(
    `/photos/locations/autocomplete?query=${encodeURIComponent(query)}`,
  )
}

/**
 * Batch fetch full details (heavy fields) for a list of photo IDs.
 *
 * `signal` lets callers (e.g. the hydration loop) abort the request when the
 * user navigates away or starts a new run — without it, hanging requests
 * keep their (potentially multi-MB) response buffers alive in the browser.
 *
 * `timeoutMs` caps how long a single batch can hang. With 100 photos worth
 * of JSONB fields the response can be large, but if the server hasn't
 * answered in 60 s it's almost certainly overloaded — keep retrying past
 * that just piles up dead requests in memory.
 */
export function getPhotoDetailsBatch(ids: number[], signal?: AbortSignal) {
  if (ids.length === 0) {
    return Promise.resolve<PhotoDetailsBatchResponse>({ photos: [] })
  }
  return apiFetch<PhotoDetailsBatchResponse>(`/photos/details?ids=${ids.join(',')}`, {
    signal,
    timeoutMs: 60_000,
  })
}

/**
 * Compute the SHA-256 hash of a file using the Web Crypto API.
 * Returns a lowercase hex string. Requires a secure context (HTTPS or
 * localhost); returns `null` if Web Crypto is unavailable.
 */
export async function computeFileHash(file: File | Blob): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null
  try {
    const buffer = await file.arrayBuffer()
    const digest = await crypto.subtle.digest('SHA-256', buffer)
    const bytes = new Uint8Array(digest)
    let hex = ''
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i]!.toString(16).padStart(2, '0')
    }
    return hex
  } catch {
    return null
  }
}

/**
 * Check whether a photo with the given SHA-256 hash already exists for the
 * current user. Used to skip uploads of duplicate photos, which avoids
 * transferring the file over the network (saves time + mobile data).
 */
export function checkPhotoHash(hash: string) {
  return apiFetch<{ exists: boolean; photoId?: number }>(`/photos/check-hash/${hash}`)
}

export async function uploadPhoto(file: File, signal?: AbortSignal, dateTaken?: string) {
  const headers: Record<string, string> = {
    'Content-Type': file.type,
    'X-File-Name': encodeURIComponent(file.name)
  }
  if (dateTaken) {
    headers['X-Date-Taken'] = dateTaken
  }
  return apiFetch<Photo>('/photos', {
    method: 'POST',
    body: file,
    signal,
    headers
  })
}

export function uploadPhotoWithProgress(
  file: File,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
  dateTaken?: string
): Promise<Photo> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const token = localStorage.getItem('auth_token')

    xhr.open('POST', `${API_BASE_URL}/photos`)
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name))
    if (dateTaken) xhr.setRequestHeader('X-Date-Taken', dateTaken)
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)

    if (signal) {
      signal.addEventListener('abort', () => xhr.abort())
    }

    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(e.loaded, e.total)
      }
    })

    xhr.addEventListener('load', () => {
      if (xhr.status === 401) {
        localStorage.removeItem('auth_token')
        localStorage.removeItem('auth_user')
        window.location.href = `${import.meta.env.BASE_URL}login`
        reject(new Error('Unauthorized'))
        return
      }
      const body = JSON.parse(xhr.responseText || '{}')
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as Photo)
      } else {
        reject(new Error(body.message || body.code || `Request failed: ${xhr.status}`))
      }
    })

    xhr.addEventListener('error', () => reject(new Error('Netzwerkfehler beim Hochladen')))
    xhr.addEventListener('abort', () => reject(new Error('Upload abgebrochen')))

    xhr.send(file)
  })
}

export function deletePhoto(id: number) {
  return apiFetch<DeleteResponse>(`/photos/${id}`, {
    method: 'DELETE'
  })
}

/**
 * URL for a photo original (or a resized variant).
 *
 * `/photos/file/*` is no longer anonymous, so the caller's credential is
 * attached here rather than at each of the dozen <img> tags that use this.
 */
export function getPhotoUrl(filename: string, width?: number) {
  const base = `${API_BASE_URL}/photos/file/${filename}`
  return withPhotoAccessParams(width ? `${base}?w=${width}` : base)
}

export function getPhotosToRefreshMetadata() {
  return apiFetch<{ ids: number[] }>('/photos/refresh-metadata')
}

export function refreshPhotoMetadata(id: number) {
  return apiFetch<{ success: boolean; taken_at?: string }>(`/photos/${id}/refresh-metadata`, {
    method: 'POST'
  })
}

export function repairShiftedCaptureTimes(dryRun: boolean) {
  return apiFetch<{ found: number; repaired: number; failed: number }>('/photos/capture-time-repair', {
    method: 'POST',
    body: JSON.stringify({ dryRun })
  })
}

export function updatePhotoDate(id: number, taken_at: string) {
  return apiFetch<{ success: boolean; taken_at: string }>(`/photos/${id}/date`, {
    method: 'PATCH',
    body: JSON.stringify({ taken_at })
  })
}

export function updatePhotoDescription(id: number, description: string | null) {
  return apiFetch<{ success: boolean; description: string | null }>(`/photos/${id}/description`, {
    method: 'PATCH',
    body: JSON.stringify({ description })
  })
}

export interface BatchDescriptionResult {
  updated: number[]
  skipped: number[]
  description: string | null
}

export function batchUpdatePhotoDescriptions(photoIds: number[], description: string | null) {
  return apiFetch<BatchDescriptionResult>('/photos/batch-description', {
    method: 'POST',
    body: JSON.stringify({ photoIds, description })
  })
}

// ---------- People & Faces ----------

export interface FaceBBox { x: number; y: number; width: number; height: number }

export interface Face {
  id: number
  user_id: number
  photo_id: number
  bbox: FaceBBox
  person_id?: number
  /** Assigned person's name, resolved server-side (undefined when unassigned). */
  person_name?: string
  quality?: number
  ignored: boolean
  created_at: string
  /** Eye openness from the eyelid landmarks; null without a measurement. */
  eye_aspect?: number | null
  eye_aspect_68?: number | null
  photo?: Photo
}

export interface Person {
  id: number
  user_id: number
  name: string
  cover_face_id?: number
  cover_filename?: string
  cover_bbox?: FaceBBox
  created_at: string
  updated_at: string
  faceCount?: number
  oldest_photo_at?: string
  newest_photo_at?: string
}

export interface ListPersonsResponse {
  persons: Person[]
  enableLocalFaces: boolean
}

export interface PersonDetails extends Person {
  faces: Face[]
}

export function listPersons() {
  return apiFetch<ListPersonsResponse>('/persons')
}

export function getPersonDetails(id: number) {
  return apiFetch<PersonDetails>(`/persons/${id}`)
}

export function updatePerson(id: number, name: string) {
  return apiFetch<Person>(`/persons/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ name })
  })
}

export function mergePersons(sourceIds: number[], targetId: number) {
  return apiFetch<{ success: boolean }>('/persons/merge', {
    method: 'POST',
    body: JSON.stringify({ sourceIds, targetId })
  })
}

export function assignFaceToPerson(faceId: number, personId: number) {
  return apiFetch<{ success: boolean }>(`/faces/${faceId}/assign`, {
    method: 'POST',
    body: JSON.stringify({ personId })
  })
}

export interface ScanQueueServiceStatus {
  service:
    | 'embedding'
    | 'face_detection'
    | 'face_assignment'
    | 'landmark'        // retired in Epic #383, kept for legacy queue rows
    | 'quality'
    | 'geocoding'
    | 'thumbnail'
    | 'poi_detection'
    | 'text_ocr'
    | 'face_landmarks'
  pending: number
  processing: number
  failed: number
  done: number
}

export interface ScanQueueStatus {
  services: ScanQueueServiceStatus[]
}

export function getScanQueueStatus() {
  return apiFetch<ScanQueueStatus>('/photos/scan-queue/status')
}

export interface FailedJobGroup {
  /** The shared error message, or "(no message)" when null in the DB. */
  errorMsg: string
  /** Number of failed jobs carrying this exact message. */
  count: number
  /** Up to 10 representative photo ids (most-recently-failed first). */
  samplePhotoIds: number[]
  /** ISO timestamp of the most recent failure in this group. */
  lastFailedAt: string | null
}

/**
 * Failed scan-queue jobs for one service, grouped by error message.
 * `service` is one of the ScanQueueServiceStatus['service'] values.
 */
export function getScanQueueFailures(service: string) {
  return apiFetch<{ groups: FailedJobGroup[] }>(
    `/photos/scan-queue/failures?service=${encodeURIComponent(service)}`,
  )
}

export function getPhotosNeedingGpsRescan() {
  return apiFetch<{ ids: number[] }>('/photos/needs-gps-rescan')
}

export function rescanPhotoGps(id: number) {
  return apiFetch<{ gpsFound: boolean; geocoded: boolean; scansQueued: boolean }>(
    `/photos/${id}/rescan-gps`, { method: 'POST' }
  )
}

export function rescanPhotos(force: boolean) {
  return apiFetch<{ queued: number }>('/photos/rescan', {
    method: 'POST',
    body: JSON.stringify({ force })
  })
}

export function retryFailedScans() {
  return apiFetch<{ retried: number }>('/photos/scan-queue/retry-failed', {
    method: 'POST'
  })
}

// Targeted POI recovery (#558): re-run poi_detection only for photos that have
// GPS + a finished embedding but no POI matches yet.
export function redetectMissingPois() {
  return apiFetch<{ queued: number }>('/photos/poi-redetect', {
    method: 'POST'
  })
}

// One-shot POI recovery: re-run poi_detection for every GPS photo with a
// finished embedding but no POI match — also catches race victims that
// redetectMissingPois() skips. Heavier (re-scores legitimately empty photos).
export function redetectEmptyPois() {
  return apiFetch<{ queued: number }>('/photos/poi-redetect-empty', {
    method: 'POST'
  })
}

export function cancelPendingScans() {
  return apiFetch<{ cancelled: number }>('/photos/scan-queue/cancel', {
    method: 'POST'
  })
}

export function recomputeAutoCrops() {
  return apiFetch<{ updated: number }>('/photos/recompute-auto-crops', {
    method: 'POST'
  })
}

export function recomputeTransformSuggestions(opts: { force?: boolean } = {}) {
  return apiFetch<{ updated: number; failed: number; skipped: number; total: number }>(
    '/photos/recompute-transform-suggestions',
    {
      method: 'POST',
      body: JSON.stringify({ force: opts.force ?? false }),
      // 60 min ceiling. The backend keeps running past a client abort
      // anyway (no AbortSignal plumbed in), and the default skip-logic
      // makes re-runs cheap — but a fresh large library can still
      // legitimately take more than 10 minutes.
      timeoutMs: 60 * 60 * 1000,
    },
  )
}

export function reindexPhoto(id: number) {
  return apiFetch<{ success: boolean }>(`/photos/${id}/reindex`, {
    method: 'POST'
  })
}

export function ignoreFace(faceId: number) {
  return apiFetch<{ success: boolean }>(`/faces/${faceId}/ignore`, {
    method: 'POST'
  })
}

export function ignorePersonFaces(personId: number) {
  return apiFetch<{ success: boolean }>(`/persons/${personId}/ignore`, {
    method: 'POST'
  })
}

export function getPhotoFaces(id: number) {
  return apiFetch<{ faces: Face[] }>(`/photos/${id}/faces`)
}

// ---------- Public link visibility ----------

export interface UpdatePhotoLinkVisibilityResponse {
  success: boolean
  /** Number of photos whose flag actually changed. */
  updated: number
}

export interface SetKnownFaceLinkVisibilityResponse {
  success: boolean
  /** Photos whose setting was changed by this pass. */
  updated: number
  /** Photos that already carried the requested setting. */
  unchanged: number
}

/** Set how photos behave in anonymous public-link views. */
export function updatePhotoLinkVisibility(photoIds: number[], visibility: PhotoLinkVisibility) {
  return apiFetch<UpdatePhotoLinkVisibilityResponse>('/photos/link-visibility', {
    method: 'POST',
    body: JSON.stringify({ photoIds, visibility })
  })
}

/**
 * Bulk pass over every photo showing a face assigned to a named person.
 * Without `albumId` it covers the caller's whole library.
 */
export function setKnownFaceLinkVisibility(
  visibility: PhotoLinkVisibility,
  opts: { albumId?: number; personIds?: number[] } = {}
) {
  return apiFetch<SetKnownFaceLinkVisibilityResponse>('/photos/link-visibility/known-faces', {
    method: 'POST',
    body: JSON.stringify({ visibility, ...opts })
  })
}

// ---------- Curation ----------

export function updatePhotoCuration(id: number, status: CurationStatus) {
  return apiFetch<{ success: boolean }>(`/photos/${id}/curation`, {
    method: 'PATCH',
    body: JSON.stringify({ status })
  })
}

export function hardDeletePhoto(id: number) {
  return apiFetch<DeleteResponse>(`/photos/${id}/hard`, {
    method: 'DELETE'
  })
}

export interface BatchDeleteSkippedPhoto {
  id: number
  reason: 'not_owner' | 'readonly'
}

export interface BatchDeleteResult {
  deleted: number[]
  skipped: BatchDeleteSkippedPhoto[]
}

export function batchDeletePhotos(photoIds: number[]) {
  return apiFetch<BatchDeleteResult>('/photos/batch-delete', {
    method: 'POST',
    body: JSON.stringify({ photoIds })
  })
}

// ---------- Destructive: Purge ----------

export interface PurgeFilesResult {
  deleted: boolean
  uploadsRemoved: number
  thumbnailsRemoved: number
  failures: number
}

export interface PurgeEmbeddingServiceResult {
  called: boolean
  ok: boolean
  deleted: number
  error: string
}

export interface PurgeResult {
  success: boolean
  dbCounts: Record<string, number>
  files: PurgeFilesResult
  embeddingService: PurgeEmbeddingServiceResult
}

/**
 * Purge every photo-related row in the database (photos, albums, faces,
 * persons, scan queue, …). When `deleteFiles` is true, the stored originals
 * and all cached thumbnails are removed from disk as well. Requires the
 * `photos.purge` permission.
 */
export function purgePhotos(deleteFiles: boolean) {
  return apiFetch<PurgeResult>('/photos/purge', {
    method: 'POST',
    body: JSON.stringify({ deleteFiles })
  })
}

// ---------- Albums ----------

export type AlbumAccessLevel = 'read' | 'write' | 'write_share'

export interface Album {
  id: number
  user_id: number
  name: string
  description?: string
  event_name?: string
  cover_photo_id?: number
  cover_filename?: string
  display_mode: 'grid' | 'map'
  newest_photo_at?: string
  oldest_photo_at?: string
  photo_count: number
  is_shared: boolean
  created_at: string
  updated_at: string
  /** Access level of the current caller relative to this album. */
  my_access_level?: 'owner' | AlbumAccessLevel
}

export type ActiveView = 'all' | 'favorites' | 'consensus' | 'others-favorites' | 'custom'

export interface ViewConfig {
  hideFilter: 'none' | 'mine' | 'consensus'
  hideConsensusMin?: number
  favFilter: 'all' | 'mine' | 'any' | 'consensus' | 'others-not-mine'
  favConsensusMin?: number
}

export interface PhotoCurationStats {
  fav_count: number
  hide_count: number
  member_count: number
}

export interface AlbumUserSettings {
  album_id: number
  user_id: number
  hide_mode: 'mine' | 'all'
  active_view: ActiveView
  view_config?: ViewConfig | null
  cover_photo_id?: number | null
  /**
   * Per-album override for adopting other people's group reviews: null
   * inherits the global default (documentation/group-review-adoption.md).
   */
  group_review_adoption?: 'on' | 'off' | null
}

export interface AlbumPhoto extends Photo {
  added_by_user_id?: number
  added_at: string
  curation_stats?: PhotoCurationStats
}

export interface AlbumWithPhotos extends Album {
  photos: AlbumPhoto[]
  settings?: AlbumUserSettings
  role: 'owner' | 'admin' | 'contributor' | 'viewer'
}

export function listAlbums() {
  return apiFetch<{ albums: Album[] }>('/albums')
}

export function getAlbum(id: number, includePhotos = true) {
  // Pass includePhotos=false to fetch album metadata only (count, date span,
  // cover, settings). The heavy per-photo array is then loaded separately via
  // getAlbumPhotos so the grid can paint without waiting on the full payload.
  const suffix = includePhotos ? '' : '?includePhotos=false'
  return apiFetch<AlbumWithPhotos>(`/albums/${id}${suffix}`)
}

export function getAlbumPhotos(id: number) {
  return apiFetch<{ photos: AlbumPhoto[] }>(`/albums/${id}/photos`)
}

export function createAlbum(name: string, description?: string, displayMode?: 'grid' | 'map') {
  return apiFetch<Album>('/albums', {
    method: 'POST',
    body: JSON.stringify({ name, description, displayMode })
  })
}

export function updateAlbum(id: number, patch: { name?: string; description?: string; coverPhotoId?: number | null; displayMode?: 'grid' | 'map' }) {
  return apiFetch<Album>('/albums', {
    method: 'PATCH',
    body: JSON.stringify({ id, ...patch })
  })
}

export function deleteAlbum(id: number) {
  return apiFetch<DeleteResponse>(`/albums/${id}`, {
    method: 'DELETE'
  })
}

export function addPhotoToAlbum(albumId: number, photoId: number) {
  return apiFetch<{ success: boolean }>('/albums/photos', {
    method: 'POST',
    body: JSON.stringify({ albumId, photoId })
  })
}

export function getPhotosAlbums(ids: number[]) {
  return apiFetch<{ results: { photoId: number; albumIds: number[] }[] }>(`/photos/albums?ids=${ids.join(',')}`)
}

export interface PhotoLocationAlbum { id: number; name: string }
export interface PhotoLocationPerson { id: number; name: string }
export interface PhotoLocationsResponse {
  photoId: number
  albums: PhotoLocationAlbum[]
  persons: PhotoLocationPerson[]
  hasGps: boolean
}

/** Jump destinations for a single photo (albums / persons / map). */
export function getPhotoLocations(id: number) {
  return apiFetch<PhotoLocationsResponse>(`/photos/${id}/locations`)
}

export function batchUpdateAlbumPhotos(albumIds: number[], photoIds: number[], action: 'add' | 'remove') {
  return apiFetch<{ success: boolean }>('/albums/photos/batch', {
    method: 'POST',
    body: JSON.stringify({ albumIds, photoIds, action })
  })
}

export function shareAlbum(albumId: number, userId: number, accessLevel: AlbumAccessLevel) {
  return apiFetch<{ success: boolean }>('/albums/share', {
    method: 'POST',
    body: JSON.stringify({ albumId, userId, accessLevel })
  })
}

export interface AlbumShareWithUser {
  album_id: number
  user_id: number
  access_level: AlbumAccessLevel
  /** Creator of the share. NULL for legacy rows (treated as owner-created). */
  invited_by_user_id: number | null
  user_name: string
  user_email: string
}

export interface AlbumPublicLink {
  id: number
  album_id: number
  token: string
  created_by_user_id: number
  created_at: string
  expires_at?: string
}

export type PublicLinkExpiry = '7d' | '30d' | '90d' | undefined

export function getAlbumShares(albumId: number) {
  return apiFetch<{ shares: AlbumShareWithUser[]; publicLink?: AlbumPublicLink }>(`/albums/${albumId}/shares`)
}

export interface ShareableUser {
  id: number
  name: string
  email: string
}

export function getAlbumShareableUsers(albumId: number) {
  return apiFetch<{ users: ShareableUser[] }>(`/albums/${albumId}/shareable-users`)
}

export function removeAlbumShare(albumId: number, userId: number) {
  return apiFetch<{ success: boolean }>(`/albums/${albumId}/shares/${userId}`, {
    method: 'DELETE'
  })
}

export function leaveAlbum(albumId: number) {
  return apiFetch<{ success: boolean }>(`/albums/${albumId}/leave`, {
    method: 'DELETE'
  })
}

export function createAlbumPublicLink(albumId: number, expiresIn?: PublicLinkExpiry) {
  return apiFetch<AlbumPublicLink>(`/albums/${albumId}/public-link`, {
    method: 'POST',
    body: JSON.stringify(expiresIn ? { expiresIn } : {})
  })
}

export function deleteAlbumPublicLink(albumId: number) {
  return apiFetch<{ success: boolean }>(`/albums/${albumId}/public-link`, {
    method: 'DELETE'
  })
}

export interface PublicAlbumPhoto {
  id: number
  filename: string
  original_name: string
  mime_type: string
  size: number
  taken_at?: string
  created_at: string
  latitude?: number
  longitude?: number
  location_name?: string
  location_city?: string
  location_country?: string
  ai_quality_score?: number
  auto_crop?: { x: number; y: number }
  description?: string
  /** Photo is a cover of a similarity group curated by the album owner. */
  is_highlight?: boolean
}

export interface PublicAlbumResponse {
  id: number
  name: string
  description?: string
  display_mode: 'grid' | 'map'
  cover_filename?: string
  newest_photo_at?: string
  oldest_photo_at?: string
  photo_count: number
  photos: PublicAlbumPhoto[]
}

export function getPublicAlbum(token: string) {
  return apiFetch<PublicAlbumResponse>(`/albums/public/${token}`)
}

export function batchFavoritePhotos(albumId: number, photoIds: number[]) {
  return apiFetch<{ success: boolean; favorited: number }>(`/albums/${albumId}/batch-favorite`, {
    method: 'POST',
    body: JSON.stringify({ photoIds })
  })
}

export function updateAlbumUserSettings(albumId: number, settings: Partial<AlbumUserSettings>) {
  const { album_id, user_id, ...rest } = settings as any
  const req: Record<string, unknown> = {}
  if (rest.hide_mode) req.hideMode = rest.hide_mode
  if (rest.active_view) req.activeView = rest.active_view
  if (rest.view_config !== undefined) req.viewConfig = rest.view_config
  if (rest.cover_photo_id !== undefined) req.coverPhotoId = rest.cover_photo_id
  if (rest.group_review_adoption !== undefined) req.groupReviewAdoption = rest.group_review_adoption

  return apiFetch<AlbumUserSettings>(`/albums/${albumId}/settings`, {
    method: 'PATCH',
    body: JSON.stringify(req)
  })
}

// ---------- Photo Groups ----------

export interface PhotoGroup {
  id: number
  user_id: number
  cover_photo_id?: number
  reviewed_at?: string
  /**
   * Who closed the group: 'user' (you did) or 'adopted' (taken over from
   * somebody else's review — see documentation/group-review-adoption.md). Absent
   * while the group is still open.
   */
  review_source?: 'user' | 'adopted'
  created_at: string
  member_count: number
  photo_ids: number[]
  // AI auto-pick (Track I). Absent until the group has been scored.
  ai_picked_photo_ids?: number[]
  ai_picked_confidence?: 'high' | 'medium' | 'low'
  ai_picked_at?: string
  /**
   * Portrait/landscape format group setting
   * (documentation/plans/orientierungs-varianten.md). Absent = 'auto'.
   */
  orientation_variants?: 'auto' | 'off'
  /** Visible members per side while the group forms a format group. */
  variants?: OrientationVariants
}

export function findPhotoGroups() {
  return apiFetch<{ groups_created: number; total_photos_grouped: number }>('/photos/find-groups', {
    method: 'POST'
  })
}

export function listPhotoGroups() {
  return apiFetch<{ groups: PhotoGroup[] }>('/photos/groups')
}

export function getNextUnreviewedGroup() {
  return apiFetch<PhotoGroup | null>('/photos/groups/next-unreviewed')
}

export function reviewPhotoGroup(id: number, photoIds?: number[]) {
  return apiFetch<{ success: boolean }>(`/photos/groups/${id}/review`, {
    method: 'POST',
    // Always send a JSON body (even if empty) — Encore.ts can't parse
    // a missing/empty body against the `{ photoIds?: number[] }`
    // schema and would reject with 400 invalid_argument.
    body: JSON.stringify(photoIds ? { photoIds } : {}),
  })
}

// ---------- Adopting other people's group reviews ----------

/**
 * Take an adopted group back for a real review: the hides made on your
 * behalf are dropped and the stack reappears as open work.
 */
export function reclaimAdoptedGroup(id: number) {
  return apiFetch<{ groups_reopened: number; photos_restored: number }>(
    `/photos/groups/${id}/adoption/revert`,
    { method: 'POST' },
  )
}

/** The global default for adopting other people's group reviews. */
export function getGroupReviewAdoption() {
  return apiFetch<{ enabled: boolean }>('/photos/groups/adoption')
}

export function setGroupReviewAdoption(enabled: boolean) {
  return apiFetch<{ enabled: boolean }>('/photos/groups/adoption', {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  })
}

// ---------- Orientation variants (portrait + landscape of one motif) ----------

/** The user's global switch: show only the side that fits the screen. */
export function getCollapseOrientationVariants() {
  return apiFetch<{ enabled: boolean }>('/photos/groups/orientation-variants')
}

export function setCollapseOrientationVariants(enabled: boolean) {
  return apiFetch<{ enabled: boolean }>('/photos/groups/orientation-variants', {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  })
}

/**
 * "Nicht dasselbe Motiv" (`off`) / "Als Formatpaar behandeln" (`auto`) on
 * one group. Immediately reversible.
 */
export function setGroupOrientationVariants(groupId: number, mode: 'auto' | 'off') {
  return apiFetch<{ success: boolean; mode: 'auto' | 'off' }>(`/photos/groups/${groupId}/variants`, {
    method: 'PATCH',
    body: JSON.stringify({ mode }),
  })
}

// ---------- AI Auto-Pick (Track I) ----------

export function recomputeAiPicks() {
  return apiFetch<{ groups_scored: number; groups_skipped: number }>(
    '/photos/groups/recompute-ai-picks',
    { method: 'POST' },
  )
}

export function acceptAiPick(id: number) {
  return apiFetch<{ success: boolean; hidden_count: number }>(
    `/photos/groups/${id}/accept-ai-pick`,
    { method: 'POST' },
  )
}

/**
 * Phase 2: adopt the peer-consensus decisions for one group. The
 * server applies the conservative rule (hide iff ≥1 peer hidden AND
 * 0 peer favorites) and returns the per-bucket counts that the UI
 * surfaces in a toast afterwards.
 */
export interface PeerConsensusResult {
  success: boolean
  hidden_count: number
  kept_count: number
  no_signal_count: number
}

export function acceptPeerConsensus(id: number) {
  return apiFetch<PeerConsensusResult>(
    `/photos/groups/${id}/accept-peer-consensus`,
    { method: 'POST' },
  )
}

/**
 * Manual single-pick action (Stufe C). Keeps the supplied photos,
 * hides the rest, marks the group reviewed. Used by the One-Click-Pick
 * UI in the review queue for 2- and 3-photo groups.
 */
/**
 * "Bestes je Format behalten": keep the best-rated photo of every
 * orientation in the group, hide the rest, mark the group reviewed.
 */
export function keepBestPerOrientation(groupId: number) {
  return apiFetch<{ success: boolean; hidden_count: number; kept_photo_ids: number[] }>(
    `/photos/groups/${groupId}/keep-best-per-orientation`,
    { method: 'POST' },
  )
}

export function pickPhotosInGroup(groupId: number, photoIds: number[]) {
  return apiFetch<{ success: boolean; hidden_count: number }>(
    `/photos/groups/${groupId}/pick-photos`,
    {
      method: 'POST',
      body: JSON.stringify({ photoIds }),
    },
  )
}

export function bulkAcceptHighConfidenceAiPicks() {
  return apiFetch<{ groups_accepted: number; hidden_count: number }>(
    '/photos/groups/bulk-accept-ai-picks',
    { method: 'POST' },
  )
}

export interface AiPickCalibrationEntry {
  group_id: number
  group_confidence: 'high' | 'medium' | 'low' | null
  group_ai_picked_photo_ids: number[]
  reviewed_at: string
  photos: Array<{
    photo_id: number
    user_kept: boolean
    ai_picked: boolean
    has_face: boolean
    signals: Record<string, number>
  }>
}

export function getAiPickCalibration() {
  return apiFetch<{ entries: AiPickCalibrationEntry[] }>(
    '/photos/groups/ai-pick-calibration',
  )
}

// ---------- Review Queue (Track I — Rapid Review) ----------

export interface ReviewQueuePhoto {
  id: number
  filename: string
  taken_at: string | null
  curation: 'visible' | 'hidden' | 'favorite'
  ai_picked: boolean
  /** Pixel dimensions as written by the face scan; null until scanned. */
  width: number | null
  height: number | null
  /** AI quality score (0..1), or null when the photo hasn't been scored yet. */
  ai_quality_score: number | null
  /**
   * Aggregated curation status from other album-peers (Phase 1). Only
   * explicit `hidden` and `favorite` rows are counted; `visible` is
   * the implicit default and produces no row. Both 0 ⇒ no peer
   * signal, UI renders no chip.
   */
  peer_curation: {
    hidden: number
    favorite: number
  }
}

export interface ReviewQueueGroup {
  id: number
  cover_photo_id: number | null
  member_count: number
  ai_picked_photo_ids: number[]
  ai_picked_confidence: 'high' | 'medium' | 'low' | null
  /** Δ vs. runner-up; drives the confidence-bar render. */
  runner_up_delta: number | null
  duplicate_candidate: boolean
  duplicate_recommended_photo_id: number | null
  duplicate_deletable_count: number
  duplicate_deletable_bytes: number
  /**
   * The group holds both orientations of one motif
   * (documentation/plans/orientierungs-varianten.md): tag "Hoch + Quer", action
   * "Bestes je Format behalten", chip "Formatpaare".
   */
  orientation_pair: boolean
  photos: ReviewQueuePhoto[]
}

export interface ReviewQueueUserCalibration {
  fitted_at: string
  top1_accuracy_face: number
  top1_accuracy_non_face: number
  pair_count_face: number
  pair_count_non_face: number
}

export interface ReviewQueueResponse {
  total: number
  high_confidence_total: number
  offset: number
  groups: ReviewQueueGroup[]
  user_calibration: ReviewQueueUserCalibration | null
}

export function getReviewQueue(opts: {
  offset?: number
  limit?: number
  confidence?: 'high' | 'medium' | 'low'
  /** Only groups that hold both orientations of one motif. */
  orientationPair?: boolean
} = {}) {
  const sp = new URLSearchParams()
  if (opts.offset !== undefined) sp.set('offset', String(opts.offset))
  if (opts.limit !== undefined) sp.set('limit', String(opts.limit))
  if (opts.confidence) sp.set('confidence', opts.confidence)
  if (opts.orientationPair) sp.set('orientationPair', 'true')
  const qs = sp.toString()
  return apiFetch<ReviewQueueResponse>(
    `/photos/groups/review-queue${qs ? `?${qs}` : ''}`,
  )
}

export interface DeleteDuplicateGroupResult {
  deleted: number[]
  kept_photo_id: number
  freed_bytes: number
  file_cleanup_failed: number
}

export function deleteDuplicatePhotoGroup(groupId: number) {
  return apiFetch<DeleteDuplicateGroupResult>(`/photos/groups/${groupId}/delete-duplicates`, {
    method: 'POST',
  })
}

export function backfillPhotoDimensions() {
  return apiFetch<{ scanned: number; updated: number; failed: number }>(
    '/photos/backfill-dimensions',
    { method: 'POST' },
  )
}

export interface FaceSharpnessBackfillResult {
  photos_scanned: number
  faces_updated: number
  faces_skipped: number
  photos_failed: number
  /** Cursor for the next batch; null once the pass is complete. */
  next_photo_id: number | null
  remaining_faces: number
}

/** One batch of the per-face sharpness backfill. Resumable — feed
 *  `next_photo_id` back in until it returns null. */
export function backfillFaceSharpness(afterPhotoId?: number) {
  return apiFetch<FaceSharpnessBackfillResult>('/photos/backfill-face-sharpness', {
    method: 'POST',
    body: JSON.stringify(afterPhotoId != null ? { afterPhotoId } : {}),
  })
}

export interface FaceLandmarksBackfillResult {
  /** Photos put into the scan queue by this call (already queued ones are skipped). */
  photos_enqueued: number
  /** Faces still owing landmarks or a ratio, queued or not. */
  faces_pending: number
}

/** Queue the facial-landmark backfill (eyes, mouth). Runs in the
 *  background as the scan-queue service `face_landmarks`. */
export function backfillFaceLandmarks() {
  return apiFetch<FaceLandmarksBackfillResult>('/photos/backfill-face-landmarks', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export interface AiPickWeights {
  face: number[]
  non_face: number[]
}

export interface AiPickWeightsCalibrationResult {
  weights: AiPickWeights
  metadata: {
    pair_count_face: number
    pair_count_non_face: number
    pair_count_skipped_mixed: number
    top1_accuracy_face: number
    top1_accuracy_non_face: number
    top1_accuracy_face_baseline: number
    top1_accuracy_non_face_baseline: number
  }
}

export function calibrateAiPickWeights() {
  return apiFetch<AiPickWeightsCalibrationResult>(
    '/photos/groups/calibrate-ai-pick-weights',
    { method: 'POST' },
  )
}

// ---------- Semantic Search ----------

export interface PhotoSearchResult {
  photoId: number
  score: number
  filename: string
  taken_at?: string
  created_at: string
}

export function searchPhotos(query: string, limit: number = 1000, threshold: number = 0.20) {
  return apiFetch<{ photos: Photo[] }>('/photos/search', {
    method: 'POST',
    body: JSON.stringify({ query, limit, threshold })
  })
}

/** Structured breakdown of a natural-language query returned by the backend. */
export interface ParsedQuery {
  semanticQuery: string
  fromDate?: string
  toDate?: string
  location?: string
}

export interface NaturalSearchResult extends PhotoSearchResult {
  location_city?: string
  location_country?: string
}

/**
 * Semantic + structural photo search.
 * Understands queries like "Kirchen in München von 2004 bis 2017":
 * the backend parses location and date filters out and combines them with
 * the CLIP semantic similarity search.
 */
export function searchPhotosNatural(query: string, limit: number = 500, threshold: number = 0.18) {
  return apiFetch<{ results: NaturalSearchResult[]; parsed: ParsedQuery }>('/photos/search/natural', {
    method: 'POST',
    body: JSON.stringify({ query, limit, threshold })
  })
}

export interface PoiMatchItem {
  id: number
  qid: string | null
  osmRef: string
  name: string
  nameDe: string | null
  wikipediaUrl: string | null
  commonsImageUrl: string | null
  distanceM: number | null
  matchScore: number
  ambiguous: boolean
  source: string
  regionSlug: string | null
  createdAt: string
}

export function getPhotoPoiMatches(id: number) {
  return apiFetch<{ matches: PoiMatchItem[] }>(`/photos/${id}/poi-matches`)
}

// ---------- Text in photos (OCR) ----------

/** One recognised line, positioned relative to the image (0..1 on both axes). */
export interface PhotoOcrBlock {
  text: string
  confidence: number
  /** The four corner points — the detector's quad, not an aligned box. */
  polygon: { x: number; y: number }[]
  left: number
  top: number
  right: number
  bottom: number
}

export interface PhotoOcrResult {
  photo_id: number
  blocks: PhotoOcrBlock[]
  full_text: string
  mean_confidence: number
  scanned_at: string
}

/**
 * The text recognised inside a photo. `ocr` is null when the photo has not
 * been through recognition yet — which the UI shows differently from a photo
 * that was scanned and simply has no text on it.
 */
export function getPhotoOcr(id: number) {
  return apiFetch<{ ocr: PhotoOcrResult | null }>(`/photos/${id}/ocr`)
}

// ---------- Service Health ----------

export type ExternalServiceName = 'insightface' | 'embedding'

export interface ExternalServiceHealth {
  name: ExternalServiceName
  available: boolean
  lastChecked: string | null
  lastError: string | null
}

export interface ServerPressureStatus {
  underPressure: boolean
  eventLoopLagMs: number
}

export function getExternalServiceHealth(signal?: AbortSignal) {
  return apiFetch<{ services: ExternalServiceHealth[]; serverPressure: ServerPressureStatus }>(
    '/photos/service-health',
    { signal, timeoutMs: 10_000 }
  )
}

export function listPhotoUploaders() {
  return apiFetch<{ uploaders: { id: number; name: string }[] }>('/photos/uploaders')
}
