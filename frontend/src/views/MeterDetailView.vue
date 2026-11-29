<script setup lang="ts">
import FileButton from '../components/collections/FileButton.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { saveModuleListAnchor } from '../utils/listAnchor'
import { useModuleBack } from '../composables/useModuleBack'
import ShareLinkButton from '../components/ShareLinkButton.vue'
import { useMediaQuery } from '../composables/useBreakpoint'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Textarea from 'primevue/textarea'
import Select from 'primevue/select'
import DatePicker from 'primevue/datepicker'
import Dialog from 'primevue/dialog'
import Message from 'primevue/message'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Tag from 'primevue/tag'
import Chart from 'primevue/chart'
import SelectButton from 'primevue/selectbutton'
import { useConfirm } from 'primevue/useconfirm'
import {
  getMeter,
  updateMeter,
  deleteMeter,
  replaceMeterDevice,
  updateMeterDevice,
  deleteMeterDevice,
  listReadings,
  addReading,
  updateReading,
  deleteReading,
  listApiKeys,
  createApiKey,
  deleteApiKey,
  ocrMeterReading,
  getMeterReport,
  isCompletePeriod,
  isInterpolatedPeriod,
  METER_TYPE_LABELS,
  METER_TYPE_ICONS,
  METER_ROLE_LABELS,
  type MeterDetail,
  type MeterDevice,
  type MeterRole,
  type MeterType,
  type Reading,
  METER_REPORT_GRANULARITY_LABELS,
  type ApiKey,
  type MeterReport,
  type MeterReportGranularity,
} from '../api/meters'
import { listGroups, type GroupSummary } from '../api/documents'
import { listHomeSystems, type HomeSystemListItem } from '../api/home'
import MeterLevelChart from '../components/MeterLevelChart.vue'
import MeterReadingTransactionsDialog from '../components/MeterReadingTransactionsDialog.vue'
import PageLayout from '../components/layout/PageLayout.vue'
import ScrollX from '../components/layout/ScrollX.vue'
import { useAuthStore } from '../stores/auth'
import { toLocalIsoDateTime } from '../utils/dateFormat'
import { decimalInputPt } from '../utils/inputNumberPt'
import { useConfirmAsync } from '../composables/useConfirmAsync'

const askConfirm = useConfirmAsync()

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const confirmDialog = useConfirm()
const canManage = computed(() => auth.hasPermission('meters.manage'))
const canEnter = computed(() => auth.hasPermission('meters.read_entry'))
/**
 * Edit, delete, device swap and API keys: the meter's owner and the owners of
 * its group. Other household members read and enter readings (#1647).
 */
const canManageMeter = computed(() => canManage.value && (detail.value?.canManage ?? false))

const meterId = computed(() => Number(route.params.id))
// "Zurück" goes through history within the module (keeps the list's filters),
// and from a shared link it pushes the list as a return, so the meter the
// detail saved as anchor is marked there.
const { goBack } = useModuleBack('/zaehler', 'zaehler-list')

function readingTitle(reading: Reading): string {
  return `${detail.value?.name ?? 'Zähler'}: ${reading.value} ${detail.value?.unit ?? ''}`.trim()
}

const detail = ref<MeterDetail | null>(null)
/** A level (water hardness, pressure) is a value series, not consumption. */
const isLevel = computed(() => detail.value?.kind === 'level')
/** Bumped on every load, so the level chart reloads after a new reading. */
const chartVersion = ref(0)
const groups = ref<GroupSummary[]>([])

// The house system the meter belongs to (Haus › Anlagen), for the link back
// and the choice in the edit dialog.
const canSeeHome = computed(() => auth.hasPermission('home.view'))
const homeSystems = ref<HomeSystemListItem[]>([])
const homeSystem = computed(() => homeSystems.value.find((s) => s.id === detail.value?.homeSystemId) ?? null)
const systemOptions = computed(() => [
  { label: 'Keine Anlage', value: null as number | null },
  ...homeSystems.value.map((s) => ({ label: s.name, value: s.id as number | null })),
])
async function loadHomeSystems() {
  if (!canSeeHome.value || homeSystems.value.length) return
  try {
    homeSystems.value = (await listHomeSystems()).systems
  } catch {
    homeSystems.value = []
  }
}

function targetLabel(m: MeterDetail): string {
  const unit = m.unit ? ` ${m.unit}` : ''
  if (m.targetMin !== null && m.targetMax !== null) return `${fmt(m.targetMin, m.decimals)} – ${fmt(m.targetMax, m.decimals)}${unit}`
  if (m.targetMin !== null) return `ab ${fmt(m.targetMin, m.decimals)}${unit}`
  if (m.targetMax !== null) return `bis ${fmt(m.targetMax, m.decimals)}${unit}`
  return 'keiner'
}
const loading = ref(false)
const error = ref('')

const typeOptions = (Object.keys(METER_TYPE_LABELS) as MeterType[]).map((value) => ({
  label: METER_TYPE_LABELS[value],
  value,
}))
const roleOptions: Array<{ label: string; value: MeterRole | null }> = [
  { label: 'Keine Report-Rolle', value: null },
  ...(Object.keys(METER_ROLE_LABELS) as MeterRole[]).map((value) => ({
    label: METER_ROLE_LABELS[value],
    value,
  })),
]

