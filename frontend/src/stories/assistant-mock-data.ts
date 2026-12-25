/**
 * Synthetic data for the assistant's stories (#1528): blocks of every kind
 * as the server sends them. Names, places and numbers are made up.
 */
import type { ConversationDetail, ResultBlock } from '../api/assistant'
import { MOCK_PHOTOS } from './mock-data'

export const TRANSACTIONS_BLOCK: ResultBlock = {
  kind: 'transactions',
  tool: 'list_transactions',
  total: 14,
  subtitle: 'Girokonto · Saldo 1234.56 EUR',
  route: '/finanzen/uebersicht/konto/1?q=Stadtwerke&dateFrom=2026-01-01&dateTo=2026-09-30',
  rows: [
    { id: 501, booking_date: '2026-09-20', amount: '-84.00', counterparty: 'Stadtwerke Musterstadt', purpose: 'Abschlag Strom September' },
    { id: 502, booking_date: '2026-08-20', amount: '-84.00', counterparty: 'Stadtwerke Musterstadt', purpose: 'Abschlag Strom August' },
    { id: 503, booking_date: '2026-07-31', amount: '112.40', counterparty: 'Stadtwerke Musterstadt', purpose: 'Erstattung aus der Jahresabrechnung mit einem recht langen Verwendungszweck' },
  ],
}

export const DEBITS_BLOCK: ResultBlock = {
  kind: 'debits',
  tool: 'upcoming_payments',
  total: 2,
  route: '/finanzen/zahlungen',
  rows: [
    { mandate_id: 1, expected_date: '2026-10-10', overdue: true, counterparty: 'Muster Telekom', account_label: 'Girokonto', typical_amount: '-39.99' },
    { mandate_id: 2, expected_date: '2026-10-20', overdue: false, counterparty: 'Stadtwerke Musterstadt', account_label: 'Girokonto', typical_amount: '-84.00' },
  ],
}

export const DOCUMENTS_BLOCK: ResultBlock = {
  kind: 'documents',
  tool: 'search_documents',
  route: '/dokumente?q=Protokoll+Eigent%C3%BCmerversammlung&category=kapitalanlage-immobilie',
  rows: [
    { id: 101, title: 'Protokoll Eigentümerversammlung 2025', doc_date: '2025-06-12', from: 'Muster Hausverwaltung', category: 'kapitalanlage-immobilie' },
    { id: 87, title: 'Protokoll Eigentümerversammlung 2024', doc_date: '2024-06-20', from: 'Muster Hausverwaltung', category: 'kapitalanlage-immobilie' },
  ],
}

export const PHOTOS_BLOCK: ResultBlock = {
  kind: 'photos',
  tool: 'list_photos',
  total: 143,
  route: '/fotos/galerie?favorite=true&dateFrom=2025-01-01&dateTo=2025-12-31',
  // The library's mock photos, so the thumbnails and the full-screen view show pictures.
  rows: MOCK_PHOTOS.map((p) => ({ id: p.id, filename: p.filename, taken_at: p.taken_at ?? null })),
  ids: Array.from({ length: 143 }, (_, i) => MOCK_PHOTOS[i]?.id ?? 1200 + i),
}

export const RECAPS_BLOCK: ResultBlock = {
  kind: 'recaps',
  tool: 'list_recaps',
  route: '/fotos/rueckblicke',
  rows: [
    { id: 7, kind: 'trip', title: 'Sommer am Beispielsee', period_start: '2025-08-02', period_end: '2025-08-16', photo_count: 212, route: '/fotos/rueckblicke?id=7' },
    { id: 9, kind: 'trip', title: 'Herbst in Musterstadt', period_start: '2025-10-10', period_end: '2025-10-13', photo_count: 64, route: '/fotos/rueckblicke?id=9' },
  ],
}

export const ANALYSIS_BLOCK: ResultBlock = {
  kind: 'analysis',
  tool: 'transaction_totals',
  subtitle: 'Zwischensummen nach Tag',
  rows: [{
    sum: -412.37,
    count: 23,
    currency: 'EUR',
    groups: [{ label: 'Lebensmittel', sum: -380.1, count: 20 }, { label: 'Drogerie', sum: -32.27, count: 3 }],
  }],
}

export const METERS_BLOCK: ResultBlock = {
  kind: 'meters',
  tool: 'list_meters',
  route: '/zaehler',
  rows: [
    { id: 3, name: 'Strom Haus', unit: 'kWh', last_value: 12345.6, last_read: '2026-10-01T00:00:00Z', route: '/zaehler/3' },
    { id: 4, name: 'Wasser Haus', unit: 'm³', last_value: null, last_read: null, route: '/zaehler/4' },
  ],
}

export const TABLE_BLOCK: ResultBlock = {
  kind: 'table',
  tool: 'list_persons',
  rows: [{ id: 1, name: 'Person A', faceCount: 120 }, { id: 2, name: 'Person B', faceCount: 48 }],
}

