import { http, HttpResponse } from 'msw'
import {
  MOCK_USERS, MOCK_USER, MOCK_ROLES, MOCK_PERMISSIONS,
  MOCK_PHOTOS, MOCK_PERSONS, MOCK_PASSKEYS, MOCK_GROUP,
  MOCK_ALBUMS, MOCK_ALBUM_DETAIL, MOCK_ALBUM_SHARES, MOCK_ALBUM_PUBLIC_LINK,
  MOCK_PUBLIC_ALBUM, MOCK_LIBRARIES, MOCK_AVAILABLE_PATHS,
  MOCK_SCAN_QUEUE_IDLE, MOCK_SERVICES_OK, MOCK_SERVER_PRESSURE_OK,
  MOCK_FACES,
  MOCK_DOCUMENTS, MOCK_DOCUMENT_CATEGORIES, MOCK_DOCUMENT_DETAIL,
  MOCK_DOCUMENT_QUEUE_IDLE, MOCK_INBOX_FOLDERS,
} from './mock-data'
import { makeMultiPagePdf } from './mock-pdf'

// Generates a deterministic placeholder SVG for a photo filename
export function placeholderSvg(filename: string): string {
  const hue = filename.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) % 360
  const label = filename.replace(/\.[^.]+$/, '')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
    <rect width="800" height="600" fill="hsl(${hue},50%,38%)"/>
    <text x="400" y="300" font-family="sans-serif" font-size="40" fill="rgba(255,255,255,0.9)"
          text-anchor="middle" dominant-baseline="middle">${label}</text>
  </svg>`
}

/**
 * The album detail as the real backend hands it over.
 *
 * `AlbumDetailView` first asks for metadata only (`?includePhotos=false`) and
 * hydrates the photo array in a second request, so a handler that always
 * returns photos gives a story an array the app does not have yet — and
 * hides everything that goes wrong while it is missing.
 */
export function albumDetail(request: Request, overrides: Record<string, unknown> = {}) {
  const withPhotos = new URL(request.url).searchParams.get('includePhotos') !== 'false'
  const detail = { ...MOCK_ALBUM_DETAIL, ...overrides }
  return withPhotos ? detail : { ...detail, photos: [] }
}

/**
 * What `public/mock-photos` actually contains. A name that is not in here
 * gets the generated placeholder — which is what a story wants anyway, and
 * keeps the handler from asking the network for something that is not there.
 */
const MOCK_PHOTO_FILES = new Set([
  'castle.jpg',
  'fish.jpg',
  'museum.jpg',
  'seagull.jpg',
  'steak.jpg',
])

/** The basket as the server answers it when nothing lies in it. */
export const EMPTY_BASKET = {
  id: 1,
  name: 'Basket',
  description: null,
  entity_type: null,
  kind: 'basket',
  visibility: 'private',
  group_id: null,
  archived_at: null,
  created_by: 'user',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  favourite: false,
  last_opened_at: null,
  counts: {},
  total: 0,
  can_administer: true,
  members: [],
  hidden_count: 0,
}

export const defaultHandlers = [
  // ── Secondary lookups the detail views load beside their main record ──────
  // (empty by default so a story renders without a per-story handler).
  http.get('/api/documents/tax/sections', () => HttpResponse.json({ items: [] })),
  http.get('/api/groups', () => HttpResponse.json({ items: [] })),
  http.get('/api/documents/:id/collections', () => HttpResponse.json({ items: [] })),
  http.get('/api/document-collections', () => HttpResponse.json({ items: [] })),
  // Collections and the basket (#1548): empty unless a story says otherwise.
  http.get('/api/collections/basket', () => HttpResponse.json(EMPTY_BASKET)),
  http.get('/api/collections/of/:type/:id', () => HttpResponse.json({ items: [] })),
  http.get('/api/collections', () => HttpResponse.json({ items: [] })),
  http.get('/api/finance/documents/:id/transactions', () => HttpResponse.json({ items: [] })),
  http.get('/api/albums/:id/photos', () => HttpResponse.json({ photos: [] })),
  http.get('/api/gallery/grid', () => HttpResponse.json({ total: 0, offset: 0, photos: [] })),
  // ── Users ──────────────────────────────────────────────────────────────────
  http.get('/api/users', () => HttpResponse.json({ users: MOCK_USERS })),
  http.get('/api/users/:id', () => HttpResponse.json(MOCK_USER)),
  http.put('/api/users/:id', () => HttpResponse.json(MOCK_USER)),
  http.delete('/api/users/:id', () => HttpResponse.json({ success: true, message: 'Gelöscht' })),

  // ── Auth ───────────────────────────────────────────────────────────────────
  http.post('/api/auth/login', () =>
    HttpResponse.json({ user: MOCK_USER, token: 'mock-token', refreshToken: 'mock-refresh-token' }),
  ),
  http.post('/api/auth/logout', () =>
    HttpResponse.json({ success: true, message: 'Abgemeldet' }),
  ),
  http.post('/api/auth/refresh', () =>
    HttpResponse.json({ user: MOCK_USER, token: 'mock-token-refreshed', refreshToken: 'mock-refresh-token-refreshed' }),
  ),
  http.post('/api/auth/password', () => HttpResponse.json({ success: true })),
  http.post('/api/auth/request-password-reset', () =>
    HttpResponse.json({ success: true, message: 'Sofern die Adresse bekannt ist, wurde ein Link versendet.' }),
  ),
  http.post('/api/auth/reset-password', () =>
    HttpResponse.json({ success: true, message: 'Passwort wurde zurückgesetzt.' }),
  ),

  // ── Passkeys ───────────────────────────────────────────────────────────────
  http.get('/api/auth/passkeys', () =>
    HttpResponse.json({ passkeys: MOCK_PASSKEYS }),
  ),
  http.delete('/api/auth/passkeys/:credentialId', () =>
    HttpResponse.json({ success: true, message: 'Gelöscht' }),
  ),

  // ── Roles & Permissions ────────────────────────────────────────────────────
  http.get('/api/roles', () => HttpResponse.json({ roles: MOCK_ROLES })),
  http.post('/api/roles', () => HttpResponse.json(MOCK_ROLES[0]!)),
  http.delete('/api/roles/:id', () =>
    HttpResponse.json({ success: true, message: 'Gelöscht' }),
  ),
  http.get('/api/permissions', () =>
    HttpResponse.json({ permissions: MOCK_PERMISSIONS }),
  ),
  http.post('/api/roles/:id/permissions', () =>
    HttpResponse.json({ roleId: 1, permissions: MOCK_PERMISSIONS }),
  ),
  http.delete('/api/roles/:id/permissions/:permId', () =>
    HttpResponse.json({ success: true, message: 'Entfernt' }),
  ),
  http.post('/api/users/:id/roles', () =>
    HttpResponse.json({ userId: 1, roles: MOCK_USER.roles }),
  ),
  http.delete('/api/users/:id/roles/:roleId', () =>
    HttpResponse.json({ success: true, message: 'Entfernt' }),
  ),

  // ── Photos ─────────────────────────────────────────────────────────────────
  http.get('/api/photos', () => HttpResponse.json({ photos: MOCK_PHOTOS })),
  http.get('/api/photos/index', () => HttpResponse.json({ photos: MOCK_PHOTOS })),
  http.get('/api/photos/details', ({ request }) => {
    const url = new URL(request.url)
    const ids = (url.searchParams.get('ids') ?? '').split(',').map((s) => Number(s)).filter(Boolean)
    const photos = ids.length === 0
      ? MOCK_PHOTOS
      : MOCK_PHOTOS.filter((p) => ids.includes(p.id))
    return HttpResponse.json({ photos })
  }),
  http.delete('/api/photos/:id', () =>
    HttpResponse.json({ success: true, message: 'Gelöscht' }),
  ),
  http.delete('/api/photos/:id/hard', () =>
    HttpResponse.json({ success: true, message: 'Endgültig gelöscht' }),
  ),
  http.patch('/api/photos/:id/curation', () => HttpResponse.json({ success: true })),
  http.patch('/api/photos/:id/date', () =>
    HttpResponse.json({ success: true, taken_at: '2024-01-01T00:00:00Z' }),
  ),
  http.patch('/api/photos/:id/description', () =>
    HttpResponse.json({ success: true, description: '' }),
  ),
  http.post('/api/photos/:id/refresh-metadata', () =>
    HttpResponse.json({ success: true, taken_at: '2024-01-01T00:00:00Z' }),
  ),
  http.get('/api/photos/scan-queue/status', () => HttpResponse.json(MOCK_SCAN_QUEUE_IDLE)),
  http.post('/api/photos/scan-queue/retry-failed', () => HttpResponse.json({ retried: 0 })),
  http.post('/api/photos/scan-queue/cancel', () => HttpResponse.json({ cancelled: 0 })),
  http.post('/api/photos/rescan', () => HttpResponse.json({ queued: 0 })),
  http.get('/api/photos/needs-gps-rescan', () => HttpResponse.json({ ids: [] })),
  http.post('/api/photos/:id/rescan-gps', () =>
    HttpResponse.json({ gpsFound: false, geocoded: false, scansQueued: false }),
  ),
  http.post('/api/photos/recompute-auto-crops', () => HttpResponse.json({ updated: 0 })),
  http.post('/api/photos/purge', () =>
    HttpResponse.json({
      success: true,
      dbCounts: { photos: 0, faces: 0, persons: 0 },
      files: { deleted: true, uploadsRemoved: 0, thumbnailsRemoved: 0, failures: 0 },
      embeddingService: { called: true, ok: true, deleted: 0, error: '' },
    }),
  ),
  http.get('/api/photos/service-health', () =>
    HttpResponse.json({ services: MOCK_SERVICES_OK, serverPressure: MOCK_SERVER_PRESSURE_OK }),
  ),
  http.post('/api/photos/find-groups', () =>
    HttpResponse.json({ groups_created: 1, total_photos_grouped: 3 }),
  ),
  http.get('/api/photos/groups', () =>
    HttpResponse.json({ groups: [MOCK_GROUP] }),
  ),
  http.get('/api/photos/groups/next-unreviewed', () =>
    HttpResponse.json(null),
  ),
  http.post('/api/photos/groups/:id/review', () =>
    HttpResponse.json({ success: true }),
  ),
  http.post('/api/photos/groups/:id/keep-best-per-orientation', () =>
    HttpResponse.json({ success: true, hidden_count: 1, kept_photo_ids: [6, 8] }),
  ),
  http.patch('/api/photos/groups/:id/variants', async ({ request }) => {
    const body = (await request.json()) as { mode: 'auto' | 'off' }
    return HttpResponse.json({ success: true, mode: body.mode })
  }),
  http.get('/api/photos/groups/orientation-variants', () => HttpResponse.json({ enabled: true })),
  http.patch('/api/photos/groups/orientation-variants', async ({ request }) => {
    const body = (await request.json()) as { enabled: boolean }
    return HttpResponse.json({ enabled: body.enabled })
  }),
  http.post('/api/photos/search', () =>
    HttpResponse.json({ photos: [] }),
  ),
  http.post('/api/photos/search/natural', () =>
    HttpResponse.json({ results: [], parsed: { semanticQuery: '' } }),
  ),
  http.get('/api/photos/refresh-metadata', () =>
    HttpResponse.json({ ids: [] }),
  ),
  http.post('/api/photos/capture-time-repair', () =>
    HttpResponse.json({ found: 0, repaired: 0, failed: 0 }),
  ),
  http.get('/api/photos/albums', () =>
    HttpResponse.json({ results: [] }),
  ),
  http.get('/api/photos/:id/locations', ({ params }) =>
    HttpResponse.json({
      photoId: Number(params.id),
      albums: [{ id: 1, name: MOCK_ALBUMS[0]!.name }],
      persons: [],
      hasGps: true,
    }),
  ),

  // ── Photo thumbnails: serve from /mock-photos/ or generated SVG ────────────
  http.get('/api/photos/file/:filename', async ({ params }) => {
    const filename = params.filename as string
    // Only ask for a file that is actually in `public/mock-photos`. Fetching
    // a missing one from inside a handler leaves a request the service worker
    // never settles: the page then never goes quiet, and the test runner gave
    // up after 15 seconds waiting for `networkidle`. Three of the filenames
    // the stories use describe a photo nobody ever added — they were always
    // meant to fall through to the placeholder, and now they do so without
    // touching the network.
    if (MOCK_PHOTO_FILES.has(filename)) {
      try {
        const res = await fetch(`/mock-photos/${filename}`)
        if (res.ok) {
          const blob = await res.blob()
          return new Response(blob, {
            headers: { 'Content-Type': blob.type || 'image/jpeg' },
          })
        }
      } catch {
        // fall through to placeholder
      }
    }
    const svg = placeholderSvg(filename)
    return new HttpResponse(svg, {
      headers: { 'Content-Type': 'image/svg+xml' },
    })
  }),

  // ── Document thumbnails ───────────────────────────────────────────────────
  // `DocumentThumbnail` fetches this itself; without a handler the request
  // leaves the page short of `networkidle` and the test runner waits it out.
  http.get('/api/documents/:id/thumbnail', ({ params }) => {
    const svg = placeholderSvg(`dokument-${params.id as string}`)
    return new HttpResponse(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
  }),

  // ── Persons & Faces ────────────────────────────────────────────────────────
  http.get('/api/persons', () =>
    HttpResponse.json({ persons: MOCK_PERSONS, enableLocalFaces: false }),
  ),
  http.get('/api/persons/:id', () =>
    HttpResponse.json({ ...MOCK_PERSONS[0]!, faces: [] }),
  ),
  http.patch('/api/persons/:id', () => HttpResponse.json(MOCK_PERSONS[0]!)),
  http.post('/api/persons/merge', () => HttpResponse.json({ success: true })),
  http.post('/api/faces/:id/assign', () => HttpResponse.json({ success: true })),
  http.post('/api/faces/:id/ignore', () => HttpResponse.json({ success: true })),
  http.post('/api/persons/:id/ignore', () => HttpResponse.json({ success: true })),
  http.get('/api/photos/:id/faces', () => HttpResponse.json({ faces: MOCK_FACES })),
  http.post('/api/photos/:id/reindex', () => HttpResponse.json({ success: true })),

  // ── Albums ─────────────────────────────────────────────────────────────────
  http.get('/api/albums', () => HttpResponse.json({ albums: MOCK_ALBUMS })),
  http.post('/api/albums', () => HttpResponse.json(MOCK_ALBUMS[0]!)),
  http.patch('/api/albums', () => HttpResponse.json(MOCK_ALBUMS[0]!)),
  http.get('/api/albums/:id', ({ request }) => HttpResponse.json(albumDetail(request))),
  http.delete('/api/albums/:id', () =>
    HttpResponse.json({ success: true, message: 'Gelöscht' }),
  ),
  http.post('/api/albums/photos', () => HttpResponse.json({ success: true })),
  http.post('/api/albums/photos/batch', () => HttpResponse.json({ success: true })),
  http.patch('/api/albums/:id/settings', () =>
    HttpResponse.json(MOCK_ALBUM_DETAIL.settings),
  ),
  http.post('/api/albums/:id/batch-favorite', () =>
    HttpResponse.json({ success: true, favorited: 0 }),
  ),
  http.post('/api/albums/share', () => HttpResponse.json({ success: true })),
  http.get('/api/albums/:id/shares', () =>
    HttpResponse.json({ shares: MOCK_ALBUM_SHARES, publicLink: MOCK_ALBUM_PUBLIC_LINK }),
  ),
  http.delete('/api/albums/:id/shares/:userId', () =>
    HttpResponse.json({ success: true }),
  ),
  http.post('/api/albums/:id/public-link', () =>
    HttpResponse.json(MOCK_ALBUM_PUBLIC_LINK),
  ),
  http.delete('/api/albums/:id/public-link', () =>
    HttpResponse.json({ success: true }),
  ),
  http.get('/api/albums/public/:token', () => HttpResponse.json(MOCK_PUBLIC_ALBUM)),

  // ── Libraries ──────────────────────────────────────────────────────────────
  http.get('/api/libraries', () => HttpResponse.json({ libraries: MOCK_LIBRARIES })),
  http.get('/api/libraries/available-paths', () => HttpResponse.json(MOCK_AVAILABLE_PATHS)),
  http.get('/api/libraries/:id', ({ params }) => {
    const id = Number(params.id)
    const lib = MOCK_LIBRARIES.find((l) => l.id === id) ?? MOCK_LIBRARIES[0]!
    return HttpResponse.json(lib)
  }),
  http.post('/api/libraries', () => HttpResponse.json(MOCK_LIBRARIES[0]!)),
  http.patch('/api/libraries/:id', () => HttpResponse.json(MOCK_LIBRARIES[0]!)),
  http.delete('/api/libraries/:id', () => HttpResponse.json({ success: true })),
  http.post('/api/libraries/:id/scan', () =>
    HttpResponse.json({
      scanned: 42, imported: 10, skipped_duplicate: 30,
      skipped_unsupported: 1, skipped_empty: 0, errors: 1,
    }),
  ),
  http.post('/api/libraries/:id/reconcile', () => HttpResponse.json({ removed: 0 })),

  // ── Documents ──────────────────────────────────────────────────────────────
  http.get('/api/documents', ({ request }) => {
    const url = new URL(request.url)
    const category = url.searchParams.get('category')
    const status = url.searchParams.get('status')
    let items = MOCK_DOCUMENTS
    if (category) items = items.filter((d) => d.category_slug === category)
    if (status) items = items.filter((d) => d.status === status)
    return HttpResponse.json({ items, total: items.length })
  }),
  http.get('/api/documents/search', ({ request }) => {
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    const mode = (url.searchParams.get('mode') ?? 'hybrid') as 'fts' | 'semantic' | 'hybrid'
    const items = q.length === 0
      ? MOCK_DOCUMENTS
      : MOCK_DOCUMENTS.filter((d) =>
        (d.title ?? '').toLowerCase().includes(q) ||
        d.original_filename.toLowerCase().includes(q) ||
        (d.sender ?? '').toLowerCase().includes(q) ||
        d.tags.some((t) => t.toLowerCase().includes(q)),
      )
    return HttpResponse.json({ items, mode, query: q })
  }),
  http.get('/api/document-categories', () =>
    HttpResponse.json({ items: MOCK_DOCUMENT_CATEGORIES }),
  ),
  http.get('/api/document-types', () =>
    HttpResponse.json({
      items: [
        { slug: 'rechnung', name: 'Rechnung / Mahnung' },
        { slug: 'vertrag', name: 'Vertrag / Police' },
        { slug: 'bescheid', name: 'Bescheid / Festsetzung' },
        { slug: 'gutschrift', name: 'Gutschrift / Erstattung' },
        { slug: 'bescheinigung', name: 'Bescheinigung / Nachweis' },
      ],
    }),
  ),
  http.get('/api/document-queue/status', () =>
    HttpResponse.json(MOCK_DOCUMENT_QUEUE_IDLE),
  ),
  http.get('/api/documents/subject-persons', () => HttpResponse.json({ items: [] })),
  http.get('/api/documents/inbox-folders', () => HttpResponse.json(MOCK_INBOX_FOLDERS)),
  http.get('/api/documents/:id', ({ params }) => {
    const id = Number(params.id)
    const summary = MOCK_DOCUMENTS.find((d) => d.id === id) ?? MOCK_DOCUMENTS[0]!
    return HttpResponse.json({
      ...MOCK_DOCUMENT_DETAIL,
      ...summary,
      summary: MOCK_DOCUMENT_DETAIL.summary,
      extracted_text_preview: MOCK_DOCUMENT_DETAIL.extracted_text_preview,
    })
  }),
  http.patch('/api/documents/:id', async ({ params, request }) => {
    const id = Number(params.id)
    const summary = MOCK_DOCUMENTS.find((d) => d.id === id) ?? MOCK_DOCUMENTS[0]!
    const patch = (await request.json().catch(() => ({}))) as Record<string, unknown>
    return HttpResponse.json({
      ...summary,
      ...patch,
      summary: (patch.summary as string) ?? MOCK_DOCUMENT_DETAIL.summary,
      extracted_text_preview: MOCK_DOCUMENT_DETAIL.extracted_text_preview,
    })
  }),
  http.delete('/api/documents/:id', () => HttpResponse.json({ success: true })),
  http.post('/api/documents/:id/reclassify', () => HttpResponse.json({ success: true })),
  http.post('/api/documents', () => HttpResponse.json(MOCK_DOCUMENTS[0]!)),
  http.get('/api/documents/:id/file', () => {
    // A real multi-page PDF, not a valid-but-empty one: the viewer's own
    // scrolling only exists once there are pages to scroll, so an empty
    // stand-in hides exactly the layout bugs a screenshot should catch.
    const pdf = makeMultiPagePdf(6)
    return new HttpResponse(pdf, {
      headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) },
    })
  }),

  // ── System ─────────────────────────────────────────────────────────────────
  http.get('/api/build-info', () => HttpResponse.json({ build: 'storybook-dev' })),
  // Development builds put the proxy prefix in front of the endpoint's own /api.
  http.get('/api/api/build-info', () => HttpResponse.json({ build: 'storybook-dev' })),
  http.get('/api/admin/demo/status', () => HttpResponse.json({
    untouched: true,
    counts: { users: 0, photos: 0, documents: 0, transactions: 0, depot_transactions: 0, meter_readings: 0, trip_plans: 0 },
    run: null,
  })),
  http.get('/api/trip-planner/routing/status', () => HttpResponse.json({
    reachable: true, reason: null, version: '3.5.1', hasTiles: true,
    tilesBuiltAt: '2026-09-20T04:00:00.000Z', newestRegionAt: '2026-09-18T12:00:00.000Z',
    tilesBehindRegion: false,
  })),
  http.post('/api/trip-planner/routing/measure', () => HttpResponse.json({
    pairs: 24,
    modes: [
      { mode: 'foot', pairs: 18, answered: 18, offByQuarter: 7, medianDeviationPct: 22, medianDifferenceMinutes: 3 },
      { mode: 'car', pairs: 6, answered: 6, offByQuarter: 1, medianDeviationPct: 9, medianDifferenceMinutes: -1 },
    ],
    worst: [
      { mode: 'foot', from: 'Hotel', to: 'Aussichtspunkt', planTitle: 'Testreise', estimateMinutes: 14, routerMinutes: 31 },
      { mode: 'foot', from: 'Museum', to: 'Altstadt', planTitle: 'Testreise', estimateMinutes: 9, routerMinutes: 17 },
    ],
    worthwhile: true,
  })),
]