function typeLabel(t: MeterType) {
  return METER_TYPE_LABELS[t]
}
function typeIcon(t: MeterType) {
  return METER_TYPE_ICONS[t]
}
function roleLabel(role: MeterRole | null) {
  return role ? METER_ROLE_LABELS[role] : null
}
function fmt(value: number | null, decimals: number) {
  if (value === null) return '–'
  return value.toLocaleString('de-DE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}
function fmtDateTime(iso: string | null) {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('de-DE')
}
/* Narrower than this the reading table drops to one column — a threshold of
   this view, not of the page, so it keeps its own number. The stylesheet at
   the bottom of this file uses the same one. */
const NARROW_METER_LAYOUT = '(max-width: 560px)'
const isNarrowScreen = useMediaQuery(NARROW_METER_LAYOUT)
function fmtReportDate(iso: string | null) {
  if (!iso) return '–'
  const date = new Date(iso)
  if (isNarrowScreen.value) {
    return date.toLocaleDateString('de-DE', { month: '2-digit', year: '2-digit' })
  }
  return date.toLocaleString('de-DE')
}

async function loadGroups(): Promise<GroupSummary[]> {
  try {
    const res = await listGroups()
    return res.items
  } catch {
    return []
  }
}

/** Who else sees the meter, and whose it is when it is not the caller's (#1647). */
const sharingLabel = computed(() => {
  const m = detail.value
  if (!m) return ''
  const owner = m.ownerUserId === auth.user?.id ? '' : ` · von ${m.ownerName}`
  if (m.groupId === null) return `Privat${owner}`
  return `Geteilt mit ${m.household ? 'dem Haushalt' : 'der Gruppe'} „${m.groupName ?? ''}“${owner}`
})

const groupOptions = computed(() => [
  { label: 'Privat (nur ich)', value: null },
  ...groups.value.map((g) => ({ label: g.name, value: g.id })),
])

async function loadDetail() {
  loading.value = true
  error.value = ''
  try {
    detail.value = await getMeter(meterId.value)
    chartVersion.value += 1
    // A shared link lands here without a list click; going back still has to
    // mark this meter in the list.
    saveModuleListAnchor('meter', meterId.value)
    await Promise.all([
      loadReadings(),
      isLevel.value ? Promise.resolve() : loadReport(),
      canManageMeter.value ? loadApiKeys() : Promise.resolve(),
      detail.value.homeSystemId !== null || canManageMeter.value ? loadHomeSystems() : Promise.resolve(),
    ])
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Laden'
  } finally {
    loading.value = false
  }
}

// ── Reports ─────────────────────────────────────────────────────────────────

const report = ref<MeterReport | null>(null)
const loadingReport = ref(false)
const reportGranularity = ref<MeterReportGranularity>('month')
const reportGranularityOptions: Array<{ label: string; value: MeterReportGranularity }> = [
  { label: 'Tag', value: 'day' },
  { label: 'Woche', value: 'week' },
  { label: 'Monat', value: 'month' },
  { label: 'Jahr', value: 'year' },
]

/** How many of the newest periods the chart and table show per granularity. */
const RECENT_BUCKETS: Record<MeterReportGranularity, number | null> = {
  day: 31,
  week: 26,
  month: 24,
  year: null,
}
/** Periods feeding the trend line per granularity (about one year). */
const TREND_BUCKETS: Record<MeterReportGranularity, number | null> = {
  day: 30,
  week: 26,
  month: 12,
  year: null,
}
const PERIOD_PLURAL: Record<MeterReportGranularity, string> = {
  day: 'Tage',
  week: 'Wochen',
  month: 'Monate',
  year: 'Jahre',
}

const recentReportBuckets = computed(() => {
  const buckets = report.value?.buckets ?? []
  const limit = RECENT_BUCKETS[reportGranularity.value]
  return limit === null ? buckets : buckets.slice(-limit)
})

const reportTableBuckets = computed(() => {
  // Buckets come from the backend oldest-first; the table shows the newest period on top.
  return [...recentReportBuckets.value].reverse()
})

type MeterReportBucket = MeterReport['buckets'][number]

function isCurrentReportPeriod(bucket: MeterReportBucket, _granularity: MeterReportGranularity, now = new Date()) {
  // Periods are UTC-aligned on the backend; "current" means the one that contains now.
  const start = new Date(bucket.periodStart).getTime()
  const end = new Date(bucket.periodEnd).getTime()
  return now.getTime() >= start && now.getTime() < end
}

function completedReportBuckets(buckets: MeterReportBucket[], granularity: MeterReportGranularity) {
  return buckets.filter((bucket) => !isCurrentReportPeriod(bucket, granularity))
}

function linearRegressionSlope(values: number[]): number | null {
  if (values.length < 3) return null
  const n = values.length
  const meanX = (n - 1) / 2
  const meanY = values.reduce((sum, value) => sum + value, 0) / n
  let numerator = 0
  let denominator = 0
  values.forEach((value, index) => {
    const dx = index - meanX
    numerator += dx * (value - meanY)
    denominator += dx * dx
  })
  if (denominator === 0) return null
  return numerator / denominator
}

const reportAnalysis = computed(() => {
  const buckets = report.value?.buckets ?? []
  const completed = completedReportBuckets(buckets, reportGranularity.value)
  const trendLimit = TREND_BUCKETS[reportGranularity.value]
  const trendSource = trendLimit === null ? completed : completed.slice(-trendLimit)
  const avg =
    completed.length > 0
      ? completed.reduce((sum, bucket) => sum + bucket.consumption, 0) / completed.length
      : null
  return {
    count: completed.length,
    trendPoints: trendSource.length,
    avgConsumption: avg,
    consumptionTrend: linearRegressionSlope(trendSource.map((bucket) => bucket.consumption)),
  }
})

function reportTrendLabel() {
  return `Trend/${METER_REPORT_GRANULARITY_LABELS[reportGranularity.value]}`
}

function fmtReportTrend(value: number | null) {
  if (!detail.value) return 'Trend: –'
  if (value === null) return `${reportTrendLabel()}: –`
  const sign = value > 0 ? '+' : ''
  return `${reportTrendLabel()}: ${sign}${fmt(value, detail.value.decimals)} ${detail.value.unit}`
}

function fmtDelta(value: number) {
  const sign = value > 0 ? '+' : ''
  return `${sign}${fmt(value, detail.value?.decimals ?? 1)}`
}

function fmtDeltaPercent(value: number) {
  const sign = value > 0 ? '+' : ''
  return `${sign}${(value * 100).toLocaleString('de-DE', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  })} %`
}

const hasPreviousYearData = computed(() =>
  recentReportBuckets.value.some((bucket) => bucket.previousConsumption !== null),
)

const reportChartData = computed(() => {
  if (!detail.value || recentReportBuckets.value.length === 0) return null
  const datasets: Record<string, unknown>[] = [
    {
      label: `${detail.value.name} (${detail.value.unit})`,
      data: recentReportBuckets.value.map((bucket) => bucket.consumption),
      backgroundColor: 'rgba(245, 158, 11, 0.55)',
      borderColor: 'rgb(217, 119, 6)',
      borderWidth: 1,
      borderRadius: 6,
    },
  ]
  // Faded reference line for the same period a year earlier.
  if (hasPreviousYearData.value) {
    datasets.push({
      type: 'line',
      label: 'Vorjahr',
      data: recentReportBuckets.value.map((bucket) => bucket.previousConsumption),
      borderColor: 'rgba(120, 120, 120, 0.75)',
      borderWidth: 2,
      borderDash: [4, 3],
      pointRadius: 0,
      spanGaps: true,
      fill: false,
    })
  }
  return { labels: recentReportBuckets.value.map((bucket) => bucket.label), datasets }
})

const reportChartOptions = computed(() => ({
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: hasPreviousYearData.value },
    tooltip: {
      callbacks: {
        label: (ctx: any) =>
          `${ctx.dataset?.label ?? ''}: ${fmt(Number(ctx.raw ?? 0), detail.value?.decimals ?? 1)} ${detail.value?.unit ?? ''}`,
      },
    },
  },
  scales: {
    y: {
      beginAtZero: true,
      ticks: {
        callback: (value: number | string) => `${fmt(Number(value), detail.value?.decimals ?? 1)} ${detail.value?.unit ?? ''}`,
      },
    },
  },
}))

