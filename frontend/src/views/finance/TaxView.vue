<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Button from 'primevue/button'
import Chip from 'primevue/chip'
import Select from 'primevue/select'
import SelectButton from 'primevue/selectbutton'
import Tag from 'primevue/tag'
import PageLayout from '../../components/layout/PageLayout.vue'
import ListToolbar from '../../components/layout/ListToolbar.vue'
import EmptyState from '../../components/layout/EmptyState.vue'
import PageSkeleton from '../../components/layout/PageSkeleton.vue'
import ErrorBanner from '../../components/layout/ErrorBanner.vue'
import TaxBelegDialog from '../../components/documents/TaxBelegDialog.vue'
import TaxPropertyProposalsDialog from '../../components/documents/TaxPropertyProposalsDialog.vue'
import DocumentPreviewDialog from '../../components/documents/DocumentPreviewDialog.vue'
import { taxDocumentOpen } from '../../utils/taxDocumentOpen'
import TaxWorksheet from '../../components/documents/TaxWorksheet.vue'
import TaxInterviewWalk from '../../components/documents/TaxInterviewWalk.vue'
import TaxBookingsWithoutBeleg from '../../components/finance/TaxBookingsWithoutBeleg.vue'
import BelegPaymentLine from '../../components/finance/BelegPaymentLine.vue'
import { getPaymentProofGaps, type PaymentProofGaps } from '../../api/finance'
import { getPropertyProposals, getTaxCheck, getTaxInterview, getTaxOpen, type PropertyProposals, type TaxInterview, type TaxOpenResponse } from '../../api/documents'
import { openParts, openWalk, REASON_LABEL } from '../../utils/taxOpen'
import { openProperties, proposalsLabel, walkLabel } from '../../utils/propertyProposals'
import { useListToolbar, useListView } from '../../composables/useListToolbar'
import type { FilterChip } from '../../components/layout/listToolbar'
import {
  listSubjectPersons,
  listTaxDocuments,
  listTaxYears,
  type ListTaxDocumentsResponse,
  type SubjectPerson,
  type TaxAssignmentSource,
  type TaxSectionGroup,
  type TaxYearCount,
} from '../../api/documents'
import { useAuthStore } from '../../stores/auth'
import { replaceQuerySlice, updateRouteQuery } from '../../utils/routeQueryUpdate'
import { anchorKey, focusListAnchor } from '../../utils/listAnchor'
import type { ListAnchor } from '../../utils/listAnchor'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
/**
 * Returning from a document must land back where the user left, not at the
 * top of the list. `PageLayout` does that: the row anchor below does the
 * precise work, the raw offset is its fallback for when that row is gone
 * (re-classified, filtered away).
 *
 * The same document can sit in two sections, so the section belongs in the
 * anchor — a bare document id would send the user to whichever copy comes
 * first, which is not where they were.
 */
const ANCHOR_KEY = 'finance-tax'
function taxAnchorKind(sectionSlug: string): string {
  return `tax-${sectionSlug}`
}

// Persisted in the URL (year/review) so the back arrow from the document
// detail view restores the same filter instead of resetting to the newest
// year with no review filter.
const STEUER_QUERY_KEYS = ['year', 'review', 'person'] as const

function initialYearFromQuery(): number | null {
  const raw = route.query.year
  const n = typeof raw === 'string' ? Number(raw) : NaN
  return Number.isFinite(n) ? n : null
}