function proposal(status: 'pending' | 'executed' | 'discarded', extra: Record<string, unknown> = {}): ResultBlock {
  return {
    kind: 'proposal',
    tool: 'create_album',
    rows: [{
      proposal_id: status === 'pending' ? 1 : status === 'executed' ? 2 : 3,
      tool: 'create_album',
      summary: 'Album „Favoriten 2025“ anlegen und 143 Fotos hinzufügen',
      count: 143,
      status,
      result_summary: null,
      result_route: null,
      result_download: null,
      error: null,
      letter: null,
      text_document: null,
      ...extra,
    }],
  }
}

export const PROPOSAL_PENDING_BLOCK = proposal('pending')
export const PROPOSAL_EXECUTED_BLOCK = proposal('executed', {
  result_summary: 'Album „Favoriten 2025“ mit 143 Fotos angelegt',
  result_route: '/fotos/alben/12',
})
export const PROPOSAL_REPORT_BLOCK: ResultBlock = {
  kind: 'proposal',
  tool: 'transaction_report',
  rows: [{
    proposal_id: 4,
    tool: 'transaction_report',
    summary: 'Bericht „Wohnung Musterstadt“ als PDF: Kauf 3, Reparatur 2, Mieteinnahmen 12, Sonstige 1; 18 Buchungen, Summe −455.280,00 €, mit Rendite',
    count: 18,
    status: 'executed',
    result_summary: 'Bericht „Wohnung Musterstadt“ gespeichert – 18 Buchungen, Summe −455.280,00 €, Rendite = (10.800,00 € + −2.400,00 €) ÷ 463.680,00 € = 1,81 %',
    result_route: null,
    result_download: '/finance/reports/grouped/4/pdf',
    error: null,
  }],
}

const LETTER_BODY = [
  'Sehr geehrte Damen und Herren,',
  'hiermit bestätige ich, dass ich die folgenden Rechnungen am [[Zahlungsdatum]] bezahlt habe:',
  'RE-2026-0001 vom 02.03.2026 über 120,50 €\nRE-2026-0002 vom 09.03.2026 über 89,90 €\nRE-2026-0003 vom 16.03.2026 über 45,00 €',
  'Mit freundlichen Grüßen\nErika Beispiel',
].join('\n\n')

export const PROPOSAL_LETTER_BLOCK: ResultBlock = {
  kind: 'proposal',
  tool: 'render_letter',
  rows: [{
    proposal_id: 5,
    tool: 'render_letter',
    summary: 'Brief „Ihre Rechnungen RE-2026-0001 bis RE-2026-0003“ an Musterfirma Haustechnik GmbH, 3 Anlagen, 2 Lücken zum Ausfüllen',
    count: 3,
    status: 'pending',
    result_summary: null,
    result_route: null,
    result_download: null,
    error: null,
    letter: {
      sender: 'Erika Beispiel\n[[Ihre Anschrift]]',
      recipient: 'Musterfirma Haustechnik GmbH\nBeispielstraße 1\n12345 Musterstadt',
      subject: 'Ihre Rechnungen RE-2026-0001 bis RE-2026-0003',
      body: LETTER_BODY,
      attachments: [
        { id: 101, title: 'Rechnung Heizungswartung' },
        { id: 102, title: 'Rechnung Ersatzteil' },
        { id: 103, title: 'Rechnung Anfahrt' },
      ],
      destinations: ['document'],
      gaps: ['Ihre Anschrift', 'Zahlungsdatum'],
    },
  }],
}

export const PROPOSAL_DISCARDED_BLOCK = proposal('discarded')
export const PROPOSAL_FAILED_BLOCK = proposal('pending', { error: 'album name already in use' })

export const CONVERSATION: ConversationDetail = {
  id: 1,
  title: 'Strom und Lastschriften',
  created_at: '2026-10-15T09:00:00Z',
  updated_at: '2026-10-15T09:05:00Z',
  context: [],
  messages: [
    { id: 1, role: 'user', content: 'Welche Lastschriften muss ich in diesem Monat noch erwarten?', blocks: [], created_at: '2026-10-15T09:00:00Z' },
    {
      id: 4,
      role: 'assistant',
      content: 'Bis Ende Oktober kommen noch zwei Lastschriften, zusammen 123,99 €. Die von Muster Telekom ist seit dem 10. überfällig.',
      blocks: [DEBITS_BLOCK],
      created_at: '2026-10-15T09:00:20Z',
    },
    { id: 5, role: 'user', content: 'Zeig mir die Abschläge an die Stadtwerke in diesem Jahr.', blocks: [], created_at: '2026-10-15T09:04:00Z' },
    {
      id: 8,
      role: 'assistant',
      content: 'Ich habe 14 Buchungen an die Stadtwerke Musterstadt gefunden; die monatlichen Abschläge liegen bei 84,00 €.',
      blocks: [TRANSACTIONS_BLOCK],
      created_at: '2026-10-15T09:04:30Z',
    },
  ],
}

