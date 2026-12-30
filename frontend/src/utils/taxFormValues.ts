/**
 * Arranging the values by form field for the Ausfüllhilfe
 * (documentation/plans/steuer-ausfuellhilfe.md, stage 3): Anlage → owner →
 * fields in the order of the form, and the words for a value's state.
 */
import type { TaxFormContribution, TaxFormValue, TaxValuePartOf, TaxValueStatus } from '../api/assistant'

export interface TaxFormGroup {
  /** Anlage and owner, unique within the worksheet. */
  id: string
  anlage: string
  owner: string
  values: TaxFormValue[]
}

/** Groups in the order the values come (the catalogue's order), one per Anlage and owner. */
export function groupFormValues(values: readonly TaxFormValue[]): TaxFormGroup[] {
  const groups = new Map<string, TaxFormGroup>()
  for (const v of values) {
    const id = `${v.anlage}|${v.owner}`
    const group = groups.get(id) ?? { id, anlage: v.anlage_name, owner: v.owner_label, values: [] }
    group.values.push(v)
    groups.set(id, group)
  }
  return [...groups.values()]
}

export const TAX_VALUE_STATUS_LABEL: Record<TaxValueStatus, string> = {
  read: 'ausgelesen, ungeprüft',
  confirmed: 'bestätigt',
  corrected: 'korrigiert',
  rejected: 'nicht belegt',
}

/** The label of a contribution: the check's acceptance where it holds, else its status. */
export function contributionLabel(c: Pick<TaxFormContribution, 'status' | 'app_check'>): string {
  return c.status === 'read' && c.app_check?.accepted ? APP_CHECKED_LABEL : TAX_VALUE_STATUS_LABEL[c.status]
}

export function contributionSeverity(c: Pick<TaxFormContribution, 'status' | 'app_check'>): 'warn' | 'success' | 'info' | 'danger' | 'secondary' {
  return c.status === 'read' && c.app_check?.accepted ? 'secondary' : taxValueSeverity(c.status)
}

/** Separate from "bestätigt": the user's own word stays the user's. */
export const APP_CHECKED_LABEL = 'von der App geprüft'

/** The form value rests on at least one value only the app checked: the worksheet marks it. */
export const restsOnApp = (v: Pick<TaxFormValue, 'app_checked'>): boolean => (v.app_checked ?? 0) > 0

export function taxValueSeverity(status: TaxValueStatus): 'warn' | 'success' | 'info' | 'danger' {
  if (status === 'confirmed') return 'success'
  if (status === 'corrected') return 'info'
  if (status === 'rejected') return 'danger'
  return 'warn'
}

/** Euro as typed in the correction field → whole cents; null for anything that is not an amount. */
export function eurosToCents(euros: number | null | undefined): number | null {
  if (euros === null || euros === undefined || !Number.isFinite(euros) || euros < 0) return null
  return Math.round(euros * 100)
}

/**
 * A value to check against its Beleg in the check dialog: a contribution to
 * a form value, or a value the worksheet skipped.
 */
export interface TaxValueCheckItem {
  value_id: number
  document_id: number
  /** The field of the Beleg's kind, for opening the whole Beleg on it. */
  field_key?: string
  document_title: string
  evidence_kind_name: string
  field_label: string
  /** What exactly is meant, where the document's wording can mislead. */
  field_help: string | null
  /** The value of the same document this one is contained in ("davon"). */
  part_of: TaxValuePartOf | null
  value_cents: number
  printed: string | null
  quote: string | null
  page: number | null
  status: TaxValueStatus
  /** Set when the amount is not printed on the Beleg (a sum of bookings). */
  basis: string | null
  /** What the reading or its plausibility check had to say. */
  note: string | null
}

/**
 * The part was read with the amount of the whole although it has a line of
 * its own: likely the wrong line.
 */
export function readAsWhole(item: Pick<TaxValueCheckItem, 'part_of' | 'value_cents' | 'status'>): boolean {
  return item.status === 'read' && item.part_of?.own_line === true
    && item.value_cents > 0 && item.part_of.cents === item.value_cents
}

/** The values still to check, in the order the worksheet shows them. */
export function openCheckItems(values: readonly TaxFormValue[]): TaxValueCheckItem[] {
  const out: TaxValueCheckItem[] = []
  for (const g of groupFormValues(values)) {
    for (const v of g.values) {
      // A value the check accepted goes through without a question.
      for (const c of v.contributions) if (c.status === 'read' && !c.app_check?.accepted) out.push(c)
    }
  }
  return out
}

/**
 * The value to check after `currentId`: the next one in the order before the
 * save that is still open now, else the first still open before it.
 */
export function nextOpenItem(
  before: readonly TaxValueCheckItem[],
  currentId: number,
  now: readonly TaxValueCheckItem[],
): TaxValueCheckItem | null {
  const open = new Map(now.map((i) => [i.value_id, i]))
  const at = before.findIndex((i) => i.value_id === currentId)
  const order = at < 0 ? before : [...before.slice(at + 1), ...before.slice(0, at)]
  for (const i of order) {
    const item = open.get(i.value_id)
    if (item && item.value_id !== currentId) return item
  }
  return now.find((i) => i.value_id !== currentId) ?? null
}
