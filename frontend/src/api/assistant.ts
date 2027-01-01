/**
 * The assistant's API (documentation/plans/ki-assistent.md, stages 2 and 3).
 *
 * A question is a POST with the full bearer token; the answer arrives over a
 * WebSocket that only watches the turn. The client picks the turn id, opens
 * the stream first, then starts the turn, so the stream sees every event.
 * The POST returns at once: a request held open for a long answer is cut
 * off by the proxy in front of the app (Cloudflare's 524 after 100 s). Only
 * when the socket cannot open does the client fall back to the waiting `ask`.
 */

import { API_BASE_URL, ApiError, apiFetch, ensureFreshToken } from './client'

export type BlockKind =
  | 'accounts' | 'transactions' | 'analysis' | 'debits' | 'categories'
  | 'documents' | 'document' | 'photos' | 'recaps' | 'albums'
  | 'meters' | 'readings' | 'consumption' | 'trip_plans' | 'home_systems' | 'home_parts'
  | 'positions' | 'depot_transactions' | 'quotes' | 'news' | 'comments' | 'activity' | 'businesses' | 'business_assets' | 'euer' | 'capital_income' | 'performance' | 'table' | 'proposal'

/**
 * A chart of a block's rows, derived by the server (`assistant/charts.ts`),
 * never written by the model.
 */
export interface BlockChart {
  type: 'line' | 'bar' | 'pie'
  /** The x values of a line or bar chart, the slices of a pie. */
  labels: string[]
  series: { name: string; values: (number | null)[] }[]
  /** Money in `unit` (a currency code), or a plain number with `unit` after it. */
  format: 'money' | 'number'
  unit?: string
  caption?: string
}

/** Rows a tool returned, for display beside the answer. */
export interface ResultBlock {
  kind: BlockKind
  tool: string
  rows: Record<string, unknown>[]
  total?: number
  /** A list page showing the same set, e.g. `/dokumente?q=…`. */
  route?: string
  /** A line under the title: the account and its balance of a booking list. */
  subtitle?: string
  chart?: BlockChart
  /** Photos and documents: every id the result stands for, beyond the rows shown; the actions work on these. */
  ids?: number[]
}

export interface ConversationSummary {
  id: number
  title: string | null
  created_at: string
  updated_at: string
}

/**
 * How full the model's window got in one turn (assistant/types.ts).
 * `used`/`window` are the model's own count; `estimated`/`budget` the
 * loop's reckoning, by which it decides what to shorten.
 */
export interface ContextUsage {
  used: number | null
  window: number | null
  estimated: number
  budget: number
  historyTurns: number
  keptTurns: number
  digested: number
  earlierTurns?: number
  /** Earlier turns replayed as question and summary instead of their tool rounds. */
  summarizedTurns?: number
}

export interface ConversationMessage {
  id: number
  role: 'user' | 'assistant'
  content: string
  blocks: ResultBlock[]
  /** Answers only; null for answers from before it was recorded. */
  context_usage?: ContextUsage | null
  created_at: string
}

/** An object handed to the assistant: a document, photo or booking (#1534). */
export interface ContextRef {
  type: 'document' | 'photo' | 'transaction'
  id: number
}

/** One object of a conversation's working set, as the chip shows it. */
export interface ContextItem extends ContextRef {
  label: string
  visible: boolean
}

export interface ConversationDetail extends ConversationSummary {
  messages: ConversationMessage[]
  context: ContextItem[]
}

export interface AskResponse {
  answer: string
  blocks: ResultBlock[]
  message_id: number
  rounds: number
  context_usage?: ContextUsage
}

/** One event of a running turn, as the stream sends it. */
export interface StreamEvent {
  /** `ping` carries nothing; it keeps a quiet socket open. */
  type: 'token' | 'retract' | 'tool_start' | 'tool_result' | 'done' | 'error' | 'cancelled' | 'ping'
  text?: string
  tool?: string
  arguments?: Record<string, unknown>
  row_count?: number
  block?: ResultBlock
  error?: string
  answer?: string
  blocks?: ResultBlock[]
  message?: string
  /** `done`: the stored answer. */
  message_id?: number
  rounds?: number
  context_usage?: ContextUsage
  /** `error`: the server's error code, e.g. `unavailable`. */
  code?: string
}

