import { apiFetch } from './client'

export type MeterType = 'electricity' | 'water' | 'gas' | 'operating_hours' | 'other'
/** `counter` only grows; `level` is a maintenance value that moves around a target (Haus › Anlagen). */
export type MeterKind = 'counter' | 'level'
export type MeterRole =
  | 'grid_import'
  | 'grid_export'
  | 'pv_production'
  | 'heat_pump_total'
  | 'heat_heating_total'
  | 'heat_heating_pv'
  | 'hot_water_total'
  | 'hot_water_pv'
  | 'ev_charger_total'
  | 'ev_charger_pv'
  | 'compressor_hours'
  | 'water_main'
  | 'water_garden'

export interface MeterListItem {
  id: number
  name: string
  type: MeterType
  role: MeterRole | null
  unit: string
  location: string | null
  notes: string | null
  decimals: number
  kind: MeterKind
  /** Target range of a level meter; null for counters and open ends. */
  targetMin: number | null
  targetMax: number | null
  /** The house system the meter belongs to, if any. */
  homeSystemId: number | null
  /** A level's latest reading lies outside its target range. */
  lastReadingOutside: boolean
  groupId: number | null
  /** Name of the group the meter is shared with, if any. */
  groupName: string | null
  /** Shared with the household group (#1647). */
  household: boolean
  ownerUserId: number
  ownerName: string
  /** The caller may edit, delete, swap devices and manage API keys. */
  canManage: boolean
  activeDeviceSerial: string | null
  lastReadingValue: number | null
  lastReadingAt: string | null
  absoluteTotal: number
}

export interface MeterDevice {
  id: number
  serialNumber: string | null
  installedAt: string
  removedAt: string | null
  startValue: number
  endValue: number | null
  notes: string | null
  active: boolean
  readingCount: number
  canDelete: boolean
}

export interface MeterDetail extends MeterListItem {
  createdAt: string
  updatedAt: string
  photoPath: string | null
  devices: MeterDevice[]
}

export interface InitialDeviceInput {
  serialNumber?: string
  installedAt: string
  startValue?: number
}

export interface CreateMeterRequest {
  name: string
  type: MeterType
  role?: MeterRole | null
  unit: string
  location?: string
  notes?: string
  decimals?: number
  groupId?: number | null
  /** Fixed once the meter exists. */
  kind?: MeterKind
  targetMin?: number | null
  targetMax?: number | null
  homeSystemId?: number | null
  device: InitialDeviceInput
}

export interface UpdateMeterRequest {
  name: string
  type: MeterType
  role?: MeterRole | null
  unit: string
  location?: string
  notes?: string
  decimals?: number
  groupId?: number | null
  targetMin?: number | null
  targetMax?: number | null
  homeSystemId?: number | null
}

export interface ReplaceDeviceRequest {
  swapAt: string
  finalValue: number
  newSerialNumber?: string
  newStartValue?: number
}

export interface UpdateMeterDeviceRequest {
  serialNumber?: string | null
  installedAt: string
  startValue: number
  removedAt?: string | null
  endValue?: number | null
  notes?: string | null
}

/** All visible meters, or only those in one collection (#1548). */
export function listMeters(opts: { collection?: number } = {}) {
  return apiFetch<{ meters: MeterListItem[] }>(opts.collection ? `/meters?collection=${opts.collection}` : '/meters')
}

export function getMeter(id: number) {
  return apiFetch<MeterDetail>(`/meters/${id}`)
}

