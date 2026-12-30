import { describe, expect, it } from 'vitest'
import { taxDocumentOpen } from './taxDocumentOpen'

const click = (over: Partial<MouseEvent> = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over })

describe('taxDocumentOpen', () => {
  it('opens a Beleg in the Beleg dialog for whoever may edit', () => {
    expect(taxDocumentOpen(click(), true)).toBe('beleg')
  })
  it('shows the preview without the right to edit', () => {
    expect(taxDocumentOpen(click(), false)).toBe('preview')
  })
  it('shows the preview for a document that is no Beleg of the year', () => {
    expect(taxDocumentOpen(click(), true, false)).toBe('preview')
  })
  it('opens a new tab with a modifier or the middle button', () => {
    for (const over of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(taxDocumentOpen(click(over), true)).toBe('tab')
      expect(taxDocumentOpen(click(over), false)).toBe('tab')
    }
  })
  it('reads a key press without a button as a plain click', () => {
    expect(taxDocumentOpen({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBe('beleg')
  })
})