const years = ref<TaxYearCount[]>([])
const selectedYear = ref<number | null>(initialYearFromQuery())
// One dropdown instead of a button per year: a household with twenty-five
// years of documents filled half a phone screen with chips.
const yearOptions = computed(() => [
  { label: `Alle${years.value.length > 1 ? ` (${years.value.reduce((s, y) => s + y.count, 0)})` : ''}`, value: null },
  ...years.value.map((y) => ({ label: `${y.year} (${y.count})`, value: y.year })),
])
const reviewNeededOnly = ref(route.query.review === '1')
// Steuerakte scope: null = the caller's own tax return, a subject-person id =
// that person's own Steuerakte (an adult child filing their own return).
const taxReturnPersonId = ref<number | null>(
  route.query.person != null && route.query.person !== ''
    ? Number(route.query.person) || null
    : null,
)
const subjectPersons = ref<SubjectPerson[]>([])
const ownReturnPersons = computed(() =>
  subjectPersons.value.filter((p) => p.own_tax_return_from_tax_year !== null),
)
const data = ref<ListTaxDocumentsResponse | null>(null)
const loading = ref(true)
const error = ref('')
/**
 * One tax page with three views (documentation/plans/steuer-ablauf.md,
 * stage 4): the Belege by section, the form ("Formular", the Ausfüllhilfe)
 * and the guided walk ("Durchgang", steuer-durchgang.md). Form and walk need
 * one year, so "Alle" shows them a hint instead. In the URL as `view`.
 */
const view = useListView({
  options: [
    { value: 'durchgang', label: 'Schritt für Schritt', icon: 'pi pi-directions' },
    { value: 'formular', label: 'Formular', icon: 'pi pi-list-check' },
    { value: 'belege', label: 'Belege', icon: 'pi pi-folder-open' },
  ],
  defaultValue: 'belege',
})
const showing = computed(() => view.value.value)

function syncQueryParams() {
  const query: Record<string, string> = {}
  if (selectedYear.value != null) query.year = String(selectedYear.value)
  if (reviewNeededOnly.value) query.review = '1'
  if (taxReturnPersonId.value != null) query.person = String(taxReturnPersonId.value)
  return updateRouteQuery(router, (current) =>
    replaceQuerySlice(current, STEUER_QUERY_KEYS, query),
  )
}

const GROUP_LABELS: Record<TaxSectionGroup, string> = {
  einkuenfte: 'Einkünfte',
  abzuege: 'Abzüge',
  bescheid: 'Bescheide',
  rahmen: 'Stammdaten',
}

// Walk sections in order and build (group, sections[]) tuples so the
// template can render a group header above the first section of each
// group without duplicating headers.
const grouped = computed(() => {
  if (!data.value) return []
  const buckets: Array<{ group: TaxSectionGroup; label: string; sections: typeof data.value.sections }> = []
  let current: (typeof buckets)[number] | null = null
  for (const section of data.value.sections) {
    if (!current || current.group !== section.group) {
      current = { group: section.group, label: GROUP_LABELS[section.group], sections: [] }
      buckets.push(current)
    }
    current.sections.push(section)
  }
  return buckets
})

// ─── Toolbar (issue #1272, stage 3) ─────────────────────────────────────────
// The filter rows stay where they are, always visible; the toolbar adds the
// shared chips and the result count around them. It renders no filter button
// here, because there is no menu to open.

const personLabel = (id: number) =>
  subjectPersons.value.find((p) => p.id === id)?.full_name ?? `#${id}`

const filterChips = computed<FilterChip[]>(() => {
  const out: FilterChip[] = []
  if (selectedYear.value != null) {
    out.push({
      key: 'year',
      label: `Steuerjahr: ${selectedYear.value}`,
      remove: () => { selectedYear.value = null },
    })
  }
  if (reviewNeededOnly.value) {
    out.push({
      key: 'review',
      label: 'Status: Nur zu prüfen',
      remove: () => { reviewNeededOnly.value = false },
    })
  }
  if (taxReturnPersonId.value != null) {
    out.push({
      key: 'person',
      label: `Steuerakte: ${personLabel(taxReturnPersonId.value)}`,
      remove: () => { taxReturnPersonId.value = null },
    })
  }
  return out
})

const activeFilterCount = computed(() => filterChips.value.length)

function clearFilters() {
  selectedYear.value = null
  reviewNeededOnly.value = false
  taxReturnPersonId.value = null
}

