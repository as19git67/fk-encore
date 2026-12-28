<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import Button from 'primevue/button'
import Checkbox from 'primevue/checkbox'
import InputNumber from 'primevue/inputnumber'
import DatePicker from 'primevue/datepicker'
import InputText from 'primevue/inputtext'
import Textarea from 'primevue/textarea'
import Dialog from 'primevue/dialog'
import DocumentBatchReprocessDialog from '../components/DocumentBatchReprocessDialog.vue'
import { toLocalIsoDate, parseLocalDate } from '../utils/dateFormat'
import { buildCategoryOptions, filterOptions, type SlugOption } from '../utils/categoryOptions'
import { scrollSelectedOptionIntoView } from '../utils/autocompleteScroll'
import Message from 'primevue/message'
import Select from 'primevue/select'
import AutoComplete from 'primevue/autocomplete'
import MultiSelect from 'primevue/multiselect'
import Tag from 'primevue/tag'
import SelectButton from 'primevue/selectbutton'
import Chip from 'primevue/chip'
import ResponsiveToolbar, { type ToolbarItem } from '../components/ResponsiveToolbar.vue'
import { useConfirm } from 'primevue/useconfirm'
import { isIosLike, printPdfBlob } from '../utils/printPdf'
import { shareFiles } from '../utils/shareFile'
import {
  deleteDocument,
  dismissDocumentError,
  downloadDocument,
  fetchDocumentBytes,
  fetchDocumentDownload,
  getDocument,
  getDocumentText,
  listDocumentCategories,
  listDocumentTypesCatalog,
  listTaxSectionsCatalog,
  proposeCategory,
  reclassifyDocument,
  replaceDocumentFile,
  setTeacherRequested,
  unlockDocument,
  updateDocument,
  updateDocumentTax,
  updateDocumentVisibility,
  listGroups,
  listSubjectPersons,
  type DocumentCategory,
  type DocumentDetail,
  type DocumentStatus,
  type DocumentTypeCatalogEntry,
  type DocumentVisibility,
  type GroupSummary,
  type SubjectPerson,
  type TaxSectionCatalogEntry,
  type TaxSectionGroup,
  type TaxRole,
} from '../api/documents'
import { TAX_ROLE_HINTS, TAX_ROLE_OPTIONS, TAX_ROLE_SEVERITIES, TAX_ROLE_TAG_LABELS } from '../utils/taxRole'
import { useAuthStore } from '../stores/auth'
import { useDocSelectionStore } from '../stores/documents/selection'
import { useBasketNavigation } from '../composables/useBasketNavigation'
import { useRealtimeEvent } from '../composables/useRealtime'
import { useModuleBack } from '../composables/useModuleBack'
import { assistantLocation } from '../utils/assistantContext'
import { collectionAnchorKey, saveListAnchor, saveModuleListAnchor } from '../utils/listAnchor'
import { useShareLink } from '../composables/useShareLink'
import PageLayout from '../components/layout/PageLayout.vue'
import PdfViewer from '../components/PdfViewer.vue'
import MarkdownView from '../components/documents/MarkdownView.vue'
import DocumentFollowUpDialog from '../components/DocumentFollowUpDialog.vue'
import FileButton from '../components/collections/FileButton.vue'
import { useMediaQuery } from '../composables/useBreakpoint'
import RelatedDocumentsCard from '../components/documents/RelatedDocumentsCard.vue'
import TaxBelegDialog from '../components/documents/TaxBelegDialog.vue'
import { listDuplicatesForDocument, REFERENCE_KIND_LABELS, type ReferenceKind, type ReferenceNumber } from '../api/documents'
import {
  getCollection,
  type DocumentCollectionDetail,
} from '../api/collections'
import { getDocumentTransactionLinks, unlinkTransactionDocument } from '../api/finance'
import PaymentProofSection, { type LinkedBooking } from '../components/documents/PaymentProofSection.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { shareLinkItem } = useShareLink()
const confirmDialog = useConfirm()

const docId = computed(() => parseInt(route.params.id as string, 10))

// ─── Basket navigation (issue #736) ─────────────────────────────────────────
// When the open document is in the basket, the basket doubles as a result
// list: prev/next step through it in order. The stepping itself is shared
// with the transaction detail view (#1280).
const basket = useDocSelectionStore()
const basketItems = computed(() => basket.items)
const {
  inBasket,
  position: basketPosition,
  total: basketTotal,
  previous: basketPrev,
  next: basketNext,
} = useBasketNavigation(basketItems, docId)

function goBasketDoc(id: number) {
  router.push({ name: 'dokumente-detail', params: { id } })
}

// ─── Sammelmappe navigation ─────────────────────────────────────────────────
// Opened from a Sammelmappe (`?mappe=<id>`), prev/next step through that
// folder in its order, so the folder need not be reopened between documents.
// Stepping replaces the history entry: "Zurück" still lands on the folder
// rather than walking back through every document seen on the way.
const sourceCollectionId = computed(() => {
  const value = Number(route.query.mappe)
  return Number.isSafeInteger(value) && value > 0 ? value : null
})
const sourceCollection = ref<DocumentCollectionDetail | null>(null)
const sourceCollectionItems = computed(() =>
  (sourceCollection.value?.items ?? []).map((item) => ({ id: item.document_id })),
)
const {
  inBasket: inCollection,
  position: collectionPosition,
  total: collectionTotal,
  previous: collectionPrev,
  next: collectionNext,
} = useBasketNavigation(sourceCollectionItems, docId)

async function loadSourceCollection(id: number | null) {
  if (id === null) {
    sourceCollection.value = null
    return
  }
  if (sourceCollection.value?.id === id) return
  try {
    sourceCollection.value = await getCollection(id)
  } catch {
    // Without the folder there is nothing to step through; the page itself
    // does not depend on it.
    sourceCollection.value = null
  }
}
watch(sourceCollectionId, (id) => void loadSourceCollection(id), { immediate: true })

function goCollectionDoc(id: number) {
  // Back lands on the folder; let it land on the document reached by stepping.
  if (sourceCollectionId.value !== null) {
    saveListAnchor(collectionAnchorKey(sourceCollectionId.value), { kind: 'document', id })
  }
  void router.replace({
    name: 'dokumente-detail',
    params: { id },
    query: { mappe: String(sourceCollectionId.value) },
  })
}

// The documents store holds whole documents for its drawer, so the "Ablegen"
// dialog puts this one in the module's way.
const docBasket = {
  add: () => { if (doc.value && !basket.has(doc.value.id)) basket.add(doc.value) },
  remove: () => { if (doc.value) basket.remove(doc.value.id) },
}

const doc = ref<DocumentDetail | null>(null)

/** Opens the assistant with this document as the working set, ready to draft a reply (#1534). */
function draftReply() {
  if (!doc.value) return
  void router.push(assistantLocation(
    [{ type: 'document', id: doc.value.id }],
    'Entwirf eine Antwort auf dieses Schreiben.',
  ))
}
const categories = ref<DocumentCategory[]>([])
const documentTypes = ref<DocumentTypeCatalogEntry[]>([])
const groups = ref<GroupSummary[]>([])
const taxCatalog = ref<TaxSectionCatalogEntry[]>([])
const subjectPeople = ref<SubjectPerson[]>([])
const loading = ref(true)
const linkedTransactions = ref<LinkedBooking[]>([])
async function reloadLinkedTransactions() {
  linkedTransactions.value = await getDocumentTransactionLinks(docId.value).catch(() => linkedTransactions.value)
}
function onLinkShare(transactionId: number, share: string | null) {
  linkedTransactions.value = linkedTransactions.value.map(t => t.transaction_id === transactionId ? { ...t, share } : t)
}
const openedFromTransactionId = computed(() => {
  const value = Number(route.query.fromTransaction)
  return Number.isSafeInteger(value) && value > 0 ? value : null
})
async function unlinkTransaction(transactionId: number) {
  try {
    await unlinkTransactionDocument(transactionId, docId.value)
    linkedTransactions.value = linkedTransactions.value.filter(t => t.transaction_id !== transactionId)
  } catch (err: any) {
    error.value = err.message || 'Verknüpfung konnte nicht getrennt werden'
  }
}
function requestUnlinkTransaction(transactionId: number) {
  confirmDialog.require({
    message: 'Verknüpfung zu dieser Buchung wirklich trennen?',
    header: 'Buchungsverknüpfung trennen',
    icon: 'pi pi-exclamation-triangle',
    rejectProps: { label: 'Abbrechen', severity: 'secondary', outlined: true },
    acceptProps: { label: 'Trennen', severity: 'danger' },
    accept: () => { void unlinkTransaction(transactionId) },
  })
}
const saving = ref(false)
const savingTax = ref(false)
const editingTax = ref(false)
const error = ref('')
const info = ref('')
const pdfData = ref<Uint8Array | null>(null)
const pdfError = ref('')
/** A text document written in the app opens on its formatted text; the PDF is one click away. */
const isTextDocument = computed(() => doc.value?.markdown_source != null)

// On a wide screen the PDF stands beside the attributes as a column pinned
// under the sticky stack, scrolling its own pages while the attributes scroll
// with the document (issue #1674). Below that it is one column with the rest.
// 1000px is this page's own threshold, not one of the app's breakpoints.
const wideLayout = useMediaQuery('(min-width: 1000px)')
const pinnedPanel = computed(() => (wideLayout.value ? 'page-aside page-aside--fill' : undefined))
const textPanelMode = ref<'text' | 'pdf'>('text')
const textPanelOptions = [
  { label: 'Text', value: 'text' },
  { label: 'PDF', value: 'pdf' },
]
const helpOpen = ref(false)