export function createMeter(req: CreateMeterRequest) {
  return apiFetch<{ id: number }>('/meters', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

export function updateMeter(id: number, req: UpdateMeterRequest) {
  return apiFetch<MeterDetail>(`/meters/${id}`, {
    method: 'PUT',
    body: JSON.stringify(req),
  })
}

export function deleteMeter(id: number) {
  return apiFetch<{ deleted: boolean }>(`/meters/${id}`, {
    method: 'DELETE',
  })
}

export function replaceMeterDevice(id: number, req: ReplaceDeviceRequest) {
  return apiFetch<{ newDeviceId: number }>(`/meters/${id}/replace-device`, {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

export function updateMeterDevice(deviceId: number, req: UpdateMeterDeviceRequest) {
  return apiFetch<{ updated: boolean }>(`/meters/devices/${deviceId}`, {
    method: 'PUT',
    body: JSON.stringify(req),
  })
}

export function deleteMeterDevice(deviceId: number) {
  return apiFetch<{ deleted: boolean }>(`/meters/devices/${deviceId}`, {
    method: 'DELETE',
  })
}

// ── Readings (Etappe 3) ──────────────────────────────────────────────────────

export interface Reading {
  id: number
  deviceId: number
  deviceSerial: string | null
  value: number
  takenAt: string
  source: string
  notes: string | null
  enteredBy: number | null
  absoluteValue: number
  /** Finance transactions linked to this reading (Etappe 8). */
  linkedTransactions: number
  /** A level meter's reading outside its target range. */
  outsideTarget: boolean
}

export interface AddReadingRequest {
  value: number
  takenAt?: string
  notes?: string
  source?: 'manual' | 'ocr'
  photoPath?: string
  ocrConfidence?: number
}

export interface UpdateReadingRequest {
  value: number
  takenAt: string
  notes?: string
}

export function listReadings(meterId: number, limit = 100, offset = 0) {
  const q = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  return apiFetch<{ readings: Reading[]; total: number }>(`/meters/${meterId}/readings?${q}`)
}

export function addReading(meterId: number, req: AddReadingRequest) {
  return apiFetch<{ id: number }>(`/meters/${meterId}/readings`, {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

export function updateReading(readingId: number, req: UpdateReadingRequest) {
  return apiFetch<{ updated: boolean }>(`/meters/readings/${readingId}`, {
    method: 'PUT',
    body: JSON.stringify(req),
  })
}

export function deleteReading(readingId: number) {
  return apiFetch<{ deleted: boolean }>(`/meters/readings/${readingId}`, {
    method: 'DELETE',
  })
}

// ── Quick entry ─────────────────────────────────────────────────────────────

export interface QuickEntryItem extends MeterListItem {
  sortOrder: number
}

export interface QuickEntryConfig {
  items: QuickEntryItem[]
  availableMeters: MeterListItem[]
}

export function getQuickEntryConfig() {
  return apiFetch<QuickEntryConfig>('/meters/quick-entry')
}

export function saveQuickEntryConfig(meterIds: number[]) {
  return apiFetch<QuickEntryConfig>('/meters/quick-entry', {
    method: 'PUT',
    body: JSON.stringify({ meterIds }),
  })
}

// ── Reports (Etappe 6) ──────────────────────────────────────────────────────

export type MeterReportGranularity = 'day' | 'week' | 'month' | 'year'

export const METER_REPORT_GRANULARITY_LABELS: Record<MeterReportGranularity, string> = {
  day: 'Tag',
  week: 'Woche',
  month: 'Monat',
  year: 'Jahr',
}

export interface MeterReportBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  startReadingAt: string
  endReadingAt: string
  startValue: number
  endValue: number
  consumption: number
  intervals: number
  /** Share of the period actually spanned by readings, 0..1. */
  coverage: number
  /**
   * Coverage-weighted mean length of the reading intervals behind this period,
   * in days. A month built from one yearly reading has a coverage of 1 but a
   * mean interval of 365 — its value is interpolated, not measured.
   */
  meanIntervalDays: number | null
  /** Same period one year earlier; null unless both periods are fully covered. */
  previousConsumption: number | null
  deltaAbsolute: number | null
  /** Relative change of the daily rate, so a leap day or a 53-week year is not a change. */
  deltaPercent: number | null
}

/** Days in the bucket's period. */
export function periodDays(bucket: { periodStart: string; periodEnd: string }) {
  return (new Date(bucket.periodEnd).getTime() - new Date(bucket.periodStart).getTime()) / 86_400_000
}

/**
 * True when the value was spread out of readings much further apart than the
 * period itself — a monthly figure from yearly readings is not a measurement.
 */
export function isInterpolatedPeriod(bucket: {
  periodStart: string
  periodEnd: string
  meanIntervalDays: number | null
}) {
  return bucket.meanIntervalDays !== null && bucket.meanIntervalDays > periodDays(bucket) * 2
}

/**
 * How an interval between two readings is charged to report buckets.
 * `interpolated` spreads it over the periods it overlaps; `interval_start` is
 * the original Excel logic that charges it to the period it starts in.
 */
export type MeterReportAllocation = 'interpolated' | 'interval_start'

/** Coverage from which a period counts as fully measured (backend rule). */
export const COMPLETE_COVERAGE_THRESHOLD = 0.99

export function isCompletePeriod(bucket: { coverage: number }) {
  return bucket.coverage >= COMPLETE_COVERAGE_THRESHOLD
}

export interface MeterReport {
  meterId: number
  name: string
  unit: string
  decimals: number
  granularity: MeterReportGranularity
  allocation: MeterReportAllocation
  from: string | null
  to: string | null
  buckets: MeterReportBucket[]
  totalConsumption: number
}

export function getMeterReport(
  meterId: number,
  granularity: MeterReportGranularity = 'month',
  allocation: MeterReportAllocation = 'interpolated',
) {
  const q = new URLSearchParams({ granularity, allocation })
  return apiFetch<MeterReport>(`/meters/${meterId}/report?${q}`)
}

export type EnergyReportRole = MeterRole

export interface EnergyReportMeterRef {
  role: EnergyReportRole
  meterId: number
  name: string
}

export type EnergyBucketWarning =
  /** More exported than produced — usually readings taken on different days. */
  | 'export_exceeds_production'
  /** Heat pump + wallbox exceed the total — a sub-meter not fed from grid_import. */
  | 'exclusion_exceeds_total'

export const ENERGY_BUCKET_WARNING_LABELS: Record<EnergyBucketWarning, string> = {
  export_exceeds_production:
    'Einspeisung größer als Produktion — die Zähler wurden vermutlich an verschiedenen Tagen abgelesen.',
  exclusion_exceeds_total:
    'Wärmepumpe und Wallbox zusammen größer als der Gesamtverbrauch — ein Unterzähler hängt wohl nicht am Netzbezug.',
}

export interface EnergyReportBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  /** Lowest coverage among the contributing meters, 0..1. */
  coverage: number
  /** Full PV set present and fully measured; only these feed `totals`. */
  complete: boolean
  warnings: EnergyBucketWarning[]
  gridImport: number | null
  gridExport: number | null
  production: number | null
  selfConsumption: number | null
  totalConsumption: number | null
  consumptionWithoutHeatPumpAndEv: number | null
  autarky: number | null
  selfConsumptionRate: number | null
  heatPumpTotal: number | null
  heatHeatingTotal: number | null
  heatHeatingPv: number | null
  heatHeatingGrid: number | null
  heatHeatingPvShare: number | null
  hotWaterTotal: number | null
  hotWaterPv: number | null
  hotWaterGrid: number | null
  hotWaterPvShare: number | null
  evChargerTotal: number | null
  evChargerPv: number | null
  evChargerGrid: number | null
  evChargerPvShare: number | null
  costs: EnergyTariffCosts | null
}

export interface EnergyTariffCosts {
  gridImportCostEur: number | null
  baseCostEur: number | null
  feedInRevenueEur: number | null
  avoidedGridCostEur: number | null
  /** VAT owed on the self-consumed kWh while Regelbesteuerung applies. */
  selfConsumptionVatEur: number | null
  pvBenefitEur: number | null
  netElectricityCostEur: number | null
  noPvElectricityCostEur: number | null
}

export interface EnergyReport {
  unit: string
  decimals: number
  granularity: MeterReportGranularity
  allocation: MeterReportAllocation
  from: string | null
  to: string | null
  meters: EnergyReportMeterRef[]
  missingRoles: EnergyReportRole[]
  /** Roles carried by more than one visible meter; only the first is used. */
  duplicateRoles: EnergyReportRole[]
  buckets: EnergyReportBucket[]
  totals: Omit<
    EnergyReportBucket,
    'key' | 'label' | 'periodStart' | 'periodEnd' | 'coverage' | 'complete' | 'warnings'
  >
  hasTariffs: boolean
}

export function getEnergyReport(
  granularity: MeterReportGranularity = 'month',
  allocation: MeterReportAllocation = 'interpolated',
) {
  const q = new URLSearchParams({ granularity, allocation })
  return apiFetch<EnergyReport>(`/meters/reports/energy?${q}`)
}

// ── Consumption trends ─────────────────────────────────────────────────────

export type TrendDirection = 'rising' | 'falling' | 'stable' | 'unknown'
/** What the reported direction is based on. */
export type TrendDirectionBasis = 'year_over_year' | 'regression' | 'none'

export interface TrendPoint {
  key: string
  label: string
  /** Consumption in that month; null if the month is not fully measured. */
  value: number | null
  /** That month plus the eleven before it; null if any of them is missing. */
  rolling12: number | null
}

export interface ConsumptionTrend {
  key: string
  label: string
  unit: string
  decimals: number
  meterIds: number[]
  /** Last twelve fully measured months. */
  current12: number | null
  /** The twelve months before those. */
  previous12: number | null
  changeAbsolute: number | null
  changePercent: number | null
  /** Change of the annual total per year, from a regression over rolling12. */
  slopePerYear: number | null
  /** Rolling-12 points the regression ran over. */
  trendPoints: number
  direction: TrendDirection
  /** Whether the direction compares two full years or reads the regression. */
  directionBasis: TrendDirectionBasis
  monthsAvailable: number
  rangeStart: string | null
  rangeEnd: string | null
  points: TrendPoint[]
}

export interface ConsumptionTrendsReport {
  generatedAt: string
  trends: ConsumptionTrend[]
}

export function getConsumptionTrends() {
  return apiFetch<ConsumptionTrendsReport>('/meters/reports/trends')
}

// ── PV economics / cost per application ────────────────────────────────────

export interface PvEconomicsBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  /** Electricity cost as it actually was, with the PV system. */
  netElectricityCostEur: number | null
  /** What the same consumption would have cost bought entirely from the grid. */
  noPvElectricityCostEur: number | null
  savingsEur: number | null
  pvBenefitEur: number | null
  /** VAT owed on the self-consumed kWh in this period; null while none applies. */
  selfConsumptionVatEur: number | null
  cumulativeSavingsEur: number | null
  cumulativePvBenefitEur: number | null
  /** Fully measured period with the whole PV set; only these feed the amortisation. */
  complete: boolean
}

export interface PvAmortization {
  investmentNetEur: number | null
  investmentVatEur: number | null
  /** Input VAT the tax office paid back; it never has to earn itself back. */
  investmentVatRefundedEur: number | null
  /** Out of pocket: net + VAT − refunded VAT. */
  investmentTotalEur: number | null
  /** Expected yearly return of the money, as a ratio (0.05 = 5 %). */
  expectedReturnRate: number | null
  /** Return forgone over the measured months, as a flat yearly amount × `yearsElapsed`. */
  opportunityCostEur: number | null
  /** PV benefit accumulated over the whole measured history. */
  cumulativePvBenefitEur: number
  remainingEur: number | null
  remainingWithOpportunityEur: number | null
  /** Benefit of the last twelve fully measured, consecutive months; null while there is a gap. */
  benefitLast12MonthsEur: number | null
  /** Fully measured months the benefit was accumulated over. */
  measuredMonths: number
  /** `measuredMonths` / 12 — the time basis of both benefit and opportunity cost. */
  yearsElapsed: number
  payoffReached: boolean
  projectedPayoffDate: string | null
  projectedPayoffDateWithOpportunity: string | null
}

export interface ApplicationCost {
  totalKwh: number | null
  pvKwh: number | null
  gridKwh: number | null
  costEur: number | null
}

export interface UsageCostBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  heating: ApplicationCost
  hotWater: ApplicationCost
  /**
   * Heat pump consumption the sub-meters do not account for (whole-pump meter
   * minus heating and hot water), or the whole pump where there are no
   * sub-meters. Valued at the grid price — its PV share is not metered.
   */
  heatPumpRest: ApplicationCost
  evCharger: ApplicationCost
  household: ApplicationCost
  /** Standing charge, which belongs to no single application. */
  baseCostEur: number | null
  totalCostEur: number | null
}

export interface EconomicsReport {
  granularity: MeterReportGranularity
  currency: 'EUR'
  from: string | null
  to: string | null
  hasTariffs: boolean
  hasInvestmentData: boolean
  pv: {
    buckets: PvEconomicsBucket[]
    totalSavingsEur: number | null
    totalPvBenefitEur: number | null
  /** VAT on the self-consumption already deducted from the benefit above. */
  totalSelfConsumptionVatEur: number | null
    totalNetElectricityCostEur: number | null
    totalNoPvElectricityCostEur: number | null
    amortization: PvAmortization | null
  }
  usageCosts: {
    buckets: UsageCostBucket[]
    totals: Omit<UsageCostBucket, 'key' | 'label' | 'periodStart' | 'periodEnd'>
  }
  /** One entry per visible water meter; empty without water tariffs. */
  water: WaterCostReport[]
}

export interface WaterCostBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  volume: number
  waterCostEur: number | null
  sewageCostEur: number | null
  baseCostEur: number | null
  totalCostEur: number | null
}

export interface WaterCostReport {
  meterId: number
  name: string
  unit: string
  buckets: WaterCostBucket[]
  totalVolume: number
  totalCostEur: number | null
}

export function getEconomicsReport(granularity: MeterReportGranularity = 'month') {
  const q = new URLSearchParams({ granularity })
  return apiFetch<EconomicsReport>(`/meters/reports/economics?${q}`)
}

// ── Technology comparisons (gas heating / petrol car) ──────────────────────

export interface ComparisonAssumption {
  kind: ElectricityTariffKind
  label: string
  amount: number
  unit: ElectricityTariffUnit
  /** From when this value applied; several entries of one kind form a series. */
  validFrom: string
}

/** Where the heat pump electricity of the comparison comes from. */
export type HeatSource =
  /** Heating and hot water sub-meters. */
  | 'sub_meters'
  /** The whole-pump meter; no PV split is metered. */
  | 'heat_pump_total'
  /** Only the heating sub-meter — hot water is missing from the comparison. */
  | 'heating_only'
  /** Only the hot-water sub-meter — heating is missing from the comparison. */
  | 'hot_water_only'

/** A figure with the range the SCOP uncertainty spans. */
export interface CostRange {
  low: number | null
  mid: number | null
  high: number | null
}

export interface HeatingComparisonBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  heatPumpKwh: number | null
  /** PV share of it; null when no PV sub-meter exists. */
  heatPumpPvKwh: number | null
  heatPumpGridKwh: number | null
  /** Grid share at the work price, PV share at the feed-in tariff. */
  heatPumpCostEur: number | null
  heatDeliveredKwh: CostRange
  gasKwh: CostRange
  gasCostEur: CostRange
  /** Positive = the heat pump was cheaper. */
  savingsEur: CostRange
  /** Gas emissions avoided minus the emissions of the grid share. */
  avoidedCo2Kg: CostRange
  /** Both sides known — only these feed the totals. */
  compared: boolean
}

export interface HeatingComparison {
  buckets: HeatingComparisonBucket[]
  /** Span of the compared periods; null if none. */
  periodStart: string | null
  periodEnd: string | null
  comparedPeriods: number
  heatSource: HeatSource | null
  totalHeatPumpKwh: number | null
  totalHeatPumpCostEur: number | null
  totalGasCostEur: CostRange
  totalSavingsEur: CostRange
  avoidedCo2Kg: number | null
  avoidedCo2Range: CostRange
  scop: number | null
  scopRange: { low: number; high: number } | null
  assumptions: ComparisonAssumption[]
}

export interface CarComparisonBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  chargedKwh: number | null
  chargedPvKwh: number | null
  chargedGridKwh: number | null
  /** Grid share at the work price, PV share at the feed-in tariff. */
  evCostEur: number | null
  /** From the charged kWh after charging losses. */
  kilometers: number | null
  petrolLitres: number | null
  petrolCostEur: number | null
  /** Positive = the EV was cheaper. */
  savingsEur: number | null
  avoidedCo2Kg: number | null
  compared: boolean
}

export interface CarComparison {
  buckets: CarComparisonBucket[]
  /** Span of the compared periods; null if none. */
  periodStart: string | null
  periodEnd: string | null
  comparedPeriods: number
  totalChargedKwh: number | null
  totalKilometers: number | null
  totalEvCostEur: number | null
  totalPetrolCostEur: number | null
  totalSavingsEur: number | null
  evCentsPerKm: number | null
  petrolCentsPerKm: number | null
  avoidedCo2Kg: number | null
  /** Share of the wallbox reading lost before the battery, as used. */
  chargingLoss: number
  assumptions: ComparisonAssumption[]
}

export interface ComparisonsReport {
  granularity: MeterReportGranularity
  currency: 'EUR'
  from: string | null
  to: string | null
  hasHeatingAssumptions: boolean
  hasCarAssumptions: boolean
  heating: HeatingComparison | null
  car: CarComparison | null
}

export function getComparisonsReport(granularity: MeterReportGranularity = 'month') {
  const q = new URLSearchParams({ granularity })
  return apiFetch<ComparisonsReport>(`/meters/reports/comparisons?${q}`)
}

// ── Equipment condition ────────────────────────────────────────────────────

export interface OperatingHoursBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  hours: number
  /** Share of the measured time the machine actually ran; above 1 the reading is implausible. */
  runtimeShare: number | null
  /** More hours counted than the measured time contains. */
  implausible: boolean
  coverage: number
}

