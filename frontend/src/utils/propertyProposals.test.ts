import { describe, expect, it } from 'vitest'
import type { PropertyProposal } from '../api/documents'
import { choicesOf, firstAnswer, proposalsLabel, proposalValue, walkLabel } from './propertyProposals'

const p = (field: PropertyProposal['field'], values: string[], suggested: string | null): PropertyProposal => ({
  field, suggested, options: values.map((value) => ({ value, sources: [], note: null })),
})

describe('propertyProposals', () => {
  it('stores chosen values, remembers refused ones, leaves the rest open', () => {
    const list = [p('street', ['Beispielstraße 1'], 'Beispielstraße 1'), p('completed_year', ['1990', '1991'], null), p('postal_city', ['12345 Musterstadt'], '12345 Musterstadt')]
    const answers = { street: firstAnswer(list[0]!), completed_year: firstAnswer(list[1]!), postal_city: { kind: 'none' as const } }
    expect(choicesOf(list, answers)).toEqual({
      accept: [{ field: 'street', value: 'Beispielstraße 1' }],
      dismiss: [{ field: 'postal_city', value: '12345 Musterstadt' }],
    })
  })

  it('shows values the way a person writes them', () => {
    expect(proposalValue('acquired_on', '2010-04-15')).toBe('15.04.2010')
    expect(proposalValue('afa_rate_bp', '250')).toBe('2,5 %')
    expect(proposalValue('booking_tags', '["Miete","Objekt A"]')).toBe('Miete + Objekt A')
  })

  it('words the bar', () => {
    const one = { property_id: 1, name: 'Wohnung', proposals: [p('street', ['Beispielstraße 1'], null)], addresses: [], picked_address: null, read: null, gaps: [], unassigned: [], notes: [] }
    expect(proposalsLabel([])).toBeNull()
    expect(proposalsLabel([one])).toBe('1 Objektangabe vorgeschlagen')
    expect(walkLabel(1, 0)).toBe('Beleg ansehen')
    expect(walkLabel(0, 1)).toBe('Objekt ansehen')
    expect(walkLabel(3, 1)).toBe('3 Belege und 1 Objekt durchgehen')
  })
})
