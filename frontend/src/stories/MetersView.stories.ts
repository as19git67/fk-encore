import type { Meta, StoryObj } from '@storybook/vue3'
import MetersView from '../views/MetersView.vue'
import { defaultHandlers } from './handlers'
import { http, HttpResponse } from 'msw'

const MOCK_METERS = [
  {
    id: 1,
    name: 'Wasser Haupt',
    type: 'water',
    unit: 'm³',
    location: 'Keller',
    notes: null,
    decimals: 0,
    groupId: null,
    groupName: null,
    household: false,
    ownerUserId: 1,
    ownerName: 'Max Mustermann',
    canManage: true,
    activeDeviceSerial: 'NEW-7',
    lastReadingValue: 45,
    lastReadingAt: '2026-01-01T08:00:00Z',
    absoluteTotal: 674,
    kind: 'counter',
    targetMin: null,
    targetMax: null,
    homeSystemId: null,
    lastReadingOutside: false,
  },
  {
    id: 2,
    name: 'Strom Wärmepumpe',
    type: 'electricity',
    unit: 'kWh',
    location: 'Hauswirtschaftsraum',
    notes: null,
    decimals: 1,
    groupId: 1,
    groupName: 'Familie',
    household: true,
    ownerUserId: 2,
    ownerName: 'Erika Musterfrau',
    canManage: false,
    activeDeviceSerial: 'E-100',
    lastReadingValue: 12345.6,
    lastReadingAt: '2026-02-15T09:30:00Z',
    absoluteTotal: 12345.6,
    kind: 'counter',
    targetMin: null,
    targetMax: null,
    homeSystemId: null,
    lastReadingOutside: false,
  },
]

const MOCK_METER_DETAIL = {
  ...MOCK_METERS[0],
  photoPath: null,
  createdAt: '2020-02-10T00:00:00Z',
  updatedAt: '2025-03-21T00:00:00Z',
  devices: [
    {
      id: 2,
      serialNumber: 'NEW-7',
      installedAt: '2025-03-21T00:00:00Z',
      removedAt: null,
      startValue: 3,
      endValue: null,
      notes: null,
      active: true,
    },
    {
      id: 1,
      serialNumber: 'OLD-1',
      installedAt: '2020-02-10T00:00:00Z',
      removedAt: '2025-03-21T00:00:00Z',
      startValue: 102,
      endValue: 734,
      notes: null,
      active: false,
    },
  ],
}

const MOCK_READINGS = [
  { id: 2, deviceId: 2, deviceSerial: 'NEW-7', value: 45, takenAt: '2026-01-01T08:00:00Z', source: 'manual', notes: null, enteredBy: 1, absoluteValue: 674 },
  { id: 1, deviceId: 1, deviceSerial: 'OLD-1', value: 500, takenAt: '2023-01-01T08:00:00Z', source: 'manual', notes: null, enteredBy: 1, absoluteValue: 398 },
]

const MOCK_API_KEYS = [
  {
    id: 1,
    meterId: 1,
    name: 'Shelly EM',
    createdAt: '2026-03-01T10:00:00Z',
    lastUsedAt: '2026-06-30T14:22:00Z',
    disabledAt: null,
  },
  {
    id: 2,
    meterId: 1,
    name: 'Test Key',
    createdAt: '2026-04-15T08:00:00Z',
    lastUsedAt: null,
    disabledAt: '2026-05-01T00:00:00Z',
  },
]

const meterHandlers = [
  http.get('/api/meters', () => HttpResponse.json({ meters: MOCK_METERS })),
  http.get('/api/meters/household', () =>
    HttpResponse.json({
      household: { id: 1, name: 'Familie', myRole: 'owner' },
      groups: [{ id: 1, name: 'Familie', myRole: 'owner', household: true }],
      privateMeterCount: 1,
    }),
  ),
  http.get('/api/meters/:id/readings', () =>
    HttpResponse.json({ readings: MOCK_READINGS, total: MOCK_READINGS.length }),
  ),
  http.get('/api/meters/reports/season-profile', () =>
    HttpResponse.json({ metrics: [], monthsMeasured: 0 }),
  ),
  http.get('/api/meters/reports/heating-weather', () =>
    HttpResponse.json({
      meterId: null, meterName: null, unit: 'kWh', source: null, degreeDayMonths: 0,
      normalDegreeDays: [], typicalKwh: [], referenceYears: 0, buckets: [], years: [],
      latestKwhPerDegreeDay: null, previousKwhPerDegreeDay: null, changePercent: null, slopePerYear: null,
    }),
  ),
  http.get('/api/meters/home-location', () => HttpResponse.json({ home: null })),
  http.get('/api/meters/reports/advance-payments', () => HttpResponse.json({ currency: 'EUR', meters: [] })),
  http.get('/api/meters/anomalies', () => HttpResponse.json({ anomalies: [], total: 0 })),
  http.get('/api/meters/:id', () => HttpResponse.json(MOCK_METER_DETAIL)),
  http.get('/api/meters/:id/api-keys', () => HttpResponse.json({ keys: MOCK_API_KEYS })),
  http.post('/api/meters/:id/api-keys', () =>
    HttpResponse.json({
      id: 3,
      meterId: 1,
      name: 'Neuer Key',
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      disabledAt: null,
      token: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    }),
  ),
  http.delete('/api/meters/api-keys/:keyId', () => HttpResponse.json({ deleted: true })),
  http.post('/api/meters/:id/readings/ocr', () =>
    HttpResponse.json({ value: 12456.7, confidence: 0.88, photoPath: '/uploads/meters/1/ocr.jpg', rawText: '12456.7 kWh' }),
  ),
  http.get('/api/groups', () => HttpResponse.json({ items: [] })),
  ...defaultHandlers,
]

const meta: Meta<typeof MetersView> = {
  title: 'Views/MetersView',
  component: MetersView,
  parameters: {
    msw: { handlers: meterHandlers },
  },
}

export default meta
type Story = StoryObj<typeof MetersView>

export const Uebersicht: Story = {
  name: 'Zählerübersicht',
}

/** Opens the "Neuer Zähler" dialog so the responsive two-column form is visible. */
function openCreateDialog(canvasElement: HTMLElement) {
  const btn = Array.from(canvasElement.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Neuer Zähler'),
  )
  btn?.click()
}

export const NeuerZaehlerDialog: Story = {
  name: 'Dialog „Neuer Zähler"',
  play: async ({ canvasElement }) => {
    openCreateDialog(canvasElement)
    await new Promise((r) => setTimeout(r, 50))
  },
}

export const AblesungDialog: Story = {
  name: 'Dialog „Neue Ablesung"',
  play: async ({ canvasElement }) => {
    // Open a meter's detail panel, then the reading-entry dialog.
    canvasElement.querySelector<HTMLElement>('.meter-card')?.click()
    await new Promise((r) => setTimeout(r, 300))
    const btn = Array.from(canvasElement.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Neue Ablesung'),
    )
    btn?.click()
    await new Promise((r) => setTimeout(r, 100))
  },
}