export interface OperatingHoursMetric {
  meterId: number
  name: string
  unit: string
  buckets: OperatingHoursBucket[]
  totalHours: number
  /** Runtime share over the fully measured periods, weighted by their length. */
  averageRuntimeShare: number | null
}

export interface CompressorEfficiencyBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  electricityKwh: number | null
  compressorHours: number | null
  /** Electricity per hour of running — rising means losing efficiency. */
  kwhPerHour: number | null
  /** Same period a year earlier. */
  previousYearKwhPerHour: number | null
}

export interface CompressorEfficiency {
  electricityMeterId: number
  hoursMeterId: number
  buckets: CompressorEfficiencyBucket[]
  earliestKwhPerHour: number | null
  latestKwhPerHour: number | null
  /** Period the latest value belongs to. */
  latestKey: string | null
  previousYearKwhPerHour: number | null
  /** Latest period against the same period a year earlier. */
  changePercent: number | null
  /** Regression over calendar time. */
  slopePerYear: number | null
}

export interface WaterBaselineBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  /** Lowest daily rate among the reading intervals starting in this period; null when too sparse. */
  minDailyRate: number | null
  averageDailyRate: number | null
  intervals: number
  shortestIntervalDays: number | null
  /** Days of the period covered by intervals starting in it. */
  measuredDays: number
}

