/**
 * Typed client for the `documents` backend service.
 *
 * All endpoints are gated server-side by `module.documents` plus a
 * fine-grained permission (view/upload/edit/delete). The types here
 * mirror the DTOs in `documents/documents.ts`.
 */

import { API_BASE_URL, apiFetch } from './client'
import type { TaxFormMissing, TaxValueStatus } from './assistant'
import type { BusinessAssetKind, ParcelUsage } from './finance'

export type DocumentStatus = 'pending' | 'extracting' | 'classifying' | 'ready' | 'failed' | 'encrypted'
export type SearchMode = 'fts' | 'semantic' | 'hybrid'
export type TaxSectionGroup = 'einkuenfte' | 'abzuege' | 'bescheid' | 'rahmen'
export type TaxAssignmentSource = 'ai' | 'user'
export type CategorySource = 'ai' | 'cloud' | 'user'
export type DocumentVisibility = 'private' | 'group'

/** Role of a document for the income-tax return (documentation/plans/steuer-belegrolle.md). */
export type TaxRole = 'beleg' | 'bezug' | 'keine'

export type ReferenceKind = 'insurance' | 'contract' | 'customer' | 'order' | 'case' | 'other'

export interface ReferenceNumber {
  kind: ReferenceKind
  /** As printed. */
  value: string
  /** Letters and digits only, upper-cased: what the search and the filter compare. */
  normalized: string
  source: 'regex' | 'model' | 'user'
}

export const REFERENCE_KIND_LABELS: Record<ReferenceKind, string> = {
  insurance: 'Versicherungsnummer',
  contract: 'Vertragsnummer',
  customer: 'Kundennummer',
  order: 'Auftragsnummer',
  case: 'Aktenzeichen',
  other: 'Referenz',
}

export interface DocumentSummary {
  id: number
  title: string | null
  original_filename: string
  mime_type: string
  size_bytes: number
  status: DocumentStatus
  uploaded_at: string | null
  doc_date: string | null
  sender: string | null
  document_number: string | null
  correspondent_slug: string | null
  correspondent_display: string | null
  category_id: number | null
  category_slug: string | null
  classification_confidence: number | null
  /** Document-type facet slug (Dokumentart), or null when untyped. */
  document_type: string | null
  tags: string[]
  /** `tax_role === 'beleg'`: the document is the evidence filed with the return. */
  tax_relevant: boolean
  /**
   * Role for the return: `beleg` is the evidence, `bezug` concerns a tax
   * matter and keeps its sections but does not count, `keine` has none.
   */
  tax_role: TaxRole
  tax_year: number | null
  last_error: string | null
  visibility: DocumentVisibility
  group_id: number | null
  /** Free-form human notes (shared document metadata). */
  notes: string | null
  /**
   * Folder the file came from, relative to the inbox root or the uploaded
   * folder (#1477); null when it arrived on its own at the root.
   */
  source_folder: string | null
  /** Contract, policy, customer and case numbers found in the text (#1479). */
  reference_numbers: ReferenceNumber[]
  /**
   * True when a human pinned the editable attributes. `false` on a ready
   * document marks it as "new": AI-only attribution awaiting approval (#635).
   */
  attributes_reviewed: boolean
  category_source: CategorySource
  /**
   * Sammelmappen this document sits in, as far as the caller may see them.
   * A document in a folder still appears in the list — the folder is a bundle
   * for handing over, not a filing location — and shows this as a chip.
   */
  collections: DocumentCollectionBadge[]
}

export interface DocumentCollectionBadge {
  id: number
  title: string
  visibility: DocumentVisibility
}

export interface DocumentTaxSection {
  slug: string
  name: string
  group: TaxSectionGroup
  confidence: number | null
  source: TaxAssignmentSource
}

export interface DocumentSubjectPerson {
  id: number
  full_name: string
  relation_tag: string
  source: TaxAssignmentSource
}

export type RetentionClass = 'dauerhaft' | 'steuer_10' | 'bis_ende' | 'kurz' | 'unbekannt'

export interface DocumentRetention {
  cls: RetentionClass
  /** Short German label, e.g. "Ca. 10 Jahre (steuerlich)". */
  label: string
  /** One-line German rationale. */
  note: string
  /** Earliest year the document may be discarded, or null when not year-based. */
  retain_until_year: number | null
}

/** One field the vision model read off page 1's letterhead. */
export interface DocumentLetterheadReading {
  /** As the model read it — the document's own spelling and date format. */
  value: string
  /** Whether the reading was found in the page's own OCR words. */
  located: boolean
  /** The 1-based page it was read from, when recorded. */
  page: number | null
}

export interface DocumentLetterhead {
  date: DocumentLetterheadReading | null
  /** The caption the date was taken from, or null when it stood unlabelled. */
  date_label: string | null
  sender: DocumentLetterheadReading | null
  /** ISO 639-1, as the model judged the page's prose. */
  language: string | null
}

export interface DocumentDetail extends DocumentSummary {
  summary: string | null
  extracted_text_preview: string | null
  /**
   * What the vision model read off the letterhead, or null when that stage
   * never ran for this document. The distinction matters when a date is
   * missing: "found nothing" and "was never asked" look identical otherwise.
   */
  letterhead: DocumentLetterhead | null
  tax_reviewed: boolean
  tax_year_confidence: number | null
  tax_sections: DocumentTaxSection[]
  /** Derived retention guidance (Aufbewahrungsfrist) — orientation, not advice. */
  retention: DocumentRetention
  /** Bezugspersonen this document concerns. */
  subject_persons: DocumentSubjectPerson[]
  /** True when flagged for the next Cloud-Teacher run (see migration 0133). */
  teacher_requested: boolean
  /**
   * True when the classifier put a personal-deduction tax section on a document
   * concerning a Bezugsperson (migration 0136). A soft "did you actually pay
   * this deductible expense?" prompt — the category itself is not in doubt.
   */
  tax_review_needed: boolean
  /** Markdown of a text document written in the app; null for an uploaded one. */
  markdown_source: string | null
  /** Fingerprint of the stored content, sent back with a save of the text. */
  content_revision: string
}

export interface DocumentReceiptSuggestion {
  document: DocumentSummary
  status: DocumentStatus
  last_error: string | null
  amount: number | null
  doc_date: string | null
  sender: string | null
  note: string | null
}

export interface DocumentCategory {
  id: number
  slug: string
  name: string
  parent_id: number | null
  icon: string | null
  sort_order: number
}

export interface ListDocumentsResponse {
  items: DocumentSummary[]
  total: number
}

export interface SearchDocumentsResponse {
  items: SearchDocumentSummary[]
  mode: SearchMode
  query: string
}

export interface SearchDocumentSummary extends DocumentSummary {
  extracted_text_preview: string | null
}

export interface ListDocumentsQuery {
  category?: string
  tags?: string
  q?: string
  status?: DocumentStatus
  /**
   * Filter to documents that need a human look: status='failed' OR
   * status='ready' with classification_confidence below 0.6.
   */
  needs_review?: boolean
  /** Keep only "new" documents: ready with unapproved AI attribution (#635). */
  unreviewed?: boolean
  sender?: string
  /** Keep only documents whose persisted correspondent matches this slug. */
  correspondent?: string
  date_from?: string
  date_to?: string
  tax_relevant?: boolean
  /** Keep only documents with this tax role. */
  tax_role?: TaxRole
  /** Keep only documents linked to this Bezugsperson. */
  subject_person_id?: number
  /** Filter by category source: 'ai', 'cloud', or 'user'. */
  category_source?: CategorySource
  /** Filter by document-type facet slug (Dokumentart). */
  document_type?: string
  /**
   * `false` keeps only documents that are in no Sammelmappe, `true` only the
   * bundled ones. Omitted means both — documents in a folder are never hidden
   * unless the user asks for it.
   */
  in_collection?: boolean
  /** Keep only documents from this origin folder and everything below it (#1477). */
  folder?: string
  /** Keep only documents carrying this reference number, compared normalised (#1479). */
  ref?: string
  /** Keep only the members of this one Sammelmappe. Wins over `in_collection`. */
  collection_id?: number
  sort_by?: string
  sort_dir?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

export interface UpdateDocumentPayload {
  title?: string | null
  doc_date?: string | null
  sender?: string | null
  document_number?: string | null
  /** Replace the reference numbers; every entry becomes user-sourced (#1479). */
  reference_numbers?: Array<{ kind?: ReferenceKind | null; value: string }>
  summary?: string | null
  category_slug?: string | null
  /** Override the document-type facet (Dokumentart); null clears it. */
  document_type?: string | null
  tags?: string[]
  /**
   * Explicitly set/clear the "human-pinned attributes" flag. Editing any
   * attribute already pins implicitly; send `false` to hand the document back
   * to the classifier ("let the AI decide again").
   */
  attributes_reviewed?: boolean
  /** Replace the user-curated Bezugsperson links (subject-person ids). */
  subject_person_ids?: number[]
  /** Free-form notes; independent metadata (never pins attributes). */
  notes?: string | null
}

export interface DocQueueServiceStatus {
  service: string
  pending: number
  processing: number
  failed: number
  done: number
}

/** One outstanding job, so a stalled counter can be traced to a document. */
export interface DocQueueJob {
  id: number
  document_id: number
  service: string
  status: string
  priority: number
  attempts: number
  defer_count: number
  enqueued_at: string
  started_at: string | null
  error_msg: string | null
  document_status: string
  /** null when the document is not visible to the current user. */
  document_title: string | null
}

export interface DocQueueStatus {
  services: DocQueueServiceStatus[]
  jobs: DocQueueJob[]
}

function buildQuery(params: Record<string, unknown>): string {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    qs.set(key, String(value))
  }
  const s = qs.toString()
  return s.length > 0 ? `?${s}` : ''
}