export type ModelGateState = 'ok' | 'slow' | 'blocked' | 'unmeasured' | 'unknown'

/** Whether the loaded model takes questions, measured by its latest benchmark run. */
export interface ModelGate {
  state: ModelGateState
  model: string | null
  pass_rate: number | null
  threshold: number
  /** What the page shows above the question field; null when there is nothing to say. */
  message: string | null
}

export function getModelGate(): Promise<ModelGate> {
  return apiFetch('/assistant/model-gate')
}

/** The assistant's settings of the signed-in user. */
export interface AssistantSettings {
  /** A program the assistant writes is shown on a card and runs only after "Ausführen". */
  review_scripts: boolean
  /** Whether this installation runs programs at all. */
  scripts_available: boolean
}

export function getAssistantSettings(): Promise<AssistantSettings> {
  return apiFetch('/assistant/settings')
}

export function updateAssistantSettings(changes: Partial<Pick<AssistantSettings, 'review_scripts'>>): Promise<AssistantSettings> {
  return apiFetch('/assistant/settings', { method: 'PUT', body: JSON.stringify(changes) })
}

export function listConversations(): Promise<{ conversations: ConversationSummary[] }> {
  return apiFetch('/assistant/conversations')
}

export function createConversation(title?: string, context?: ContextRef[]): Promise<ConversationSummary> {
  const body: { title?: string; context?: ContextRef[] } = {}
  if (title) body.title = title
  if (context?.length) body.context = context
  return apiFetch('/assistant/conversations', { method: 'POST', body: JSON.stringify(body) })
}

export function setConversationContext(id: number, context: ContextRef[]): Promise<{ context: ContextItem[] }> {
  return apiFetch(`/assistant/conversations/${id}/context`, { method: 'PUT', body: JSON.stringify({ context }) })
}

export function getConversation(id: number): Promise<ConversationDetail> {
  return apiFetch(`/assistant/conversations/${id}`)
}

export function deleteConversation(id: number): Promise<{ deleted: boolean }> {
  return apiFetch(`/assistant/conversations/${id}`, { method: 'DELETE' })
}

/** A write action the assistant proposed; it runs only when the user says so (#1529). */
export interface Proposal {
  proposal_id: number
  tool: string
  summary: string
  count: number | null
  status: 'pending' | 'executing' | 'executed' | 'discarded' | 'undone'
  result_summary: string | null
  result_route: string | null
  /** An API path to download the result from, e.g. a report's PDF. */
  result_download: string | null
  error: string | null
  /** A letter the user can change before it goes out (#1534). */
  letter: LetterDraft | null
  /** A text document the proposal would file: title and Markdown. */
  text_document: { title: string; markdown: string } | null
  /** A program the assistant wrote: the code that runs on "Ausführen" and what it is for. */
  script?: { code: string; purpose: string } | null
  /** A collage the proposal would render; afterwards the photo it became. */
  collage?: CollagePreview | null
  /** What the assistant goes on with once the card ran; the page asks it to right after "Ausführen". */
  continuation?: string | null
  /** It ran at once, without "Ausführen" (a note, a line added to one). */
  immediate?: boolean
  /** "Rückgängig" is offered. */
  undoable?: boolean
}

export type CollageTextPosition =
  | 'center' | 'top' | 'bottom' | 'left' | 'right'
  | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export type CollageTextSize = 'small' | 'medium' | 'large'

export interface CollagePreview {
  /** In cell order. */
  photos: { id: number; filename: string; auto_crop: { x: number; y: number } | null }[]
  layout: string
  text: string
  text_position: CollageTextPosition
  text_size: CollageTextSize
  text_color: string
  album_name: string | null
  result: { photo_id: number; filename: string } | null
}

/** What the card lets the user change on a collage before it is rendered. */
export interface CollageEdits {
  layout?: string
  text?: string
  text_position?: CollageTextPosition
  text_size?: CollageTextSize
  text_color?: string
}

export type LetterDestination = 'document' | 'collection'