export interface WaterBaseline {
  meterId: number
  name: string
  unit: string
  buckets: WaterBaselineBucket[]
  latestMinDailyRate: number | null
  latestKey: string | null
  previousYearMinDailyRate: number | null
  changePercent: number | null
  slopePerYear: number | null
  /** No period had readings close enough together for a baseline. */
  tooSparse: boolean
}

export interface PvYieldBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  productionKwh: number
  /** Installed capacity in force in that year. */
  capacityKwp: number | null
  /** kWh per installed kWp — comparable across weather years. */
  yieldPerKwp: number | null
  coverage: number
}

export interface PvYieldReport {
  meterId: number
  /** Current installed capacity. */
  capacityKwp: number
  /** Always calendar years, whatever granularity the report was asked for. */
  buckets: PvYieldBucket[]
  latestYieldPerKwp: number | null
  latestKey: string | null
  previousYearYieldPerKwp: number | null
  changeVsPreviousYearPercent: number | null
  medianYieldPerKwp: number | null
  changeVsMedianPercent: number | null
  bestYieldPerKwp: number | null
  changeVsBestPercent: number | null
}

export interface EquipmentReport {
  granularity: MeterReportGranularity
  from: string | null
  to: string | null
  operatingHours: OperatingHoursMetric[]
  compressorEfficiency: CompressorEfficiency | null
  waterBaselines: WaterBaseline[]
  pvYield: PvYieldReport | null
  /** Roles a figure would need and the household has not assigned. */
  missingRoles: EnergyReportRole[]
  duplicateRoles: EnergyReportRole[]
}