const form = ref({
  title: '' as string,
  doc_date: null as Date | null,
  sender: '' as string,
  document_number: '' as string,
  /** One per line, optionally "Art: Wert" (Art = Versicherungsnummer, Vertragsnummer, …). */
  referenceNumbersText: '' as string,
  summary: '' as string,
  notes: '' as string,
  category_slug: null as string | null,
  document_type: null as string | null,
  tagsText: '' as string,
  subject_person_ids: [] as number[],
  visibility: 'private' as DocumentVisibility,
  group_id: null as number | null,
})

const taxForm = ref({
  tax_role: 'keine' as TaxRole,
  tax_year: null as number | null,
  sections: new Set<string>(),
})

const followUpOpen = ref(false)

function onFollowUpDone() {
  followUpOpen.value = false
  info.value = 'Dokument auf Wiedervorlage gelegt.'
}

// ─── Volltext-Anzeige ────────────────────────────────────────────────────────
// The detail payload only carries a truncated preview; the full OCR text is
// fetched lazily the first time the user expands it.
const fullText = ref<string | null>(null)
const fullTextVisible = ref(false)
const fullTextLoading = ref(false)

async function toggleFullText() {
  if (fullTextVisible.value) {
    fullTextVisible.value = false
    return
  }
  if (fullText.value === null && doc.value) {
    fullTextLoading.value = true
    try {
      const res = await getDocumentText(doc.value.id)
      fullText.value = res.text ?? ''
    } catch (err: any) {
      error.value = err.message || 'Volltext konnte nicht geladen werden'
      return
    } finally {
      fullTextLoading.value = false
    }
  }
  fullTextVisible.value = true
}

// "Keine passende Kategorie — neue vorschlagen"
const proposeOpen = ref(false)
// Open near-duplicate pairs this document is part of (#1481): a notice with
// a link to the review page, loaded alongside the document and never blocking it.
const duplicateOtherIds = ref<number[]>([])
async function loadDuplicateNotice(id: number) {
  try {
    duplicateOtherIds.value = (await listDuplicatesForDocument(id)).other_ids
  } catch {
    duplicateOtherIds.value = []
  }
}

/**
 * `Versicherungen/Hausrat` → two crumbs, each carrying the prefix up to
 * itself so the link lists that folder and everything below it.
 */
const sourceFolderSegments = computed<Array<{ name: string; path: string }>>(() => {
  const folder = doc.value?.source_folder
  if (!folder) return []
  const out: Array<{ name: string; path: string }> = []
  let prefix = ''
  for (const name of folder.split('/')) {
    prefix = prefix ? `${prefix}/${name}` : name
    out.push({ name, path: prefix })
  }
  return out
})

// Reference numbers go through the form as text: one per line, optionally
// prefixed with the kind's German label ("Vertragsnummer: 12345"). A bare
// value keeps the kind it already had on the document, else 'other'. The
// 'other' kind is written bare: "Referenz: 4711" read like part of the number.
function referenceNumbersToText(list: ReferenceNumber[]): string {
  return list.map((r) => (r.kind === 'other' ? r.value : `${REFERENCE_KIND_LABELS[r.kind]}: ${r.value}`)).join('\n')
}

function parseReferenceNumbersText(text: string): Array<{ kind: ReferenceKind; value: string }> {
  const labelToKind = new Map<string, ReferenceKind>(
    (Object.entries(REFERENCE_KIND_LABELS) as Array<[ReferenceKind, string]>).map(([k, l]) => [l.toLowerCase(), k]),
  )
  const existingKind = new Map<string, ReferenceKind>(
    (doc.value?.reference_numbers ?? []).map((r) => [r.value.trim().toLowerCase(), r.kind]),
  )
  const out: Array<{ kind: ReferenceKind; value: string }> = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const cut = line.indexOf(':')
    const label = cut > 0 ? line.slice(0, cut).trim().toLowerCase() : ''
    const kindFromLabel = labelToKind.get(label)
    const value = kindFromLabel ? line.slice(cut + 1).trim() : line
    if (!value) continue
    out.push({ kind: kindFromLabel ?? existingKind.get(value.toLowerCase()) ?? 'other', value })
  }
  return out
}

/** What a dossier created from this document would take in (#1480). */
const dossierRuleSeed = computed(() => {
  const d = doc.value
  if (!d) return null
  return {
    correspondent_slug: d.correspondent_slug,
    reference_numbers: d.reference_numbers.map((r) => r.value),
    source_folder_prefix: d.source_folder,
  }
})

const proposeName = ref('')
const proposeParentSlug = ref<string | null>(null)
const proposeMoveToSonstiges = ref(true)
const proposing = ref(false)

// Parent options: only top-level categories (a new category hangs under one).
const parentCategoryOptions = computed(() => {
  const opts: Array<{ label: string; value: string | null }> = [{ label: '— keine (Oberkategorie) —', value: null }]
  for (const c of categories.value) {
    if (c.parent_id == null) opts.push({ label: c.name, value: c.slug })
  }
  return opts
})

function openPropose() {
  if (!doc.value) return
  proposeName.value = (doc.value.sender ?? doc.value.title ?? '').trim()
  proposeParentSlug.value = null
  proposeMoveToSonstiges.value = doc.value.category_slug !== 'sonstiges'
  proposeOpen.value = true
}

async function onProposeCategory() {
  if (!doc.value) return
  if (!proposeName.value.trim()) {
    error.value = 'Bitte einen Namen für die vorgeschlagene Kategorie angeben.'
    return
  }
  proposing.value = true
  error.value = ''
  info.value = ''
  try {
    doc.value = await proposeCategory(doc.value.id, {
      suggested_name: proposeName.value.trim(),
      parent_slug: proposeParentSlug.value,
      move_to_sonstiges: proposeMoveToSonstiges.value,
    })
    resetForm()
    proposeOpen.value = false
    info.value = proposeMoveToSonstiges.value
      ? 'Kategorie-Vorschlag eingereicht — Dokument vorerst auf „Sonstiges" gesetzt. Ein Admin entscheidet darüber.'
      : 'Kategorie-Vorschlag eingereicht. Ein Admin entscheidet darüber.'
  } catch (err: any) {
    error.value = err.message || 'Vorschlag konnte nicht eingereicht werden'
  } finally {
    proposing.value = false
  }
}

const TAX_GROUP_LABELS: Record<TaxSectionGroup, string> = {
  einkuenfte: 'Einkünfte',
  abzuege: 'Abzüge',
  bescheid: 'Bescheide',
  rahmen: 'Stammdaten',
}

const taxCatalogByGroup = computed(() => {
  const order: TaxSectionGroup[] = ['einkuenfte', 'abzuege', 'bescheid', 'rahmen']
  return order
    .map((g) => ({
      group: g,
      label: TAX_GROUP_LABELS[g],
      items: taxCatalog.value.filter((s) => s.group === g),
    }))
    .filter((b) => b.items.length > 0)
})

// Every taxonomy level, alphabetically sorted, parents immediately followed
// by their descendants — so the list reads A→Z instead of following the
// backend's sort_order, deeper levels (e.g. Wohnen › Haus & Grund ›
// Grundsteuer) are selectable at all, and typing a parent name reveals its
// subcategories. See utils/categoryOptions.ts.
const categoryOptions = computed<SlugOption[]>(() => buildCategoryOptions(categories.value))

const documentTypeOptions = computed<SlugOption[]>(() =>
  documentTypes.value
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    .map((t) => ({ label: t.name, slug: t.slug, search: t.name.toLowerCase() })),
)

// ─── Typeahead selects (Kategorie / Dokumentart) ────────────────────────────
const selectedCategoryOption = ref<SlugOption | null>(null)
const categorySuggestions = ref<SlugOption[]>([])
// Component instances, so an opened list can scroll to its current value.
const categoryPicker = ref()
const documentTypePicker = ref()

function syncCategorySelection() {
  selectedCategoryOption.value = form.value.category_slug
    ? categoryOptions.value.find((o) => o.slug === form.value.category_slug) ?? null
    : null
}

function searchCategories(event: { query: string }) {
  categorySuggestions.value = filterOptions(categoryOptions.value, event.query)
}

watch(selectedCategoryOption, (v) => {
  form.value.category_slug = v ? v.slug : null
})

const selectedDocumentTypeOption = ref<SlugOption | null>(null)
const documentTypeSuggestions = ref<SlugOption[]>([])

function syncDocumentTypeSelection() {
  selectedDocumentTypeOption.value = form.value.document_type
    ? documentTypeOptions.value.find((o) => o.slug === form.value.document_type) ?? null
    : null
}

function searchDocumentTypes(event: { query: string }) {
  documentTypeSuggestions.value = filterOptions(documentTypeOptions.value, event.query)
}

watch(selectedDocumentTypeOption, (v) => {
  form.value.document_type = v ? v.slug : null
})

/** The Beleg dialog: kind of evidence, year, person and every value of it. */
const belegOpen = ref(false)
async function refreshAfterBeleg() {
  const id = docId.value
  if (!Number.isFinite(id)) return
  try {
    doc.value = await getDocument(id)
  } catch {
    // The card keeps what it showed; the next visit reads it again.
  }
}