export interface LetterDraft {
  sender: string
  recipient: string
  subject: string
  body: string
  attachments: { id: number; title: string }[]
  /** Photos printed after the letter, one per page; absent on drafts from before they could go along. */
  photos?: { id: number; title: string }[]
  destinations: LetterDestination[]
  /** What the model left as `[[…]]` for the user to fill in. */
  gaps: string[]
}

/** What the user changed on a proposal's card. */
export interface ProposalEdits {
  sender?: string
  recipient?: string
  subject?: string
  body?: string
  destinations?: LetterDestination[]
  attachment_ids?: number[]
  photo_ids?: number[]
  collage?: CollageEdits
}

export function executeProposal(id: number, edits?: ProposalEdits): Promise<Proposal> {
  // The endpoint reads `edits` from the body, so Encore parses the body on
  // every call: an empty one fails with "EOF while parsing a value". A card
  // without edits sends an empty object.
  return apiFetch(`/assistant/proposals/${id}/execute`, {
    method: 'POST',
    body: JSON.stringify(edits ? { edits } : {}),
  })
}

/** Downloads a file the API serves behind the user's token, under the name it suggests. */
export async function downloadResult(path: string, fallbackName = 'ergebnis.pdf'): Promise<void> {
  const token = localStorage.getItem('auth_token')
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
  })
  if (!resp.ok) throw new Error(`Download fehlgeschlagen (${resp.status})`)
  const blob = await resp.blob()
  const match = /filename="([^"]+)"/.exec(resp.headers.get('Content-Disposition') ?? '')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = match?.[1] ?? fallbackName
  anchor.click()
  URL.revokeObjectURL(url)
}

/** A proposal as it stands now; never runs it. */
export function getProposal(id: number): Promise<Proposal> {
  return apiFetch(`/assistant/proposals/${id}`)
}

export function discardProposal(id: number): Promise<Proposal> {
  return apiFetch(`/assistant/proposals/${id}/discard`, { method: 'POST' })
}

/** Takes back a write that ran at once; refused (with `error` set) when the note was changed since. */
export function undoProposal(id: number): Promise<Proposal> {
  return apiFetch(`/assistant/proposals/${id}/undo`, { method: 'POST' })
}

/** Several model rounds and tool calls; give it longer than a list load. */
const ASK_TIMEOUT_MS = 5 * 60_000

export function ask(conversationId: number, message: string, turnId?: string): Promise<AskResponse> {
  return apiFetch(`/assistant/conversations/${conversationId}/ask`, {
    method: 'POST',
    body: JSON.stringify({ message, turnId }),
    timeoutMs: ASK_TIMEOUT_MS,
  })
}

/** Starts a turn; the answer comes over the stream of `turnId`. */
export function startTurn(conversationId: number, message: string, turnId: string): Promise<{ turnId: string }> {
  return apiFetch(`/assistant/conversations/${conversationId}/turns`, {
    method: 'POST',
    body: JSON.stringify({ message, turnId }),
  })
}

/**
 * Lets the assistant write text for the document editor: `instruction` says
 * what, `text` (optional) is the document so far. Nothing is stored; the
 * Markdown comes back for the editor to insert.
 */
export function composeText(payload: { instruction: string; title?: string; text?: string }): Promise<{ markdown: string }> {
  return apiFetch('/assistant/compose', {
    method: 'POST',
    body: JSON.stringify(payload),
    timeoutMs: ASK_TIMEOUT_MS,
  })
}

/**
 * Stops a running answer. The waiting `ask` then fails with `canceled`;
 * `cancelled: false` means the answer was already finished.
 */
export type FeedbackVerdict = 'up' | 'down'

/**
 * A thumbs-up or -down under a stored answer (stage 6 of
 * assistent-wegfindung.md). The server copies the question, the tool trace
 * and the answer, so the case can be studied on the benchmark page.
 */
export function giveFeedback(messageId: number, verdict: FeedbackVerdict, comment?: string): Promise<{ id: number; verdict: FeedbackVerdict }> {
  return apiFetch(`/assistant/messages/${messageId}/feedback`, { method: 'POST', body: JSON.stringify({ verdict, comment }) })
}