const toolbar = useListToolbar({
  filter: {
    chips: filterChips,
    activeCount: activeFilterCount,
    clearAll: clearFilters,
  },
  // The views switch the whole page, so they stand on the title line (`#actions`), not in the toolbar.
  result: {
    // The tax list arrives whole — no paging, so loaded is the total.
    loaded: () => data.value?.total_documents ?? 0,
    loading: () => loading.value,
  },
})

/** The two wordings the empty list has: nothing recognised yet, or nothing for this filter. */
const emptyMessage = computed(() => {
  if (years.value.length > 0) return 'Für dieses Jahr wurden keine Steuer-Dokumente gefunden.'
  const base = 'Es wurden noch keine steuerlich relevanten Dokumente erkannt.'
  return auth.hasPermission('data.manage')
    ? `${base} Falls du bereits ältere Dokumente hochgeladen hast, starte die „KI-Analyse nachholen“ unter Dokumente › Einstellungen › Verarbeitung.`
    : base
})

async function loadYears() {
  try {
    const res = await listTaxYears()
    years.value = res.years
    // Pre-select the newest year if none picked yet.
    const first = res.years[0]
    if (selectedYear.value === null && first) {
      selectedYear.value = first.year
    }
  } catch (err: any) {
    error.value = err.message || 'Steuerjahre konnten nicht geladen werden'
  }
}

/**
 * Payment status of the Belege the Finanzamt asks a payment for, shown beside
 * each Beleg; advisory, a failure leaves the list as it is.
 */
const payments = ref<PaymentProofGaps | null>(null)
async function loadPayments() {
  if (selectedYear.value === null || !auth.hasPermission('finance.view')) {
    payments.value = null
    return
  }
  try {
    payments.value = await getPaymentProofGaps(selectedYear.value, taxReturnPersonId.value)
  } catch {
    payments.value = null
  }
}
const paymentGap = (id: number) => payments.value?.documents.find((d) => d.document_id === id) ?? null
const paymentCovered = (id: number) => payments.value?.covered.find((d) => d.document_id === id) ?? null

/**
 * What is still open in the year (stage 2 of the tax flow): unchecked and
 * missing values, uncertain Belege, Belege without a kind; the payments come
 * from `payments`. Advisory like those: a failure hides the bar.
 */
const open = ref<TaxOpenResponse | null>(null)
async function loadOpen() {
  if (selectedYear.value === null) {
    open.value = null
    return
  }
  try {
    open.value = await getTaxOpen(selectedYear.value, taxReturnPersonId.value)
  } catch {
    open.value = null
  }
}
/**
 * Details of rented properties the old returns and contracts name: they wait
 * in the bar too and come after the Belege. They belong to the user's own return.
 */
const properties = ref<PropertyProposals[]>([])
async function loadProperties() {
  if (selectedYear.value === null || taxReturnPersonId.value !== null) {
    properties.value = []
    return
  }
  try {
    properties.value = openProperties((await getPropertyProposals()).properties)
  } catch {
    properties.value = []
  }
}
/** The properties of the running walk; the first one is open once the Belege are through. */
const propertyWalk = ref<number[]>([])
const propertyOpen = ref<number | null>(null)
function nextProperty() {
  propertyOpen.value = propertyWalk.value.shift() ?? null
}
async function propertySaved() {
  nextProperty()
  await loadProperties()
}
function closeProperty() {
  propertyWalk.value = []
  propertyOpen.value = null
}
/**
 * Questions of the walk put off with "Weiß ich noch nicht", and those not yet
 * reached by a walk that has begun (paused): they wait in the bar.
 */
const laterCount = ref(0)
const pausedCount = ref(0)
function countWalk(walk: TaxInterview | null) {
  laterCount.value = walk ? countLater(walk) : 0
  pausedCount.value = walk ? countPaused(walk) : 0
}
async function loadLater() {
  if (selectedYear.value === null) {
    countWalk(null)
    return
  }
  try {
    countWalk(await getTaxInterview(selectedYear.value, taxReturnPersonId.value))
  } catch {
    countWalk(null)
  }
}
/**
 * Fields with a value last year and none this year (steuer-durchgang, stage
 * 5): each is a question — is a Beleg missing? They wait in the bar.
 */