async function load() {
  const id = docId.value
  if (!Number.isFinite(id)) return

  loading.value = true
  error.value = ''
  try {
    const [detail, cats, docTypes, taxCats, houseItems, people, links] =
      await Promise.all([
      getDocument(id),
      listDocumentCategories(),
      listDocumentTypesCatalog(),
      listTaxSectionsCatalog(),
      listGroups(),
      listSubjectPersons(),
      getDocumentTransactionLinks(id).catch(() => []),
    ])
    doc.value = detail
    // A shared link lands here without a list click; going back still has to
    // mark this document in the list.
    saveModuleListAnchor('document', id)
    void loadDuplicateNotice(id)
    categories.value = cats.items
    documentTypes.value = docTypes.items
    taxCatalog.value = taxCats.items
    groups.value = houseItems.items
    subjectPeople.value = people.items
    linkedTransactions.value = links
    // Cached full text belongs to the previously shown document/state.
    fullText.value = null
    fullTextVisible.value = false
    resetForm()
    resetTaxForm()
    await loadPdf(id)
  } catch (err: any) {
    error.value = err.message || 'Dokument konnte nicht geladen werden'
  } finally {
    loading.value = false
  }
}

async function loadPdf(id?: number) {
  const resolvedId = id ?? docId.value
  if (!Number.isFinite(resolvedId)) return

  pdfData.value = null
  pdfError.value = ''
  try {
    pdfData.value = await fetchDocumentBytes(resolvedId)
  } catch (err: any) {
    pdfError.value = err.message || 'PDF kann nicht geladen werden'
  }
}

function resetForm() {
  if (!doc.value) return
  form.value = {
    title: doc.value.title ?? '',
    doc_date: doc.value.doc_date ? parseLocalDate(doc.value.doc_date) : null,
    sender: doc.value.sender ?? '',
    document_number: doc.value.document_number ?? '',
    referenceNumbersText: referenceNumbersToText(doc.value.reference_numbers),
    summary: doc.value.summary ?? '',
    notes: doc.value.notes ?? '',
    category_slug: doc.value.category_slug,
    document_type: doc.value.document_type,
    tagsText: doc.value.tags.join(', '),
    subject_person_ids: doc.value.subject_persons.map((p) => p.id),
    visibility: doc.value.visibility,
    group_id: doc.value.group_id,
  }
  syncCategorySelection()
  syncDocumentTypeSelection()
}

function resetTaxForm() {
  if (!doc.value) return
  taxForm.value = {
    tax_role: doc.value.tax_role,
    tax_year: doc.value.tax_year,
    sections: new Set(doc.value.tax_sections.map((s) => s.slug)),
  }
  editingTax.value = false
}

function toggleTaxSection(slug: string, checked: boolean) {
  const next = new Set(taxForm.value.sections)
  if (checked) next.add(slug)
  else next.delete(slug)
  taxForm.value.sections = next
}

async function saveTax() {
  if (!doc.value) return
  savingTax.value = true
  error.value = ''
  info.value = ''
  try {
    const role = taxForm.value.tax_role
    if (role === 'beleg' && taxForm.value.tax_year == null) {
      throw new Error('Bitte ein Steuerjahr auswählen.')
    }
    if (role !== 'keine' && taxForm.value.sections.size === 0) {
      throw new Error('Bitte mindestens eine Steuer-Sektion auswählen.')
    }
    const updated = await updateDocumentTax(doc.value.id, {
      tax_role: role,
      tax_year: role === 'keine' ? null : taxForm.value.tax_year,
      tax_sections: role === 'keine' ? [] : Array.from(taxForm.value.sections),
    })
    doc.value = updated
    resetTaxForm()
    info.value = 'Steuer-Zuordnung gespeichert.'
  } catch (err: any) {
    error.value = err.message || 'Speichern der Steuer-Zuordnung fehlgeschlagen'
  } finally {
    savingTax.value = false
  }
}

async function save() {
  if (!doc.value) return
  saving.value = true
  error.value = ''
  info.value = ''
  try {
    const tags = form.value.tagsText
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0)

    // Parallel save of basic metadata and visibility
    const tasks: Promise<any>[] = [
      updateDocument(doc.value.id, {
        title: form.value.title.trim() || null,
        doc_date: form.value.doc_date ? toLocalIsoDate(form.value.doc_date) : null,
        sender: form.value.sender.trim() || null,
        document_number: form.value.document_number.trim() || null,
        reference_numbers: parseReferenceNumbersText(form.value.referenceNumbersText),
        summary: form.value.summary.trim() || null,
        notes: form.value.notes.trim() || null,
        category_slug: form.value.category_slug,
        document_type: form.value.document_type,
        tags,
        subject_person_ids: form.value.subject_person_ids,
      })
    ]

    const visibilityChanged = form.value.visibility !== doc.value.visibility ||
                               form.value.group_id !== doc.value.group_id

    if (visibilityChanged) {
      tasks.push(updateDocumentVisibility(doc.value.id, {
        visibility: form.value.visibility,
        group_id: form.value.visibility === 'group' ? form.value.group_id : null
      }))
    }

    const results = await Promise.all(tasks)
    doc.value = results[results.length - 1]
    resetForm()
    info.value = 'Änderungen gespeichert.'
  } catch (err: any) {
    error.value = err.message || 'Speichern fehlgeschlagen'
  } finally {
    saving.value = false
  }
}

async function onUnpinAttributes() {
  if (!doc.value) return
  saving.value = true
  error.value = ''
  info.value = ''
  try {
    // Clear the pin, then re-run the classifier so it re-derives the fields.
    doc.value = await updateDocument(doc.value.id, { attributes_reviewed: false })
    await reclassifyDocument(doc.value.id, {})
    resetForm()
    info.value = 'Felder wieder freigegeben — KI-Neuanalyse läuft.'
    setTimeout(load, 1500)
  } catch (err: any) {
    error.value = err.message || 'Aktion fehlgeschlagen'
  } finally {
    saving.value = false
  }
}

async function onUnpinTax() {
  if (!doc.value) return
  savingTax.value = true
  error.value = ''
  info.value = ''
  try {
    // Release the pin so the classifier may overwrite tax fields on the next run.
    doc.value = await updateDocumentTax(doc.value.id, {
      tax_role: doc.value.tax_role,
      tax_year: doc.value.tax_year,
      tax_sections: doc.value.tax_sections.map((s) => s.slug),
      tax_reviewed: false,
    })
    await reclassifyDocument(doc.value.id, {})
    info.value = 'Steuer-Pin aufgehoben — KI-Neuanalyse läuft.'
    setTimeout(load, 1500)
  } catch (err: any) {
    error.value = err.message || 'Aktion fehlgeschlagen'
  } finally {
    savingTax.value = false
  }
}

// "Neu klassifizieren" opens the shared dialog: classify only by default,
// optional resets and OCR (the former "OCR erzwingen" item is one of its boxes).
const reprocessOpen = ref(false)

function onReprocessDone(payload: { reset: boolean; ocr: boolean }) {
  error.value = ''
  info.value = payload.ocr
    ? 'OCR und KI-Neuanalyse wurden gestartet.'
    : payload.reset
      ? 'Zurückgesetzt — KI-Neuanalyse läuft.'
      : 'KI-Neuanalyse wurde gestartet.'
  // Refresh after a short delay so status updates become visible.
  setTimeout(load, 1500)
}

async function onToggleTeacherRequested() {
  if (!doc.value) return
  saving.value = true
  error.value = ''
  info.value = ''
  try {
    const next = !doc.value.teacher_requested
    doc.value = await setTeacherRequested(doc.value.id, next)
    info.value = next
      ? 'Für den nächsten Cloud-Lehrer-Lauf vorgemerkt.'
      : 'Vormerkung für den Cloud-Lehrer aufgehoben.'
  } catch (err: any) {
    error.value = err.message || 'Aktion fehlgeschlagen'
  } finally {
    saving.value = false
  }
}

const downloading = ref(false)
const unlockPassword = ref('')
const unlocking = ref(false)

async function onUnlock() {
  if (!doc.value) return
  if (unlockPassword.value.length === 0) {
    error.value = 'Bitte ein Passwort eingeben.'
    return
  }
  unlocking.value = true
  error.value = ''
  info.value = ''
  try {
    doc.value = await unlockDocument(doc.value.id, unlockPassword.value)
    unlockPassword.value = ''
    info.value = 'Dokument entschlüsselt und unverschlüsselt gespeichert — Verarbeitung läuft.'
    await loadPdf(doc.value.id)
    setTimeout(load, 1500)
  } catch (err: any) {
    error.value = err.message || 'Entsperren fehlgeschlagen'
  } finally {
    unlocking.value = false
  }
}

async function onDownload() {
  if (!doc.value) return
  downloading.value = true
  error.value = ''
  try {
    await downloadDocument(doc.value.id, downloadName())
  } catch (err: any) {
    error.value = err.message || 'Download fehlgeschlagen'
  } finally {
    downloading.value = false
  }
}

/**
 * Print the PDF the download serves. Desktop browsers get their print dialog
 * straight away. iPhone and iPad print through the share sheet ("Drucken"),
 * which needs a tap of its own once the file is here (`utils/printPdf.ts`).
 */
const printing = ref(false)
const printFile = ref<File | null>(null)

function downloadName(): string {
  if (!doc.value) return 'dokument.pdf'
  return doc.value.original_filename || `${doc.value.title || 'dokument'}.pdf`
}

async function onPrint() {
  if (!doc.value) return
  printing.value = true
  error.value = ''
  try {
    const blob = await fetchDocumentDownload(doc.value.id)
    if (isIosLike()) {
      printFile.value = new File([blob], downloadName(), { type: blob.type || 'application/pdf' })
    } else {
      await printPdfBlob(blob)
    }
  } catch (err: any) {
    error.value = err.message || 'Drucken fehlgeschlagen'
  } finally {
    printing.value = false
  }
}