export function cancelTurn(turnId: string): Promise<{ cancelled: boolean }> {
  return apiFetch(`/assistant/turns/${encodeURIComponent(turnId)}/cancel`, { method: 'POST' })
}

/** A turn id the server accepts: 8 to 64 letters, digits, '-' or '_'. */
export function newTurnId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `t-${random}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
}

export interface TurnStream {
  /** Resolves once the socket is open (or failed to open). */
  ready: Promise<boolean>
  close: () => void
}

export interface FollowOptions {
  /** Reconnecting to a turn already started: the server refuses an unknown one at once. */
  resume?: boolean
  /** The socket closed after it had opened, by either side. */
  onClose?: () => void
}

/**
 * Follows one turn. Each WebSocket frame is one JSON event; the server
 * closes the socket after `done` or `error`. Failure to connect is not an
 * error for the caller — `ready` resolves false.
 */
export function followTurn(turnId: string, onEvent: (event: StreamEvent) => void, options: FollowOptions = {}): TurnStream {
  let socket: WebSocket | null = null
  let closed = false
  const ready = (async () => {
    try {
      await ensureFreshToken()
    } catch {
      return false
    }
    if (closed || typeof WebSocket === 'undefined') return false
    const token = localStorage.getItem('auth_token') ?? ''
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const resume = options.resume ? '&resume=true' : ''
    const url = `${proto}//${location.host}${API_BASE_URL}/assistant/turns/${encodeURIComponent(turnId)}/stream?token=${encodeURIComponent(token)}${resume}`
    return await new Promise<boolean>((resolve) => {
      try {
        socket = new WebSocket(url)
      } catch {
        resolve(false)
        return
      }
      const timer = setTimeout(() => resolve(false), 3000)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(true)
        socket?.addEventListener('close', () => { if (!closed) options.onClose?.() })
      })
      socket.addEventListener('error', () => { clearTimeout(timer); resolve(false) })
      socket.addEventListener('message', (msg) => {
        if (typeof msg.data !== 'string') return
        try {
          onEvent(JSON.parse(msg.data) as StreamEvent)
        } catch {
          // a frame that is not JSON is not ours
        }
      })
    })
  })()
  return {
    ready,
    close() {
      closed = true
      try { socket?.close() } catch { /* already closed */ }
    },
  }
}

/** How often a dropped socket is opened again before the turn counts as lost. */
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000]

/** The socket to a running turn could not be opened again; its answer may still be stored. */
export const TURN_LOST = 'turn_lost'

/**
 * Asks a question and waits for the answer on the stream. The POST that
 * starts the turn returns at once, so no request stays open while the model
 * and the tools work; a socket that drops is opened again and replays the
 * turn, whose events already seen are skipped. Fails with the server's code
 * (`canceled` when stopped), or `turn_lost` when the turn cannot be reached
 * again — the answer then shows once the conversation is loaded again.
 */
