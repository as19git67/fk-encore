import { describe, expect, it } from 'vitest'
import type { TaxFormValue } from '../api/assistant'
import type { TaxFormContribution } from '../api/assistant'
import {
  APP_CHECKED_LABEL,
  contributionLabel,
  contributionSeverity,
  eurosToCents,
  groupFormValues,
  nextOpenItem,
  openCheckItems,
  readAsWhole,
  restsOnApp,
  TAX_VALUE_STATUS_LABEL,
  taxValueSeverity,
} from './taxFormValues'

const value = (key: string, anlage: string, owner: string): TaxFormValue => ({
  key,
  anlage,
  anlage_name: `Anlage ${anlage}`,
  label: key,
  owner,
  owner_label: owner === 'self' ? 'Person A (Sie)' : 'Person B (Ehegatte)',
  line: 1,
  kennzahl: '100',
  place: 'Zeile 1 · Kz 100',
  checked: true,
  source: 'Beispiel',
  form_note: null,
  prefilled: false,
  unit: 'cents',
  cents: 100,
  contributions: [],
  notes: [],
  open: 0,
  previous_cents: null,
})

describe('groupFormValues', () => {
  it('groups by Anlage and owner in the order of the form', () => {
    const groups = groupFormValues([
      value('n.a', 'n', 'self'),
      value('n.b', 'n', 'self'),
      value('n.a', 'n', 'spouse'),
      value('v.a', 'vorsorge', 'self'),
    ])
    expect(groups.map((g) => [g.anlage, g.owner, g.values.map((v) => v.key)])).toEqual([
      ['Anlage n', 'Person A (Sie)', ['n.a', 'n.b']],
      ['Anlage n', 'Person B (Ehegatte)', ['n.a']],
      ['Anlage vorsorge', 'Person A (Sie)', ['v.a']],
    ])
  })
})

describe('value states', () => {
  it('names every state and marks the unchecked one', () => {
    expect(TAX_VALUE_STATUS_LABEL.read).toBe('ausgelesen, ungeprüft')
    expect(taxValueSeverity('read')).toBe('warn')
    expect(taxValueSeverity('confirmed')).toBe('success')
    expect(taxValueSeverity('rejected')).toBe('danger')
  })
})

describe('eurosToCents', () => {
  it('turns typed euros into whole cents and refuses what is no amount', () => {
    expect(eurosToCents(1234.56)).toBe(123456)
    expect(eurosToCents(0.1 + 0.2)).toBe(30)
    expect(eurosToCents(0)).toBe(0)
    expect(eurosToCents(null)).toBeNull()
    expect(eurosToCents(-1)).toBeNull()
    expect(eurosToCents(Number.NaN)).toBeNull()
  })
})

const contribution = (value_id: number, status: TaxFormContribution['status']): TaxFormContribution => ({
  value_id,
  document_id: value_id * 10,
  field_key: 'betrag',
  document_title: `Beleg ${value_id}`,
  evidence_kind: 'beispiel',
  evidence_kind_name: 'Beispielbeleg',
  field_label: 'Betrag',
  cents: 1000,
  value_cents: 1000,
  printed: '10,00',
  quote: null,
  page: 1,
  status,
  note: null,
  basis: null,
})

describe('openCheckItems', () => {
  it('lists the unchecked contributions in the order of the worksheet', () => {
    const a = { ...value('n.a', 'n', 'self'), contributions: [contribution(1, 'read'), contribution(2, 'confirmed')] }
    const b = { ...value('k.a', 'k', 'self'), contributions: [contribution(3, 'read')] }
    const c = { ...value('n.b', 'n', 'self'), contributions: [contribution(4, 'read')] }
    // n.b belongs to the first group (Anlage n), so it comes before Anlage k.
    expect(openCheckItems([a, b, c]).map((i) => i.value_id)).toEqual([1, 4, 3])
  })

  it('leaves out what the check after the walk let through', () => {
    const a = {
      ...value('n.a', 'n', 'self'),
      contributions: [
        { ...contribution(1, 'read'), app_check: { accepted: true, findings: [] } },
        { ...contribution(2, 'read'), app_check: { accepted: false, findings: ['Person nicht zugeordnet.'] } },
      ],
    }
    expect(openCheckItems([a]).map((i) => i.value_id)).toEqual([2])
  })
})

describe('the check after the walk', () => {
  it('labels an accepted value apart from the user\'s own confirmation', () => {
    const accepted = { status: 'read' as const, app_check: { accepted: true, findings: [] } }
    expect(contributionLabel(accepted)).toBe(APP_CHECKED_LABEL)
    expect(contributionLabel(accepted)).not.toBe(TAX_VALUE_STATUS_LABEL.confirmed)
    expect(contributionSeverity(accepted)).toBe('secondary')
    expect(contributionLabel({ status: 'read', app_check: { accepted: false, findings: [] } })).toBe(TAX_VALUE_STATUS_LABEL.read)
    // The user's word wins over a stored acceptance.
    expect(contributionLabel({ status: 'confirmed', app_check: { accepted: true, findings: [] } })).toBe(TAX_VALUE_STATUS_LABEL.confirmed)
  })

  it('marks a form value that rests on a value only the app checked', () => {
    expect(restsOnApp({ app_checked: 1 })).toBe(true)
    expect(restsOnApp({ app_checked: 0 })).toBe(false)
    expect(restsOnApp({})).toBe(false)
  })
})

describe('nextOpenItem', () => {
  const item = (id: number) => contribution(id, 'read')

  it('takes the next value after the current one that is still open', () => {
    const before = [item(1), item(2), item(3)]
    expect(nextOpenItem(before, 1, [item(2), item(3)])?.value_id).toBe(2)
  })

  it('skips values checked meanwhile and wraps around to the start', () => {
    const before = [item(1), item(2), item(3)]
    expect(nextOpenItem(before, 2, [item(1)])?.value_id).toBe(1)
  })

  it('is null when nothing is open any more', () => {
    expect(nextOpenItem([item(1)], 1, [])).toBeNull()
  })

  it('never returns the value just saved, even if it stayed open', () => {
    expect(nextOpenItem([item(1), item(2)], 1, [item(1)])).toBeNull()
  })
})

describe('readAsWhole', () => {
  const part = { label: 'Höhe der Kapitalerträge', cents: 150000, own_line: true }

  it('flags an unchecked part that carries the amount of its whole', () => {
    expect(readAsWhole({ status: 'read', value_cents: 150000, part_of: part })).toBe(true)
    expect(readAsWhole({ status: 'read', value_cents: 30000, part_of: part })).toBe(false)
    expect(readAsWhole({ status: 'confirmed', value_cents: 150000, part_of: part })).toBe(false)
    expect(readAsWhole({ status: 'read', value_cents: 0, part_of: { ...part, cents: 0 } })).toBe(false)
  })

  it('leaves an invoice for labour alone unflagged', () => {
    expect(readAsWhole({ status: 'read', value_cents: 150000, part_of: { ...part, own_line: false } })).toBe(false)
    expect(readAsWhole({ status: 'read', value_cents: 150000, part_of: null })).toBe(false)
  })
})
