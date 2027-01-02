import type { BusinessProposalsResponse } from '../api/documents'

/** What documents say about a farm, for the stories. Synthetic names, places and amounts. */
const REGISTER = { document_id: 21, title: 'Anlagenverzeichnis 2024/2025' }

export const BUSINESS_PROPOSALS: BusinessProposalsResponse = {
  farm: null,
  pending: 1,
  notes: ['Nicht vorgeschlagen, weil du dort selbst Pächter bist: „Pachtvertrag Beispielau“.'],
  assets: [
    { key: 'a1', name: 'Scheune', kind: 'gebaeude', acquisition_date: null, cost_cents: 5_000_000, cost_derived: false, rate_bp: 300, disposal_date: null, sure: false, notes: [], sources: [REGISTER] },
    {
      key: 'a2', name: 'Traktor Muster 500', kind: 'maschine', acquisition_date: '2018-03-12', cost_cents: 4_500_000, cost_derived: false, rate_bp: 1000, disposal_date: null, sure: true, notes: [],
      sources: [REGISTER, { document_id: 22, title: 'Rechnung_Beispiel_Landtechnik_ohne_Leerzeichen_im_Dateinamen_2018.pdf' }],
    },
    {
      key: 'a4', name: 'Maschinenhalle', kind: 'gebaeude', acquisition_date: '2010-07-01', cost_cents: 6_000_000, cost_derived: true, rate_bp: 300, disposal_date: null, sure: false,
      notes: ['Anschaffungskosten berechnet: AfA 1.800,00 € im Jahr bei 3 %. Bitte prüfe den Betrag.'], sources: [REGISTER],
    },
    {
      key: 'a3', name: 'Anhänger', kind: 'maschine', acquisition_date: '2021-05-04', cost_cents: 1_190_000, cost_derived: false, rate_bp: null, disposal_date: null, sure: true,
      notes: ['Preis mit Umsatzsteuer, ohne sind es 10.000,00 €. Mit Vorsteuerabzug zählt der Preis ohne.', 'Kein AfA-Satz im Dokument: eingetragen wird der übliche Satz der Art, bitte prüfe ihn.'],
      sources: [{ document_id: 23, title: 'Rechnung Anhänger' }],
    },
  ],
  parcels: [
    {
      key: 'p1', parcel_id: null, gemarkung: 'Musterfeld', flur: '2', flurstueck: '123/4', area_m2: 15000, usage: 'acker', lessee: 'Agrar Muster GbR', lease_from: '2020-10-01', lease_to: '2030-09-30', annual_rent_cents: null, value_cents: 1_234_500, acquisition_date: '1998-07-01', sure: true,
      notes: ['Die Pacht von 600,00 € im Jahr gilt für 2 Flurstücke zusammen und wird nicht aufgeteilt.'], sources: [{ document_id: 24, title: 'Pachtvertrag Musterfeld' }, { document_id: 25, title: 'Grundbuchauszug' }],
    },
    {
      key: 'p2', parcel_id: null, gemarkung: null, flur: null, flurstueck: '77', area_m2: 800, usage: 'hof', lessee: null, lease_from: null, lease_to: null, annual_rent_cents: null, value_cents: null, acquisition_date: null, sure: false,
      notes: ['Das Dokument liegt nicht bei der Landwirtschaft: Prüfe, ob das Grundstück zum Betrieb gehört.'], sources: [{ document_id: 26, title: 'Grundsteuerbescheid' }],
    },
  ],
}

export const FARM_PROPOSALS: BusinessProposalsResponse = {
  ...BUSINESS_PROPOSALS,
  pending: 0,
  farm: { name: 'Landwirtschaft', fiscal_year_start: 7, year_source: REGISTER, sources: [REGISTER, { document_id: 24, title: 'Pachtvertrag Musterfeld' }], document_count: 6 },
}
