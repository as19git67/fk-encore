/**
 * How a document opens on the tax page, the same in every view
 * (documentation/plans/steuer-ablauf.md, stage 5):
 *
 * - a plain click on a Beleg of the year opens the Beleg dialog, where kind,
 *   year, person, values and payment are fixed — for whoever may edit;
 * - without that right, and for a document that is no Beleg of the year
 *   (last year's, the stored Ausfüllhilfe), the quick preview;
 * - Ctrl/Cmd, Shift, Alt or the middle button open the document page in a
 *   new tab, so the page the user works on stays where it is.
 */
export type TaxDocumentOpen = 'beleg' | 'preview' | 'tab'

export interface OpenClick {
  button?: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export function taxDocumentOpen(event: OpenClick, canEdit: boolean, isBeleg = true): TaxDocumentOpen {
  if ((event.button ?? 0) !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return 'tab'
  return canEdit && isBeleg ? 'beleg' : 'preview'
}