function onShareForPrint() {
  const file = printFile.value
  printFile.value = null
  if (!file) return
  // Straight from the tap, nothing awaited before: iOS rejects it otherwise.
  shareFiles([file], file.name).then((shared) => {
    if (!shared) void printPdfBlob(file)
  }).catch((err: any) => {
    error.value = err?.message || 'Drucken fehlgeschlagen'
  })
}

function onDelete() {
  if (!doc.value) return
  confirmDialog.require({
    message: 'Dokument wirklich endgültig löschen? Diese Aktion kann nicht rückgängig gemacht werden.',
    header: 'Dokument löschen',
    icon: 'pi pi-exclamation-triangle',
    rejectProps: { label: 'Abbrechen', severity: 'secondary', outlined: true },
    acceptProps: { label: 'Löschen', severity: 'danger' },
    accept: async () => {
      try {
        await deleteDocument(doc.value!.id)
        void router.push({ name: 'dokumente-list' })
      } catch (err: any) {
        error.value = err.message || 'Löschen fehlgeschlagen'
      }
    },
  })
}

const dismissingError = ref(false)

async function onDismissError() {
  if (!doc.value) return
  dismissingError.value = true
  error.value = ''
  info.value = ''
  try {
    doc.value = await dismissDocumentError(doc.value.id)
    info.value = 'Fehler verworfen — das Dokument gilt als manuell erfasst.'
  } catch (err: any) {
    error.value = err.message || 'Fehler konnte nicht verworfen werden'
  } finally {
    dismissingError.value = false
  }
}

const replaceFileInput = ref<HTMLInputElement | null>(null)
const replacing = ref(false)

function onReplaceFileClick() {
  replaceFileInput.value?.click()
}

async function onReplaceFileSelected(event: Event) {
  if (!doc.value) return
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  replacing.value = true
  error.value = ''
  info.value = ''
  try {
    await replaceDocumentFile(doc.value.id, file)
    info.value = 'Datei ersetzt — Verarbeitung läuft.'
    setTimeout(load, 1500)
  } catch (err: any) {
    error.value = err.message || 'Datei konnte nicht ersetzt werden'
  } finally {
    replacing.value = false
    if (replaceFileInput.value) replaceFileInput.value.value = ''
  }
}

/**
 * "Zurück" should return to wherever the user came from *within Dokumente* —
 * Steuer-View, normal list, search result, etc. `useModuleBack` only calls
 * `router.back()` when the previous entry is under `/dokumente`; otherwise
 * (deep link, reload, or arriving from another module like Finanzen) it falls
 * back to the document list so back never leaves the module. (#651)
 */
const { goBack: goModuleBack } = useModuleBack('/dokumente', 'dokumente-list')
function goBack() {
  if (openedFromTransactionId.value !== null) {
    void router.push({ name: 'finance-transaction-detail', params: { id: openedFromTransactionId.value } })
    return
  }
  goModuleBack()
}

/**
 * The page's own actions, most used first: the row folds from the end into
 * the "more" menu, so help and deleting are the first to go. Classifying
 * again and forcing OCR are rarely needed and always live in that menu, so
 * they never hop between the row and the menu with the width. A running
 * request turns its icon into a spinner.
 */
const headerActions = computed<ToolbarItem[]>(() => {
  const d = doc.value
  if (!d) return []
  const canEdit = auth.hasPermission('documents.edit')
  const busy = (icon: string, running: boolean) => (running ? 'pi pi-spin pi-spinner' : icon)
  const items: ToolbarItem[] = []
  if (canEdit && isTextDocument.value) {
    items.push({
      key: 'edit-text',
      icon: 'pi pi-pen-to-square',
      label: 'Bearbeiten',
      title: 'Text bearbeiten',
      text: true,
      command: () => void router.push({ name: 'dokumente-text-bearbeiten', params: { id: d.id } }),
    })
  }
  items.push(
    {
      key: 'download',
      icon: busy('pi pi-download', downloading.value),
      title: 'Herunterladen — mit durchsuchbarer Textebene',
      text: true,
      disabled: downloading.value,
      command: () => void onDownload(),
    },
    {
      key: 'print',
      icon: busy('pi pi-print', printing.value),
      title: 'Drucken',
      text: true,
      disabled: printing.value,
      command: () => void onPrint(),
    },
    {
      key: 'follow-up',
      icon: 'pi pi-clock',
      label: 'Wiedervorlage',
      title: 'Auf Wiedervorlage legen',
      text: true,
      command: () => { followUpOpen.value = true },
    },
    shareLinkItem({ name: 'dokumente-detail', params: { id: d.id } }, d.title ?? undefined),
  )
  if (auth.hasPermission('module.assistant') && !isTextDocument.value) {
    items.push({
      key: 'draft-reply',
      icon: 'pi pi-sparkles',
      title: 'Antwort mit dem Assistenten entwerfen',
      text: true,
      command: draftReply,
    })
  }
  if (canEdit) {
    items.push({
      key: 'teacher',
      icon: d.teacher_requested ? 'pi pi-flag-fill' : 'pi pi-flag',
      label: d.teacher_requested ? 'Vorgemerkt' : 'Vormerken',
      title: d.teacher_requested ? 'Vormerkung für den Cloud-Lehrer aufheben' : 'Für den Cloud-Lehrer vormerken',
      text: true,
      disabled: saving.value,
      command: () => void onToggleTeacherRequested(),
    })
  }
  items.push({
    key: 'help',
    icon: 'pi pi-question-circle',
    title: 'Hilfe zu den Aktionen',
    text: true,
    command: () => { helpOpen.value = true },
  })
  if (auth.hasPermission('documents.delete')) {
    items.push({
      key: 'delete',
      icon: 'pi pi-trash',
      title: 'Dokument löschen',
      severity: 'danger',
      text: true,
      command: onDelete,
    })
  }
  if (canEdit) {
    items.push({
      key: 'reclassify',
      icon: busy('pi pi-sparkles', saving.value),
      title: 'Neu klassifizieren …',
      text: true,
      menuOnly: true,
      disabled: saving.value,
      command: () => { reprocessOpen.value = true },
    })
  }
  return items
})

function statusSeverity(status: DocumentStatus): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
  switch (status) {
    case 'ready': return 'success'
    case 'failed': return 'danger'
    case 'encrypted': return 'warn'
    case 'pending': return 'secondary'
    case 'extracting':
    case 'classifying':
      return 'info'
    default: return 'secondary'
  }
}

function statusLabel(status: DocumentStatus): string {
  switch (status) {
    case 'ready': return 'Fertig'
    case 'failed': return 'Fehler'
    case 'encrypted': return 'Passwortgeschützt'
    case 'pending': return 'Warteschlange'
    case 'extracting': return 'Text-Extraktion'
    case 'classifying': return 'KI-Analyse'
    default: return status
  }
}

watch(() => route.params.id, (newId, oldId) => {
  if (newId !== oldId) load()
})

// Reflect backend pipeline progress live. For intermediate stages we
// only update the status field so the tag re-renders; for terminal
// stages (ready / failed) the classifier has populated title,
// category, tax fields, etc. — reload the whole document so the
// editor sees the fresh values. If the user has unsaved edits a full
// reload would clobber them, so we skip reloading while a save is
// in progress.
useRealtimeEvent('documents', 'status.changed', (ev) => {
  if (!doc.value || doc.value.id !== Number(ev.resourceId)) return
  const payload = ev.payload as { status?: DocumentStatus; confidence?: number }
  if (!payload.status) return
  doc.value.status = payload.status
  if (typeof payload.confidence === 'number') {
    doc.value.classification_confidence = payload.confidence
  }
  if ((payload.status === 'ready' || payload.status === 'failed') && !saving.value && !savingTax.value) {
    load()
  }
})

onMounted(load)

onBeforeUnmount(() => {
  pdfData.value = null
})
</script>

