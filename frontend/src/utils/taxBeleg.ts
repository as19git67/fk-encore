/**
 * Small rules of the Beleg dialog (`components/documents/TaxBelegDialog.vue`):
 * which values are still open, and months as the user reads and types them.
 */
import type { BelegField } from '../api/documents'

/**
 * A value still to look at: read and not yet confirmed, or read and rejected
 * by the checks. A field nothing was read for is not open — many are
 * optional (material, an end month) — it can still be stated.
 */
export function isOpenField(f: Pick<BelegField, 'value'>): boolean {
  return f.value?.status === 'read' || f.value?.status === 'rejected'
}

/** `yyyymm` as "MM.JJJJ". */
export function formatBelegMonth(key: number): string {
  const month = key % 100
  return `${String(month).padStart(2, '0')}.${Math.floor(key / 100)}`
}

/** "3.2026", "03/2026", "03-2026" or "032026" as `yyyymm`; null when it is no month. */
export function parseBelegMonth(text: string): number | null {
  const m = /^\s*(\d{1,2})\s*[./-]?\s*(\d{4})\s*$/.exec(text)
  if (!m) return null
  const month = Number(m[1])
  const year = Number(m[2])
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null
  return year * 100 + month
}
