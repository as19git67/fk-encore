/**
 * A spot to mark on a page of the in-app PDF viewer, in 0..1 page
 * coordinates with the origin top left — the rectangles
 * `GET /documents/:id/text-boxes` answers.
 */
export interface PdfHighlight {
  /** 1-based. */
  page: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * The search for an amount in cents, as the text-box search reads it: any
 * printed form of the same value matches ("1.234,50", "1234,50 €", …).
 */
export function amountQuery(cents: number): string {
  return (cents / 100).toFixed(2)
}

/**
 * The marks worth showing for a value read on `page`: the ones on that page
 * when it has any (the same amount printed elsewhere is usually a different
 * line), otherwise all of them.
 */
export function marksForPage(boxes: readonly PdfHighlight[], page: number | null): PdfHighlight[] {
  if (page !== null) {
    const onPage = boxes.filter((b) => b.page === page)
    if (onPage.length) return onPage
  }
  return [...boxes]
}
