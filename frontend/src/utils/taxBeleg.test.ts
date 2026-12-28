import { describe, expect, it } from 'vitest'
import { formatBelegMonth, isOpenField, parseBelegMonth } from './taxBeleg'

const value = (status: 'read' | 'rejected' | 'confirmed' | 'corrected') => ({
  value: { id: 1, value: 100, status, printed: null, quote: null, page: null, note: null },
})

describe('isOpenField', () => {
  it('counts read and rejected values as open, nothing read and checked values not', () => {
    expect(isOpenField(value('read'))).toBe(true)
    expect(isOpenField(value('rejected'))).toBe(true)
    expect(isOpenField(value('confirmed'))).toBe(false)
    expect(isOpenField(value('corrected'))).toBe(false)
    expect(isOpenField({ value: null })).toBe(false)
  })
})

describe('months', () => {
  it('reads the usual ways of writing a month and refuses the rest', () => {
    expect(parseBelegMonth('03.2026')).toBe(202603)
    expect(parseBelegMonth('3/2026')).toBe(202603)
    expect(parseBelegMonth('12-2025')).toBe(202512)
    expect(parseBelegMonth('012026')).toBe(202601)
    expect(parseBelegMonth('13.2026')).toBeNull()
    expect(parseBelegMonth('März 2026')).toBeNull()
    expect(parseBelegMonth('2026')).toBeNull()
  })

  it('writes a month the way it is typed', () => {
    expect(formatBelegMonth(202603)).toBe('03.2026')
    expect(parseBelegMonth(formatBelegMonth(202511))).toBe(202511)
  })
})
