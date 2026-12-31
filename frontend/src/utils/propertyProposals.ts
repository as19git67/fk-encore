/** Proposals for a rented property's details, in words (steuer-vermietung, stage 4). */

import type { PropertyProposal, PropertyProposalField, PropertyProposals, ProposalChoice } from '../api/documents'
import { formatCurrency } from './financeFormat'
import { parseLocalDate } from './dateFormat'

export const PROPOSAL_LABEL: Record<PropertyProposalField, string> = {
  street: 'Straße, Hausnummer',
  postal_city: 'PLZ, Ort',
  acquired_on: 'Angeschafft oder fertiggestellt am',
  completed_year: 'Baujahr',
  building_cost_cents: 'Anschaffungskosten des Gebäudes',
  afa_rate_bp: 'AfA-Satz',
  rent_cold_cents: 'Kaltmiete im Monat',
  rent_utilities_cents: 'Nebenkosten-Vorauszahlung im Monat',
  booking_tags: 'Tags der Mieteingänge',
  relatives: 'An Angehörige vermietet',
}

/** "A", or "A + B" where a booking needs both. */
export const tagText = (tags: readonly string[]): string => tags.join(' + ')

export function proposalValue(field: PropertyProposalField, value: string): string {
  switch (field) {
    case 'acquired_on':
      return parseLocalDate(value).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })
    case 'building_cost_cents':
    case 'rent_cold_cents':
    case 'rent_utilities_cents':
      return formatCurrency(Number(value) / 100)
    case 'afa_rate_bp':
      return `${(Number(value) / 100).toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`
    case 'booking_tags':
      return tagText(JSON.parse(value) as string[])
    case 'relatives':
      return 'Ja'
    default:
      return value
  }
}

/** A field is left open, turned down, or takes one of its options. */
export type Answer = { kind: 'open' } | { kind: 'none' } | { kind: 'take'; value: string }

export const firstAnswer = (p: PropertyProposal): Answer =>
  p.suggested === null ? { kind: 'open' } : { kind: 'take', value: p.suggested }

/** What goes to the server: "none" turns every option of the field down, an open field stays open. */
export function choicesOf(proposals: readonly PropertyProposal[], answers: Readonly<Record<string, Answer>>): { accept: ProposalChoice[]; dismiss: ProposalChoice[] } {
  const accept: ProposalChoice[] = []
  const dismiss: ProposalChoice[] = []
  for (const p of proposals) {
    const a = answers[p.field]
    if (a?.kind === 'take') accept.push({ field: p.field, value: a.value })
    else if (a?.kind === 'none') dismiss.push(...p.options.map((o) => ({ field: p.field, value: o.value })))
  }
  return { accept, dismiss }
}

/** Properties with something to decide. */
export const openProperties = (list: readonly PropertyProposals[]): PropertyProposals[] =>
  list.filter((p) => p.proposals.length > 0 || p.addresses.length > 0)

export function proposalsLabel(list: readonly PropertyProposals[]): string | null {
  const n = list.reduce((s, p) => s + p.proposals.length + (p.addresses.length ? 1 : 0), 0)
  return n === 0 ? null : n === 1 ? '1 Objektangabe vorgeschlagen' : `${n} Objektangaben vorgeschlagen`
}

/** The button of the "Noch offen" bar. */
export function walkLabel(belege: number, objects: number): string {
  const b = belege === 1 ? '1 Beleg' : `${belege} Belege`
  const o = objects === 1 ? '1 Objekt' : `${objects} Objekte`
  if (!objects) return belege === 1 ? 'Beleg ansehen' : `${b} durchgehen`
  if (!belege) return objects === 1 ? 'Objekt ansehen' : `${o} durchgehen`
  return `${b} und ${o} durchgehen`
}