export function getEquipmentReport(granularity: MeterReportGranularity = 'month') {
  const q = new URLSearchParams({ granularity })
  return apiFetch<EquipmentReport>(`/meters/reports/equipment?${q}`)
}

// ── Electricity tariffs / prices ───────────────────────────────────────────

export type ElectricityTariffKind =
  | 'grid_import'
  | 'base_price'
  | 'feed_in'
  | 'self_consumption_value'
  | 'pv_investment_net'
  | 'pv_investment_vat'
  | 'pv_vat_refunded'
  | 'self_consumption_vat_rate'
  | 'expected_return_rate'
  // Assumptions for the gas-heating / petrol-car comparisons.
  | 'gas_price'
  | 'gas_base_price'
  | 'boiler_efficiency'
  | 'heat_pump_scop'
  | 'ev_consumption'
  | 'ev_charging_loss'
  | 'petrol_consumption'
  | 'petrol_price'
  | 'grid_co2'
  | 'gas_co2'
  | 'petrol_co2'
  | 'pv_capacity_kwp'
  | 'water_price'
  | 'water_base_price'
  | 'sewage_price'
  | 'heating_degree_days'

export type ElectricityTariffUnit =
  | 'eur_per_kwh'
  | 'eur_per_month'
  | 'eur'
  | 'ratio'
  | 'kwh_per_100km'
  | 'l_per_100km'
  | 'eur_per_l'
  | 'kg_per_kwh'
  | 'kg_per_l'
  | 'kw'
  | 'eur_per_m3'
  | 'kd'

export interface ElectricityTariff {
  id: number
  kind: ElectricityTariffKind
  validFrom: string
  amount: number
  unit: ElectricityTariffUnit
  taxStatus: string | null
  name: string | null
  capacityLimitKw: number | null
  source: Record<string, unknown> | null
}

export interface UpsertElectricityTariffRequest {
  kind: ElectricityTariffKind
  validFrom: string
  amount: number
  unit: ElectricityTariffUnit
  taxStatus?: string | null
  name?: string | null
  capacityLimitKw?: number | null
}

/** Whose tariffs apply: the household's (#1647) or the caller's own. */
export interface TariffScope {
  kind: 'personal' | 'household'
  householdName: string | null
}

export function listElectricityTariffs() {
  return apiFetch<{ tariffs: ElectricityTariff[]; scope: TariffScope }>('/meters/tariffs/electricity')
}

// ── Household (#1647) ────────────────────────────────────────────────────────

export interface MeterHouseholdGroup {
  id: number
  name: string
  myRole: 'owner' | 'member'
}

export interface MeterHouseholdCandidate extends MeterHouseholdGroup {
  household: boolean
}

export interface MeterHouseholdState {
  household: MeterHouseholdGroup | null
  groups: MeterHouseholdCandidate[]
  privateMeterCount: number
}

export function getMeterHousehold() {
  return apiFetch<MeterHouseholdState>('/meters/household')
}

export function setMeterHousehold(groupId: number | null) {
  return apiFetch<MeterHouseholdState>('/meters/household', {
    method: 'PUT',
    body: JSON.stringify({ groupId }),
  })
}

export function shareMetersWithHousehold() {
  return apiFetch<{ shared: number }>('/meters/household/share', { method: 'POST' })
}