<template>
  <PageLayout
    :title="doc ? (doc.title || doc.original_filename) : 'Dokument'"
    class="document-page"
    width="full"
    :ready="!loading"
    sticky-header
  >
    <template #back>
      <Button icon="pi pi-arrow-left" text rounded aria-label="Zurück" @click="goBack" />
    </template>

    <!-- One flat row: basket navigation, "Ablegen", then the toolbar, which
         takes the width of its buttons and folds into its menu when the
         line is shorter (PageLayout). -->
    <template #actions>
      <div
        v-if="inCollection"
        class="basket-nav"
        :aria-label="`Navigation durch die Sammelmappe ${sourceCollection?.title ?? ''}`"
      >
        <Button
          icon="pi pi-chevron-left"
          text
          rounded
          :disabled="!collectionPrev"
          aria-label="Vorheriges Dokument der Sammelmappe"
          v-tooltip.bottom="'Vorheriges Dokument der Sammelmappe'"
          @click="collectionPrev && goCollectionDoc(collectionPrev.id)"
        />
        <span class="basket-nav-pos" :title="sourceCollection?.title">
          <i class="pi pi-folder" /> {{ collectionPosition }}&hairsp;/&hairsp;{{ collectionTotal }}
        </span>
        <Button
          icon="pi pi-chevron-right"
          text
          rounded
          :disabled="!collectionNext"
          aria-label="Nächstes Dokument der Sammelmappe"
          v-tooltip.bottom="'Nächstes Dokument der Sammelmappe'"
          @click="collectionNext && goCollectionDoc(collectionNext.id)"
        />
      </div>
      <div v-else-if="inBasket" class="basket-nav" aria-label="Navigation durch den Basket">
        <Button
          icon="pi pi-chevron-left"
          text
          rounded
          :disabled="!basketPrev"
          aria-label="Vorheriges Dokument im Basket"
          v-tooltip.bottom="'Vorheriges Dokument im Basket'"
          @click="basketPrev && goBasketDoc(basketPrev.id)"
        />
        <span class="basket-nav-pos">
          <i class="pi pi-shopping-cart" /> {{ basketPosition }}&hairsp;/&hairsp;{{ basketTotal }}
        </span>
        <Button
          icon="pi pi-chevron-right"
          text
          rounded
          :disabled="!basketNext"
          aria-label="Nächstes Dokument im Basket"
          v-tooltip.bottom="'Nächstes Dokument im Basket'"
          @click="basketNext && goBasketDoc(basketNext.id)"
        />
      </div>
      <FileButton
        v-if="doc"
        :members="[{ entity_type: 'document', entity_id: doc.id }]"
        :basket="docBasket"
        :dossier-seed="dossierRuleSeed"
      />
      <ResponsiveToolbar class="detail-toolbar" :items="headerActions" />
    </template>

    <template #notice>
      <Message v-if="error" severity="error" @close="error = ''">{{ error }}</Message>
      <Message v-if="info" severity="success" @close="info = ''">{{ info }}</Message>
    </template>

    <div v-if="loading" class="info-text">
      <i class="pi pi-spin pi-spinner" /> Dokument wird geladen…
    </div>

    <div v-else-if="doc" class="detail-grid">
      <div v-if="isTextDocument" class="pdf-panel text-panel" :class="pinnedPanel">
        <div class="text-panel__head">
          <SelectButton
            v-model="textPanelMode"
            :options="textPanelOptions"
            option-label="label"
            option-value="value"
            :allow-empty="false"
            size="small"
            aria-label="Ansicht"
          />
        </div>
        <div v-if="textPanelMode === 'text'" class="text-panel__body">
          <MarkdownView v-if="doc.markdown_source?.trim()" :source="doc.markdown_source ?? ''" />
          <p v-else class="text-panel__empty">Dieses Textdokument ist noch leer.</p>
        </div>
        <PdfViewer v-else :data="pdfData" :error-message="pdfError || null" />
      </div>
      <div v-else class="pdf-panel" :class="pinnedPanel">
        <PdfViewer :data="pdfData" :error-message="pdfError || null" />
      </div>

      <div class="meta-panel">
        <div class="meta-top">
          <Tag :severity="statusSeverity(doc.status)" :value="statusLabel(doc.status)" />
        </div>

        <Message
          v-if="doc.status === 'failed' && doc.last_error"
          severity="error"
          :closable="false"
          icon="pi pi-times-circle"
        >
          <div class="replace-file-error">
            <span><strong>Verarbeitung fehlgeschlagen:</strong> {{ doc.last_error }}</span>
            <Button
              v-if="auth.hasPermission('documents.edit')"
              label="Datei ersetzen"
              icon="pi pi-upload"
              size="small"
              severity="secondary"
              :loading="replacing"
              @click="onReplaceFileClick"
            />
            <!-- The file is often fine and only the automatic classification
                 wasn't; then the fix is to fill the metadata in by hand and
                 mark the document done, not to upload it again. -->
            <Button
              v-if="auth.hasPermission('documents.edit')"
              label="Fehler verwerfen"
              icon="pi pi-check"
              size="small"
              severity="secondary"
              :loading="dismissingError"
              @click="onDismissError"
            />
          </div>
        </Message>

        <Message
          v-if="doc.status === 'encrypted'"
          severity="warn"
          :closable="false"
          icon="pi pi-lock"
        >
          <div class="unlock-box">
            <span>
              <strong>Passwortgeschützt:</strong> Dieses PDF benötigt ein Passwort.
              Nach Eingabe wird es entschlüsselt und unverschlüsselt gespeichert –
              danach ist kein Passwort mehr nötig.
            </span>
            <form
              v-if="auth.hasPermission('documents.edit')"
              class="unlock-row"
              @submit.prevent="onUnlock"
            >
              <InputText
                v-model="unlockPassword"
                type="password"
                placeholder="PDF-Passwort"
                autocomplete="off"
                :disabled="unlocking"
              />
              <Button
                type="submit"
                label="Entsperren & speichern"
                icon="pi pi-unlock"
                size="small"
                :loading="unlocking"
                :disabled="unlockPassword.length === 0"
              />
            </form>
            <span v-else class="hint">
              Zum Entsperren wird die Berechtigung „documents.edit" benötigt.
            </span>
          </div>
        </Message>
        <input
          ref="replaceFileInput"
          type="file"
          accept=".pdf,application/pdf"
          style="display:none"
          @change="onReplaceFileSelected"
        />

        <div class="meta-summary" v-if="doc.summary">
          <i class="pi pi-info-circle" />
          <span>{{ doc.summary }}</span>
        </div>

        <div class="meta-form">
          <label>
            <span class="label">Titel</span>
            <InputText v-model="form.title" :disabled="!auth.hasPermission('documents.edit')" />
          </label>
          <div class="meta-form-row">
            <label>
              <span class="label">Datum</span>
              <DatePicker
                v-model="form.doc_date"
                dateFormat="dd.mm.yy"
                showIcon
                fluid
                showButtonBar
                :disabled="!auth.hasPermission('documents.edit')"
              />
            </label>
            <label>
              <span class="label">Absender</span>
              <InputText v-model="form.sender" :disabled="!auth.hasPermission('documents.edit')" />
            </label>
            <label>
              <span class="label">Dok.-Nr.</span>
              <InputText v-model="form.document_number" :disabled="!auth.hasPermission('documents.edit')" placeholder="#1234" />
            </label>
          </div>
          <!-- Contract, policy, customer and case numbers (#1479). Shown as
               chips that filter the list; edited as one line per number. -->
          <div class="meta-form-field">
            <span class="label">Referenznummern</span>
            <div v-if="doc.reference_numbers.length > 0" class="reference-chips">
              <RouterLink
                v-for="r in doc.reference_numbers"
                :key="r.normalized"
                class="reference-chip"
                :to="{ name: 'dokumente-list', query: { ref: r.normalized, collectionScope: 'with' } }"
                :title="`Alle Dokumente mit ${r.kind === 'other' ? 'Nummer' : REFERENCE_KIND_LABELS[r.kind]} ${r.value}`"
              >
                <span v-if="r.kind !== 'other'" class="reference-chip__kind">{{ REFERENCE_KIND_LABELS[r.kind] }}</span>
                <span class="reference-chip__value">{{ r.value }}</span>
              </RouterLink>
            </div>
            <Textarea
              v-model="form.referenceNumbersText"
              rows="2"
              autoResize
              placeholder="Eine Nummer pro Zeile, z. B. „Versicherungsnummer: AB 123456“"
              :disabled="!auth.hasPermission('documents.edit')"
            />
          </div>
          <div class="meta-form-field">
            <span class="label">Kategorie</span>
            <AutoComplete
              ref="categoryPicker"
              v-model="selectedCategoryOption"
              :suggestions="categorySuggestions"
              optionLabel="label"
              dropdown
              showClear
              placeholder="Keine"
              :inputStyle="{ width: '100%' }"
              :disabled="!auth.hasPermission('documents.edit')"
              @complete="searchCategories"
              @show="scrollSelectedOptionIntoView(categoryPicker)"
            />
            <Button
              v-if="auth.hasPermission('documents.edit')"
              class="propose-link"
              label="Keine passende Kategorie? Neue vorschlagen"
              icon="pi pi-lightbulb"
              text
              size="small"
              @click="openPropose"
            />
          </div>
          <div class="meta-form-field">
            <span class="label">Dokumentart</span>
            <AutoComplete
              ref="documentTypePicker"
              v-model="selectedDocumentTypeOption"
              :suggestions="documentTypeSuggestions"
              optionLabel="label"
              dropdown
              showClear
              placeholder="Keine"
              :inputStyle="{ width: '100%' }"
              :disabled="!auth.hasPermission('documents.edit')"
              @complete="searchDocumentTypes"
              @show="scrollSelectedOptionIntoView(documentTypePicker)"
            />
          </div>
          <div
            v-if="doc?.retention && doc.retention.cls !== 'unbekannt'"
            class="retention-hint"
          >
            <i class="pi pi-clock" />
            <span>
              <strong>Aufbewahrung:</strong> {{ doc.retention.label }}
              <template v-if="doc.retention.retain_until_year != null">
                — voraussichtlich entbehrlich ab {{ doc.retention.retain_until_year }}
              </template>
              <span class="retention-note">{{ doc.retention.note }} (Orientierung, keine Rechtsberatung)</span>
            </span>
          </div>
          <label>
            <span class="label">Tags (Komma-getrennt)</span>
            <InputText v-model="form.tagsText" :disabled="!auth.hasPermission('documents.edit')" />
          </label>
          <label>
            <span class="label">Bezugspersonen</span>
            <MultiSelect
              v-model="form.subject_person_ids"
              :options="subjectPeople"
              optionLabel="full_name"
              optionValue="id"
              display="chip"
              filter
              :showToggleAll="false"
              :disabled="!auth.hasPermission('documents.edit')"
              placeholder="Keine"
              :emptyMessage="'Noch keine Bezugspersonen angelegt'"
            />
            <small v-if="doc.subject_persons.some((p) => p.source === 'ai')" class="hint">
              Automatisch erkannte sind mit
              <i class="pi pi-sparkles" /> markiert; deine Auswahl bleibt bei einer
              Neuanalyse erhalten.
            </small>
          </label>

          <div v-if="auth.hasPermission('documents.edit')" class="visibility-section">
            <span class="label">Sichtbarkeit</span>
            <div class="visibility-options">
              <label class="radio-label">
                <input type="radio" v-model="form.visibility" value="private" />
                <span>Privat</span>
              </label>
              <label class="radio-label">
                <input type="radio" v-model="form.visibility" value="group" />
                <span>Gruppe</span>
              </label>
            </div>
            <div v-if="form.visibility === 'group'" class="group-select">
              <Select
                v-model="form.group_id"
                :options="groups"
                optionLabel="name"
                optionValue="id"
                placeholder="Gruppe auswählen"
                :disabled="!auth.hasPermission('documents.edit')"
              />
              <p v-if="groups.length === 0" class="hint">Du gehörst noch keiner Gruppe an.</p>
            </div>
          </div>

          <label>
            <span class="label">Zusammenfassung</span>
            <textarea
              v-model="form.summary"
              class="p-inputtextarea p-inputtext"
              rows="4"
              :disabled="!auth.hasPermission('documents.edit')"
            />
          </label>

          <label>
            <span class="label">Notizen</span>
            <textarea
              v-model="form.notes"
              class="p-inputtextarea p-inputtext"
              rows="3"
              placeholder="Eigene Notizen zu diesem Dokument…"
              :disabled="!auth.hasPermission('documents.edit')"
            />
          </label>

          <div v-if="doc.tags.length > 0" class="current-tags">
            <Chip v-for="t in doc.tags" :key="t" :label="t" />
          </div>

          <Message
            v-if="doc.attributes_reviewed"
            severity="info"
            :closable="false"
            icon="pi pi-lock"
            class="pinned-notice"
          >
            <div class="pinned-notice-body">
              <span>
                Diese Felder wurden manuell festgelegt und werden bei einer
                KI-Neuanalyse nicht überschrieben.
              </span>
              <Button
                v-if="auth.hasPermission('documents.edit')"
                label="Wieder von KI bestimmen lassen"
                icon="pi pi-sparkles"
                size="small"
                severity="secondary"
                :loading="saving"
                @click="onUnpinAttributes"
              />
            </div>
          </Message>

          <div v-if="auth.hasPermission('documents.edit')" class="save-row">
            <Button label="Zurücksetzen" text @click="resetForm" />
            <Button label="Speichern" icon="pi pi-check" :loading="saving" @click="save" />
          </div>
        </div>

        <Message v-if="duplicateOtherIds.length > 0" severity="warn" :closable="false" class="duplicate-notice">
          Möglicherweise doppelt vorhanden:
          <template v-for="(otherId, i) in duplicateOtherIds" :key="otherId">
            <template v-if="i > 0">, </template>
            <RouterLink :to="{ name: 'dokumente-detail', params: { id: otherId } }">#{{ otherId }}</RouterLink>
          </template>
          liest wie dieses Dokument.
          <RouterLink v-if="auth.hasPermission('data.manage')" :to="{ name: 'dokumente-duplikate' }">Zur Prüfung</RouterLink>
        </Message>

        <section class="tax-card">
          <div class="tax-card-header">
            <h2 class="tax-card-title">
              <i class="pi pi-receipt" /> Steuer
            </h2>
            <div class="tax-badges">
              <Tag
                :severity="TAX_ROLE_SEVERITIES[doc.tax_role]"
                :value="TAX_ROLE_TAG_LABELS[doc.tax_role]"
                v-tooltip.bottom="TAX_ROLE_HINTS[doc.tax_role]"
              />
              <Tag
                v-if="doc.tax_reviewed"
                severity="info"
                value="Manuell bestätigt"
                v-tooltip.bottom="'Diese Werte wurden vom Nutzer bestätigt und werden bei Neuanalysen nicht überschrieben.'"
              />
            </div>
          </div>

          <div v-if="!editingTax" class="tax-view-mode">
            <Message
              v-if="doc.tax_reviewed"
              severity="info"
              :closable="false"
              icon="pi pi-lock"
              class="pinned-notice"
            >
              <div class="pinned-notice-body">
                <span>
                  Die Steuer-Zuordnung wurde manuell festgelegt und wird bei
                  KI-Neuanalysen nicht überschrieben.
                </span>
                <Button
                  v-if="auth.hasPermission('documents.edit')"
                  label="Wieder von KI bestimmen lassen"
                  icon="pi pi-sparkles"
                  size="small"
                  severity="secondary"
                  :loading="savingTax"
                  @click="onUnpinTax"
                />
              </div>
            </Message>
            <div v-if="doc.tax_review_needed" class="tax-review-hint">
              <i class="pi pi-question-circle" />
              <span>
                Betrifft eine Bezugsperson mit einer absetzbaren Position —
                bitte prüfen, ob <strong>du</strong> die Ausgabe getragen hast.
                Beim Bestätigen der Steuer-Zuordnung verschwindet dieser Hinweis.
              </span>
            </div>
            <p v-if="doc.tax_role === 'bezug'" class="tax-role-hint">
              {{ TAX_ROLE_HINTS.bezug }}
            </p>
            <div v-if="doc.tax_role !== 'keine' && doc.tax_year" class="tax-info-row">
              <span class="label">Steuerjahr</span>
              <span>{{ doc.tax_year }}</span>
            </div>
            <div
              v-if="doc.tax_role !== 'keine' && !doc.tax_reviewed && doc.tax_year_confidence != null && doc.tax_year_confidence > 0"
              class="tax-info-row"
            >
              <span class="label">Jahr-Konfidenz</span>
              <span>{{ (doc.tax_year_confidence * 100).toFixed(0) }}%</span>
            </div>
            <div v-if="doc.tax_sections.length > 0" class="tax-sections-view">
              <span class="label">Zugeordnete Sektionen</span>
              <div class="tax-sections-list">
                <Chip
                  v-for="s in doc.tax_sections"
                  :key="s.slug"
                  :label="
                    s.name +
                    (s.source === 'ai' && s.confidence != null
                      ? ` · ${Math.round(s.confidence * 100)}%`
                      : '')
                  "
                  :icon="s.source === 'user' ? 'pi pi-user-edit' : 'pi pi-sparkles'"
                  :class="['tax-section-chip', `tax-section-chip--${s.source}`]"
                />
              </div>
            </div>
            <div v-else-if="doc.tax_role === 'keine'" class="tax-empty-hint">
              {{ TAX_ROLE_HINTS.keine }}
            </div>
            <div class="tax-actions">
              <Button
                v-if="auth.hasPermission('documents.edit')"
                icon="pi pi-pencil"
                label="Bearbeiten"
                text
                size="small"
                @click="editingTax = true"
              />
              <Button
                v-if="auth.hasPermission('documents.edit') && doc.tax_role !== 'keine'"
                icon="pi pi-file-edit"
                label="Belegart und Werte"
                text
                size="small"
                @click="belegOpen = true"
              />
            </div>
            <TaxBelegDialog
              :document-id="belegOpen ? doc.id : null"
              @close="belegOpen = false"
              @changed="refreshAfterBeleg"
            />
          </div>

          <div v-else class="tax-edit-mode">
            <div class="tax-toggle-row">
              <SelectButton
                v-model="taxForm.tax_role"
                :options="TAX_ROLE_OPTIONS"
                option-label="label"
                option-value="value"
                :allow-empty="false"
                aria-label="Steuer-Rolle"
              />
              <span class="tax-role-hint">{{ TAX_ROLE_HINTS[taxForm.tax_role] }}</span>
            </div>

            <div v-if="taxForm.tax_role !== 'keine'" class="tax-edit-fields">
              <label>
                <span class="label">Steuerjahr{{ taxForm.tax_role === 'bezug' ? ' (optional)' : '' }}</span>
                <InputNumber
                  v-model="taxForm.tax_year"
                  :min="2000"
                  :max="2100"
                  :useGrouping="false"
                  showButtons
                  placeholder="z. B. 2025"
                />
              </label>

              <div class="tax-sections-edit">
                <span class="label">Sektionen der Steuererklärung</span>
                <div
                  v-for="group in taxCatalogByGroup"
                  :key="group.group"
                  class="tax-section-group"
                >
                  <div class="tax-section-group-label">{{ group.label }}</div>
                  <label
                    v-for="sec in group.items"
                    :key="sec.slug"
                    class="tax-section-option"
                    :title="sec.hint"
                  >
                    <Checkbox
                      :modelValue="taxForm.sections.has(sec.slug)"
                      :binary="true"
                      @update:modelValue="(v: boolean) => toggleTaxSection(sec.slug, v)"
                    />
                    <span>{{ sec.name }}</span>
                  </label>
                </div>
              </div>
            </div>

            <div class="save-row">
              <Button label="Abbrechen" text size="small" @click="resetTaxForm" />
              <Button
                label="Speichern"
                icon="pi pi-check"
                size="small"
                :loading="savingTax"
                @click="saveTax"
              />
            </div>
          </div>
        </section>

        <!-- The bookings that pay this document, below the tax card: they
             serve its tax value (Umsatznachweis). -->
        <PaymentProofSection
          v-if="openedFromTransactionId === null && (linkedTransactions.length || (doc.tax_role === 'beleg' && auth.hasPermission('finance.view')))"
          :document-id="docId"
          :links="linkedTransactions"
          :finance="auth.hasPermission('finance.view')"
          @open="(id) => router.push({ name: 'finance-transaction-detail', params: { id } })"
          @unlink="requestUnlinkTransaction"
          @share="onLinkShare"
          @relinked="reloadLinkedTransactions"
        />

        <!-- What else belongs next to this document, grouped by why (#1478).
             Below the tax card and folded by default; loads after the
             document itself. Where the document lies shows the "Ablegen"
             dialog at the top. -->
        <RelatedDocumentsCard v-if="doc" :document-id="doc.id" />

        <div class="extra-info">
          <div><strong>Datei:</strong> {{ doc.original_filename }}</div>
          <!-- The folder the file came from, each segment a link to the list of
               everything from that folder down (#1477). The link asks for the
               flat list: a folder is about origin, so a member of a Sammelmappe
               belongs in it as much as a loose document does. -->
          <div v-if="sourceFolderSegments.length > 0" class="source-folder">
            <strong>Herkunft:</strong>
            <nav class="source-folder__crumbs" aria-label="Herkunftsordner">
              <template v-for="(seg, i) in sourceFolderSegments" :key="seg.path">
                <span v-if="i > 0" class="source-folder__sep" aria-hidden="true">/</span>
                <RouterLink
                  class="source-folder__link"
                  :to="{ name: 'dokumente-list', query: { folder: seg.path, collectionScope: 'with' } }"
                  :title="`Alle Dokumente aus „${seg.path}“`"
                >{{ seg.name }}</RouterLink>
              </template>
            </nav>
          </div>
          <div v-if="doc.classification_confidence != null">
            <strong>Konfidenz:</strong> {{ (doc.classification_confidence * 100).toFixed(0) }}%
          </div>
          <div class="letterhead">
            <strong>Briefkopf (Bildmodell):</strong>
            <template v-if="doc.letterhead">
              <div class="letterhead__row">
                <span class="letterhead__label">Datum</span>
                <span v-if="doc.letterhead.date" class="letterhead__value">
                  {{ doc.letterhead.date.value }}
                  <Tag
                    :value="doc.letterhead.date.located ? 'belegt' : 'unbelegt'"
                    :severity="doc.letterhead.date.located ? 'success' : 'warn'"
                  />
                  <span class="letterhead__caption">
                    {{ doc.letterhead.date_label ?? 'ohne Beschriftung' }}
                    <template v-if="(doc.letterhead.date.page ?? 1) > 1">
                      · Seite {{ doc.letterhead.date.page }} (bei der Unterschrift)
                    </template>
                  </span>
                </span>
                <span v-else class="letterhead__value letterhead__value--none">nichts gefunden</span>
              </div>
              <div class="letterhead__row">
                <span class="letterhead__label">Absender</span>
                <span v-if="doc.letterhead.sender" class="letterhead__value">
                  {{ doc.letterhead.sender.value }}
                  <Tag
                    :value="doc.letterhead.sender.located ? 'belegt' : 'unbelegt'"
                    :severity="doc.letterhead.sender.located ? 'success' : 'warn'"
                  />
                </span>
                <span v-else class="letterhead__value letterhead__value--none">nichts gefunden</span>
              </div>
              <div v-if="doc.letterhead.language" class="letterhead__row">
                <span class="letterhead__label">Sprache</span>
                <span class="letterhead__value">{{ doc.letterhead.language }}</span>
              </div>
              <p class="letterhead__hint">
                Was das Modell auf der Seite gelesen hat — noch nicht umgerechnet.
                „belegt“ heißt: der Text wurde in den OCR-Wörtern der Seite wiedergefunden.
                Ob der Wert auch übernommen wurde, entscheidet das Ranking gegen
                Textsuche und Klassifikation.
              </p>
            </template>
            <p v-else class="letterhead__hint">
              Für dieses Dokument nicht gelesen — es wurde extrahiert, bevor es diese
              Stufe gab. Eine erneute Textextraktion füllt die Werte.
            </p>
          </div>

          <div v-if="doc.extracted_text_preview" class="text-preview">
            <strong>{{ fullTextVisible ? 'Extrahierter Text (vollständig):' : 'Text-Vorschau:' }}</strong>
            <p :class="{ 'text-preview--full': fullTextVisible }">
              {{ fullTextVisible ? (fullText || doc.extracted_text_preview) : doc.extracted_text_preview }}
            </p>
            <Button
              :label="fullTextVisible ? 'Nur Vorschau anzeigen' : 'Vollständigen Text anzeigen'"
              :icon="fullTextVisible ? 'pi pi-angle-up' : 'pi pi-angle-down'"
              text
              size="small"
              :loading="fullTextLoading"
              @click="toggleFullText"
            />
          </div>
        </div>
      </div>
    </div>

    <Dialog v-model:visible="helpOpen" class="dialog-sm" modal header="Aktionen">
      <ul class="help-flyout__list">
        <li>
          <i class="pi pi-arrow-left" aria-hidden="true" />
          <div>
            <strong>Zurück</strong>
            <span>Zur Dokumentenliste zurückkehren.</span>
          </div>
        </li>
        <li>
          <i class="pi pi-file-import" aria-hidden="true" />
          <div>
            <strong>Ablegen</strong>
            <span>Dokument in den Basket oder eine Sammelmappe legen bzw. wieder herausnehmen — der Basket dient auch als Navigationsliste.</span>
          </div>
        </li>
        <li>
          <i class="pi pi-download" aria-hidden="true" />
          <div>
            <strong>Herunterladen</strong>
            <span>Dokument als Datei speichern — mit durchsuchbarer Textebene. Bei reinen Scans wird die Textebene bei Bedarf per OCR erzeugt.</span>
          </div>
        </li>
        <li>
          <i class="pi pi-print" aria-hidden="true" />
          <div>
            <strong>Drucken</strong>
            <span>Öffnet den Druckdialog des Browsers mit dem PDF. Auf iPhone und iPad über das Teilen-Menü („Drucken“).</span>
          </div>
        </li>
        <li>
          <i class="pi pi-ellipsis-v" aria-hidden="true" />
          <div>
            <strong>Weitere Aktionen</strong>
            <span>Im Menü am Zeilenende: was nicht mehr in die Zeile passt, und immer „Neu klassifizieren …“.</span>
          </div>
        </li>
        <li v-if="auth.hasPermission('documents.edit')">
          <i class="pi pi-sparkles" aria-hidden="true" />
          <div>
            <strong>Neu klassifizieren</strong>
            <span>KI analysiert Kategorie, Datum, Absender, Steuer und Zusammenfassung erneut. Im Dialog wahlweise von Hand gesetzte Attribute oder die steuerliche Einordnung zurücksetzen und vorher OCR ausführen.</span>
          </div>
        </li>
        <li v-if="auth.hasPermission('documents.delete')">
          <i class="pi pi-trash" aria-hidden="true" />
          <div>
            <strong>Löschen</strong>
            <span>Dokument dauerhaft entfernen.</span>
          </div>
        </li>
      </ul>
    </Dialog>

    <Dialog
      class="dialog-sm"
      :visible="printFile !== null"
      modal
      header="Drucken"
      @update:visible="(v: boolean) => { if (!v) printFile = null }"
    >
      <p class="print-hint">
        Das Dokument ist bereit. Im Teilen-Menü steht „Drucken“.
      </p>
      <template #footer>
        <Button label="Abbrechen" severity="secondary" text @click="printFile = null" />
        <Button label="Drucken …" icon="pi pi-print" data-testid="print-share" @click="onShareForPrint" />
      </template>
    </Dialog>

    <DocumentFollowUpDialog
      v-if="doc"
      v-model:visible="followUpOpen"
      :document-ids="[doc.id]"
      @done="onFollowUpDone"
    />

    <Dialog
    class="dialog-sm"
      v-model:visible="proposeOpen"
      modal
      header="Neue Kategorie vorschlagen"
    >
      <div class="propose-dialog">
        <p class="propose-hint">
          Passt keine der vorhandenen Kategorien? Schlage eine neue vor — ein
          Administrator prüft den Vorschlag und legt die Kategorie ggf. an.
        </p>
        <label>
          <span class="label">Name der Kategorie</span>
          <InputText v-model="proposeName" placeholder="z. B. Vereinsbeiträge" />
        </label>
        <label>
          <span class="label">Oberkategorie (optional)</span>
          <Select
            v-model="proposeParentSlug"
            :options="parentCategoryOptions"
            optionLabel="label"
            optionValue="value"
          />
        </label>
        <label class="propose-checkbox">
          <Checkbox v-model="proposeMoveToSonstiges" :binary="true" inputId="propose-sonstiges" />
          <span>Dokument vorerst auf „Sonstiges" setzen</span>
        </label>
      </div>
      <template #footer>
        <Button label="Abbrechen" text :disabled="proposing" @click="proposeOpen = false" />
        <Button
          label="Vorschlag einreichen"
          icon="pi pi-check"
          :loading="proposing"
          @click="onProposeCategory"
        />
      </template>
    </Dialog>
    <DocumentBatchReprocessDialog
      v-if="doc"
      v-model:visible="reprocessOpen"
      :document-ids="[doc.id]"
      :allow-ocr="!isTextDocument"
      @done="onReprocessDone"
    />
  </PageLayout>
</template>

<style scoped>
.tax-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* Page frame and title: PageLayout (issue #1272). */

.propose-link {
  align-self: flex-start;
  margin-top: 0.25rem;
  padding-inline: 0;
}
.propose-dialog {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.propose-dialog .label {
  display: block;
  margin-bottom: 0.35rem;
}
.propose-dialog :deep(.p-inputtext),
.propose-dialog :deep(.p-select) {
  width: 100%;
}
.propose-hint,
.print-hint {
  margin: 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-base);
}
.propose-checkbox {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
}

.basket-nav {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
}
.basket-nav-pos {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--p-text-muted-color);
  font-size: var(--text-base);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}


.help-flyout__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.help-flyout__list li {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
}
.help-flyout__list i {
  color: var(--p-primary-color);
  flex-shrink: 0;
  width: 1.1rem;
  text-align: center;
  margin-top: 0.15rem;
}
.help-flyout__list strong {
  display: block;
  color: var(--p-text-color);
  font-size: var(--text-base);
}
.help-flyout__list span {
  color: var(--p-text-muted-color);
  font-size: var(--text-base);
  line-height: 1.35;
}

.info-text { text-align: center; margin-top: 4rem; color: var(--p-text-muted-color); }

.detail-grid {
  display: grid;
  /* `minmax(0, …)` instead of plain `1fr` so a grid item with wide
     min-content (e.g. an unbroken filename) cannot blow the track out
     past the container's width. */
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  min-width: 0;
}

/* ── Desktop: PDF pinned, attributes scroll with the page ───────────────────
   Auf breiten Viewports steht das PDF als feste Spalte unter dem Sticky-Stack
   (`.page-aside`, issue #1674) und blättert in sich selbst Seite für Seite;
   die Attribute rechts scrollen mit dem Dokument, damit ein Tippen auf die
   iOS-Statusleiste nach oben führt. Kopfzeile und Menü bleiben stehen. */
@media (min-width: 1000px) {
  .detail-grid {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    align-items: start;
  }
  .pdf-panel {
    min-height: 0;
    /* Der Seitenstapel scrollt im Viewer selbst, deshalb steht keine
       Navbar im Weg, wenn zu einer Seite gesprungen wird. */
    --pdf-scroll-margin: 0.5rem;
  }
}

.pdf-panel {
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  /* Clip the panel to its grid track so a wide (zoomed) page can't blow
     the column out past the container — the horizontal overflow is
     scrolled inside the viewer's canvas-wrapper instead. */
  overflow: hidden;
  display: flex;
  min-width: 0;
}

/* A text document: the formatted text, with a switch to its PDF. */
.text-panel {
  flex-direction: column;
}
.text-panel__head {
  display: flex;
  justify-content: flex-end;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--p-content-border-color);
}
.text-panel__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-4);
}
.text-panel__empty {
  margin: 0;
  color: var(--p-text-muted-color);
}