async function loadReport() {
  if (!detail.value) return
  loadingReport.value = true
  try {
    report.value = await getMeterReport(detail.value.id, reportGranularity.value)
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Laden des Reports'
    report.value = null
  } finally {
    loadingReport.value = false
  }
}

watch(reportGranularity, () => {
  if (detail.value && !isLevel.value) void loadReport()
})

// ── Edit dialog ──────────────────────────────────────────────────────────────

interface EditForm {
  name: string
  type: MeterType
  role: MeterRole | null
  unit: string
  location: string
  notes: string
  decimals: number
  groupId: number | null
  targetMin: number | null
  targetMax: number | null
  homeSystemId: number | null
}

const showEdit = ref(false)
const saving = ref(false)
const editForm = ref<EditForm>({
  name: '',
  type: 'electricity',
  role: null,
  unit: '',
  location: '',
  notes: '',
  decimals: 1,
  groupId: null,
  targetMin: null,
  targetMax: null,
  homeSystemId: null,
})

function openEdit() {
  if (!detail.value) return
  editForm.value = {
    name: detail.value.name,
    type: detail.value.type,
    role: detail.value.role,
    unit: detail.value.unit,
    location: detail.value.location ?? '',
    notes: detail.value.notes ?? '',
    decimals: detail.value.decimals,
    groupId: detail.value.groupId,
    targetMin: detail.value.targetMin,
    targetMax: detail.value.targetMax,
    homeSystemId: detail.value.homeSystemId,
  }
  showEdit.value = true
}

async function handleSave() {
  if (!detail.value || !editForm.value.name.trim()) {
    error.value = 'Name darf nicht leer sein'
    return
  }
  saving.value = true
  error.value = ''
  try {
    await updateMeter(detail.value.id, {
      name: editForm.value.name.trim(),
      type: editForm.value.type,
      role: editForm.value.role,
      unit: editForm.value.unit.trim(),
      location: editForm.value.location.trim() || undefined,
      notes: editForm.value.notes.trim() || undefined,
      decimals: editForm.value.decimals,
      groupId: editForm.value.groupId,
      ...(isLevel.value ? { targetMin: editForm.value.targetMin, targetMax: editForm.value.targetMax } : {}),
      ...(canSeeHome.value ? { homeSystemId: editForm.value.homeSystemId } : {}),
    })
    showEdit.value = false
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Speichern'
  } finally {
    saving.value = false
  }
}

async function handleDelete() {
  if (!detail.value) return
  confirmDialog.require({
    message: `Zähler „${detail.value.name}“ mit allen Geräten und Ablesungen löschen? Diese Aktion kann nicht rückgängig gemacht werden.`,
    header: 'Zähler löschen',
    icon: 'pi pi-exclamation-triangle',
    rejectLabel: 'Abbrechen',
    acceptLabel: 'Endgültig löschen',
    acceptClass: 'p-button-danger',
    accept: () => void performDeleteMeter(),
  })
}

async function performDeleteMeter() {
  if (!detail.value) return
  error.value = ''
  try {
    await deleteMeter(detail.value.id)
    router.push({ name: 'zaehler-list' })
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Löschen'
  }
}

// ── Device replace ───────────────────────────────────────────────────────────

const showReplace = ref(false)
const replacing = ref(false)
const replaceForm = ref({
  swapAt: new Date(),
  finalValue: 0,
  newSerial: '',
  newStartValue: 0,
})

function openReplace() {
  if (!detail.value) return
  const active = detail.value.devices.find((d) => d.active)
  replaceForm.value = {
    swapAt: new Date(),
    finalValue: active?.startValue ?? 0,
    newSerial: '',
    newStartValue: 0,
  }
  showReplace.value = true
}

async function handleReplace() {
  if (!detail.value) return
  replacing.value = true
  error.value = ''
  try {
    await replaceMeterDevice(detail.value.id, {
      swapAt: toLocalIsoDateTime(replaceForm.value.swapAt),
      finalValue: replaceForm.value.finalValue,
      newSerialNumber: replaceForm.value.newSerial.trim() || undefined,
      newStartValue: replaceForm.value.newStartValue,
    })
    showReplace.value = false
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Gerätewechsel'
  } finally {
    replacing.value = false
  }
}

const showDeviceEdit = ref(false)
const savingDevice = ref(false)
const deviceForm = ref<{
  id: number | null
  serialNumber: string
  installedAt: Date
  removedAt: Date | null
  startValue: number
  endValue: number | null
  notes: string
}>({
  id: null,
  serialNumber: '',
  installedAt: new Date(),
  removedAt: null,
  startValue: 0,
  endValue: null,
  notes: '',
})

function openDeviceEdit(device: MeterDevice) {
  deviceForm.value = {
    id: device.id,
    serialNumber: device.serialNumber ?? '',
    installedAt: new Date(device.installedAt),
    removedAt: device.removedAt ? new Date(device.removedAt) : null,
    startValue: device.startValue,
    endValue: device.endValue,
    notes: device.notes ?? '',
  }
  showDeviceEdit.value = true
}

async function handleSaveDevice() {
  const id = deviceForm.value.id
  if (id === null) return
  savingDevice.value = true
  error.value = ''
  try {
    await updateMeterDevice(id, {
      serialNumber: deviceForm.value.serialNumber.trim() || null,
      installedAt: toLocalIsoDateTime(deviceForm.value.installedAt),
      removedAt: deviceForm.value.removedAt ? toLocalIsoDateTime(deviceForm.value.removedAt) : null,
      startValue: deviceForm.value.startValue,
      endValue: deviceForm.value.endValue,
      notes: deviceForm.value.notes.trim() || null,
    })
    showDeviceEdit.value = false
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Speichern des Geräts'
  } finally {
    savingDevice.value = false
  }
}