const COLLAGE_PHOTOS = [
  { id: 31, filename: 'castle.jpg', auto_crop: { x: 0.5, y: 0.4 } },
  { id: 32, filename: 'seagull.jpg', auto_crop: null },
  { id: 33, filename: 'fish.jpg', auto_crop: null },
  { id: 34, filename: 'museum.jpg', auto_crop: null },
]

/** A collage waiting on the card (layout and caption editable), and one that ran. */
export const PROPOSAL_COLLAGE_BLOCK: ResultBlock = {
  kind: 'proposal',
  tool: 'create_photo_collage',
  rows: [{
    proposal_id: 6,
    tool: 'create_photo_collage',
    summary: 'Collage aus 4 Fotos (Held links) mit dem Text „Sommer am Beispielsee“ unten links als neues Foto ablegen',
    count: 4,
    status: 'pending',
    result_summary: null,
    result_route: null,
    result_download: null,
    error: null,
    letter: null,
    text_document: null,
    collage: {
      photos: COLLAGE_PHOTOS,
      layout: 'hero-left',
      text: 'Sommer am Beispielsee',
      text_position: 'bottom-left',
      text_size: 'medium',
      text_color: '#ffffff',
      album_name: null,
      result: null,
    },
  }, {
    proposal_id: 7,
    tool: 'create_photo_collage',
    summary: 'Collage aus 4 Fotos (Raster 2×2) als neues Foto ablegen',
    count: 4,
    status: 'executed',
    result_summary: 'Collage aus 4 Fotos erstellt und als neues Foto abgelegt',
    result_route: '/fotos/galerie?photoId=35',
    result_download: null,
    error: null,
    letter: null,
    text_document: null,
    collage: {
      photos: COLLAGE_PHOTOS,
      layout: 'grid',
      text: '',
      text_position: 'center',
      text_size: 'medium',
      text_color: '#ffffff',
      album_name: null,
      result: { photo_id: 35, filename: 'steak.jpg' },
    },
  }],
}

/** Sums per tag with the pie the server derives from them (`assistant/charts.ts`). */
export const ANALYSIS_PIE_BLOCK: ResultBlock = {
  ...ANALYSIS_BLOCK,
  rows: [{
    sum: -905.4, count: 41, currency: 'EUR', group_by: 'tag',
    groups: [
      { label: 'Lebensmittel', sum: -380.1, count: 20 }, { label: 'Tanken', sum: -210.0, count: 4 },
      { label: 'Drogerie', sum: -92.3, count: 6 }, { label: 'Restaurant', sum: -148.0, count: 5 }, { label: 'Bücher', sum: -75.0, count: 6 },
    ],
  }],
  chart: {
    type: 'pie', labels: ['Lebensmittel', 'Tanken', 'Restaurant', 'Drogerie', 'Bücher'],
    series: [{ name: 'Ausgaben', values: [380.1, 210, 148, 92.3, 75] }], format: 'money', unit: 'EUR',
    caption: 'Ausgaben als Beträge ohne Vorzeichen',
  },
}

const DAYS = Array.from({ length: 40 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 2 + i * 7))
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`
})

/** The depot value over a year beside the invested capital. */
export const PERFORMANCE_BLOCK: ResultBlock = {
  kind: 'performance',
  tool: 'portfolio_performance',
  subtitle: 'Zeitraum YTD',
  route: '/finanzen/portfolio?period=YTD',
  rows: [{ id: 'EUR', currency: 'EUR', from: '2026-01-02', to: '2026-10-09', start_value: '11000.00', end_value: '12500.00', gain: '900.00', twr_pct: '7.90', xirr_pct: '9.80', route: '/finanzen/portfolio?period=YTD' }],
  chart: {
    type: 'line', labels: DAYS, format: 'money', unit: 'EUR',
    series: [
      { name: 'Depotwert', values: DAYS.map((_, i) => Math.round(11000 + i * 32 + Math.sin(i / 3) * 250)) },
      { name: 'Investiertes Kapital', values: DAYS.map((_, i) => 10000 + Math.floor(i / 4) * 50) },
    ],
  },
}

/** Consumption per month as bars in the meter's unit. */
export const CONSUMPTION_BLOCK: ResultBlock = {
  kind: 'consumption',
  tool: 'consumption_report',
  route: '/zaehler/1',
  rows: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun'].map((m, i) => ({ period: `${m} 2026`, consumption: [410, 372, 330, 268, 231, 214][i], coverage: 1, unit: 'kWh' })),
  chart: {
    type: 'bar', labels: ['Jan 2026', 'Feb 2026', 'Mär 2026', 'Apr 2026', 'Mai 2026', 'Jun 2026'],
    series: [{ name: 'Verbrauch', values: [410, 372, 330, 268, 231, 214] }], format: 'number', unit: 'kWh',
  },
}