export function listDocuments(params: ListDocumentsQuery = {}) {
  return apiFetch<ListDocumentsResponse>(`/documents${buildQuery(params as Record<string, unknown>)}`)
}

// ─── Related documents (#1478) ──────────────────────────────────────────────

export type RelatedReason =
  | 'linked'
  | 'same_folder'
  | 'same_correspondent_nearby'
  | 'same_collection'
  | 'semantic'

export interface RelatedDocument {
  id: number
  title: string | null
  original_filename: string
  doc_date: string | null
  sender: string | null
  correspondent_display: string | null
  document_type: string | null
  category_slug: string | null
  status: string
  /** Only on `semantic` items: cosine distance, lower is closer. */
  semantic_distance?: number
}

export interface RelatedGroup {
  reason: RelatedReason
  /** The folder for `same_folder`, the collection title for `same_collection`. */
  label: string | null
  collection_id: number | null
  items: RelatedDocument[]
}

/**
 * What else belongs next to a document, grouped by the reason it is
 * suggested. Every group is already filtered to what the caller may see.
 */
export function getRelatedDocuments(id: number) {
  return apiFetch<{ groups: RelatedGroup[] }>(`/documents/${id}/related`)
}

// ─── Near-duplicates (#1481) ────────────────────────────────────────────────

export interface DuplicateEvidence {
  pages_a: number | null
  pages_b: number | null
  same_date: boolean
  same_correspondent: boolean
  embedding_hit: boolean
  text_source_a: string | null
  text_source_b: string | null
  speaking_name_a: boolean
  speaking_name_b: boolean
  size_a: number
  size_b: number
}

export interface DuplicateSide {
  id: number
  title: string | null
  original_filename: string
  doc_date: string | null
  sender: string | null
  correspondent_display: string | null
  uploaded_at: string | null
  size_bytes: number
  pages_total: number | null
  text_source: string | null
  attributes_reviewed: boolean
  tax_reviewed: boolean
  source_folder: string | null
}

export interface DuplicatePair {
  id: number
  score: number
  /** Similarity of the two openings (first ~120 characters); null when a text is missing. */
  head_score: number | null
  evidence: DuplicateEvidence
  status: string
  a: DuplicateSide
  b: DuplicateSide
  suggested_keeper_id: number
  created_at: string
}

export interface DuplicateScanResponse {
  found: number
  new_open: number
  already_known: number
}

export interface MergeDuplicateResult {
  keeper_id: number
  loser_id: number
  moved: Record<string, number>
  dropped: Record<string, number>
  attributes_copied: boolean
  tax_copied: boolean
}

/** Scan the whole corpus for near-duplicate pairs; new ones become open. */
export function scanDuplicates() {
  return apiFetch<DuplicateScanResponse>('/documents/duplicates/scan', { method: 'POST' })
}

/** Open pairs awaiting a decision, highest score first. */
export interface ListDuplicatesResponse {
  items: DuplicatePair[]
  /** Open pairs at or above the threshold, whether or not they fit in `items`. */
  total: number
  /** Open pairs recorded under an earlier, lower threshold; not shown. */
  hidden_below_threshold: number
}

/** The highest-scoring open pairs, at most `limit` (the server caps at 200). */
export function listDuplicates(limit?: number) {
  const qs = limit ? `?limit=${limit}` : ''
  return apiFetch<ListDuplicatesResponse>(`/documents/duplicates${qs}`)
}

export type AutoMergeStage = 'provenance' | 'content'
/** What let a candidate in. */
export type AutoMergeVia = 'hash' | 'scan_number' | 'numbers' | 'numbers_low' | 'order' | 'boilerplate'
/** At the auto score (98 %) or between the list threshold (95 %) and it. */
export type ScoreBand = 'auto' | 'low'
export type AutoMergeOutcome = 'planned' | 'merged' | 'failed' | 'rejected' | 'dismissed'
/** Why stage B passed on an open pair above the score. */
export type ContentRejectReason = 'pages' | 'head' | 'numbers' | 'text' | 'score'

export interface AutoMergeItem {
  stage: AutoMergeStage
  via: AutoMergeVia
  /** Content pairs only; null for a provenance link. */
  band: ScoreBand | null
  pair_id: number | null
  keeper_id: number
  loser_id: number
  keeper_filename: string
  loser_filename: string
  score: number | null
  outcome: AutoMergeOutcome
  error: string | null
  /** Set on a rejected content pair: the first check it failed. */
  reason: ContentRejectReason | null
  /** For `numbers`: the digit runs only one side has. */
  detail: string | null
  /** A rejected pair the bulk "kein Duplikat" takes. */
  clearly_different: boolean
}

export interface AutoMergeStageCount {
  found: number
  merged: number
  failed: number
}

export interface AutoMergeReport {
  dry_run: boolean
  provenance: AutoMergeStageCount
  content: AutoMergeStageCount
  /** Open pairs above the score that stage B passed on, by first failed check. */
  content_rejected: Record<ContentRejectReason, number>
  /** The same for pairs between 95 and 98 %. */
  content_rejected_low: Record<ContentRejectReason, number>
  /** Rejected pairs the bulk "kein Duplikat" would take, not yet dismissed. */
  clearly_different: number
  /** Pairs the bulk "kein Duplikat" dismissed from this report. */
  dismissed: number
  items: AutoMergeItem[]
  items_total: number
  truncated: boolean
}

export type AutoMergeStatus = 'idle' | 'running' | 'done' | 'failed'

/** The current or last automatic merge run; it lives in the server process only. */
export interface AutoMergeState {
  status: AutoMergeStatus
  apply: boolean
  started_at: string | null
  finished_at: string | null
  progress: { found: number; done: number }
  report: AutoMergeReport | null
  error: string | null
}

export interface AutoMergeStartResponse {
  started: boolean
  state: AutoMergeState
}

/**
 * Start the automatic merge: stage A follows the sha256 prefix in a
 * re-imported file's name back to its original, stage B takes open pairs
 * whose numbers, pages, date and correspondent all agree and whose text is
 * near-identical. Without `apply` it only reports; poll the status for the
 * result.
 */
