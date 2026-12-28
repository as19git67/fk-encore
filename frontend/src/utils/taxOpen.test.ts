import { describe, expect, it } from 'vitest'
import type { TaxOpenResponse } from '../api/documents'
import type { PaymentProofGaps } from '../api/finance'
import { openParts, openWalk } from './taxOpen'

const open: TaxOpenResponse = {
  year: 2025,
  documents: [
    { document_id: 3, title: 'C', confidence: 0.5, uncertain: true, no_kind: false, unchecked: 0, missing: 0 },
    { document_id: 1, title: 'A', confidence: 0.9, uncertain: false, no_kind: false, unchecked: 2, missing: 1 },
  ],
  counts: { uncertain: 1, no_kind: 0, unchecked: 2, missing: 1 },
}

const gap = (id: number, payment: 'required' | 'useful') => ({
  document_id: id, title: 'x', evidence_kind_name: null, payment, paid_cents: 0, expected_cents: null, hints: [], suggestions: [],
})
const payments = { year: 2025, documents_total: 2, documents_ok: 0, documents: [gap(2, 'required'), gap(4, 'useful')], covered: [], bookings: [], unread: 0 } as PaymentProofGaps

describe('openWalk', () => {
  it('walks the open Belege in the order of the list, a required payment included', () => {
    const walk = openWalk(open, payments, [1, 2, 3])
    expect(walk.map((e) => e.documentId)).toEqual([1, 2, 3])
    expect(walk[0]!.reasons).toEqual(['unchecked', 'missing'])
    expect(walk[1]!.reasons).toEqual(['payment'])
  })

  it('puts Belege the list does not show at the end', () => {
    expect(openWalk(open, null, [3]).map((e) => e.documentId)).toEqual([3, 1])
  })
})

describe('openParts', () => {
  it('names each kind of open item with its count, payments only where required', () => {
    expect(openParts(open, payments).map((p) => p.label)).toEqual([
      '2 Werte ungeprüft', '1 Wert nicht gefunden', '1 Beleg unsicher eingeordnet', '1 Zahlung fehlt',
    ])
  })

  it('is empty when nothing is open', () => {
    expect(openParts({ ...open, documents: [], counts: { uncertain: 0, no_kind: 0, unchecked: 0, missing: 0 } }, null)).toEqual([])
  })
})
