import { describe, expect, it } from 'vitest'
import type { InterviewStep, TaxInterview } from '../api/documents'
import { deferredGates, overview, progressOf, scopeLabel, stepAfter, stepBefore, stepKey, valueLabel, worthOf, itemsLabel } from './taxInterview'

const s = (question: string, value: InterviewStep['value'] = null, extra: Partial<InterviewStep> = {}): InterviewStep => ({
  block: question.split('.')[0]!,
  question,
  scope: 'return',
  gate: question.endsWith('.gate'),
  deferred: false,
  value,
  later: false,
  ...extra,
})

describe('stepAfter', () => {
  const steps = [s('a.eins', true), s('a.zwei'), s('b.gate', null, { later: true }), s('b.drei')]

  it('goes to the next open question behind the answered one', () => {
    expect(stepAfter(steps, 'a.eins|return')?.question).toBe('a.zwei')
  })

  it('passes questions put off for later', () => {
    expect(stepAfter(steps, 'a.zwei|return')?.question).toBe('b.drei')
  })

  it('goes back up to an open question when nothing behind is open', () => {
    expect(stepAfter(steps, 'b.drei|return')?.question).toBe('a.zwei')
  })

  it('is null when the walk is through', () => {
    expect(stepAfter([s('a.eins', true), s('b.gate', null, { later: true })], 'a.eins|return')).toBeNull()
  })
})

describe('stepBefore', () => {
  it('is the step in front, also when answered', () => {
    const steps = [s('a.eins', true), s('a.zwei')]
    expect(stepBefore(steps, 'a.zwei|return')?.question).toBe('a.eins')
    expect(stepBefore(steps, 'a.eins|return')).toBeNull()
  })
})

describe('valueLabel', () => {
  it('reads an answer as the user does', () => {
    expect(valueLabel({ key: 'q', label: 'q', kind: 'flag' }, false)).toBe('Nein')
    expect(valueLabel({ key: 'q', label: 'q', kind: 'choice', options: [{ value: 'zusammen', label: 'Zusammenveranlagung' }] }, 'zusammen')).toBe('Zusammenveranlagung')
    expect(valueLabel({ key: 'q', label: 'q', kind: 'amount' }, 123456)).toBe('1.234,56\u00a0€')
    expect(valueLabel({ key: 'q', label: 'q', kind: 'date' }, '2025-03-01')).toBe('01.03.2025')
    expect(valueLabel({ key: 'q', label: 'q', kind: 'count' }, null)).toBe('–')
    expect(valueLabel({ key: 'q', label: 'q', kind: 'items' }, 0)).toBe('keine')
  })

  it('counts the posts of a list and adds them up', () => {
    expect(itemsLabel([])).toBe('keine')
    expect(itemsLabel([{ cents: 1600 }])).toBe('1 Posten · 16,00\u00a0€')
    expect(itemsLabel([{ cents: 1600 }, { cents: 3990 }])).toBe('2 Posten · 55,90\u00a0€')
  })
})

const walk = (steps: InterviewStep[], persons = [{ scope: 'self', label: 'Du' }]): TaxInterview => ({
  year: 2025,
  persons,
  children: [{ scope: 'child:7', label: 'Kind Beispiel' }],
  blocks: [
    { key: 'a', number: 1, title: 'A', scope: 'return', gate: null, questions: [], evidenceKinds: [], anlagen: [] },
    { key: 'b', number: 2, title: 'B', scope: 'return', gate: { key: 'b.gate', label: 'B?', kind: 'flag' }, questions: [], evidenceKinds: [], anlagen: [] },
  ],
  answers: [],
  later: [],
  proposals: [],
  worth: [],
  steps,
  next: null,
})

describe('scopeLabel', () => {
  it('names a person only when there are two', () => {
    expect(scopeLabel(walk([]), 'self')).toBeNull()
    expect(scopeLabel(walk([], [{ scope: 'self', label: 'Person A' }, { scope: 'spouse', label: 'Person B' }]), 'spouse')).toBe('Person B')
    expect(scopeLabel(walk([]), 'child:7')).toBe('Kind Beispiel')
    expect(scopeLabel(walk([]), 'return')).toBeNull()
  })
})

describe('progress and overview', () => {
  const steps = [s('a.eins', true), s('a.zwei', null, { later: true }), s('b.gate', false, { deferred: true })]

  it('counts answered and put off', () => {
    expect(progressOf(steps)).toEqual({ answered: 2, total: 3, later: 1 })
  })

  it('marks a block whose gate said no as skipped', () => {
    const o = overview(walk(steps))
    expect(o.map((b) => b.state)).toEqual(['later', 'skipped'])
  })

  it('lists the gates of the closing list', () => {
    expect(deferredGates(steps).map(stepKey)).toEqual(['b.gate|return'])
  })
})

describe('worthOf', () => {
  it('finds the hint of a question and scope', () => {
    const steps: InterviewStep[] = [{ block: 'b', question: 'b.gate', scope: 'self', gate: true, deferred: false, value: null, later: false }]
    const w = { ...walk(steps), worth: [{ question: 'b.gate', scope: 'self', pays: false, reason: 'ausgeschöpft' }] }
    expect(worthOf(w, steps[0]!)?.reason).toBe('ausgeschöpft')
    expect(worthOf(w, { ...steps[0]!, scope: 'spouse' })).toBeUndefined()
  })
})