export function startDuplicateAutoMerge(apply: boolean) {
  return apiFetch<AutoMergeStartResponse>('/documents/duplicates/auto-merge', {
    method: 'POST',
    body: JSON.stringify({ apply }),
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Mark the last report's clearly different pairs as "kein Duplikat" in one go. */
export function dismissAutoMergeRejected() {
  return apiFetch<{ dismissed: number }>('/documents/duplicates/auto-merge/dismiss-rejected', { method: 'POST' })
}

export function getDuplicateAutoMergeStatus() {
  return apiFetch<AutoMergeState>('/documents/duplicates/auto-merge/status')
}

/** Open pairs one document is part of (the other sides' ids). */
export function listDuplicatesForDocument(id: number) {
  return apiFetch<{ other_ids: number[] }>(`/documents/${id}/duplicates`)
}

/** Merge the pair: `keeperId` stays, the other side's work moves onto it and it is deleted. */
export function mergeDuplicate(pairId: number, keeperId: number) {
  return apiFetch<MergeDuplicateResult>(`/documents/duplicates/${pairId}/merge`, {
    method: 'POST',
    body: JSON.stringify({ keeper_id: keeperId }),
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Not a duplicate: the pair is remembered so the scan does not propose it again. */
export function dismissDuplicate(pairId: number) {
  return apiFetch<{ success: boolean }>(`/documents/duplicates/${pairId}/dismiss`, { method: 'POST' })
}

// ─── Correspondents: facet + overrides ──────────────────────────────────────

export interface CorrespondentFacet {
  slug: string
  display: string
  count: number
}

/** Distinct correspondents across the caller's documents, most frequent first. */
export function listCorrespondents() {
  return apiFetch<{ items: CorrespondentFacet[] }>('/documents/correspondents')
}

export interface CorrespondentOverride {
  id: number
  sender_pattern: string
  correspondent_slug: string
  correspondent_display: string
}

export function listCorrespondentOverrides() {
  return apiFetch<{ items: CorrespondentOverride[] }>('/documents/correspondent-overrides')
}

export function createCorrespondentOverride(payload: {
  sender_pattern: string
  correspondent_display: string
  correspondent_slug?: string
}) {
  return apiFetch<CorrespondentOverride>('/documents/correspondent-overrides', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function deleteCorrespondentOverride(id: number) {
  return apiFetch<{ deleted: boolean }>(`/documents/correspondent-overrides/${id}`, {
    method: 'DELETE',
  })
}

export function getDocument(id: number) {
  return apiFetch<DocumentDetail>(`/documents/${id}`)
}

/** Full extracted text (the detail payload only carries a truncated preview). */
export function getDocumentText(id: number) {
  return apiFetch<{ text: string | null }>(`/documents/${id}/text`)
}

export function listDocumentCategories() {
  return apiFetch<{ items: DocumentCategory[] }>('/document-categories')
}

export interface DocumentTypeCatalogEntry {
  slug: string
  name: string
}

/** The controlled document-type vocabulary (Dokumentart), for filter + labels. */
export function listDocumentTypesCatalog() {
  return apiFetch<{ items: DocumentTypeCatalogEntry[] }>('/document-types')
}

export function getDocumentQueueStatus() {
  return apiFetch<DocQueueStatus>('/document-queue/status')
}

export function cancelDocumentQueue() {
  return apiFetch<{ cancelled: number }>('/document-queue/cancel', { method: 'POST' })
}

export function retryDocumentQueue() {
  return apiFetch<{ retried: number }>('/document-queue/retry', { method: 'POST' })
}

/**
 * Filter-panel parameters shared by `listDocuments` and `searchDocuments`,
 * so an active filter narrows the result set whether or not a search term is
 * present.
 */
export type DocumentFilterParams = Pick<
  ListDocumentsQuery,
  | 'category'
  | 'tags'
  | 'status'
  | 'needs_review'
  | 'unreviewed'
  | 'sender'
  | 'date_from'
  | 'date_to'
  | 'tax_relevant'
  | 'subject_person_id'
  | 'category_source'
  | 'document_type'
  | 'in_collection'
  | 'collection_id'
  | 'folder'
  | 'ref'
>

export function searchDocuments(
  q: string,
  mode: SearchMode = 'hybrid',
  limit = 20,
  filters: DocumentFilterParams = {},
  sort?: { sort_by: string; sort_dir: 'asc' | 'desc' },
) {
  return apiFetch<SearchDocumentsResponse>(
    `/documents/search${buildQuery({ q, mode, limit, ...filters, ...sort })}`,
  )
}

/**
 * Upload a PDF. Body is the raw file; the backend reads the filename
 * from the `X-File-Name` header and the MIME type from `Content-Type`.
 *
 * HTTP headers are restricted to ISO-8859-1, so the filename is
 * percent-encoded here and decoded server-side. This keeps umlauts and
 * other Unicode characters in filenames working.
 */
export function uploadDocument(file: File, signal?: AbortSignal) {
  const headers: Record<string, string> = {
    'Content-Type': file.type || 'application/pdf',
    'X-File-Name': encodeURIComponent(file.name),
  }
  // A folder pick reports `Versicherungen/Hausrat/police.pdf`; the folder
  // part is the origin the import would otherwise lose (#1477).
  const folder = sourceFolderOf(file)
  if (folder) headers['X-Source-Folder'] = encodeURIComponent(folder)
  return apiFetch<DocumentSummary>('/documents', {
    method: 'POST',
    body: file,
    signal,
    headers,
  })
}

/** The folder part of a picked file's `webkitRelativePath`, or null for a loose file. */
export function sourceFolderOf(file: Pick<File, 'webkitRelativePath'>): string | null {
  const rel = file.webkitRelativePath || ''
  const cut = rel.lastIndexOf('/')
  if (cut <= 0) return null
  return rel.slice(0, cut)
}

export function uploadReceiptCapture(
  file: File,
  accountId?: number,
  signal?: AbortSignal,
  transactionId?: number,
) {
  return apiFetch<DocumentSummary>('/documents/receipt-capture', {
    method: 'POST',
    body: file,
    signal,
    headers: {
      'Content-Type': receiptContentType(file),
      'X-File-Name': encodeURIComponent(file.name || 'receipt.jpg'),
      ...(accountId != null ? { 'X-Account-Id': String(accountId) } : {}),
      ...(transactionId != null ? { 'X-Transaction-Id': String(transactionId) } : {}),
    },
  })
}

export interface ReceiptOcrResult {
  amount: number | null
  date: string | null
  store: string | null
  currency: string
  items: { name: string; amount: number }[]
  raw_text: string
  ocr_confidence: number
  amount_confidence: number
  amount_source: string | null
  layout_rows: Array<{
    text: string
    cells: Array<{ text: string; x: number; width: number; confidence: number }>
  }>
  processing_ms: number
}

export function extractReceiptOcr(file: File, signal?: AbortSignal) {
  return apiFetch<ReceiptOcrResult>('/documents/receipt-ocr', {
    method: 'POST',
    body: file,
    signal,
    // Must exceed the backend's receipt-ocr client timeout (120s) so a slow
    // CPU extraction surfaces as a meaningful 502 from the server rather than
    // the browser aborting first — while still guaranteeing the UI can never
    // get stuck on "Beleg wird erkannt …" indefinitely.
    timeoutMs: 130_000,
    headers: {
      'Content-Type': receiptContentType(file),
      'X-File-Name': encodeURIComponent(file.name || 'receipt.jpg'),
    },
  })
}

export interface ReceiptOcrItemsResult {
  items: { name: string; amount: number }[]
}

// Second-stage line-item extraction from the raw_text returned by
// extractReceiptOcr. Best-effort and asynchronous — never blocks saving.
export function extractReceiptItems(text: string, signal?: AbortSignal) {
  return apiFetch<ReceiptOcrItemsResult>('/documents/receipt-ocr-items', {
    method: 'POST',
    body: JSON.stringify({ text }),
    signal,
    timeoutMs: 130_000,
  })
}

export function getDocumentReceiptSuggestion(id: number) {
  return apiFetch<DocumentReceiptSuggestion>(`/documents/${id}/receipt-suggestion`)
}

function receiptContentType(file: File): string {
  if (file.type) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.webp')) return 'image/webp'
  if (name.endsWith('.heic')) return 'image/heic'
  if (name.endsWith('.heif')) return 'image/heif'
  if (name.endsWith('.pdf')) return 'application/pdf'
  return 'application/octet-stream'
}

export function updateDocument(id: number, payload: UpdateDocumentPayload) {
  return apiFetch<DocumentDetail>(`/documents/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

/** Files a new text document; the server renders its PDF from the Markdown. */
export function createTextDocument(payload: { title: string; markdown: string }) {
  return apiFetch<DocumentDetail>('/documents/text', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Saves a new version of a text document. With `base_revision` the server
 * refuses (409) when somebody saved a newer version in the meantime.
 */
export function updateTextDocument(
  id: number,
  payload: { title: string; markdown: string; base_revision?: string },
) {
  return apiFetch<DocumentDetail>(`/documents/${id}/text`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function deleteDocument(id: number) {
  return apiFetch<{ success: boolean }>(`/documents/${id}`, { method: 'DELETE' })
}

/** Flag (or un-flag) a document for the next Cloud-Teacher run. */
export function setTeacherRequested(id: number, requested: boolean) {
  return apiFetch<DocumentDetail>(`/documents/${id}/teacher-request`, {
    method: 'POST',
    body: JSON.stringify({ requested }),
  })
}

export interface ProposeCategoryPayload {
  /** Name for the proposed category; falls back to sender, then title. */
  suggested_name?: string
  /** Optional parent category slug. */
  parent_slug?: string | null
  /** Park the document in "sonstiges" until an admin decides (default true). */
  move_to_sonstiges?: boolean
}

/** "No category fits — propose a new one." Files an admin category suggestion. */
export function proposeCategory(id: number, payload: ProposeCategoryPayload = {}) {
  return apiFetch<DocumentDetail>(`/documents/${id}/propose-category`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface UpdateDocumentVisibilityPayload {
  visibility: DocumentVisibility
  group_id?: number | null
}

export function updateDocumentVisibility(id: number, payload: UpdateDocumentVisibilityPayload) {
  return apiFetch<DocumentDetail>(`/documents/${id}/visibility`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface BatchUpdateTagsPayload {
  document_ids: number[]
  add?: string[]
  remove?: string[]
}

export interface BatchUpdateTagsResponse {
  affected_documents: number
  added_links: number
  removed_links: number
}

export function batchUpdateDocumentTags(payload: BatchUpdateTagsPayload) {
  return apiFetch<BatchUpdateTagsResponse>(`/documents/batch/tags`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface BatchUpdateVisibilityPayload {
  document_ids: number[]
  visibility: DocumentVisibility
  group_id?: number | null
}

export interface BatchUpdateVisibilityResponse {
  affected_documents: number
  skipped_unauthorized: number
}

export function batchUpdateDocumentVisibility(payload: BatchUpdateVisibilityPayload) {
  return apiFetch<BatchUpdateVisibilityResponse>(`/documents/batch/visibility`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

// ─── Selection-basket batch operations (issue #736) ──────────────────────

export interface BatchAffectedResponse {
  affected_documents: number
}

export interface BatchUpdateAttributesPayload {
  document_ids: number[]
  /** New category slug; `null` clears the category. Omit to leave untouched. */
  category_slug?: string | null
  /** New document date (`YYYY-MM-DD`); `null` clears it. Omit to leave untouched. */
  doc_date?: string | null
  /** Approve (`true`) or un-pin (`false`) the AI attribution without edits (#635). */
  attributes_reviewed?: boolean
}

/** Set category and/or document date on many documents (pins the attributes). */
export function batchUpdateDocumentAttributes(payload: BatchUpdateAttributesPayload) {
  return apiFetch<BatchAffectedResponse>(`/documents/batch/attributes`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface BatchUpdateTaxPayload {
  document_ids: number[]
  /** Old shape: `true` = beleg, `false` = keine. Ignored when `tax_role` is given. */
  tax_relevant?: boolean
  tax_role?: TaxRole
  /** Required for `beleg`, optional for `bezug`. */
  tax_year?: number | null
  /** Replaces every section assignment; required non-empty unless `keine`. */
  tax_sections?: string[]
}

/** Set the tax metadata on many documents (sets `tax_reviewed`). */
export function batchUpdateDocumentTax(payload: BatchUpdateTaxPayload) {
  return apiFetch<BatchAffectedResponse>(`/documents/batch/tax`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface BatchUpdateSubjectPersonsPayload {
  document_ids: number[]
  /** Subject-person ids to link (as user-curated) on every document. */
  add_ids?: number[]
  /** Subject-person ids to unlink from every document. */
  remove_ids?: number[]
}

/** Add/remove Bezugsperson links on many documents. */
export function batchUpdateDocumentSubjectPersons(payload: BatchUpdateSubjectPersonsPayload) {
  return apiFetch<BatchAffectedResponse>(`/documents/batch/subject-persons`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface BatchReclassifyPayload {
  document_ids: number[]
  force_ocr?: boolean
  /** Keep the text, run only classification and embedding again. */
  classify_only?: boolean
  /** Hand the human-pinned attribution (category, tags, persons) back to the classifier first. */
  reset_attributes?: boolean
  /** Hand the human-pinned tax assignment back to the classifier first. */
  reset_tax?: boolean
}

export interface BatchReclassifyResponse {
  affected_documents: number
  /** With `classify_only`: documents without text that ran the full pipeline. */
  extracted_first?: number
}

export function batchReclassifyDocuments(payload: BatchReclassifyPayload) {
  return apiFetch<BatchReclassifyResponse>(`/documents/batch/reclassify`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export interface UploadDefaults {
  group_id: number | null
}

export interface UploadDefaultsState extends UploadDefaults {
  /** A group is saved, but the user is no longer a member of it. */
  stale: boolean
}

export function getUploadDefaults() {
  return apiFetch<UploadDefaultsState>(`/documents/upload-defaults`)
}

export function setUploadDefaults(payload: UploadDefaults) {
  return apiFetch<UploadDefaultsState>(`/documents/upload-defaults`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export type ReclassifyAllMode = 'classify_only' | 'full' | 'resume'

export function reclassifyAllDocuments(mode: ReclassifyAllMode) {
  return apiFetch<{ queued: number; skipped_encrypted?: number; status_breakdown?: Record<string, number>; embed_queued?: number; tax_values_queued?: number }>('/documents/reclassify-all', {
    method: 'POST',
    body: JSON.stringify({ mode }),
  })
}

export interface PageWordsBackfillResponse {
  queued: number
  /** Ready documents still without word positions, the queued ones included. */
  remaining: number
}

/** Queues the word-position backfill (#1531): old documents re-read in the background. */
export function backfillPageWords(limit?: number) {
  return apiFetch<PageWordsBackfillResponse>('/documents/page-words/backfill', {
    method: 'POST',
    body: JSON.stringify(limit ? { limit } : {}),
  })
}

export interface RelocateAllDocumentsResponse {
  processed: number
  moved: number
  failed: number
}

export interface SourceFolderBackfillMatch {
  document_id: number
  source_folder: string | null
  previous: string | null
}

export interface SourceFolderBackfillResponse {
  dry_run: boolean
  files_scanned: number
  matched: number
  updated: number
  unmatched_files: string[]
  unmatched_files_total: number
  ambiguous_files: string[]
  ambiguous_files_total: number
  unmatched_rows_total: number
  matches: SourceFolderBackfillMatch[]
  truncated: boolean
}

export interface SourceFolderBackfillProgress {
  files_found: number
  files_hashed: number
}

export type SourceFolderBackfillStatus = 'idle' | 'running' | 'done' | 'failed'

/** The current or last backfill run; it lives in the server process only. */
export interface SourceFolderBackfillState {
  status: SourceFolderBackfillStatus
  root: string | null
  apply: boolean
  started_at: string | null
  finished_at: string | null
  progress: SourceFolderBackfillProgress
  result: SourceFolderBackfillResponse | null
  error: string | null
}

export interface SourceFolderBackfillStartResponse {
  /** False when a run was already active; `state` then describes that one. */
  started: boolean
  state: SourceFolderBackfillState
}

/**
 * Start walking the old folder tree at `root` on the server; each file's
 * folder is written onto the document with the same content hash (#1477),
 * without `apply` it only reports. Returns at once — the run takes minutes
 * on a real tree, so poll `getSourceFolderBackfillStatus` for the report.
 */
export function startSourceFolderBackfill(root: string, apply: boolean) {
  return apiFetch<SourceFolderBackfillStartResponse>('/documents/source-folder/backfill', {
    method: 'POST',
    body: JSON.stringify({ root, apply }),
    headers: { 'Content-Type': 'application/json' },
  })
}

export function getSourceFolderBackfillStatus() {
  return apiFetch<SourceFolderBackfillState>('/documents/source-folder/backfill/status')
}

export interface InboxFolderEntry {
  user_id: number
  name: string
  email: string
  /** First folder below the inbox root that routes scans to this user. */
  folder: string
  /** Group the user saved for new documents; imports join it unless stale. */
  default_group_id: number | null
  default_group_name: string | null
  /** The user is no longer a member of the saved group; imports land private. */
  default_group_stale: boolean
  /** Files outside any user folder go to this user. */
  is_fallback: boolean
  /** Another user with a lower id owns the same folder name. */
  shadowed: boolean
}

export interface InboxFoldersResponse {
  inbox_dir: string
  entries: InboxFolderEntry[]
}

/** Which inbox subfolder routes scans to which user, and into which group. */
export function listInboxFolders() {
  return apiFetch<InboxFoldersResponse>('/documents/inbox-folders')
}

export function relocateAllDocuments() {
  return apiFetch<RelocateAllDocumentsResponse>('/documents/relocate-all', {
    method: 'POST',
  })
}

export function reclassifyDocument(
  id: number,
  options: { forceOcr?: boolean } = {},
) {
  const body: Record<string, unknown> = { id }
  if (options.forceOcr !== undefined) body.force_ocr = options.forceOcr
  return apiFetch<{ success: boolean }>(`/documents/${id}/reclassify`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/**
 * Decrypt a password-protected document and store it unencrypted. The
 * password is sent once to the backend (qpdf decrypt) and never stored;
 * afterwards the document is re-processed and no longer asks for a password.
 * Returns the refreshed document detail.
 */
export function unlockDocument(id: number, password: string) {
  return apiFetch<DocumentDetail>(`/documents/${id}/unlock`, {
    method: 'POST',
    body: JSON.stringify({ id, password }),
  })
}

/**
 * Drop a document's `failed` state without re-running the pipeline — for when
 * the file is fine and only the automatic classification wasn't, so the user
 * fills the metadata in by hand and marks the document done. Returns the
 * refreshed document detail.
 */
export function dismissDocumentError(id: number) {
  return apiFetch<DocumentDetail>(`/documents/${id}/dismiss-error`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

export function replaceDocumentFile(id: number, file: File, signal?: AbortSignal) {
  return apiFetch<{ success: boolean }>(`/documents/${id}/replace-file`, {
    method: 'POST',
    body: file,
    signal,
    headers: {
      'Content-Type': file.type || 'application/pdf',
      'X-File-Name': encodeURIComponent(file.name),
    },
  })
}

/**
 * Build the URL the `<iframe>` in the detail view points at.
 * Auth is cookie-less, so we append the token as a query parameter —
 * only the bearer-less raw endpoint needs this.
 */
export function getDocumentFileUrl(id: number): string {
  const token = localStorage.getItem('auth_token') ?? ''
  const qs = token ? `?token=${encodeURIComponent(token)}` : ''
  return `${API_BASE_URL}/documents/${id}/file${qs}`
}

/**
 * Fetch the PDF as raw bytes for the in-app pdfjs viewer.
 * pdfjs takes ownership of the buffer, so we always return a fresh copy.
 */
export async function fetchDocumentBytes(id: number): Promise<Uint8Array> {
  const token = localStorage.getItem('auth_token')
  const res = await fetch(`${API_BASE_URL}/documents/${id}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`PDF ${id}: HTTP ${res.status}`)
  const buf = await res.arrayBuffer()
  return new Uint8Array(buf)
}

/**
 * The PDF the download serves (searchable, and for a text document the one
 * rendered from its Markdown), as a Blob — for saving, printing or sharing.
 */
export async function fetchDocumentDownload(id: number): Promise<Blob> {
  const token = localStorage.getItem('auth_token')
  const res = await fetch(`${API_BASE_URL}/documents/${id}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`Download ${id}: HTTP ${res.status}`)
  return res.blob()
}

/**
 * Download a document as a file. The backend serves a searchable
 * (OCR-layered) PDF when the original lacked a text layer, building it on
 * demand for documents imported before that feature existed — so the
 * downloaded file is always selectable. Triggers a browser "Save as".
 */
export async function downloadDocument(id: number, filename: string): Promise<void> {
  const blob = await fetchDocumentDownload(id)
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename || `dokument-${id}.pdf`
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    URL.revokeObjectURL(url)
  }
}

// ─── Tax-return helpers ───────────────────────────────────────────────────

export interface TaxSectionCatalogEntry {
  slug: string
  name: string
  group: TaxSectionGroup
  hint: string
}

export function listTaxSectionsCatalog() {
  return apiFetch<{ items: TaxSectionCatalogEntry[] }>('/documents/tax/sections')
}

export interface TaxYearCount {
  year: number
  count: number
}

export interface TaxYearsResponse {
  years: TaxYearCount[]
}

export interface TaxDocumentAssignment {
  document: DocumentSummary
  confidence: number | null
  source: TaxAssignmentSource
}

export interface TaxSectionBucket {
  slug: string
  name: string
  group: TaxSectionGroup
  documents: TaxDocumentAssignment[]
}

export interface ListTaxDocumentsResponse {
  year: number | null
  total_documents: number
  sections: TaxSectionBucket[]
}

export interface UpdateDocumentTaxPayload {
  /** Old shape: `true` = beleg, `false` = keine. Ignored when `tax_role` is given. */
  tax_relevant?: boolean
  tax_role?: TaxRole
  /** Required for `beleg`, optional for `bezug`. */
  tax_year?: number | null
  /** Required non-empty unless `keine`. */
  tax_sections?: string[]
  tax_reviewed?: boolean
}

export function listTaxYears() {
  return apiFetch<TaxYearsResponse>('/documents/tax/years')
}

export function listTaxDocuments(
  params: {
    year?: number
    section?: string
    review_needed?: boolean
    /**
     * Omitted = your own tax return (documents routed into a Bezugsperson's
     * own return are excluded). Pass a subject-person id to browse exactly
     * that person's Steuerakte.
     */
    tax_return_person?: number
  } = {},
) {
  return apiFetch<ListTaxDocumentsResponse>(`/documents/tax${buildQuery(params as Record<string, unknown>)}`)
}

export function updateDocumentTax(id: number, payload: UpdateDocumentTaxPayload) {
  return apiFetch<DocumentDetail>(`/documents/${id}/tax`, {
    method: 'POST',
    body: JSON.stringify({ id, ...payload }),
  })
}

/** A value read off tax evidence, after the user confirmed or corrected it (steuer-ausfuellhilfe, stage 3). */
export interface TaxValueChange {
  id: number
  status: TaxValueStatus
  value_cents: number
}

/** The user confirms a value read off a document. */
export function confirmTaxValue(id: number): Promise<TaxValueChange> {
  return apiFetch(`/documents/tax/values/${id}/confirm`, { method: 'POST', body: JSON.stringify({ id }) })
}

/** The user states a value (in cents); it replaces what was read. */
export function correctTaxValue(id: number, valueCents: number): Promise<TaxValueChange> {
  return apiFetch(`/documents/tax/values/${id}/correct`, { method: 'POST', body: JSON.stringify({ id, value_cents: valueCents }) })
}

/** One field of a Beleg's kind with what is stored for it (`GET /documents/:id/tax/beleg`). */
export interface BelegField {
  key: string
  label: string
  kind: 'amount' | 'flag' | 'month'
  help: string | null
  hint: string | null
  /** Where the value goes: "Anlage N · … · Zeile 6 · Kz 110"; null for values that only steer a rule. */
  form: string | null
  part_of: { key: string; label: string; own_line: boolean } | null
  /** Cents for an amount, 0/1 for a flag, `yyyymm` for a month; null when nothing was read. */
  value: {
    id: number
    value: number
    status: TaxValueStatus
    printed: string | null
    quote: string | null
    page: number | null
    note: string | null
  } | null
}

export interface BelegKindOption {
  key: string
  name: string
  payment: 'required' | 'useful' | null
  amount_from: 'bookings' | 'months' | null
}

/** Everything one tax document means for the return, for the Beleg dialog. */
export interface TaxBeleg {
  document_id: number
  title: string
  sender: string | null
  doc_date: string | null
  tax_role: TaxRole
  tax_year: number | null
  tax_reviewed: boolean
  /** Classification confidence 0..1; below 0.75 and not reviewed the Beleg counts as uncertain. */
  confidence: number | null
  sections: string[]
  subject_person_ids: number[]
  kind: { key: string; name: string; chosen_by: 'model' | 'user' } | null
  /** `pending` while a reading is queued or running. */
  reading: 'pending' | 'done' | 'never'
  read_at: string | null
  kinds: BelegKindOption[]
  fields: BelegField[]
  /**
   * For a kind of the Anlage V: the rented property its values belong to.
   * `assigned` null with a single option means that one.
   */
  property: { assigned: number | null; options: { id: number; name: string }[] } | null
}

/** What the Anlage V needs of a rented property beyond the Belege. */
export interface TaxPropertyDetails {
  /** Zeilen 4 and 5. */
  street: string | null
  postal_city: string | null
  /** Purchase or completion (YYYY-MM-DD): the AfA starts in this month. */
  acquired_on: string | null
  completed_year: number | null
  /** The building's share of the cost, without the land. */
  building_cost_cents: number | null
  /** A rate of one's own in basis points; null takes § 7 Abs. 4 EStG by the year of completion. */
  afa_rate_bp: number | null
  /** The tags of the incoming rent bookings: a booking counts when it carries all of them. */
  booking_tags: string[]
  rent_cold_cents: number | null
  rent_utilities_cents: number | null
  /** Let to relatives: Zeilen 19/22. */
  relatives: boolean
}

/** A rented property: one Anlage V each. */
export interface TaxProperty extends TaxPropertyDetails {
  id: number
  name: string
  /** Belege assigned to it by hand. */
  documents: number
}

export function getTaxProperties(): Promise<{ properties: TaxProperty[] }> {
  return apiFetch('/documents/tax/properties')
}

export function createTaxProperty(name: string): Promise<TaxProperty> {
  return apiFetch('/documents/tax/properties', { method: 'POST', body: JSON.stringify({ name }) })
}

/** Only the fields given change; null clears one. */
export function updateTaxProperty(id: number, changes: Partial<TaxPropertyDetails> & { name?: string }): Promise<{ properties: TaxProperty[] }> {
  return apiFetch(`/documents/tax/properties/${id}`, { method: 'PATCH', body: JSON.stringify({ id, ...changes }) })
}

export function deleteTaxProperty(id: number): Promise<{ properties: TaxProperty[] }> {
  return apiFetch(`/documents/tax/properties/${id}`, { method: 'DELETE' })
}

/** Details of a property the user's old tax returns and contracts name (steuer-vermietung, stage 4). */
export type PropertyProposalField =
  | 'street' | 'postal_city' | 'acquired_on' | 'completed_year' | 'building_cost_cents'
  | 'afa_rate_bp' | 'rent_cold_cents' | 'rent_utilities_cents' | 'booking_tags' | 'relatives'

export interface PropertyProposalOption {
  value: string
  sources: { document_id: number; title: string; tax_year: number | null }[]
  note: string | null
}

export interface PropertyProposal {
  field: PropertyProposalField
  options: PropertyProposalOption[]
  /** Null: the documents disagree, the user chooses. */
  suggested: string | null
}

export interface PropertyProposals {
  property_id: number
  name: string
  proposals: PropertyProposal[]
  /** To choose from first, when it is open which address this property has. */
  addresses: { street: string; postal_city: string | null; documents: number }[]
  /** The address picked before, "" for none of them; null when none was picked or needed. */
  picked_address: string | null
  notes: string[]
  /** What was read about this property, in words; null for nothing. */
  read: string | null
  /** Why a detail the AfA needs has no proposal. */
  gaps: { field: PropertyProposalField; reason: string }[]
  /** Documents without a readable address, which may be about this property. */
  unassigned: { document_id: number; title: string; tax_year: number | null }[]
}

export interface PropertyProposalsResponse {
  properties: PropertyProposals[]
  /** Documents still being read. */
  pending: number
}

export interface ProposalChoice {
  field: PropertyProposalField
  value: string
}

export function getPropertyProposals(): Promise<PropertyProposalsResponse> {
  return apiFetch('/documents/tax/property-proposals')
}

/** Remembers the property's address among those the documents name; "" for none of them, null to be asked again. */
export function pickPropertyAddress(id: number, address: string | null): Promise<PropertyProposalsResponse> {
  return apiFetch(`/documents/tax/property-proposals/${id}/address`, { method: 'POST', body: JSON.stringify({ id, address }) })
}

/** Queues the documents not read yet. */
export function readPropertyDocuments(): Promise<{ queued: number }> {
  return apiFetch('/documents/tax/property-proposals', { method: 'POST', body: JSON.stringify({}) })
}

export function answerPropertyProposals(id: number, accept: ProposalChoice[], dismiss: ProposalChoice[]): Promise<PropertyProposalsResponse> {
  return apiFetch(`/documents/tax/property-proposals/${id}`, { method: 'POST', body: JSON.stringify({ id, accept, dismiss }) })
}

// ─── A farm, its assets and parcels proposed from documents ─────────────

export interface BusinessProposalSource {
  document_id: number
  title: string
}

export interface BusinessAssetProposal {
  key: string
  name: string
  kind: BusinessAssetKind
  /** Null: no document prints it, the user adds it. */
  acquisition_date: string | null
  cost_cents: number | null
  /** Worked out from write-off and book value, not printed. */
  cost_derived: boolean
  /** Null: not printed, the usual rate of the kind is entered. */
  rate_bp: number | null
  disposal_date: string | null
  /** Chosen from the start. */
  sure: boolean
  notes: string[]
  sources: BusinessProposalSource[]
}

export interface BusinessParcelProposal {
  key: string
  /** The entered parcel whose empty fields this fills; null for a new one. */
  parcel_id: number | null
  gemarkung: string | null
  flur: string | null
  flurstueck: string
  area_m2: number | null
  usage: ParcelUsage | null
  lessee: string | null
  lease_from: string | null
  lease_to: string | null
  annual_rent_cents: number | null
  /** Its value in the register: an asset of its own, or a note while no date is printed. */
  value_cents: number | null
  acquisition_date: string | null
  sure: boolean
  notes: string[]
  sources: BusinessProposalSource[]
}

export interface BusinessProposalsResponse {
  /** Proposed while there is no farm and documents speak for one. */
  farm: { name: string; fiscal_year_start: number; year_source: BusinessProposalSource | null; sources: BusinessProposalSource[]; document_count: number } | null
  assets: BusinessAssetProposal[]
  parcels: BusinessParcelProposal[]
  notes: string[]
  /** Documents still being read. */
  pending: number
}

export interface TakeBusinessProposals {
  /** Null creates the proposed farm. */
  business_id: number | null
  name?: string
  fiscal_year_start?: number
  assets: { key: string; acquisition_date?: string; cost_cents?: number }[]
  parcels: { key: string; gemarkung?: string }[]
}

export function getBusinessProposals(businessId: number | null): Promise<BusinessProposalsResponse> {
  return apiFetch(`/documents/tax/business-proposals${businessId === null ? '' : `?business=${businessId}`}`)
}

/** Queues the documents not read yet. */
export function readBusinessDocuments(): Promise<{ queued: number }> {
  return apiFetch('/documents/tax/business-proposals', { method: 'POST', body: JSON.stringify({}) })
}

export function takeBusinessProposals(req: TakeBusinessProposals): Promise<{ business_id: number; assets: number; parcels: number }> {
  return apiFetch('/documents/tax/business-proposals/take', { method: 'POST', body: JSON.stringify(req) })
}

/** Turned down: not proposed again. */
export function dismissBusinessProposal(kind: 'asset' | 'parcel', key: string): Promise<{ ok: boolean }> {
  return apiFetch('/documents/tax/business-proposals/dismiss', { method: 'POST', body: JSON.stringify({ kind, key }) })
}

/** Which rented property a Beleg is about; null removes the assignment. */
export function assignTaxProperty(id: number, propertyId: number | null): Promise<{ property_id: number | null }> {
  return apiFetch(`/documents/${id}/tax/property`, { method: 'POST', body: JSON.stringify({ id, property_id: propertyId }) })
}

export function getTaxBeleg(id: number): Promise<TaxBeleg> {
  return apiFetch(`/documents/${id}/tax/beleg`)
}

/** The user names the kind of evidence: the document is read again as that kind. */
export function setTaxEvidenceKind(id: number, kind: string, taxYear?: number): Promise<TaxBeleg> {
  return apiFetch(`/documents/${id}/tax/evidence-kind`, {
    method: 'POST',
    body: JSON.stringify({ id, kind, ...(taxYear !== undefined ? { tax_year: taxYear } : {}) }),
  })
}

/** A value the reading missed (or got wrong), stated by the user; kept by every re-read. */
export function stateTaxValue(id: number, fieldKey: string, value: number): Promise<NonNullable<BelegField['value']>> {
  return apiFetch(`/documents/${id}/tax/values`, { method: 'POST', body: JSON.stringify({ id, field_key: fieldKey, value }) })
}

/** One Beleg with something still open in its year (stage 2 of the tax flow). */
export interface TaxOpenDocument {
  document_id: number
  title: string
  confidence: number | null
  /** Classified below 75 % and not looked at yet. */
  uncertain: boolean
  /** Read as a Beleg, but none of the kinds on offer fit. */
  no_kind: boolean
  /** Values read and not yet confirmed. */
  unchecked: number
  /** Values looked for and not found. */
  missing: number
}

export interface TaxOpenResponse {
  year: number
  documents: TaxOpenDocument[]
  counts: { uncertain: number; no_kind: number; unchecked: number; missing: number }
}

/** What is still open in a year: the walk of the "Noch offen" bar. */
export function getTaxOpen(year: number, taxReturnPerson?: number | null): Promise<TaxOpenResponse> {
  return apiFetch(`/documents/tax/open${buildQuery({ year, ...(taxReturnPerson != null ? { tax_return_person: taxReturnPerson } : {}) })}`)
}

/**
 * The check after the guided tax return (steuer-durchgang, stage 5): per read
 * value whether it goes through as "von der App geprüft", and why not.
 */
export interface TaxCheckResponse {
  year: number
  /** When the check was asked for; null while it never was. */
  requested_at: string | null
  values: { value_id: number; document_id: number; accepted: boolean; findings: string[] }[]
  documents: { document_id: number; verdict: 'schluessig' | 'fraglich' | 'fehlt' | null; reason: string | null }[]
  accepted: number
  flagged: number
  /** Belege still waiting for the local model. */
  pending: number
  /** Fields with a value last year and none now. */
  missing: TaxFormMissing[]
}

const checkQuery = (year: number, taxReturnPerson?: number | null) =>
  buildQuery({ year, ...(taxReturnPerson != null ? { tax_return_person: taxReturnPerson } : {}) })

export function getTaxCheck(year: number, taxReturnPerson?: number | null): Promise<TaxCheckResponse> {
  return apiFetch(`/documents/tax/check${checkQuery(year, taxReturnPerson)}`)
}

export function runTaxCheck(year: number, taxReturnPerson?: number | null): Promise<TaxCheckResponse> {
  return apiFetch('/documents/tax/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ year, ...(taxReturnPerson != null ? { tax_return_person: taxReturnPerson } : {}) }),
  })
}

/** A document that may be the missing Beleg of a form field (stage 3 of the tax flow). */
export interface TaxFindCandidate {
  document_id: number
  title: string
  sender: string | null
  doc_date: string | null
  tax_role: TaxRole
  tax_year: number | null
  /** The kind it is read as now, if any. */
  kind_name: string | null
  reasons: string[]
}

export interface TaxFindResponse {
  year: number
  kind: { key: string; name: string }
  candidates: TaxFindCandidate[]
}

/** This year's documents that may be the missing Beleg of `kind`; last year's sender first. */
export function findTaxBeleg(params: { year: number; kind: string; issuer?: string | null; q?: string; taxReturnPerson?: number | null }): Promise<TaxFindResponse> {
  return apiFetch(`/documents/tax/find${buildQuery({
    year: params.year,
    kind: params.kind,
    ...(params.issuer ? { issuer: params.issuer } : {}),
    ...(params.q?.trim() ? { q: params.q.trim() } : {}),
    ...(params.taxReturnPerson != null ? { tax_return_person: params.taxReturnPerson } : {}),
  })}`)
}

/** Where a value stands in a document, as 0..1 rectangles per page (#1532). */
export interface DocumentTextBoxes {
  /** "no_words": read before word positions were kept; nothing can be marked yet. */
  status: 'ok' | 'no_words'
  boxes: { page: number; x: number; y: number; w: number; h: number }[]
  pages: number[]
}

/** Find `q` — an amount in any printed form, or a phrase — on the document's pages. */
export function findDocumentTextBoxes(id: number, q: string): Promise<DocumentTextBoxes> {
  return apiFetch(`/documents/${id}/text-boxes?q=${encodeURIComponent(q)}`)
}

export function backfillDocumentTax() {
  return apiFetch<{ queued: number }>('/documents/tax/backfill', { method: 'POST' })
}

/**
 * Reads the form values off evidence classified before the reading existed
 * (admin). `remaining` counts the evidence still unread after this call.
 */
export function backfillTaxValues(year?: number, limit = 2000) {
  return apiFetch<{ queued: number; remaining: number }>('/documents/tax-values/backfill', {
    method: 'POST',
    body: JSON.stringify({ ...(year != null ? { year } : {}), limit }),
  })
}

// ─── Tax hint admin ───────────────────────────────────────────────────────

export interface TaxHintEntry {
  slug: string
  name: string
  group: TaxSectionGroup
  default_hint: string
  effective_hint: string
  is_overridden: boolean
  updated_at: string | null
}

export function listTaxHints() {
  return apiFetch<{ items: TaxHintEntry[] }>('/documents/tax/hints')
}

export function updateTaxHint(slug: string, hint: string) {
  return apiFetch<TaxHintEntry>(`/documents/tax/hints/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    body: JSON.stringify({ slug, hint }),
  })
}

export function resetTaxHint(slug: string) {
  return apiFetch<TaxHintEntry>(`/documents/tax/hints/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  })
}

export function reclassifyTaxSection(slug: string, includeReviewed = false) {
  return apiFetch<{ queued: number }>(
    `/documents/tax/hints/${encodeURIComponent(slug)}/reclassify`,
    {
      method: 'POST',
      body: JSON.stringify({ slug, include_reviewed: includeReviewed }),
    },
  )
}

// ─── Subject persons (Bezugspersonen) ────────────────────────────────────

export type RelationKind = 'self' | 'spouse' | 'child' | 'parent' | 'sibling' | 'ward' | 'other'
export type CostBearer = 'user' | 'person' | 'unknown'
export type AssessmentType = 'zusammen' | 'einzeln' | 'unknown'

export interface SubjectPerson {
  id: number
  full_name: string
  relation_tag: string
  relation_kind: RelationKind
  birth_date: string | null
  in_household: boolean
  tax_cost_bearer: CostBearer
  requires_tax_review: boolean
  requires_tax_review_override: boolean | null
  own_tax_return_from_tax_year: number | null
  created_at: string
  updated_at: string
}

export interface AssessmentSetting {
  id: number
  assessment_type: AssessmentType
  valid_from_tax_year: number | null
  created_at: string
  updated_at: string
}

export function listSubjectPersons() {
  return apiFetch<{ items: SubjectPerson[] }>('/documents/subject-persons')
}

export function createSubjectPerson(input: {
  full_name: string
  relation_tag: string
  relation_kind?: string
  birth_date?: string | null
  in_household?: boolean
  tax_cost_bearer?: string
  requires_tax_review?: boolean
  requires_tax_review_override?: boolean | null
  own_tax_return_from_tax_year?: number | null
}) {
  return apiFetch<SubjectPerson>('/documents/subject-persons', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateSubjectPerson(
  id: number,
  patch: {
    full_name?: string
    relation_tag?: string
    relation_kind?: string
    birth_date?: string | null
    in_household?: boolean
    tax_cost_bearer?: string
    requires_tax_review?: boolean
    requires_tax_review_override?: boolean | null
    own_tax_return_from_tax_year?: number | null
  },
) {
  return apiFetch<SubjectPerson>(`/documents/subject-persons/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ id, ...patch }),
  })
}

export function deleteSubjectPerson(id: number) {
  return apiFetch<{ success: boolean }>(`/documents/subject-persons/${id}`, {
    method: 'DELETE',
  })
}

// ─── Assessment settings ────────────────────────────────────────────────

export function listAssessmentSettings() {
  return apiFetch<{ items: AssessmentSetting[] }>('/documents/assessment-settings')
}

export function upsertAssessmentSetting(input: {
  assessment_type: string
  valid_from_tax_year?: number | null
}) {
  return apiFetch<AssessmentSetting>('/documents/assessment-settings', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function deleteAssessmentSetting(id: number) {
  return apiFetch<{ success: boolean }>(`/documents/assessment-settings/${id}`, {
    method: 'DELETE',
  })
}

// ─── Groups ──────────────────────────────────────────────────────────────

export interface GroupSummary {
  id: number
  slug: string
  name: string
  my_role: 'owner' | 'member'
  member_count: number
}

export function listGroups() {
  return apiFetch<{ items: GroupSummary[] }>('/groups')
}

export function getGroup(id: number) {
  return apiFetch<GroupSummary & { members: GroupMemberDTO[] }>(`/groups/${id}`)
}

export function createGroup(name: string) {
  return apiFetch<GroupSummary>('/groups', {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
}

export function updateGroup(id: number, name: string) {
  return apiFetch<GroupSummary>(`/groups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export function deleteGroup(id: number) {
  return apiFetch<{ success: boolean }>(`/groups/${id}`, { method: 'DELETE' })
}

export function addGroupMember(id: number, email: string, role: 'owner' | 'member') {
  return apiFetch<{ success: boolean }>(`/groups/${id}/members`, {
    method: 'POST',
    body: JSON.stringify({ user_email: email, role }),
  })
}

export function removeGroupMember(id: number, userId: number) {
  return apiFetch<{ success: boolean }>(`/groups/${id}/members/${userId}`, {
    method: 'DELETE',
  })
}

export interface GroupMemberDTO {
  user_id: number
  email: string
  name: string | null
  role: 'owner' | 'member'
  joined_at: string | null
}

// ─── Category suggestions (admin) ────────────────────────────────────────

export type CategorySuggestionStatus = 'open' | 'accepted' | 'rejected'

export interface CategorySuggestion {
  id: number
  suggested_name: string
  parent_slug: string | null
  example_document_ids: number[]
  rationale: string | null
  status: CategorySuggestionStatus
  created_at: string | null
}

export function listCategorySuggestions(status: CategorySuggestionStatus = 'open') {
  return apiFetch<{ items: CategorySuggestion[] }>(
    `/document-category-suggestions${buildQuery({ status })}`,
  )
}

export interface AcceptCategorySuggestionPayload {
  slug?: string
  name?: string
}

export function acceptCategorySuggestion(id: number, payload: AcceptCategorySuggestionPayload = {}) {
  return apiFetch<{ category_id: number; slug: string }>(
    `/document-category-suggestions/${id}/accept`,
    {
      method: 'POST',
      body: JSON.stringify({ id, ...payload }),
    },
  )
}

export function rejectCategorySuggestion(id: number) {
  return apiFetch<{ success: boolean }>(`/document-category-suggestions/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

// ─── Hint suggestions (mined from reviewed docs) ────────────────────────────

export type HintSuggestionKind = 'tax-section' | 'category'

export interface HintSuggestion {
  id: number
  kind: HintSuggestionKind
  target_slug: string
  draft_hint: string
  rationale: string | null
  example_document_ids: number[]
  status: CategorySuggestionStatus
  created_at: string | null
  updated_at: string | null
}

export function listHintSuggestions(
  status: CategorySuggestionStatus = 'open',
  kind?: HintSuggestionKind,
) {
  const params: Record<string, string> = { status }
  if (kind) params.kind = kind
  return apiFetch<{ items: HintSuggestion[] }>(
    `/document-hint-suggestions${buildQuery(params)}`,
  )
}

export function acceptHintSuggestion(id: number) {
  return apiFetch<{ success: boolean }>(`/document-hint-suggestions/${id}/accept`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

export function rejectHintSuggestion(id: number) {
  return apiFetch<{ success: boolean }>(`/document-hint-suggestions/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

// ─── Work-item basket & follow-ups ("Wiedervorlage", issue #750) ─────────────

export interface DocumentBasketResponse {
  items: DocumentSummary[]
  total: number
}

export interface DocumentFollowUp {
  document: DocumentSummary
  follow_up_date: string
  note: string | null
  created_at: string
}

/** The current user's work-item basket: review-worthy, un-snoozed documents. */
export function getDocumentBasket(params: { limit?: number; offset?: number } = {}) {
  return apiFetch<DocumentBasketResponse>(
    `/documents/basket${buildQuery(params as Record<string, unknown>)}`,
  )
}

/** Every pending follow-up for the current user (the "Später" list). */
export function listDocumentFollowUps() {
  return apiFetch<{ items: DocumentFollowUp[] }>('/documents/follow-ups')
}

/** Schedule (or reschedule) a follow-up for one or more documents. */
export function setDocumentFollowUp(payload: {
  document_ids: number[]
  follow_up_date: string
  note?: string | null
}) {
  return apiFetch<{ scheduled: number }>('/documents/follow-ups', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/** Cancel a follow-up, returning the document straight to the basket. */
export function deleteDocumentFollowUp(documentId: number) {
  return apiFetch<{ removed: boolean }>(`/documents/follow-ups/${documentId}`, {
    method: 'DELETE',
  })
}

// ── Guided tax return (documentation/plans/steuer-durchgang.md) ──────────────

export type InterviewScopeKind = 'return' | 'person' | 'child'
export type InterviewAnswerKind = 'flag' | 'choice' | 'amount' | 'count' | 'date' | 'items'

/** One post of a list answer ("Weitere Werbungskosten"); the answer's value is their sum in cents. */
export interface InterviewItem {
  text: string
  cents: number
  /** YYYY-MM-DD. */
  date: string | null
  document_id: number | null
  transaction_id: number | null
}
export type InterviewValue = boolean | number | string

export interface InterviewQuestion {
  key: string
  label: string
  help?: string
  kind: InterviewAnswerKind
  options?: { value: string; label: string }[]
  scope?: InterviewScopeKind
  formKey?: string
  /** The form field whose Belege the step lists, one per document. */
  shows?: string
  /** The step lists the farms' profit with its share of the year. */
  showsBusinesses?: boolean
  /** Said under the question once "Nein" is picked: what to do then. */
  onNo?: string
}

export interface InterviewBlock {
  key: string
  number: number
  title: string
  scope: InterviewScopeKind
  gate: InterviewQuestion | null
  questions: InterviewQuestion[]
  evidenceKinds: string[]
  anlagen: string[]
}

export interface InterviewKey {
  question: string
  scope: string
}

export interface InterviewAnswer extends InterviewKey {
  value: InterviewValue
  /** The posts of a question of kind `items`. */
  items?: InterviewItem[]
}

export interface InterviewProposal extends InterviewAnswer {
  /** Where it comes from: "Antwort 2024", "Beleg 2025: lohnsteuerbescheinigung". */
  reason: string
}

/** Whether a block pays, from the year's values (stage 4); `pays: null` names what it takes. */
export interface InterviewWorth extends InterviewKey {
  pays: boolean | null
  reason: string
  propose?: boolean
}

export interface InterviewStep {
  block: string
  question: string
  /** `return`, `self`, `spouse` or `child:<id>`. */
  scope: string
  gate: boolean
  /** A gate asked in the closing list rather than in its place. */
  deferred: boolean
  value: InterviewValue | null
  later: boolean
  /** The posts of the answer of a question of kind `items`. */
  items?: InterviewItem[]
  /** For a question with `shows`: the year's Belege of that field for this person. */
  documents?: InterviewDocument[]
  /** For a question with `showsBusinesses`: what each farm adds to this year's return. */
  businesses?: { business_id: number; year: number; label: string; cents: number }[]
}

export interface InterviewDocument {
  document_id: number
  title: string
  /** The field as the form names it ("Bruttoarbeitslohn"). */
  label: string
  cents: number | null
}

export interface TaxInterview {
  year: number
  persons: { scope: string; label: string }[]
  children: { scope: string; label: string }[]
  blocks: InterviewBlock[]
  answers: InterviewAnswer[]
  later: InterviewKey[]
  proposals: InterviewProposal[]
  worth: InterviewWorth[]
  steps: InterviewStep[]
  next: InterviewStep | null
}

export function getTaxInterview(year: number, taxReturnPerson?: number | null): Promise<TaxInterview> {
  return apiFetch(`/documents/tax/interview${buildQuery({ year, ...(taxReturnPerson != null ? { tax_return_person: taxReturnPerson } : {}) })}`)
}

/** Stores one answer; `value: null` removes it, `later` puts the question off. Returns the walk anew. */
export function saveTaxInterviewAnswer(req: {
  year: number
  tax_return_person?: number | null
  question: string
  scope: string
  value: InterviewValue | null
  later?: boolean
  /** For a question of kind `items`: the posts, replacing the stored ones; `[]` is "keine". */
  items?: InterviewItem[]
}): Promise<TaxInterview> {
  return apiFetch('/documents/tax/interview/answer', { method: 'POST', body: JSON.stringify(req) })
}