export async function askStreaming(
  conversationId: number,
  message: string,
  turnId: string,
  onEvent: (event: StreamEvent) => void,
): Promise<AskResponse> {
  let settle: { resolve: (r: AskResponse) => void; reject: (e: unknown) => void } | null = null
  const result = new Promise<AskResponse>((resolve, reject) => { settle = { resolve, reject } })
  let finished = false
  let seen = 0
  let attempt = 0
  let current: TurnStream | null = null
  let started = false
  let lostBeforeStart = false

  const finish = (fn: () => void) => {
    if (finished) return
    finished = true
    current?.close()
    fn()
  }

  const handle = (replayed: { skip: number }) => (event: StreamEvent) => {
    if (finished || event.type === 'ping') return
    // A reconnected socket replays the whole turn; what was shown already stays.
    if (replayed.skip > 0) {
      replayed.skip--
      return
    }
    seen++
    attempt = 0
    onEvent(event)
    if (event.type === 'done') {
      finish(() => settle!.resolve({
        answer: event.answer ?? '',
        blocks: event.blocks ?? [],
        message_id: event.message_id ?? 0,
        rounds: event.rounds ?? 0,
        context_usage: event.context_usage,
      }))
    } else if (event.type === 'error') {
      const code = event.code === 'not_found' && event.message === 'turn unknown' ? TURN_LOST : event.code
      finish(() => settle!.reject(new ApiError(event.message ?? 'Die Frage konnte nicht beantwortet werden.', code)))
    } else if (event.type === 'cancelled') {
      finish(() => settle!.reject(new ApiError('the answer was cancelled', 'canceled')))
    }
  }

  const reconnect = () => {
    if (finished) return
    if (!started) {
      lostBeforeStart = true
      return
    }
    const delay = RECONNECT_DELAYS_MS[attempt]
    if (delay === undefined) {
      finish(() => settle!.reject(new ApiError('Die Verbindung zur laufenden Antwort ist abgerissen.', TURN_LOST)))
      return
    }
    attempt++
    setTimeout(async () => {
      if (finished) return
      const stream = followTurn(turnId, handle({ skip: seen }), { resume: true, onClose: reconnect })
      current = stream
      if (!(await stream.ready)) reconnect()
    }, delay)
  }

  current = followTurn(turnId, handle({ skip: 0 }), { onClose: reconnect })
  if (!(await current.ready)) {
    // No socket at all: ask and wait, as before streaming.
    current.close()
    return ask(conversationId, message, turnId)
  }
  try {
    await startTurn(conversationId, message, turnId)
  } catch (e) {
    finish(() => settle!.reject(e))
    return result
  }
  started = true
  if (lostBeforeStart) reconnect()
  return result
}

// ── Ausfüllhilfe (tax worksheet), straight from the Steuer page ──────────

export interface TaxWorksheetDocument {
  id: number
  title: string
  date: string | null
  from: string | null
  confidence: number | null
}

export interface TaxWorksheetSection {
  slug: string
  name: string
  group: string
  documents: TaxWorksheetDocument[]
}

/** Amounts in EUR. */
export interface TaxWorksheetBusiness {
  id: number
  name: string
  kind: string
  tax_section: string
  income: number
  expenses: number
  afa: number
  result: number
  bookings: number
  hints: string[]
  exempt: boolean | null
  /** The Wirtschaftsjahr: "2025" or "2025/2026". */
  label?: string
  provisional?: boolean
  /** The lines of the Anlage EÜR, amounts in EUR. */
  form_rows?: { line: number; kennzahl: string; label: string; amount: number }[]
  /** The year of the Vordruck where it is not the Wirtschaftsjahr's own. */
  form_year?: number | null
}

export interface TaxWorksheetDepot {
  year: number
  realized: string
  sell_count: number
  realized_complete: boolean
  income: string
  dividend_count: number
  fees: string
  taxes: string
}

export type TaxValueStatus = 'read' | 'rejected' | 'confirmed' | 'corrected'

/** The whole a "davon" value is contained in, as read off the same document. */
export interface TaxValuePartOf {
  label: string
  /** Null when the whole was not read. */
  cents: number | null
  /** The part has a line of its own on the document. */
  own_line: boolean
}

/** One document's part of a form value (amounts in cents). */
export interface TaxFormContribution {
  value_id: number
  document_id: number
  /** The field of the Beleg's kind, for opening the Beleg dialog on it. */
  field_key: string
  document_title: string
  evidence_kind: string
  evidence_kind_name: string
  field_label: string
  /** What exactly is meant, where the document's wording can mislead. */
  field_help: string | null
  /** The value of the same document this one is contained in ("davon"). */
  part_of: TaxValuePartOf | null
  /** What the document adds to the form value (half of a shared value). */
  cents: number
  /** The value as stored on the evidence. */
  value_cents: number
  printed: string | null
  quote: string | null
  page: number | null
  status: TaxValueStatus
  note: string | null
  /** Where `cents` comes from when not read off the Beleg: "Summe von 12 Abbuchungen 2025; ab …". */
  basis: string | null
  /**
   * The check after the guided tax return, while it holds: `accepted` goes
   * through as "von der App geprüft"; otherwise `findings` say why to look.
   */
  app_check?: { accepted: boolean; findings: string[] } | null
}

/** What a form value counts: cents, or a bare number (days, kilometres, Grad der Behinderung). */
export type TaxFormUnit = 'cents' | 'count'

