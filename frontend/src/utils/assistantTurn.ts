/**
 * What a running assistant turn looks like on screen, built from the stream's
 * events (#1528). Pure, so the page and its test share one reading of them.
 *
 * Text belongs to the round it arrives in: the model may write a sentence
 * before it calls tools, so a `tool_start` begins the answer afresh, and
 * `done` carries the final answer either way. What was on screen before
 * stays there as a draft: a sentence before a tool call, or an answer the
 * server withdrew to check it once more. Text the user has read never
 * vanishes without a word (it did, and that was confusing).
 */

import type { ResultBlock, StreamEvent } from '../api/assistant'

export interface TurnStep {
  tool: string
  label: string
  done: boolean
  rowCount?: number
  error?: string
}

/** Text of an earlier round that is no longer the answer. */
export interface TurnDraft {
  text: string
  /** The server withdrew it (a claim without data behind it, an open plan step). */
  withdrawn: boolean
}

export interface LiveTurn {
  text: string
  /** What was written before the current round, oldest first. */
  drafts: TurnDraft[]
  steps: TurnStep[]
  blocks: ResultBlock[]
  finished: boolean
  error?: string
}

export function emptyTurn(): LiveTurn {
  return { text: '', drafts: [], steps: [], blocks: [], finished: false }
}

const TOOL_LABELS: Record<string, string> = {
  list_accounts: 'Konten ansehen',
  list_transactions: 'Buchungen durchsuchen',
  transaction_totals: 'Summen berechnen',
  calculate: 'Rechnen',
  upcoming_payments: 'Erwartete Zahlungen vorausberechnen',
  list_categories: 'Kategorien ansehen',
  search_documents: 'Dokumente durchsuchen',
  get_document_summary: 'Dokument lesen',
  list_photos: 'Fotos durchsuchen',
  search_photos: 'Fotos nach Inhalt suchen',
  list_recaps: 'Rückblicke ansehen',
  list_albums: 'Alben ansehen',
  list_persons: 'Personen ansehen',
  list_meters: 'Zähler ansehen',
  latest_readings: 'Zählerstände lesen',
  consumption_report: 'Verbrauch berechnen',
  list_home_systems: 'Anlagen ansehen',
  home_system_detail: 'Anlage lesen',
  find_home_part: 'Ersatzteile suchen',
  add_home_note: 'Notiz vorschlagen',
  record_meter_reading: 'Messwert vorschlagen',
  adjust_part_stock: 'Bestand vorschlagen',
  list_trip_plans: 'Reisepläne ansehen',
  create_album: 'Album vorschlagen',
  add_photos_to_album: 'Fotos für ein Album vorschlagen',
  set_photo_favorite: 'Favoriten vorschlagen',
  create_photo_collage: 'Collage vorschlagen',
  create_document_follow_up: 'Wiedervorlage vorschlagen',
  tag_transactions: 'Tags vorschlagen',
  find_text_in_document: 'In Dokumenten suchen',
  create_collection: 'Sammelmappe vorschlagen',
  build_collection_pdf: 'PDF vorschlagen',
  transaction_report: 'Bericht vorschlagen',
  create_transaction_folder: 'Regel-Sammelmappe vorschlagen',
}

/** What the user reads while a tool runs. */
export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool.replace(/_/g, ' ')
}

/** The current text kept as a draft before the next round begins. */
function keepDraft(turn: LiveTurn, withdrawn: boolean): TurnDraft[] {
  return turn.text.trim() ? [...turn.drafts, { text: turn.text.trim(), withdrawn }] : turn.drafts
}

export function applyEvent(turn: LiveTurn, event: StreamEvent): LiveTurn {
  if (turn.finished) return turn
  switch (event.type) {
    case 'token':
      return { ...turn, text: turn.text + (event.text ?? '') }
    // The server withdrew an answer that stated data without a tool behind it.
    case 'retract':
      return { ...turn, text: '', drafts: keepDraft(turn, true) }
    case 'tool_start': {
      const tool = event.tool ?? 'tool'
      return { ...turn, text: '', drafts: keepDraft(turn, false), steps: [...turn.steps, { tool, label: toolLabel(tool), done: false }] }
    }
    case 'tool_result': {
      let closed = false
      const steps = turn.steps.map((s) => {
        if (closed || s.done || s.tool !== event.tool) return s
        closed = true
        return { ...s, done: true, rowCount: event.row_count, error: event.error }
      })
      return { ...turn, steps, blocks: event.block ? [...turn.blocks, event.block] : turn.blocks }
    }
    case 'done':
      return {
        ...turn,
        text: event.answer ?? turn.text,
        blocks: event.blocks ?? turn.blocks,
        steps: turn.steps.map((s) => ({ ...s, done: true })),
        finished: true,
      }
    case 'error':
      return { ...turn, finished: true, error: event.message ?? 'Unbekannter Fehler' }
    case 'cancelled':
      return { ...turn, finished: true }
    default:
      return turn
  }
}

/** First questions on an empty page, one per module the user has. */
export function suggestedQuestions(has: (permission: string) => boolean): string[] {
  const out: string[] = []
  if (has('finance.view')) out.push('Welche Lastschriften muss ich in diesem Monat noch erwarten?')
  if (has('documents.view')) out.push('Welche Versicherungsunterlagen habe ich letztes Jahr bekommen?')
  if (has('photos.view')) out.push('Welche Urlaubsreisen haben wir letztes Jahr gemacht?')
  if (has('meters.view')) out.push('Wie viel Strom haben wir letztes Jahr verbraucht?')
  return out
}