const missingLastYear = ref(0)
async function loadMissing() {
  if (selectedYear.value === null) {
    missingLastYear.value = 0
    return
  }
  try {
    missingLastYear.value = (await getTaxCheck(selectedYear.value, taxReturnPersonId.value)).missing.length
  } catch {
    missingLastYear.value = 0
  }
}
const countLater = (walk: TaxInterview) => walk.steps.filter((s) => s.value === null && s.later).length
/** Unanswered questions of a walk that has begun; 0 before the first answer. */
const countPaused = (walk: TaxInterview) =>
  walk.steps.some((s) => s.value !== null) ? walk.steps.filter((s) => s.value === null && !s.later).length : 0
function pauseWalk() {
  view.value.value = 'belege'
}
const parts = computed(() => openParts(open.value, payments.value))
const barText = computed(() => [...parts.value.map((p) => p.label), proposalsLabel(properties.value)].filter(Boolean).join(' · '))
const walkBarText = computed(() => [
  pausedCount.value > 0 ? `pausiert, ${pausedCount.value === 1 ? '1 Frage' : `${pausedCount.value} Fragen`} noch offen` : null,
  laterCount.value > 0 ? (laterCount.value === 1 ? '1 Frage auf später' : `${laterCount.value} Fragen auf später`) : null,
].filter(Boolean).join(' · '))
function openWorksheetFromWalk() {
  view.value.value = 'formular'
}
const openReasons = (id: number) => {
  const entry = walk.value.find((e) => e.documentId === id)
  return (entry?.reasons ?? []).filter((r) => r !== 'payment').map((r) => REASON_LABEL[r]).join(' · ')
}

async function loadData(quiet = false) {
  if (!quiet) loading.value = true
  error.value = ''
  void loadPayments()
  void loadOpen()
  void loadProperties()
  void loadLater()
  void loadMissing()
  try {
    data.value = await listTaxDocuments({
      ...(selectedYear.value != null ? { year: selectedYear.value } : {}),
      ...(reviewNeededOnly.value ? { review_needed: true } : {}),
      ...(taxReturnPersonId.value != null
        ? { tax_return_person: taxReturnPersonId.value }
        : {}),
    })
  } catch (err: any) {
    error.value = err.message || 'Steuerliste konnte nicht geladen werden'
  } finally {
    loading.value = false
  }
}

/** Retry for the error banner: the year list may have failed too. */
async function reload() {
  error.value = ''
  await loadYears()
  await loadData()
}

/**
 * A card opens the Beleg dialog over the list: kind, year, person, values and
 * payment are fixed right there, and "Nächster Beleg" walks the list. Without
 * the right to edit, and with a modifier key, the card leaves for the
 * document page as before.
 */
const belegOpen = ref<number | null>(null)
const listedDocuments = computed(() => [...new Set(grouped.value.flatMap((g) => g.sections.flatMap((s) => s.documents.map((e) => e.document.id))))])
const walk = computed(() => openWalk(open.value, payments.value, listedDocuments.value))
/**
 * "Durchgehen" walks the open Belege as they were when it started; a Beleg
 * finished on the way drops out, so "Nächster Beleg" never shows one that is
 * done. Opened from a card, the dialog walks the whole list instead.
 */