/* ── Phone and tablet: one column, one scrollbar ────────────────────────────
   Everything below each other, in `.page-content`: the pages of the current
   chunk, the pagination to the next 25, then the document's attributes. The
   viewer's head stays pinned under the app's stack while they go past.

   That needs the grid to grow with its content rather than fill the
   viewport — as a viewport-tall box it left the panel nothing to stretch
   to, and since every level inside the viewer may shrink to nothing (that
   is what lets the stack scroll in the wide layout) the preview collapsed
   to its two borders. `overflow-x: clip` keeps a zoomed page from widening
   the column; unlike `hidden` it does not make the panel a scroll container,
   which would pin the head to the panel instead of to the page. */
@media (max-width: 999px) {
  .pdf-panel {
    overflow-x: clip;
    overflow-y: visible;
    /* The document scrolls, so the viewer's head pins itself right under
       the app's sticky stack — tucked 1px beneath it. The stack's height is
       published rounded to whole pixels while the stack itself ends on a
       fraction (a 3x phone), so an exact `top` can leave a sub-pixel seam
       through which the pages flicker past while scrolling. The stack sits
       above the head, so the overlap is never seen. */
    --pdf-head-top: calc(var(--app-stack-height, 0px) - 1px);
  }
}

/* ── Phone: the document edge to edge ──────────────────────────────────────
   Below `md` every pixel of width is a pixel of page. The panel gives up the
   page gutter, its side borders and its rounding, and starts right under the
   app's stack instead of a gutter below it: the viewer's head then sits
   where it will stay pinned anyway, and the PDF page takes the full width of
   the screen. The attributes below keep the gutter. */