function handleDeleteDevice(device: MeterDevice) {
  confirmDialog.require({
    message: `Neuestes Gerät „${device.serialNumber ?? 'ohne Seriennummer'}“ löschen? Das ist nur möglich, solange keine Ablesungen dafür existieren.`,
    header: 'Gerät löschen',
    icon: 'pi pi-exclamation-triangle',
    rejectLabel: 'Abbrechen',
    acceptLabel: 'Löschen',
    acceptClass: 'p-button-danger',
    accept: () => void performDeleteDevice(device),
  })
}

async function performDeleteDevice(device: MeterDevice) {
  error.value = ''
  try {
    await deleteMeterDevice(device.id)
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Löschen des Geräts'
  }
}

// ── Readings ─────────────────────────────────────────────────────────────────

const readings = ref<Reading[]>([])
const totalReadings = ref(0)
const readingsFirst = ref(0)
const readingsRows = 20
const loadingReadings = ref(false)

async function loadReadings(offset = 0) {
  if (!detail.value) return
  loadingReadings.value = true
  try {
    const res = await listReadings(detail.value.id, readingsRows, offset)
    readings.value = res.readings
    totalReadings.value = res.total
    readingsFirst.value = offset
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Laden der Ablesungen'
  } finally {
    loadingReadings.value = false
  }
}

function onReadingsPage(event: { first: number }) {
  loadReadings(event.first)
}

const showReading = ref(false)
const savingReading = ref(false)
const readingForm = ref<{ id: number | null; value: number; takenAt: Date; notes: string }>({
  id: null,
  value: 0,
  takenAt: new Date(),
  notes: '',
})

function canEditReading(r: Reading): boolean {
  if (canManage.value) return true
  return canEnter.value && r.enteredBy === (auth.user?.id ?? -1)
}

function openReadingEntry() {
  readingForm.value = { id: null, value: 0, takenAt: new Date(), notes: '' }
  showReading.value = true
}

function openReadingEdit(r: Reading) {
  readingForm.value = {
    id: r.id,
    value: r.value,
    takenAt: new Date(r.takenAt),
    notes: r.notes ?? '',
  }
  showReading.value = true
}

async function handleSaveReading() {
  if (!detail.value) return
  savingReading.value = true
  error.value = ''
  try {
    if (readingForm.value.id === null) {
      await addReading(detail.value.id, {
        value: readingForm.value.value,
        takenAt: toLocalIsoDateTime(readingForm.value.takenAt),
        notes: readingForm.value.notes.trim() || undefined,
      })
    } else {
      await updateReading(readingForm.value.id, {
        value: readingForm.value.value,
        takenAt: toLocalIsoDateTime(readingForm.value.takenAt),
        notes: readingForm.value.notes.trim() || undefined,
      })
    }
    showReading.value = false
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Speichern der Ablesung'
  } finally {
    savingReading.value = false
  }
}

async function handleDeleteReading(r: Reading) {
  if (!(await askConfirm({ header: 'Ablesung löschen', message: 'Ablesung wirklich löschen?', acceptLabel: 'Löschen', danger: true }))) return
  error.value = ''
  try {
    await deleteReading(r.id)
    await loadDetail()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Löschen der Ablesung'
  }
}

// ── OCR photo capture ────────────────────────────────────────────────────────

// ── Finance links (Etappe 8) ─────────────────────────────────────────────────

const canSeeFinance = computed(() => auth.hasPermission('finance.view'))
const showReadingTransactions = ref(false)
const transactionsReading = ref<Reading | null>(null)

function openReadingTransactions(r: Reading) {
  transactionsReading.value = r
  showReadingTransactions.value = true
}

function onReadingTransactionsChanged(readingId: number, count: number) {
  const row = readings.value.find((r) => r.id === readingId)
  if (row) row.linkedTransactions = count
}

const ocrLoading = ref(false)
const ocrError = ref('')
const ocrFileInput = ref<HTMLInputElement | null>(null)

function triggerOcrUpload() {
  ocrFileInput.value?.click()
}

async function handleOcrFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file || !detail.value) return
  ocrLoading.value = true
  ocrError.value = ''
  try {
    const result = await ocrMeterReading(detail.value.id, file)
    if (result.value !== null) {
      readingForm.value.value = result.value
      readingForm.value.notes = `OCR (${Math.round(result.confidence * 100)}%)`
    } else {
      ocrError.value = 'Kein Zählerstand erkannt. Bitte manuell eingeben.'
    }
  } catch (err: any) {
    ocrError.value = err.message || 'OCR-Dienst nicht erreichbar'
  } finally {
    ocrLoading.value = false
    if (ocrFileInput.value) ocrFileInput.value.value = ''
  }
}

// ── API keys ─────────────────────────────────────────────────────────────────

const apiKeys = ref<ApiKey[]>([])
const loadingKeys = ref(false)
const showCreateKey = ref(false)
const creatingKey = ref(false)
const newKeyName = ref('')
const newKeyToken = ref('')

async function loadApiKeys() {
  if (!detail.value) return
  loadingKeys.value = true
  try {
    const res = await listApiKeys(detail.value.id)
    apiKeys.value = res.keys
  } catch {
    apiKeys.value = []
  } finally {
    loadingKeys.value = false
  }
}

function openCreateKey() {
  newKeyName.value = ''
  newKeyToken.value = ''
  showCreateKey.value = true
}

async function handleCreateKey() {
  if (!detail.value || !newKeyName.value.trim()) return
  creatingKey.value = true
  error.value = ''
  try {
    const result = await createApiKey(detail.value.id, newKeyName.value.trim())
    newKeyToken.value = result.token
    await loadApiKeys()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Erstellen des API-Keys'
  } finally {
    creatingKey.value = false
  }
}

async function handleDeleteKey(key: ApiKey) {
  if (!(await askConfirm({ header: 'API-Key löschen', message: `API-Key „${key.name}“ wirklich löschen?`, acceptLabel: 'Löschen', danger: true }))) return
  error.value = ''
  try {
    await deleteApiKey(key.id)
    await loadApiKeys()
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Löschen des API-Keys'
  }
}

function copyToken() {
  if (newKeyToken.value) navigator.clipboard.writeText(newKeyToken.value)
}