/** One field of the form for one owner (amounts in cents, counts as the number itself). */
export interface TaxFormValue {
  key: string
  anlage: string
  anlage_name: string
  label: string
  owner: string
  owner_label: string
  line: number | null
  kennzahl: string | null
  /** "Zeile 5 · Kz 110", "Zeile 13 (ohne Kennzahl)", "Kennzahl prüfen". */
  place: string
  checked: boolean
  source: string | null
  form_note: string | null
  prefilled: boolean
  unit: TaxFormUnit
  /** Cents, or the number itself where `unit` is `count`. */
  cents: number
  contributions: TaxFormContribution[]
  notes: string[]
  /** Contributions not confirmed or corrected yet, nor accepted by the check. */
  open: number
  /** Contributions the check accepted: the value rests on them and is marked. */
  app_checked?: number
  /** The same field and owner last year, in cents; null when there was none. */
  previous_cents: number | null
  /** Answers of the guided tax return in `cents`, without a Beleg. */
  answers?: TaxFormAnswer[]
}

/** An answer of the guided tax return that feeds a form value without a Beleg. */
export interface TaxFormAnswer {
  question: string
  label: string
  cents: number
  /** A post of a list answer: the Beleg or booking it names. */
  document_id?: number | null
  transaction_id?: number | null
  /** Not from the guided walk: the property's details (AfA), its tagged rent bookings, or a farm's share of its profit. */
  origin?: 'property' | 'bookings' | 'business'
  business_id?: number
  /** The Wirtschaftsjahr by its first year. */
  business_year?: number
  tag?: string
  count?: number
}

/** A field with a value last year and none this year. */
export interface TaxFormMissing {
  key: string
  anlage_name: string
  label: string
  owner_label: string
  place: string
  unit: TaxFormUnit
  previous_cents: number
  previous_documents: { document_id: number; document_title: string; issuer: string | null }[]
  /** The kinds of evidence last year's value was read from: what to look for this year. */
  kinds: { key: string; name: string }[]
}

export interface TaxFormSkipped {
  value_id: number
  document_id: number
  /** The field of the Beleg's kind, for opening the Beleg dialog on it. */
  field_key: string
  document_title: string
  evidence_kind_name: string
  field_label: string
  /** What exactly is meant, where the document's wording can mislead. */
  field_help: string | null
  /** The value of the same document this one is contained in ("davon"). */
  part_of: TaxValuePartOf | null
  form_label: string | null
  value_cents: number
  printed: string | null
  quote: string | null
  status: TaxValueStatus
  reason: string
  note: string | null
  /** Skipped as paid in cash: the cash flag, corrected to 0 when it was not. */
  cash_flag_value_id: number | null
}

/** The documents' values by Anlage, line and Kennzahl. */
export interface TaxWorksheetForm {
  year: number
  catalogue_year: number
  exact: boolean
  joint: boolean
  values: TaxFormValue[]
  skipped: TaxFormSkipped[]
  documents_read: number
  documents_unread: number
  /** Last year, when it had values: the fields missing this year. */
  previous: { year: number; missing: TaxFormMissing[] } | null
}

export interface TaxWorksheet {
  year: number
  /** Null when the values could not be loaded. */
  form: TaxWorksheetForm | null
  businesses: TaxWorksheetBusiness[]
  sections: TaxWorksheetSection[]
  documentCount: number
  bookingCount: number
  depot: TaxWorksheetDepot | null
  hints: string[]
}

export function getTaxWorksheet(year: number, personId?: number | null): Promise<TaxWorksheet> {
  const query = new URLSearchParams({ year: String(year) })
  if (personId != null) query.set('person_id', String(personId))
  return apiFetch(`/assistant/tax-worksheet?${query}`)
}

export interface TaxWorksheetPdfResult {
  document_id: number
  route: string
  sections: number
  bookings: number
}

export function storeTaxWorksheetPdf(year: number, personId?: number | null): Promise<TaxWorksheetPdfResult> {
  return apiFetch('/assistant/tax-worksheet/pdf', {
    method: 'POST',
    body: JSON.stringify(personId != null ? { year, person_id: personId } : { year }),
  })
}