const walkIds = ref<number[] | null>(null)
const steps = computed(() => {
  if (walkIds.value === null) return listedDocuments.value
  const still = new Set(walk.value.map((e) => e.documentId))
  return walkIds.value.filter((id) => id === belegOpen.value || still.has(id))
})
const belegRemaining = computed(() => {
  const at = steps.value.indexOf(belegOpen.value ?? -1)
  return at < 0 ? 0 : steps.value.length - at - 1
})
function nextBeleg() {
  const at = steps.value.indexOf(belegOpen.value ?? -1)
  belegOpen.value = steps.value[at + 1] ?? null
  if (belegOpen.value === null) {
    walkIds.value = null
    nextProperty()
  }
}
function startWalk() {
  walkIds.value = walk.value.map((e) => e.documentId)
  propertyWalk.value = properties.value.map((p) => p.property_id)
  belegOpen.value = walkIds.value[0] ?? null
  if (belegOpen.value === null) {
    walkIds.value = null
    nextProperty()
  }
}
/** Back on the list: the card of the last Beleg seen gets the focus. */
async function closeBeleg() {
  const id = belegOpen.value
  belegOpen.value = null
  walkIds.value = null
  propertyWalk.value = []
  if (id === null) return
  await nextTick()
  document.querySelector<HTMLElement>(`.document-card[data-doc-id="${id}"]`)?.focus()
}
/**
 * A card opens like every document on the tax page (`taxDocumentOpen`): the
 * Beleg dialog for whoever may edit, else the quick preview; with a modifier
 * or the middle button the document page in a new tab.
 */
const previewId = ref<number | null>(null)
function onCard(event: MouseEvent | KeyboardEvent, docId: number) {
  const how = taxDocumentOpen(event as MouseEvent, auth.hasPermission('documents.edit'))
  if (how === 'tab') {
    event.preventDefault()
    const href = router.resolve({ name: 'dokumente-detail', params: { id: String(docId) } }).href
    window.open(href, '_blank', 'noopener')
    return
  }
  if (how === 'preview') {
    previewId.value = docId
    return
  }
  walkIds.value = null
  propertyWalk.value = []
  belegOpen.value = docId
}

/**
 * Put the user back on the row they opened the document from. `PageLayout`
 * asks once the list is there; returning null means the row is gone and the
 * saved offset is used instead. The flash says "here you were" in a list of
 * near-identical rows.
 */
async function resolveListAnchor(anchor: ListAnchor | null): Promise<HTMLElement | null> {
  if (!anchor) return null
  // One tick more than PageLayout waits: the sections render from the data
  // the year/review watcher may still be replacing.
  await nextTick()
  const el = focusListAnchor(document, anchor)
  if (!el) return null
  el.classList.add('document-card--highlight')
  setTimeout(() => el.classList.remove('document-card--highlight'), 1500)
  return el
}

function confidencePercent(c: number | null): string {
  if (c == null) return ''
  return `${Math.round(c * 100)}%`
}