onMounted(async () => {
  groups.value = await loadGroups()
  await loadDetail()
})

watch(meterId, () => loadDetail())
</script>

<template>
  <PageLayout :title="detail?.name ?? 'Zähler'" width="normal" :ready="!loading" sticky-header>
    <template #back>
      <Button icon="pi pi-arrow-left" text rounded aria-label="Zurück" @click="goBack" />
    </template>

    <template #actions>
      <template v-if="!loading && detail">
        <FileButton :members="[{ entity_type: 'meter', entity_id: meterId }]" :title="detail.name" />
        <ShareLinkButton :to="{ name: 'zaehler-detail', params: { id: meterId } }" :title="detail.name" />
        <Button v-if="canEnter" label="Neue Ablesung" icon="pi pi-plus" size="small" @click="openReadingEntry" />
        <Button v-if="canManageMeter" icon="pi pi-pencil" text rounded severity="secondary" v-tooltip.top="'Bearbeiten'" @click="openEdit" />
        <Button v-if="canManageMeter" icon="pi pi-trash" text rounded severity="danger" v-tooltip.top="'Löschen'" @click="handleDelete" />
      </template>
    </template>

    <template #notice>
      <Message v-if="!loading && detail && error" severity="error" @close="error = ''" closable>{{ error }}</Message>
    </template>

    <div v-if="loading" class="info"><i class="pi pi-spin pi-spinner" /> Wird geladen…</div>
    <template v-else-if="detail">
      <div class="detail-subtitle">
        <i :class="typeIcon(detail.type)" />
        <Tag :value="typeLabel(detail.type)" severity="secondary" />
        <Tag v-if="detail.role" :value="roleLabel(detail.role)" severity="info" />
        <Tag v-if="isLevel" value="Messwert" severity="info" />
        <span v-if="detail.location"><i class="pi pi-map-marker" /> {{ detail.location }}</span>
        <RouterLink v-if="homeSystem" :to="{ name: 'haus-anlage', params: { id: homeSystem.id } }">
          <i class="pi pi-wrench" /> {{ homeSystem.name }}
        </RouterLink>
        <span>
          <i :class="detail.groupId === null ? 'pi pi-lock' : detail.household ? 'pi pi-home' : 'pi pi-users'" />
          {{ sharingLabel }}
        </span>
      </div>

      <!-- Figures -->
      <div v-if="isLevel" class="figures-bar">
        <div class="figure">
          <span class="figure-label">Letzter Wert</span>
          <span class="figure-value">
            {{ fmt(detail.lastReadingValue, detail.decimals) }} {{ detail.unit }}
            <Tag v-if="detail.lastReadingOutside" severity="warn" value="außerhalb" icon="pi pi-exclamation-circle" />
          </span>
          <span class="figure-sub">{{ fmtDateTime(detail.lastReadingAt) }}</span>
        </div>
        <div class="figure">
          <span class="figure-label">Zielbereich</span>
          <span class="figure-value">{{ targetLabel(detail) }}</span>
        </div>
      </div>
      <div v-else class="figures-bar">
        <div class="figure">
          <span class="figure-label">Letzter Stand</span>
          <span class="figure-value">{{ fmt(detail.lastReadingValue, detail.decimals) }} {{ detail.unit }}</span>
          <span class="figure-sub">{{ fmtDateTime(detail.lastReadingAt) }}</span>
        </div>
        <div class="figure">
          <span class="figure-label">Gesamt (absolut)</span>
          <span class="figure-value">{{ fmt(detail.absoluteTotal, detail.decimals) }} {{ detail.unit }}</span>
        </div>
        <div class="figure">
          <span class="figure-label">Aktives Gerät</span>
          <span class="figure-value figure-value--wrap">{{ detail.activeDeviceSerial ?? '–' }}</span>
        </div>
      </div>


      <!-- Value series of a level -->
      <template v-if="isLevel">
        <div class="section-header">
          <h2><i class="pi pi-chart-line" /> Verlauf</h2>
        </div>
        <MeterLevelChart
          :meter-id="detail.id"
          :unit="detail.unit"
          :decimals="detail.decimals"
          :target-min="detail.targetMin"
          :target-max="detail.targetMax"
          :version="chartVersion"
        />
      </template>

      <!-- Report -->
      <template v-else>
      <div class="section-header">
        <h2><i class="pi pi-chart-bar" /> Verbrauch</h2>
        <SelectButton
          v-model="reportGranularity"
          :options="reportGranularityOptions"
          option-label="label"
          option-value="value"
          size="small"
          :allow-empty="false"
        />
      </div>
      <div v-if="loadingReport" class="info"><i class="pi pi-spin pi-spinner" /> Report…</div>
      <div v-else-if="!report || report.buckets.length === 0" class="info">Noch nicht genug Ablesungen für einen Verbrauchsreport.</div>
      <div v-else class="report-panel">
        <div class="report-summary">
          <span class="figure-label">Ø Verbrauch</span>
          <strong>{{ fmt(reportAnalysis.avgConsumption, detail.decimals) }} {{ detail.unit }}</strong>
          <span class="figure-sub">{{ fmtReportTrend(reportAnalysis.consumptionTrend) }}</span>
          <span class="figure-sub">Basis: {{ reportAnalysis.count }} abgeschlossene {{ PERIOD_PLURAL[reportGranularity] }}, Trend: {{ reportAnalysis.trendPoints }} Werte</span>
        </div>
        <div v-if="reportChartData" class="report-chart">
          <Chart type="bar" :data="reportChartData" :options="reportChartOptions" />
        </div>
        <ScrollX class="report-table">
        <DataTable :value="reportTableBuckets" size="small">
          <Column field="label" :header="METER_REPORT_GRANULARITY_LABELS[reportGranularity]">
            <template #body="{ data }">
              {{ data.label }}
              <i
                v-if="!isCompletePeriod(data)"
                class="pi pi-exclamation-circle partial-marker"
                v-tooltip.right="`Nur teilweise abgelesen (${Math.round(data.coverage * 100)} % des Zeitraums)`"
              />
              <i
                v-else-if="isInterpolatedPeriod(data)"
                class="pi pi-sliders-h partial-marker"
                v-tooltip.right="`Rechnerisch verteilt: die Ablesungen liegen im Mittel ${Math.round(data.meanIntervalDays)} Tage auseinander, der Wert ist kein gemessener Zeitraumverbrauch`"
              />
            </template>
          </Column>
          <Column header="Verbrauch">
            <template #body="{ data }">{{ fmt(data.consumption, detail!.decimals) }} {{ detail!.unit }}</template>
          </Column>
          <Column header="Vorjahr">
            <template #body="{ data }">
              <span v-if="data.previousConsumption === null" class="muted">–</span>
              <template v-else>{{ fmt(data.previousConsumption, detail!.decimals) }} {{ detail!.unit }}</template>
            </template>
          </Column>
          <Column header="Veränderung">
            <template #body="{ data }">
              <span v-if="data.deltaAbsolute === null" class="muted">–</span>
              <span v-else :class="data.deltaAbsolute > 0 ? 'delta-up' : 'delta-down'">
                {{ fmtDelta(data.deltaAbsolute) }} {{ detail!.unit }}
                <template v-if="data.deltaPercent !== null">({{ fmtDeltaPercent(data.deltaPercent) }})</template>
              </span>
            </template>
          </Column>
          <Column header="Von">
            <template #body="{ data }">{{ fmtReportDate(data.startReadingAt) }}</template>
          </Column>
          <Column header="Bis">
            <template #body="{ data }">{{ fmtReportDate(data.endReadingAt) }}</template>
          </Column>
        </DataTable>
        </ScrollX>
      </div>
      </template>

      <!-- Device history: a level keeps its one device. -->
      <template v-if="!isLevel">
      <div class="section-header">
        <h2><i class="pi pi-cog" /> Gerätehistorie</h2>
        <Button v-if="canManageMeter" label="Gerät ersetzen" icon="pi pi-refresh" size="small" @click="openReplace" />
      </div>
      <ScrollX class="device-table">
      <DataTable :value="detail.devices" size="small">
        <Column field="serialNumber" header="Seriennummer">
          <template #body="{ data }">{{ data.serialNumber ?? '–' }}</template>
        </Column>
        <Column header="Von">
          <template #body="{ data }">{{ fmtDateTime(data.installedAt) }}</template>
        </Column>
        <Column header="Bis">
          <template #body="{ data }">{{ data.removedAt ? fmtDateTime(data.removedAt) : 'aktiv' }}</template>
        </Column>
        <Column header="Startwert">
          <template #body="{ data }">{{ fmt(data.startValue, detail!.decimals) }}</template>
        </Column>
        <Column header="Endwert">
          <template #body="{ data }">{{ data.endValue === null ? '–' : fmt(data.endValue, detail!.decimals) }}</template>
        </Column>
        <Column header="Status">
          <template #body="{ data }">
            <Tag :value="data.active ? 'aktiv' : 'ersetzt'" :severity="data.active ? 'success' : 'secondary'" />
          </template>
        </Column>
        <Column v-if="canManageMeter" style="width: 6.5rem">
          <template #body="{ data }">
            <div class="device-actions">
              <Button icon="pi pi-pencil" text rounded size="small" severity="secondary" v-tooltip.left="'Gerät bearbeiten'" @click="openDeviceEdit(data)" />
              <Button
                icon="pi pi-trash"
                text
                rounded
                size="small"
                severity="danger"
                :disabled="!data.canDelete"
                v-tooltip.left="data.canDelete ? 'Neuestes Gerät löschen' : 'Nur neuestes Gerät ohne Ablesungen löschbar'"
                @click="handleDeleteDevice(data)"
              />
            </div>
          </template>
        </Column>
      </DataTable>
      </ScrollX>
      </template>

      <!-- Readings -->
      <div class="section-header">
        <h2><i class="pi pi-list" /> Ablesungen</h2>
        <Button v-if="canEnter" label="Neue Ablesung" icon="pi pi-plus" size="small" @click="openReadingEntry" />
      </div>
      <div v-if="loadingReadings" class="info"><i class="pi pi-spin pi-spinner" /> Ablesungen…</div>
      <div v-else-if="readings.length === 0" class="info">Noch keine Ablesungen erfasst.</div>
      <ScrollX v-else class="readings-table">
      <DataTable :value="readings" size="small" lazy paginator :rows="readingsRows" :total-records="totalReadings" :first="readingsFirst" @page="onReadingsPage">
        <Column header="Datum">
          <template #body="{ data }">{{ fmtDateTime(data.takenAt) }}</template>
        </Column>
        <Column header="Wert">
          <template #body="{ data }">
            {{ fmt(data.value, detail!.decimals) }} {{ detail!.unit }}
            <Tag v-if="data.outsideTarget" severity="warn" value="außerhalb" />
          </template>
        </Column>
        <Column v-if="!isLevel" header="Absolut">
          <template #body="{ data }">{{ fmt(data.absoluteValue, detail!.decimals) }} {{ detail!.unit }}</template>
        </Column>
        <Column header="Quelle">
          <template #body="{ data }">
            <Tag :value="data.source" severity="secondary" />
          </template>
        </Column>
        <Column field="notes" header="Notiz">
          <template #body="{ data }"><span class="notes-cell" :title="data.notes ?? ''">{{ data.notes ?? '' }}</span></template>
        </Column>
        <Column v-if="canSeeFinance" header="Zahlung" style="width: 5rem">
          <template #body="{ data }">
            <Button
              :icon="data.linkedTransactions > 0 ? 'pi pi-euro' : 'pi pi-link'"
              :label="data.linkedTransactions > 0 ? String(data.linkedTransactions) : undefined"
              text
              rounded
              size="small"
              :severity="data.linkedTransactions > 0 ? 'primary' : 'secondary'"
              v-tooltip.left="data.linkedTransactions > 0 ? 'Verknüpfte Zahlungen anzeigen' : 'Zahlung verknüpfen'"
              @click="openReadingTransactions(data)"
            />
          </template>
        </Column>
        <Column style="width: 8rem">
          <template #body="{ data }">
            <div class="reading-actions">
              <!-- A single reading as evidence, e.g. the one at a move-out (#1548). -->
              <FileButton
                :members="[{ entity_type: 'meter_reading', entity_id: data.id }]"
                :title="readingTitle(data)"
                size="small"
              />
            </div>
            <div class="reading-actions" v-if="canEditReading(data)">
              <Button icon="pi pi-pencil" text rounded size="small" severity="secondary" v-tooltip.left="'Bearbeiten'" @click="openReadingEdit(data)" />
              <Button icon="pi pi-trash" text rounded size="small" severity="danger" v-tooltip.left="'Löschen'" @click="handleDeleteReading(data)" />
            </div>
          </template>
        </Column>
      </DataTable>
      </ScrollX>

      <!-- API keys -->
      <template v-if="canManageMeter">
        <div class="section-header">
          <h2><i class="pi pi-key" /> API-Keys</h2>
          <Button label="Neuer Key" icon="pi pi-plus" size="small" @click="openCreateKey" />
        </div>
        <div v-if="loadingKeys" class="info"><i class="pi pi-spin pi-spinner" /> Keys…</div>
        <div v-else-if="apiKeys.length === 0" class="info">Keine API-Keys vorhanden.</div>
        <ScrollX v-else class="keys-table">
        <DataTable :value="apiKeys" size="small">
          <Column field="name" header="Name" />
          <Column header="Erstellt">
            <template #body="{ data }">{{ fmtDateTime(data.createdAt) }}</template>
          </Column>
          <Column header="Zuletzt genutzt">
            <template #body="{ data }">{{ data.lastUsedAt ? fmtDateTime(data.lastUsedAt) : 'nie' }}</template>
          </Column>
          <Column header="Status">
            <template #body="{ data }">
              <Tag :value="data.disabledAt ? 'deaktiviert' : 'aktiv'" :severity="data.disabledAt ? 'danger' : 'success'" />
            </template>
          </Column>
          <Column style="width: 4rem">
            <template #body="{ data }">
              <Button icon="pi pi-trash" text rounded size="small" severity="danger" v-tooltip.left="'Löschen'" @click="handleDeleteKey(data)" />
            </template>
          </Column>
        </DataTable>
        </ScrollX>
      </template>
    </template>
    <div v-else class="info">Zähler nicht gefunden.</div>

    <MeterReadingTransactionsDialog
      v-model:visible="showReadingTransactions"
      :reading="transactionsReading"
      :can-edit="canEnter"
      @changed="onReadingTransactionsChanged"
    />

    <!-- Edit dialog -->
    <Dialog
    class="dialog-sm" v-model:visible="showEdit" header="Zähler bearbeiten" modal>
      <div class="form-grid">
        <label>Name
          <InputText v-model="editForm.name" autofocus />
        </label>
        <label>Typ
          <Select v-model="editForm.type" :options="typeOptions" option-label="label" option-value="value" />
        </label>
        <label v-if="!isLevel">Report-Rolle
          <Select v-model="editForm.role" :options="roleOptions" option-label="label" option-value="value" />
        </label>
        <template v-else>
          <label>Ziel von
            <InputNumber v-model="editForm.targetMin" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" placeholder="offen" />
          </label>
          <label>Ziel bis
            <InputNumber v-model="editForm.targetMax" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" placeholder="offen" />
          </label>
        </template>
        <label>Einheit
          <InputText v-model="editForm.unit" />
        </label>
        <label>Standort
          <InputText v-model="editForm.location" />
        </label>
        <label>Nachkommastellen
          <InputNumber v-model="editForm.decimals" :min="0" :max="3" show-buttons />
        </label>
        <label>Sichtbarkeit
          <Select v-model="editForm.groupId" :options="groupOptions" option-label="label" option-value="value" />
        </label>
        <label v-if="canSeeHome && homeSystems.length">Anlage
          <Select v-model="editForm.homeSystemId" :options="systemOptions" option-label="label" option-value="value" />
        </label>
        <label class="full">Notizen
          <Textarea v-model="editForm.notes" rows="2" auto-resize />
        </label>
      </div>
      <template #footer>
        <Button label="Abbrechen" text @click="showEdit = false" />
        <Button label="Speichern" icon="pi pi-check" :loading="saving" @click="handleSave" />
      </template>
    </Dialog>

    <!-- Replace device dialog -->
    <Dialog
    class="dialog-sm" v-model:visible="showReplace" header="Gerät ersetzen" modal>
      <p class="hint">
        Das aktuelle Gerät wird mit dem Endstand abgeschlossen; das neue Gerät startet
        beim angegebenen Wert. Der absolute Gesamtstand bleibt dadurch fortlaufend.
      </p>
      <div class="form-grid">
        <label>Wechsel am
          <DatePicker v-model="replaceForm.swapAt" show-time hour-format="24" date-format="dd.mm.yy" />
        </label>
        <label>Endstand altes Gerät
          <InputNumber v-model="replaceForm.finalValue" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" />
        </label>
        <label>Seriennummer neu
          <InputText v-model="replaceForm.newSerial" />
        </label>
        <label>Startwert neu
          <InputNumber v-model="replaceForm.newStartValue" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" />
        </label>
      </div>
      <template #footer>
        <Button label="Abbrechen" text @click="showReplace = false" />
        <Button label="Ersetzen" icon="pi pi-refresh" :loading="replacing" @click="handleReplace" />
      </template>
    </Dialog>

    <!-- Edit device dialog -->
    <Dialog
    class="dialog-sm" v-model:visible="showDeviceEdit" header="Gerät bearbeiten" modal>
      <div class="form-grid">
        <label>Seriennummer
          <InputText v-model="deviceForm.serialNumber" autofocus />
        </label>
        <label>Eingebaut am
          <DatePicker v-model="deviceForm.installedAt" show-time hour-format="24" date-format="dd.mm.yy" />
        </label>
        <label>Startwert
          <InputNumber v-model="deviceForm.startValue" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" />
        </label>
        <label>Ausgebaut am
          <DatePicker v-model="deviceForm.removedAt" show-time hour-format="24" date-format="dd.mm.yy" show-button-bar />
        </label>
        <label>Endwert
          <InputNumber v-model="deviceForm.endValue" :min-fraction-digits="0" :max-fraction-digits="3" :pt="decimalInputPt" />
        </label>
        <label class="full">Notiz
          <Textarea v-model="deviceForm.notes" rows="2" auto-resize />
        </label>
      </div>
      <template #footer>
        <Button label="Abbrechen" text @click="showDeviceEdit = false" />
        <Button label="Speichern" icon="pi pi-check" :loading="savingDevice" @click="handleSaveDevice" />
      </template>
    </Dialog>

    <!-- Reading entry / edit dialog -->
    <Dialog
    class="dialog-sm"
      v-model:visible="showReading"
      :header="readingForm.id === null ? 'Neue Ablesung' : 'Ablesung bearbeiten'"
      modal
    >
      <div class="form-grid form-grid--stack">
        <label>Zeitpunkt
          <DatePicker v-model="readingForm.takenAt" show-time hour-format="24" date-format="dd.mm.yy" />
        </label>
        <label>Zählerstand
          <div class="ocr-row">
            <InputNumber v-model="readingForm.value" :min-fraction-digits="0" :max-fraction-digits="3" autofocus class="ocr-input" :pt="decimalInputPt" />
            <Button
              v-if="readingForm.id === null"
              icon="pi pi-camera"
              severity="secondary"
              v-tooltip.top="'Foto-Erkennung'"
              :loading="ocrLoading"
              @click="triggerOcrUpload"
            />
          </div>
        </label>
        <Message v-if="ocrError" severity="warn" :closable="false" class="ocr-msg">{{ ocrError }}</Message>
        <label>Notiz
          <Textarea v-model="readingForm.notes" rows="2" auto-resize />
        </label>
      </div>
      <input ref="ocrFileInput" type="file" accept="image/*" capture="environment" style="display:none" @change="handleOcrFile" />
      <template #footer>
        <Button label="Abbrechen" text @click="showReading = false" />
        <Button label="Speichern" icon="pi pi-check" :loading="savingReading" @click="handleSaveReading" />
      </template>
    </Dialog>

    <!-- Create API key dialog -->
    <Dialog
    class="dialog-sm" v-model:visible="showCreateKey" header="Neuer API-Key" modal>
      <template v-if="!newKeyToken">
        <div class="form-grid form-grid--stack">
          <label>Bezeichnung
            <InputText v-model="newKeyName" autofocus placeholder="z.B. Shelly EM" />
          </label>
        </div>
      </template>
      <template v-else>
        <p class="hint">Der Token wird nur einmal angezeigt. Jetzt kopieren!</p>
        <div class="token-display">
          <code>{{ newKeyToken }}</code>
          <Button icon="pi pi-copy" text rounded severity="secondary" v-tooltip.top="'Kopieren'" @click="copyToken" />
        </div>
      </template>
      <template #footer>
        <template v-if="!newKeyToken">
          <Button label="Abbrechen" text @click="showCreateKey = false" />
          <Button label="Erstellen" icon="pi pi-plus" :loading="creatingKey" :disabled="!newKeyName.trim()" @click="handleCreateKey" />
        </template>
        <template v-else>
          <Button label="Schließen" @click="showCreateKey = false" />
        </template>
      </template>
    </Dialog>
  </PageLayout>
</template>

<style scoped>
/* Page frame and title: PageLayout (issue #1272). */
.info {
  padding: 2rem;
  text-align: center;
  color: var(--p-text-muted-color);
}
.detail-subtitle {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 1rem;
  color: var(--p-text-muted-color);
  font-size: var(--text-base);
  flex-wrap: wrap;
}
.detail-subtitle i {
  margin-right: 0.2rem;
}
.figures-bar {
  display: flex;
  gap: 1.5rem;
  margin-bottom: 1.5rem;
  padding: 1rem;
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  flex-wrap: wrap;
}
.figure {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 120px;
}
.figure-label {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.figure-value {
  font-weight: 600;
  font-size: var(--text-xl);
}
.figure-value--wrap {
  overflow-wrap: anywhere;
}
.figure-sub {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 1.5rem 0 0.75rem;
}
.section-header h2 {
  margin: 0;
  font-size: var(--text-xl);
}
.section-header h2 i {
  margin-right: 0.4rem;
}
.report-panel {
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  padding: 1rem;
}
.report-summary {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin-bottom: 1rem;
}
.report-summary strong {
  font-size: var(--text-xl);
}
.report-chart {
  height: 260px;
  min-width: 0;
}
.report-table {
  margin-top: 1rem;
}
/* Narrow screens: the ScrollX wrapper scrolls the table horizontally instead
   of squeezing every column until headers overlap and values break apart
   character by character. */
:deep(.p-datatable-table) {
  width: 100%;
  table-layout: auto;
}
:deep(.p-datatable-thead > tr > th),
:deep(.p-datatable-tbody > tr > td) {
  white-space: nowrap;
}
.report-table :deep(.p-datatable-table) {
  min-width: 26rem;
}
.device-table :deep(.p-datatable-table) {
  min-width: 44rem;
}
.readings-table :deep(.p-datatable-table) {
  min-width: 40rem;
}
.keys-table :deep(.p-datatable-table) {
  min-width: 34rem;
}
.notes-cell {
  display: inline-block;
  max-width: 16rem;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: bottom;
}
@media (max-width: 560px) {
  .section-header {
    align-items: flex-start;
    gap: 0.75rem;
    flex-direction: column;
  }
  .report-panel {
    padding: 0.75rem;
  }
  .report-chart {
    height: 220px;
  }
}
.reading-actions {
  display: flex;
  gap: 0.15rem;
  justify-content: flex-end;
}
.device-actions {
  display: flex;
  gap: 0.15rem;
  justify-content: flex-end;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
@media (max-width: 480px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
.form-grid--stack {
  grid-template-columns: 1fr;
}
.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: var(--text-base);
  color: var(--p-text-muted-color);
  min-width: 0;
}
.form-grid label.full {
  grid-column: 1 / -1;
}
.form-grid label > :deep(.p-inputtext),
.form-grid label > :deep(.p-select),
.form-grid label > :deep(.p-datepicker),
.form-grid label > :deep(.p-inputnumber),
.form-grid label > :deep(.p-textarea) {
  width: 100%;
}
.form-grid :deep(.p-inputnumber-input),
.form-grid :deep(.p-datepicker-input) {
  width: 100%;
}
.hint {
  color: var(--p-text-muted-color);
  font-size: var(--text-base);
  margin: 0 0 0.75rem;
}
.ocr-row {
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
}
.ocr-input {
  flex: 1;
  min-width: 0;
}
.ocr-msg {
  margin: 0;
}
.token-display {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  background: var(--p-content-hover-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
  padding: 0.5rem 0.75rem;
  word-break: break-all;
}
.token-display code {
  flex: 1;
  font-size: var(--text-md);
}
.partial-marker {
  margin-left: 0.35rem;
  font-size: var(--text-md);
  color: var(--p-text-muted-color);
}
.muted {
  color: var(--p-text-muted-color);
}
/* More consumption than a year ago is the unwelcome direction. */
.delta-up {
  color: var(--p-tag-warn-color);
}
.delta-down {
  color: var(--p-tag-success-color);
}
</style>
