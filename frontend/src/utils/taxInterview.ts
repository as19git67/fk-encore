/**
 * The walk of the guided tax return (documentation/plans/steuer-durchgang.md,
 * stage 2): which question comes next, how an answer reads, how far along
 * the walk is. The order itself comes from the server (`steps`).
 */

import type {
  InterviewBlock,
  InterviewProposal,
  InterviewWorth,
  InterviewQuestion,
  InterviewStep,
  InterviewValue,
  TaxInterview,
} from '../api/documents'
import { parseLocalDate } from './dateFormat'

export const stepKey = (s: { question: string; scope: string }): string => `${s.question}|${s.scope}`

export function blockOf(walk: TaxInterview, step: InterviewStep): InterviewBlock | undefined {
  return walk.blocks.find((b) => b.key === step.block)
}

export function questionOf(walk: TaxInterview, step: InterviewStep): InterviewQuestion | undefined {
  const block = blockOf(walk, step)
  if (!block) return undefined
  if (step.gate) return block.gate ?? undefined
  return block.questions.find((q) => q.key === step.question)
}

export function proposalOf(walk: TaxInterview, step: InterviewStep): InterviewProposal | undefined {
  const key = stepKey(step)
  return walk.proposals.find((p) => stepKey(p) === key)
}

/** Whether the question's block pays, as the app computes it from the year's values. */
export function worthOf(walk: TaxInterview, step: InterviewStep): InterviewWorth | undefined {
  const key = stepKey(step)
  return walk.worth?.find((w) => stepKey(w) === key)
}

const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })

/** An answer as the user reads it: "Ja", "verheiratet", "1.234,00 €", "01.03.2025". */
export function valueLabel(question: InterviewQuestion | undefined, value: InterviewValue | null): string {
  if (value === null) return '–'
  if (!question) return String(value)
  switch (question.kind) {
    case 'flag':
      return value === true ? 'Ja' : 'Nein'
    case 'choice':
      return question.options?.find((o) => o.value === value)?.label ?? String(value)
    case 'amount':
      return typeof value === 'number' ? euro.format(value / 100) : String(value)
    case 'count':
      return typeof value === 'number' ? value.toLocaleString('de-DE') : String(value)
    case 'date':
      return typeof value === 'string' ? parseLocalDate(value).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : String(value)
    case 'items':
      return typeof value === 'number' ? (value === 0 ? 'keine' : euro.format(value / 100)) : String(value)
  }
}

/** "2 Posten · 55,90 €" for the overview, "keine" for an empty list. */
export function itemsLabel(items: readonly { cents: number }[]): string {
  if (!items.length) return 'keine'
  const sum = items.reduce((s, i) => s + i.cents, 0)
  return `${items.length === 1 ? '1 Posten' : `${items.length} Posten`} · ${euro.format(sum / 100)}`
}

/** Whom the question is about, or null when it is about the whole return of one person. */
export function scopeLabel(walk: TaxInterview, scope: string): string | null {
  if (scope === 'return') return null
  if (scope.startsWith('child:')) return walk.children.find((c) => c.scope === scope)?.label ?? 'Kind'
  // A single person needs no "für Sie" on every question.
  if (walk.persons.length < 2) return null
  return walk.persons.find((p) => p.scope === scope)?.label ?? null
}

/** Open: no answer and not put off. */
const isOpen = (s: InterviewStep) => s.value === null && !s.later

/**
 * Where the walk goes after `after` was answered: the next open question
 * behind it, else the first open one anywhere (an answer may have brought a
 * block back further up), else null — the walk is through.
 */
export function stepAfter(steps: readonly InterviewStep[], after: string | null): InterviewStep | null {
  const at = after === null ? -1 : steps.findIndex((s) => stepKey(s) === after)
  if (at >= 0) {
    const behind = steps.slice(at + 1).find(isOpen)
    if (behind) return behind
  }
  return steps.find(isOpen) ?? null
}

/** The step before `key` in the walk, to go back to; null at the start. */
export function stepBefore(steps: readonly InterviewStep[], key: string): InterviewStep | null {
  const at = steps.findIndex((s) => stepKey(s) === key)
  return at > 0 ? steps[at - 1]! : null
}

/** The gates asked together at the end (decision 2): one screen, one list. */
export function deferredGates(steps: readonly InterviewStep[]): InterviewStep[] {
  return steps.filter((s) => s.deferred)
}

export interface WalkProgress {
  answered: number
  total: number
  later: number
}

export function progressOf(steps: readonly InterviewStep[]): WalkProgress {
  return {
    answered: steps.filter((s) => s.value !== null).length,
    total: steps.length,
    later: steps.filter((s) => s.value === null && s.later).length,
  }
}

export interface BlockOverview {
  block: InterviewBlock
  /** `skipped`: the gate said "nein" for everyone; `done`: nothing open; `open`: questions without an answer. */
  state: 'skipped' | 'done' | 'open' | 'later'
  steps: InterviewStep[]
}

/** The blocks with their questions, for the list "Alle Fragen". Deferred gates count under their own block. */
export function overview(walk: TaxInterview): BlockOverview[] {
  return walk.blocks.map((block) => {
    const steps = walk.steps.filter((s) => s.block === block.key)
    const gates = steps.filter((s) => s.gate)
    let state: BlockOverview['state']
    if (gates.length && gates.every((g) => g.value === false)) state = 'skipped'
    else if (steps.some(isOpen)) state = 'open'
    else if (steps.some((s) => s.later)) state = 'later'
    else state = 'done'
    return { block, state, steps }
  })
}
