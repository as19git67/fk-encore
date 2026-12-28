/**
 * The "Noch offen" bar of the tax page (documentation/plans/steuer-ablauf.md,
 * stage 2): what is open in a year, in words, and the order the walk goes.
 */

import type { TaxOpenResponse } from '../api/documents'
import type { PaymentProofGaps } from '../api/finance'

export interface OpenPart {
  key: 'uncertain' | 'no_kind' | 'unchecked' | 'missing' | 'payment'
  label: string
}

/** One Beleg of the walk and why it is in it. */
export interface OpenEntry {
  documentId: number
  reasons: OpenPart['key'][]
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Belege still open, in the order of the list the user sees, then any the
 * list does not show (filtered away). A payment counts only where the law
 * asks for it on an account (`payment = required`).
 */
export function openWalk(
  open: TaxOpenResponse | null,
  payments: PaymentProofGaps | null,
  listed: readonly number[],
): OpenEntry[] {
  const reasons = new Map<number, OpenPart['key'][]>()
  const add = (id: number, r: OpenPart['key']) => reasons.set(id, [...(reasons.get(id) ?? []), r])
  for (const d of open?.documents ?? []) {
    if (d.uncertain) add(d.document_id, 'uncertain')
    if (d.no_kind) add(d.document_id, 'no_kind')
    if (d.unchecked) add(d.document_id, 'unchecked')
    if (d.missing) add(d.document_id, 'missing')
  }
  for (const d of payments?.documents ?? []) {
    if (d.payment === 'required') add(d.document_id, 'payment')
  }
  const rank = new Map(listed.map((id, i) => [id, i]))
  return [...reasons.entries()]
    .map(([documentId, r]) => ({ documentId, reasons: r }))
    .sort((a, b) => (rank.get(a.documentId) ?? Infinity) - (rank.get(b.documentId) ?? Infinity))
}

/** The bar's parts, each with its count; empty when nothing is open. */
export function openParts(open: TaxOpenResponse | null, payments: PaymentProofGaps | null): OpenPart[] {
  const c = open?.counts
  const paymentsOpen = (payments?.documents ?? []).filter((d) => d.payment === 'required').length
  const parts: OpenPart[] = []
  if (c?.unchecked) parts.push({ key: 'unchecked', label: plural(c.unchecked, 'Wert ungeprüft', 'Werte ungeprüft') })
  if (c?.missing) parts.push({ key: 'missing', label: plural(c.missing, 'Wert nicht gefunden', 'Werte nicht gefunden') })
  if (c?.uncertain) parts.push({ key: 'uncertain', label: plural(c.uncertain, 'Beleg unsicher eingeordnet', 'Belege unsicher eingeordnet') })
  if (c?.no_kind) parts.push({ key: 'no_kind', label: plural(c.no_kind, 'Beleg ohne Belegart', 'Belege ohne Belegart') })
  if (paymentsOpen) parts.push({ key: 'payment', label: plural(paymentsOpen, 'Zahlung fehlt', 'Zahlungen fehlen') })
  return parts
}

/** Short words for the card of a Beleg in the walk. */
export const REASON_LABEL: Record<OpenPart['key'], string> = {
  uncertain: 'unsicher',
  no_kind: 'Belegart fehlt',
  unchecked: 'Werte prüfen',
  missing: 'Wert fehlt',
  payment: 'Zahlung fehlt',
}
