import type { Meta, StoryObj } from '@storybook/vue3'
import MeterDetailView from '../views/MeterDetailView.vue'
import { defaultHandlers } from './handlers'
import { http, HttpResponse } from 'msw'

const MOCK_METER_DETAIL = {
  id: 1,
  name: 'Strom Wärmepumpe',
  type: 'electricity',
  unit: 'kWh',
  location: 'Hauswirtschaftsraum',
  notes: null,
  decimals: 2,
  groupId: null,
  groupName: null,
  household: false,
  ownerUserId: 1,
  ownerName: 'Max Mustermann',
  canManage: true,
  activeDeviceSerial: 'e_auto_pv_laden_tesla_ha',
  lastReadingValue: 6461.69,
  lastReadingAt: '2026-08-01T00:00:00Z',
  absoluteTotal: 6461.69,
  kind: 'counter',
  targetMin: null,
  targetMax: null,
  homeSystemId: null,
  lastReadingOutside: false,
  photoPath: null,
  createdAt: '2022-02-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
  devices: [
    {
      id: 1,
      serialNumber: 'e_auto_pv_laden_tesla_ha',
      installedAt: '2022-02-01T01:00:00Z',
      removedAt: null,
      startValue: 0,
      endValue: null,
      notes: null,
      active: true,
    },
  ],
}

const MOCK_READINGS = [
  {
    id: 3,
    deviceId: 1,
    deviceSerial: 'e_auto_pv_laden_tesla_ha',
    value: 6461.69,
    takenAt: '2026-08-01T00:00:00Z',
    source: 'api',
    notes: null,
    enteredBy: 1,
    linkedTransactions: 0,
    outsideTarget: false,
    absoluteValue: 6461.69,
  },
  {
    id: 2,
    deviceId: 1,
    deviceSerial: 'e_auto_pv_laden_tesla_ha',
    value: 6330.48,
    takenAt: '2026-07-01T14:05:00Z',
    source: 'manual',
    notes: 'Ablesung nach dem Urlaub kontrolliert',
    enteredBy: 1,
    linkedTransactions: 0,
    outsideTarget: false,
    absoluteValue: 6330.48,
  },
  {
    id: 1,
    deviceId: 1,
    deviceSerial: 'e_auto_pv_laden_tesla_ha',
    value: 6100.12,
    takenAt: '2026-06-01T09:30:00Z',
    source: 'ocr',
    notes: null,
    enteredBy: 1,
    linkedTransactions: 0,
    outsideTarget: false,
    absoluteValue: 6100.12,
  },
]

// Buckets are returned oldest-first by the backend (see meter/reports.service.ts).
// The "Verbrauch" table must still render the newest period on top.
const MOCK_REPORT = {
  meterId: 1,
  name: 'Strom Wärmepumpe',
  unit: 'kWh',
  decimals: 2,
  granularity: 'month' as const,
  from: null,
  to: null,
  totalConsumption: 591.93,
  buckets: [
    {
      key: '2026-05',
      label: 'Mai 2026',
      periodStart: '2026-05-01T00:00:00Z',
      periodEnd: '2026-05-31T23:59:59Z',
      startReadingAt: '2026-05-01T00:00:00Z',
      endReadingAt: '2026-06-01T09:30:00Z',
      startValue: 5900,
      endValue: 6100.12,
      consumption: 200.12,
      intervals: 1,
    },
    {
      key: '2026-06',
      label: 'Juni 2026',
      periodStart: '2026-06-01T00:00:00Z',
      periodEnd: '2026-06-30T23:59:59Z',
      startReadingAt: '2026-06-01T09:30:00Z',
      endReadingAt: '2026-07-01T14:05:00Z',
      startValue: 6100.12,
      endValue: 6330.48,
      consumption: 230.36,
      intervals: 1,
    },
    {
      key: '2026-07',
      label: 'Juli 2026',
      periodStart: '2026-07-01T00:00:00Z',
      periodEnd: '2026-07-31T23:59:59Z',
      startReadingAt: '2026-07-01T14:05:00Z',
      endReadingAt: '2026-08-01T00:00:00Z',
      startValue: 6330.48,
      endValue: 6461.69,
      consumption: 131.21,
      intervals: 1,
    },
  ],
}

const MOCK_API_KEYS = [
  {
    id: 1,
    meterId: 1,
    name: 'Home Assistant',
    createdAt: '2026-03-01T10:00:00Z',
    lastUsedAt: '2026-08-01T00:00:00Z',
    disabledAt: null,
  },
]

const meterHandlers = [
  http.get('/api/meters/:id/readings', () =>
    HttpResponse.json({ readings: MOCK_READINGS, total: MOCK_READINGS.length }),
  ),
  http.get('/api/meters/:id/report', () => HttpResponse.json(MOCK_REPORT)),
  http.get('/api/meters/readings/:readingId/transactions', () => HttpResponse.json({ items: [] })),
  http.get('/api/meters/:id/api-keys', () => HttpResponse.json({ keys: MOCK_API_KEYS })),
  http.get('/api/meters/:id', () => HttpResponse.json(MOCK_METER_DETAIL)),
  http.get('/api/groups', () => HttpResponse.json({ items: [] })),
  ...defaultHandlers,
]

const meta: Meta<typeof MeterDetailView> = {
  title: 'Views/MeterDetailView',
  component: MeterDetailView,
  parameters: {
    msw: { handlers: meterHandlers },
  },
}

export default meta
type Story = StoryObj<typeof MeterDetailView>

export const Detail: Story = {
  name: 'Zählerdetail',
}

/** Phone-sized viewport: tables must scroll instead of squeezing their columns. */
export const DetailMobil: Story = {
  name: 'Zählerdetail (Handy)',
  parameters: {
    testViewport: { width: 390, height: 1400 },
  },
}

/** A level meter: an invented water hardness with its 4–8 °dH target. */
const HARDNESS_METER = {
  ...MOCK_METER_DETAIL,
  id: 2,
  name: 'Wasserhärte nach Enthärtung',
  type: 'water',
  kind: 'level',
  unit: '°dH',
  decimals: 1,
  location: 'Keller',
  activeDeviceSerial: null,
  lastReadingValue: 9.2,
  lastReadingAt: '2026-11-15T18:00:00Z',
  absoluteTotal: 9.2,
  targetMin: 4,
  targetMax: 8,
  lastReadingOutside: true,
}

const HARDNESS_READINGS = [6.1, 5.4, 7.2, 8.6, 6.8, 5.9, 3.6, 6.4, 7.1, 9.2]
  .map((value, i) => ({
    id: 900 + i,
    deviceId: 1,
    deviceSerial: null,
    value,
    takenAt: `2026-${String(i + 2).padStart(2, '0')}-15T18:00:00Z`,
    source: 'manual',
    notes: null,
    enteredBy: 1,
    absoluteValue: value,
    linkedTransactions: 0,
    outsideTarget: value < 4 || value > 8,
  }))
  .reverse()

export const Messwert: Story = {
  name: 'Messwert mit Zielbereich',
  parameters: {
    msw: {
      handlers: [
        http.get('/api/meters/:id/readings', () =>
          HttpResponse.json({ readings: HARDNESS_READINGS, total: HARDNESS_READINGS.length }),
        ),
        http.get('/api/meters/:id/api-keys', () => HttpResponse.json({ keys: [] })),
        http.get('/api/meters/:id', () => HttpResponse.json(HARDNESS_METER)),
        ...meterHandlers,
      ],
    },
  },
}