function sourceBadge(src: TaxAssignmentSource): { label: string; severity: 'success' | 'info' } {
  return src === 'user'
    ? { label: 'Manuell', severity: 'success' }
    : { label: 'KI', severity: 'info' }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return dateStr
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Values confirmed in the form close items of the bar; back on the Belege the
// list shows what changed there.
watch(showing, (next, before) => {
  if (before === 'formular') {
    void loadOpen()
    void loadMissing()
  }
  if (next === 'belege' && before !== 'belege') void loadData(true)
})

// One watcher over all three so clearing several at once (the toolbar's
// "Alle entfernen") reloads once instead of three times.
watch([selectedYear, reviewNeededOnly, taxReturnPersonId], () => {
  syncQueryParams()
  loadData()
})

onMounted(async () => {
  await loadYears()
  // Advisory: the Steuerakte switcher is a convenience, a failure here must
  // not keep the tax list itself from rendering.
  try {
    subjectPersons.value = (await listSubjectPersons()).items
  } catch {
    subjectPersons.value = []
  }
  await loadData()
})
</script>

<template>
  <PageLayout
    title="Steuer"
    width="wide"
    scroll="page"
    :ready="!loading"
    :anchor-key="ANCHOR_KEY"
    :resolve-anchor="resolveListAnchor"
  >
    <template #actions>
      <SelectButton
        :model-value="showing"
        :options="view.options"
        option-label="label"
        option-value="value"
        :allow-empty="false"
        class="page-views"
        aria-label="Ansicht der Steuerseite"
        data-testid="tax-views"
        @update:model-value="(v: string) => { view.value.value = v }"
      >
        <template #option="{ option }">
          <i :class="option.icon" aria-hidden="true" />
          <span>{{ option.label }}</span>
        </template>
      </SelectButton>
    </template>

    <template #notice>
      <ErrorBanner v-if="error" :message="error" closable @retry="reload" @close="error = ''" />
      <div
        v-if="selectedYear !== null && open && data && data.total_documents > 0"
        class="open-bar"
        :class="{ 'open-bar--done': !barText }"
        role="status"
      >
        <template v-if="barText">
          <span class="open-bar__title">Noch offen in {{ selectedYear }}:</span>
          <span class="open-bar__parts">{{ barText }}</span>
          <Button
            v-if="auth.hasPermission('documents.edit')"
            :label="walkLabel(walk.length, properties.length)"
            icon="pi pi-play"
            size="small"
            class="open-bar__go"
            @click="startWalk"
          />
        </template>
        <template v-else>
          <i class="pi pi-check-circle" aria-hidden="true" />
          <span>Alle Belege {{ selectedYear }} geprüft.</span>
        </template>
      </div>
      <div v-if="selectedYear !== null && (laterCount > 0 || pausedCount > 0)" class="open-bar" role="status">
        <span class="open-bar__title">Schritt für Schritt {{ selectedYear }}:</span>
        <span class="open-bar__parts">{{ walkBarText }}</span>
        <Button label="Weitermachen" icon="pi pi-play" size="small" class="open-bar__go" @click="view.value.value = 'durchgang'" />
      </div>
      <div v-if="selectedYear !== null && missingLastYear > 0" class="open-bar" role="status">
        <span class="open-bar__title">Vom Vorjahr:</span>
        <span class="open-bar__parts">
          {{ missingLastYear === 1 ? '1 Feld hatte' : `${missingLastYear} Felder hatten` }} {{ selectedYear - 1 }} einen Wert und {{ selectedYear }} noch keinen
        </span>
        <Button label="Im Formular ansehen" icon="pi pi-list-check" size="small" class="open-bar__go" @click="view.value.value = 'formular'" />
      </div>
    </template>

    <template #toolbar>
      <ListToolbar :model="toolbar">
        <template #actions>
          <div class="steuer-filters">
            <div v-if="years.length > 0" class="year-filters">
              <span class="year-filters-label">Steuerjahr:</span>
              <Select
                v-model="selectedYear"
                :options="yearOptions"
                option-label="label"
                option-value="value"
                size="small"
                class="year-select"
                aria-label="Steuerjahr"
              />
              <Button
                label="Nur zu prüfen"
                icon="pi pi-question-circle"
                size="small"
                severity="warn"
                :outlined="!reviewNeededOnly"
                :disabled="showing !== 'belege'"
                title="Nur Dokumente einer Bezugsperson mit absetzbarer Position, bei denen noch offen ist, ob du die Ausgabe getragen hast."
                @click="reviewNeededOnly = !reviewNeededOnly"
              />
            </div>

            <div v-if="ownReturnPersons.length > 0" class="year-filters">
              <span class="year-filters-label">Steuerakte:</span>
              <Button
                label="Meine Erklärung"
                size="small"
                :severity="taxReturnPersonId === null ? 'primary' : 'secondary'"
                :outlined="taxReturnPersonId !== null"
                @click="taxReturnPersonId = null"
              />
              <Button
                v-for="p in ownReturnPersons"
                :key="p.id"
                :label="p.full_name"
                size="small"
                :severity="taxReturnPersonId === p.id ? 'primary' : 'secondary'"
                :outlined="taxReturnPersonId !== p.id"
                :title="`Eigene Steuererklärung ab Steuerjahr ${p.own_tax_return_from_tax_year}`"
                @click="taxReturnPersonId = p.id"
              />
            </div>
          </div>
        </template>
      </ListToolbar>
    </template>

    <EmptyState
      v-if="showing !== 'belege' && selectedYear === null"
      icon="pi pi-calendar"
      :title="showing === 'formular' ? 'Formular für ein Steuerjahr' : 'Schritt für Schritt durch ein Steuerjahr'"
      message="Wähle oben ein Steuerjahr; Formular und „Schritt für Schritt“ gelten immer für ein Jahr."
    />
    <TaxWorksheet
      v-else-if="showing === 'formular' && selectedYear !== null"
      :year="selectedYear"
      :person-id="taxReturnPersonId"
      :can-store="auth.hasPermission('documents.upload')"
      :can-edit="auth.hasPermission('documents.edit')"
      :can-proof="auth.hasPermission('finance.view')"
    />
    <div v-else-if="showing === 'durchgang' && selectedYear !== null" class="walk-view">
      <TaxInterviewWalk
        :year="selectedYear"
        :person-id="taxReturnPersonId"
        :can-edit="auth.hasPermission('documents.edit')"
        @changed="countWalk($event)"
        @pause="pauseWalk"
        @open-worksheet="openWorksheetFromWalk"
      />
    </div>
    <div v-else class="content">
    <TaxBookingsWithoutBeleg
      v-if="payments"
      :gaps="payments"
      @changed="loadPayments"
    />
    <PageSkeleton v-if="loading && !data" variant="list" :count="6" />

    <EmptyState
      v-else-if="!data || data.sections.length === 0"
      icon="pi pi-percentage"
      title="Keine Steuer-Dokumente"
      :message="emptyMessage"
      :filtered="activeFilterCount > 0"
      @clear-filters="clearFilters"
    />

    <div v-else class="groups">
      <section v-for="group in grouped" :key="group.group" class="group">
        <h2 class="group-heading">{{ group.label }}</h2>
        <section v-for="sec in group.sections" :key="sec.slug" class="section">
          <h3 class="section-heading">
            <span>{{ sec.name }}</span>
            <span class="section-count">
              {{ sec.documents.length === 1 ? '1 Beleg' : `${sec.documents.length} Belege` }}
            </span>
          </h3>
          <div class="document-list">
            <div
              v-for="entry in sec.documents"
              :key="`${sec.slug}:${entry.document.id}`"
              class="document-card scroll-anchor"
              tabindex="0"
              :data-doc-id="entry.document.id"
              :data-anchor="anchorKey(taxAnchorKind(sec.slug), entry.document.id)"
              @click="onCard($event, entry.document.id)"
              @auxclick.middle="onCard($event, entry.document.id)"
              @keydown.enter="onCard($event, entry.document.id)"
            >
              <div class="document-icon"><i class="pi pi-file-pdf" /></div>
              <div class="document-body">
                <div class="document-title-row">
                  <span class="document-title">
                    {{ entry.document.title || entry.document.original_filename }}
                  </span>
                  <Tag
                    :severity="sourceBadge(entry.source).severity"
                    :value="sourceBadge(entry.source).label"
                  />
                  <span
                    v-if="entry.source === 'ai' && entry.confidence != null"
                    class="confidence"
                  >
                    {{ confidencePercent(entry.confidence) }}
                  </span>
                  <Tag
                    v-if="openReasons(entry.document.id)"
                    severity="warn"
                    :value="openReasons(entry.document.id)"
                  />
                </div>
                <div class="document-meta">
                  <span v-if="entry.document.sender"><i class="pi pi-user" /> {{ entry.document.sender }}</span>
                  <span v-if="entry.document.doc_date">
                    <i class="pi pi-calendar" /> {{ formatDate(entry.document.doc_date) }}
                  </span>
                  <span v-if="entry.document.tax_year" class="doc-year">
                    <i class="pi pi-tag" /> Steuerjahr {{ entry.document.tax_year }}
                  </span>
                </div>
                <BelegPaymentLine
                  v-if="payments && selectedYear !== null && (paymentGap(entry.document.id) || paymentCovered(entry.document.id))"
                  :document-id="entry.document.id"
                  :year="selectedYear"
                  :title="entry.document.title || entry.document.original_filename"
                  :sender="entry.document.sender"
                  :gap="paymentGap(entry.document.id)"
                  :covered="paymentCovered(entry.document.id)"
                  @changed="loadPayments"
                />
                <div v-if="entry.document.tags.length > 0" class="document-tags">
                  <Chip v-for="tag in entry.document.tags" :key="tag" :label="tag" />
                </div>
              </div>
            </div>
          </div>
        </section>
      </section>
    </div>
    </div>
    <DocumentPreviewDialog :document-id="previewId" @close="previewId = null" />
    <TaxBelegDialog
      :document-id="belegOpen"
      :remaining="belegRemaining + propertyWalk.length"
      :objects="propertyWalk.length"
      @close="closeBeleg"
      @changed="loadData(true)"
      @next="nextBeleg"
    />
    <TaxPropertyProposalsDialog
      :property-id="propertyOpen"
      :remaining="propertyWalk.length"
      @close="closeProperty"
      @saved="propertySaved"
    />
  </PageLayout>
</template>

<style scoped>
/* The page's three views: a switch for the whole page, as big as the title line allows. */
.page-views :deep(.p-togglebutton) {
  gap: var(--space-2);
  padding-inline: var(--space-4);
  font-weight: 600;
}

@media (max-width: 639px) {
  .page-views {
    display: flex;
    width: 100%;
  }

  .page-views :deep(.p-togglebutton) {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: var(--space-2);
    font-size: var(--text-sm);
    white-space: normal;
  }
}

/* Page frame and title: PageLayout (issue #1272). */
.walk-view {
  max-width: 640px;
}
.content {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

/* The filter rows fill the toolbar's action area instead of being pushed
   to its right edge, so they keep reading as two left-aligned rows. */
.steuer-filters {
  display: flex;
  flex: 1 1 100%;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.year-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  align-items: center;
}
.year-select {
  min-width: 9rem;
}
.year-filters-label {
  font-size: var(--text-base);
  color: var(--p-text-muted-color);
  margin-right: 0.25rem;
}

/* The "Noch offen" bar: one line in the sticky stack while the year has open items. */
.open-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--p-content-border-radius);
  background: var(--p-content-background);
  font-size: var(--text-sm);
}
.open-bar__title { font-weight: 600; }
.open-bar__parts { color: var(--p-text-color); }
.open-bar__go { margin-left: auto; }
.open-bar--done { color: var(--p-text-muted-color); }
.open-bar--done .pi { color: var(--p-tag-success-color); }