@media (max-width: 767px) {
  .page.document-page {
    padding-top: 0;
  }
  .pdf-panel {
    margin-inline: calc(-1 * var(--page-gutter));
    border-inline: none;
    border-top: none;
    border-radius: 0;
  }
}

.meta-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  /* Prevent intrinsic min-content of children (long filename,
     unbroken text in extra-info / text-preview) from pushing the
     grid track wider than the container. */
  min-width: 0;
  padding-right: 0.25rem;
}

.meta-top {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  flex-wrap: wrap;
}

.replace-file-error {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.unlock-box {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.unlock-row {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  align-items: center;
}
.unlock-row :deep(.p-inputtext) {
  flex: 1 1 12rem;
  min-width: 0;
}

.meta-summary {
  display: flex;
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  background: color-mix(in srgb, var(--p-primary-color) 8%, transparent);
  border-radius: 6px;
  font-size: var(--text-base);
  line-height: 1.4;
}
.meta-summary i { color: var(--p-primary-color); flex-shrink: 0; margin-top: 0.15rem; }

.meta-form { display: flex; flex-direction: column; gap: 0.75rem; }
.meta-form label,
.meta-form .meta-form-field { display: flex; flex-direction: column; gap: 0.25rem; }
.retention-hint {
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
  background: var(--p-content-hover-background);
  font-size: var(--text-base);
  color: var(--p-text-color);
}
.retention-hint .pi-clock { color: var(--p-text-muted-color); margin-top: 0.15rem; }
.retention-hint .retention-note {
  display: block;
  margin-top: 0.15rem;
  color: var(--p-text-muted-color);
}
.meta-form-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.meta-form-row > label {
  flex: 1 1 12rem;
  min-width: 0;
}
.label { font-size: var(--text-base); color: var(--p-text-muted-color); }

.current-tags { display: flex; flex-wrap: wrap; gap: 0.25rem; }

.visibility-section {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem;
  background: rgba(0, 0, 0, 0.05);
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color);
}
.visibility-options {
  display: flex;
  gap: 1.5rem;
}
.radio-label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--text-base);
  cursor: pointer;
}
.group-select {
  margin-top: 0.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.hint {
  font-size: var(--text-md);
  color: var(--p-text-muted-color);
  margin: 0;
}

.save-row {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.pinned-notice-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
}

.reference-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  margin-bottom: var(--space-1);
}
.reference-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 0.35em;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  border: 1px solid var(--p-content-border-color);
  background: var(--p-content-hover-background);
  color: var(--p-text-color);
  text-decoration: none;
  font-size: var(--text-sm);
}
.reference-chip:hover {
  border-color: var(--p-primary-color);
}
.reference-chip:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.reference-chip__kind {
  color: var(--p-text-muted-color);
}
.reference-chip__value {
  font-weight: 600;
}