export function createElectricityTariff(req: UpsertElectricityTariffRequest) {
  return apiFetch<ElectricityTariff>('/meters/tariffs/electricity', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

export function updateElectricityTariff(id: number, req: UpsertElectricityTariffRequest) {
  return apiFetch<ElectricityTariff>(`/meters/tariffs/electricity/${id}`, {
    method: 'PUT',
    body: JSON.stringify(req),
  })
}

export function deleteElectricityTariff(id: number) {
  return apiFetch<{ deleted: boolean }>(`/meters/tariffs/electricity/${id}`, {
    method: 'DELETE',
  })
}

/** One row of a tariff/assumption import file. */
export interface TariffImportEntry {
  kind: string
  validFrom: string
  amount: number
  unit: string
  taxStatus?: string | null
  name?: string | null
  capacityLimitKw?: number | null
  source?: Record<string, unknown> | null
}

export interface TariffImportResult {
  created: number
  updated: number
  failed: number
  errors: Array<{ index: number; message: string }>
}

export function importTariffFile(entries: TariffImportEntry[]) {
  return apiFetch<TariffImportResult>('/meters/tariffs/import', {
    method: 'POST',
    body: JSON.stringify({ entries }),
  })
}

// ── API Keys (Etappe 5) ─────────────────────────────────────────────────────

export interface ApiKey {
  id: number
  meterId: number
  name: string
  createdAt: string
  lastUsedAt: string | null
  disabledAt: string | null
}

export interface CreateApiKeyResult extends ApiKey {
  token: string
}

export function listApiKeys(meterId: number) {
  return apiFetch<{ keys: ApiKey[] }>(`/meters/${meterId}/api-keys`)
}

export function createApiKey(meterId: number, name: string) {
  return apiFetch<CreateApiKeyResult>(`/meters/${meterId}/api-keys`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
}

export function deleteApiKey(keyId: number) {
  return apiFetch<{ deleted: boolean }>(`/meters/api-keys/${keyId}`, {
    method: 'DELETE',
  })
}

// ── OCR (Etappe 4) ─────────────────────────────────────────────────────────

export interface MeterOcrResult {
  value: number | null
  confidence: number
  photoPath: string
  rawText: string
}

export function ocrMeterReading(meterId: number, imageFile: File) {
  return apiFetch<MeterOcrResult>(`/meters/${meterId}/readings/ocr`, {
    method: 'POST',
    body: imageFile,
    headers: {
      'Content-Type': imageFile.type || 'image/jpeg',
      'X-File-Name': imageFile.name,
    },
  })
}

/** Human-readable German labels for the meter types. */
export const METER_TYPE_LABELS: Record<MeterType, string> = {
  electricity: 'Strom',
  water: 'Wasser',
  gas: 'Gas',
  operating_hours: 'Betriebsstunden',
  other: 'Sonstiges',
}

/** German labels for the meter kinds. */
export const METER_KIND_LABELS: Record<MeterKind, string> = {
  counter: 'Zählerstand (steigt, Verbrauch)',
  level: 'Messwert (schwankt, Zielbereich)',
}

/** PrimeIcons class per meter type, for list/detail rendering. */
export const METER_TYPE_ICONS: Record<MeterType, string> = {
  electricity: 'pi pi-bolt',
  water: 'pi pi-cloud',
  gas: 'pi pi-cloud',
  operating_hours: 'pi pi-clock',
  other: 'pi pi-sliders-h',
}

/** Human-readable German labels for optional energy report roles. */
export const METER_ROLE_LABELS: Record<MeterRole, string> = {
  grid_import: 'Netzbezug',
  grid_export: 'Einspeisung',
  pv_production: 'PV-Produktion',
  heat_pump_total: 'Wärmepumpe gesamt',
  heat_heating_total: 'Heizung gesamt',
  heat_heating_pv: 'Heizung PV',
  hot_water_total: 'Warmwasser gesamt',
  hot_water_pv: 'Warmwasser PV',
  ev_charger_total: 'E-Auto/Wallbox gesamt',
  ev_charger_pv: 'E-Auto/Wallbox PV',
  compressor_hours: 'Verdichter-Betriebsstunden',
  water_main: 'Wasser Hausanschluss',
  water_garden: 'Wasser Garten (ohne Abwasser)',
}

export const ELECTRICITY_TARIFF_KIND_LABELS: Record<ElectricityTariffKind, string> = {
  grid_import: 'Arbeitspreis Netzbezug',
  base_price: 'Grundpreis',
  feed_in: 'Einspeisevergütung',
  self_consumption_value: 'Eigenverbrauchswert',
  pv_investment_net: 'PV-Invest netto',
  pv_investment_vat: 'PV-MwSt.',
  pv_vat_refunded: 'PV-MwSt. erstattet',
  self_consumption_vat_rate: 'USt. Eigenverbrauch',
  expected_return_rate: 'Erwartete Rendite/Jahr',
  gas_price: 'Gaspreis',
  gas_base_price: 'Gas-Grundpreis',
  boiler_efficiency: 'Kesselwirkungsgrad',
  heat_pump_scop: 'Jahresarbeitszahl (JAZ)',
  ev_consumption: 'Verbrauch E-Auto',
  ev_charging_loss: 'Ladeverluste E-Auto',
  petrol_consumption: 'Verbrauch Benziner',
  petrol_price: 'Benzinpreis',
  grid_co2: 'CO₂-Faktor Netzstrom',
  gas_co2: 'CO₂-Faktor Erdgas',
  petrol_co2: 'CO₂-Faktor Benzin',
  pv_capacity_kwp: 'PV-Anlagenleistung',
  water_price: 'Wasserpreis',
  water_base_price: 'Wasser-Grundgebühr',
  sewage_price: 'Abwasserpreis',
  heating_degree_days: 'Gradtagzahl (Monat)',
}

/** Plain-language explanation of what the value means, shown under the tariff form. */
export const ELECTRICITY_TARIFF_KIND_EXPLANATIONS: Record<ElectricityTariffKind, string> = {
  grid_import: 'Was du pro kWh für Strom aus dem Netz zahlst.',
  base_price: 'Monatliche Grundgebühr des Stromlieferanten, unabhängig vom Verbrauch.',
  feed_in: 'Was du pro eingespeister kWh vom Netzbetreiber vergütet bekommst.',
  self_consumption_value:
    'Was dir eine selbst verbrauchte PV-kWh wert ist — üblicherweise dein Arbeitspreis Netzbezug, weil genau den sparst du dir.',
  pv_investment_net: 'Anschaffungskosten der PV-Anlage ohne Mehrwertsteuer.',
  pv_investment_vat: 'Mehrwertsteuer auf die Anschaffungskosten der PV-Anlage.',
  pv_vat_refunded:
    'Vorsteuer, die das Finanzamt auf die Anlage erstattet hat. Bei Regelbesteuerung ist das in der Regel die volle PV-MwSt. — dann hier denselben Betrag eintragen. Die Amortisation zieht ihn ab: zurückerstattetes Geld muss sich nicht erwirtschaften. Eine Erweiterung bekommt eine eigene Zeile.',
  self_consumption_vat_rate:
    'Umsatzsteuersatz auf den Eigenverbrauch (unentgeltliche Wertabgabe), solange Regelbesteuerung gilt — z. B. 0,19. Wird auf den Wert des Eigenverbrauchs gerechnet und vom PV-Nutzen abgezogen. Beim Wechsel zur Kleinunternehmerregelung eine zweite Zeile mit 0 und dem Wechseldatum anlegen; die Jahre davor bleiben unverändert.',
  expected_return_rate:
    'Rendite pro Jahr, die das investierte Geld anderswo erwartungsgemäß gebracht hätte (z. B. 0,05 für 5 %). Daraus werden die Opportunitätskosten der Amortisation berechnet.',
  gas_price: 'Gas-Arbeitspreis pro kWh, für den Vergleich mit einer Gasheizung.',
  gas_base_price: 'Monatliche Grundgebühr eines Gasanschlusses, für den Vergleich mit einer Gasheizung.',
  boiler_efficiency:
    'Wirkungsgrad eines Gaskessels (0..1): wie viel der eingesetzten Gasenergie tatsächlich als Wärme ankommt. Ein moderner Brennwertkessel liegt nahe 1.',
  heat_pump_scop:
    'Jahresarbeitszahl (JAZ/SCOP) der Wärmepumpe: wie viel kWh Wärme sie im Schnitt aus 1 kWh Strom macht. Ohne Wärmemengenzähler eine Schätzung — der Report zeigt deshalb eine Bandbreite.',
  ev_consumption:
    'Stromverbrauch des E-Autos in kWh je 100 km, wie ihn das Auto anzeigt (ab Batterie).',
  ev_charging_loss:
    'Anteil des an der Wallbox gemessenen Stroms, der beim Laden verloren geht (z. B. 0,1 für 10 %). Die Wallbox zählt mehr, als in der Batterie ankommt; ohne diesen Wert werden die gefahrenen Kilometer überschätzt.',
  petrol_consumption: 'Verbrauch eines vergleichbaren Benziners in Liter je 100 km.',
  petrol_price:
    'Benzinpreis pro Liter, für den Vergleich mit einem Verbrenner, „gültig ab“ = Monatserster. Normalerweise nicht nötig: Mit „Benzinpreise abrufen“ werden die Monatsmittel aus dem EU-Ölbulletin geholt (Euro-Super 95, Bundesdurchschnitt inkl. Steuern), ab dem ersten Monat mit Wallbox-Ablesung. Eigene Werte hier oder per Datei-Import bleiben erhalten.',
  grid_co2: 'CO₂-Ausstoß pro kWh Netzstrom (Strommix), für die CO₂-Bilanz.',
  gas_co2: 'CO₂-Ausstoß pro kWh verbranntes Erdgas, für die CO₂-Bilanz.',
  petrol_co2: 'CO₂-Ausstoß pro Liter verbranntes Benzin, für die CO₂-Bilanz.',
  pv_capacity_kwp: 'Installierte Anlagenleistung der PV-Anlage in kWp, für den Ertrag je kWp.',
  water_price: 'Frischwasserpreis pro m³.',
  water_base_price: 'Monatliche Grundgebühr des Wasseranschlusses.',
  sewage_price:
    'Abwasserpreis pro m³ — wird meist auf dieselbe gemessene Wassermenge berechnet wie der Frischwasserpreis.',
  heating_degree_days:
    'Gradtagzahl eines Monats in Kelvin-Tagen (Kd, nach VDI 2067), „gültig ab“ = Monatserster. Damit rechnet der Heizungs-Report den Verbrauch witterungsbereinigt. Normalerweise nicht nötig: mit hinterlegtem Wohnort werden die Werte automatisch aus dem Wetter-Archiv geholt. Eigene Werte hier oder per Datei-Import bleiben erhalten. Erklärung unter „Was sind Gradtage?“ beim Heizungs-Report.',
}

export const ELECTRICITY_TARIFF_UNIT_LABELS: Record<ElectricityTariffUnit, string> = {
  eur_per_kwh: '€/kWh',
  eur_per_month: '€/Monat',
  eur: '€',
  ratio: 'Faktor',
  kwh_per_100km: 'kWh/100 km',
  l_per_100km: 'l/100 km',
  eur_per_l: '€/l',
  kg_per_kwh: 'kg CO₂/kWh',
  kg_per_l: 'kg CO₂/l',
  kw: 'kWp',
  eur_per_m3: '€/m³',
  kd: 'Kd',
}

// ── Season profile (report A3) ─────────────────────────────────────────────

export type SeasonProfileMetricKey = 'autarky' | 'selfConsumptionRate'

export interface SeasonProfileYear {
  year: number
  /** Index 0 = January … 11 = December; null where the month is not fully measured. */
  months: Array<number | null>
  average: number | null
  measuredMonths: number
}

export interface SeasonProfileMetric {
  key: SeasonProfileMetricKey
  label: string
  years: SeasonProfileYear[]
  monthAverages: Array<number | null>
  min: number | null
  max: number | null
}

export interface SeasonProfileReport {
  metrics: SeasonProfileMetric[]
  monthsMeasured: number
}

export function getSeasonProfile() {
  return apiFetch<SeasonProfileReport>('/meters/reports/season-profile')
}

// ── Weather-adjusted heating (report C3) ───────────────────────────────────

export type HeatingReferenceSource = 'degree_days' | 'estimated'

export interface HeatingWeatherBucket {
  key: string
  label: string
  periodStart: string
  periodEnd: string
  heatingKwh: number | null
  degreeDays: number | null
  kwhPerDegreeDay: number | null
  /** Consumption normalised to a normal month; only with a degree-day series. */
  adjustedKwh: number | null
  typicalKwh: number | null
  deviationPercent: number | null
}

export interface HeatingWeatherYear {
  year: number
  measuredMonths: number
  heatingKwh: number | null
  degreeDays: number | null
  kwhPerDegreeDay: number | null
  adjustedKwh: number | null
}

export interface HeatingWeatherReport {
  meterId: number | null
  meterName: string | null
  unit: string
  source: HeatingReferenceSource | null
  degreeDayMonths: number
  normalDegreeDays: Array<number | null>
  typicalKwh: Array<number | null>
  referenceYears: number
  buckets: HeatingWeatherBucket[]
  years: HeatingWeatherYear[]
  latestKwhPerDegreeDay: number | null
  previousKwhPerDegreeDay: number | null
  changePercent: number | null
  slopePerYear: number | null
}

export function getHeatingWeatherReport() {
  return apiFetch<HeatingWeatherReport>('/meters/reports/heating-weather')
}

// ── Advance payments vs. actual cost (report E3) ───────────────────────────

export interface AdvancePaymentYear {
  year: number
  paidEur: number
  transactions: number
  actualCostEur: number | null
  /** paid − actual; positive means a refund is to be expected. */
  expectedSettlementEur: number | null
  partial: boolean
}

export interface AdvancePaymentMeter {
  meterId: number
  name: string
  type: MeterType
  years: AdvancePaymentYear[]
}

export interface AdvancePaymentsReport {
  currency: 'EUR'
  meters: AdvancePaymentMeter[]
}

export function getAdvancePaymentsReport() {
  return apiFetch<AdvancePaymentsReport>('/meters/reports/advance-payments')
}

// ── Anomalies (Etappe 7) ───────────────────────────────────────────────────

export type MeterAnomalyType =
  | 'consumption_spike'
  | 'consumption_drop'
  | 'standstill'
  | 'negative_consumption'
export type MeterAnomalyStatus = 'pending' | 'confirmed' | 'dismissed'

export interface MeterAnomalyItem {
  id: number
  meterId: number
  meterName: string
  meterType: MeterType
  unit: string
  decimals: number
  type: MeterAnomalyType
  status: MeterAnomalyStatus
  score: number | null
  intervalStart: string
  intervalEnd: string
  readingId: number | null
  details: Record<string, unknown>
  message: string
  createdAt: string
  resolvedAt: string | null
}

export const METER_ANOMALY_TYPE_LABELS: Record<MeterAnomalyType, string> = {
  consumption_spike: 'Verbrauchssprung',
  consumption_drop: 'Verbrauchseinbruch',
  standstill: 'Stillstand',
  negative_consumption: 'Rückläufiger Zählerstand',
}

export function listMeterAnomalies(status: 'pending' | 'all' = 'pending') {
  const q = new URLSearchParams({ status })
  return apiFetch<{ anomalies: MeterAnomalyItem[]; total: number }>(`/meters/anomalies?${q}`)
}

export function setMeterAnomalyStatus(id: number, status: MeterAnomalyStatus) {
  return apiFetch<{ ok: boolean }>(`/meters/anomalies/${id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  })
}

export interface MeterAnomalyRunResult {
  meters: number
  anomaliesFound: number
  anomaliesCreated: number
  anomaliesWithdrawn: number
}

export function runMeterAnomalyDetection(reset = false) {
  return apiFetch<MeterAnomalyRunResult>('/meters/anomalies/run', {
    method: 'POST',
    body: JSON.stringify({ reset }),
  })
}

// ── Reading ↔ finance transaction links (Etappe 8) ─────────────────────────

export interface LinkedTransaction {
  transactionId: number
  accountId: number
  bookingDate: string
  amount: number
  currencyCode: string
  counterparty: string | null
  purpose: string | null
  linkedAt: string
}

export function listReadingTransactions(readingId: number) {
  return apiFetch<{ items: LinkedTransaction[] }>(`/meters/readings/${readingId}/transactions`)
}

export function linkReadingTransaction(readingId: number, transactionId: number) {
  return apiFetch<{ linked: boolean }>(`/meters/readings/${readingId}/transactions`, {
    method: 'POST',
    body: JSON.stringify({ transactionId }),
  })
}

export function unlinkReadingTransaction(readingId: number, transactionId: number) {
  return apiFetch<{ ok: boolean }>(`/meters/readings/${readingId}/transactions/${transactionId}`, {
    method: 'DELETE',
  })
}

// ── Home location + degree days from Open-Meteo (#1023 follow-up) ──────────

export interface MeterHomeLocation {
  label: string
  lat: number
  lon: number
  source: 'geocoded' | 'manual'
  updatedAt: string
}

export interface PlaceCandidate {
  name: string
  admin1: string | null
  country: string | null
  lat: number
  lon: number
}

export interface DegreeDaysFillResult {
  from: string | null
  to: string | null
  monthsMissing: number
  monthsWritten: number
  monthsIncomplete: number
}

export function getMeterHomeLocation() {
  return apiFetch<{ home: MeterHomeLocation | null }>('/meters/home-location')
}

export function setMeterHomeLocation(req: { label: string; lat: number; lon: number; source?: 'geocoded' | 'manual' }) {
  return apiFetch<{ home: MeterHomeLocation }>('/meters/home-location', {
    method: 'PUT',
    body: JSON.stringify(req),
  })
}

export function deleteMeterHomeLocation() {
  return apiFetch<{ deleted: boolean }>('/meters/home-location', { method: 'DELETE' })
}

export function searchMeterPlaces(q: string) {
  const params = new URLSearchParams({ q })
  return apiFetch<{ places: PlaceCandidate[] }>(`/meters/places?${params}`)
}

export function fetchDegreeDays() {
  return apiFetch<DegreeDaysFillResult>('/meters/degree-days/fetch', { method: 'POST' })
}

/** Same shape as the degree-day fill: months considered, written, still short. */
export type FuelPriceFillResult = DegreeDaysFillResult

export function fetchPetrolPrices() {
  return apiFetch<FuelPriceFillResult>('/meters/petrol-prices/fetch', { method: 'POST' })
}