.groups { display: flex; flex-direction: column; gap: 2rem; }

.group { display: flex; flex-direction: column; gap: 1rem; }
.group-heading {
  font-size: var(--text-xl);
  font-weight: 600;
  margin: 0;
  padding-bottom: 0.25rem;
  border-bottom: 2px solid var(--p-primary-color);
  color: var(--p-primary-color);
}

.section { display: flex; flex-direction: column; gap: 0.5rem; }
.section-heading {
  font-size: var(--text-lg);
  font-weight: 600;
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  color: var(--p-text-color);
}
.section-count {
  font-size: var(--text-md);
  font-weight: 400;
  color: var(--p-text-muted-color);
}

.document-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.document-card {
  display: flex;
  gap: 1rem;
  padding: 0.75rem 1rem;
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  cursor: pointer;
  transition: transform 0.1s, box-shadow 0.1s;
}
.document-card:hover,
.document-card:focus-visible {
  transform: translateY(-1px);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}

.document-card--highlight {
  animation: card-flash 1.5s ease-out;
}
@keyframes card-flash {
  0%   { box-shadow: 0 0 0 3px var(--p-primary-color); }
  100% { box-shadow: none; }
}

.document-icon {
  font-size: var(--text-5xl);
  color: var(--p-primary-color);
  flex-shrink: 0;
}

.document-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.4rem; }

.document-title-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.document-title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.confidence {
  font-size: var(--text-md);
  color: var(--p-text-muted-color);
}

.document-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  font-size: var(--text-base);
  color: var(--p-text-muted-color);
}
.document-meta span { display: inline-flex; align-items: center; gap: 0.25rem; }
.doc-year { color: var(--p-primary-color); }

.document-tags { display: flex; flex-wrap: wrap; gap: 0.25rem; }
</style>