.source-folder__crumbs {
  display: inline;
}
.source-folder__sep {
  margin: 0 0.25em;
}
.source-folder__link {
  color: var(--p-primary-color);
  text-decoration: none;
}
.source-folder__link:hover {
  text-decoration: underline;
}
.source-folder__link:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}

.extra-info {
  font-size: var(--text-base);
  color: var(--p-text-muted-color);
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 0.5rem;
  /* Long unbroken filenames must wrap, not push the column wider. */
  overflow-wrap: anywhere;
}
.letterhead {
  margin-bottom: 0.75rem;
}

.letterhead__row {
  display: flex;
  gap: 0.5rem;
  align-items: baseline;
  margin-top: 0.25rem;
  font-size: var(--text-base);
}

.letterhead__label {
  flex: 0 0 5.5rem;
  color: var(--p-text-muted-color);
}

.letterhead__value {
  display: flex;
  gap: 0.4rem;
  align-items: center;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}

.letterhead__caption {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.letterhead__value--none {
  color: var(--p-text-muted-color);
  font-style: italic;
}

.letterhead__hint {
  margin: 0.4rem 0 0;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}

.text-preview p {
  margin: 0.25rem 0 0;
  padding: 0.5rem;
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--text-md);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 180px;
  overflow-y: auto;
}
/* Expanded full text gets more room but stays its own scroll container so
   the page never grows by tens of thousands of pixels. */
.text-preview p.text-preview--full {
  max-height: 60vh;
}

.tax-card {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.85rem 1rem;
  background: color-mix(in srgb, var(--p-primary-color) 4%, transparent);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
}
.tax-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.tax-card-title {
  font-size: var(--text-lg);
  font-weight: 600;
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
}
.tax-badges {
  display: flex;
  gap: 0.25rem;
  flex-wrap: wrap;
}

.tax-view-mode {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.tax-info-row {
  display: flex;
  gap: 0.5rem;
  align-items: baseline;
  font-size: var(--text-base);
}
.tax-sections-view {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.tax-sections-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.tax-section-chip.tax-section-chip--user {
  background: color-mix(in srgb, var(--p-green-500) 18%, transparent);
}
.tax-empty-hint {
  font-size: var(--text-base);
  color: var(--p-text-muted-color);
}

.tax-review-hint {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  border-radius: 8px;
  background: var(--p-content-hover-background);
  border: 1px solid var(--p-content-border-color);
  font-size: var(--text-base);
  color: var(--p-text-color);
}
.tax-review-hint .pi {
  color: var(--p-primary-color);
  margin-top: 0.1rem;
}

.tax-edit-mode {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.tax-toggle-row {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}
.tax-edit-fields {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.tax-sections-edit {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.tax-section-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.75rem;
  padding: 0.25rem 0;
}
.tax-section-group-label {
  width: 100%;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--p-primary-color);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.tax-section-option {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: var(--text-base);
  cursor: pointer;
}
</style>
