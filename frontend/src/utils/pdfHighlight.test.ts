import { describe, expect, it } from 'vitest'
import { amountQuery, marksForPage } from './pdfHighlight'

describe('amountQuery', () => {
  it('writes cents as an amount the text-box search reads', () => {
    expect(amountQuery(123450)).toBe('1234.50')
    expect(amountQuery(5)).toBe('0.05')
  })
})

describe('marksForPage', () => {
  const box = (page: number) => ({ page, x: 0.1, y: 0.2, w: 0.1, h: 0.02 })

  it('keeps the marks on the page the value was read from', () => {
    expect(marksForPage([box(1), box(2), box(2)], 2)).toEqual([box(2), box(2)])
  })

  it('keeps all marks when that page has none or no page is known', () => {
    expect(marksForPage([box(1), box(3)], 2)).toHaveLength(2)
    expect(marksForPage([box(1)], null)).toHaveLength(1)
  })
})
