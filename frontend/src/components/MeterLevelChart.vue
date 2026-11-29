<script setup lang="ts">
/**
 * The value series of a level meter (water hardness, system pressure) with
 * its target range as a band (documentation/plans/haus-anlagen.md, stage 4).
 * A level has no consumption, so this is its chart on the meter page and,
 * small, on the page of the house system it belongs to.
 */
import { computed, ref, watch } from 'vue'
import Chart from 'primevue/chart'
import { listReadings, type Reading } from '../api/meters'

const props = withDefaults(
  defineProps<{
    meterId: number
    unit: string
    decimals: number
    targetMin: number | null
    targetMax: number | null
    /** Small, without legend and axis labels (the system page). */
    compact?: boolean
    /** Changes when a reading is added, so the chart reloads. */
    version?: number
  }>(),
  { compact: false, version: 0 },
)

/** Enough for years of monthly readings; the API caps at 500. */
const LIMIT = 500

const readings = ref<Reading[]>([])
const loading = ref(false)
const failed = ref(false)

async function load() {
  loading.value = true
  failed.value = false
  try {
    readings.value = (await listReadings(props.meterId, props.compact ? 60 : LIMIT)).readings
  } catch {
    failed.value = true
    readings.value = []
  } finally {
    loading.value = false
  }
}

watch(() => [props.meterId, props.version], () => void load(), { immediate: true })

function fmt(value: number): string {
  return value.toLocaleString('de-DE', {
    minimumFractionDigits: props.decimals,
    maximumFractionDigits: props.decimals,
  })
}

/** Oldest first: the API lists newest first. */
const series = computed(() => [...readings.value].reverse())

const data = computed(() => {
  const points = series.value
  if (points.length === 0) return null
  const labels = points.map((r) =>
    new Date(r.takenAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' }),
  )
  const band = 'rgba(34, 197, 94, 0.14)'
  const bandLine = 'rgba(34, 197, 94, 0.55)'
  const datasets: Record<string, unknown>[] = []
  // The band: the lower edge, then the upper edge filled down to it. An open
  // end is drawn at the edge of the chart so the band still shows.
  if (props.targetMin !== null || props.targetMax !== null) {
    const values = points.map((r) => r.value)
    const low = props.targetMin ?? Math.min(...values, props.targetMax ?? 0)
    const high = props.targetMax ?? Math.max(...values, props.targetMin ?? 0)
    datasets.push({
      label: 'Ziel von',
      data: points.map(() => low),
      borderColor: props.targetMin !== null ? bandLine : 'transparent',
      borderWidth: 1,
      borderDash: [4, 3],
      pointRadius: 0,
      fill: false,
    })
    datasets.push({
      label: 'Ziel bis',
      data: points.map(() => high),
      borderColor: props.targetMax !== null ? bandLine : 'transparent',
      borderWidth: 1,
      borderDash: [4, 3],
      pointRadius: 0,
      backgroundColor: band,
      fill: '-1',
    })
  }
  datasets.push({
    label: `Messwert (${props.unit})`,
    data: points.map((r) => r.value),
    borderColor: 'rgb(37, 99, 235)',
    borderWidth: 2,
    tension: 0.2,
    pointRadius: props.compact ? 2 : 3,
    pointBackgroundColor: points.map((r) => (r.outsideTarget ? 'rgb(217, 119, 6)' : 'rgb(37, 99, 235)')),
    pointBorderColor: points.map((r) => (r.outsideTarget ? 'rgb(217, 119, 6)' : 'rgb(37, 99, 235)')),
    fill: false,
  })
  return { labels, datasets }
})

const options = computed(() => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      filter: (item: any) => item.datasetIndex === (data.value?.datasets.length ?? 1) - 1,
      callbacks: {
        label: (ctx: any) => `${fmt(Number(ctx.raw ?? 0))} ${props.unit}`,
      },
    },
  },
  scales: {
    x: { display: !props.compact, ticks: { maxTicksLimit: 8 } },
    y: {
      ticks: {
        maxTicksLimit: props.compact ? 3 : 6,
        callback: (value: number | string) => `${fmt(Number(value))} ${props.unit}`,
      },
    },
  },
}))

const summary = computed(() => {
  const points = series.value
  const latest = points[points.length - 1]
  if (!latest) return ''
  const outside = points.filter((r) => r.outsideTarget).length
  const range = outside === 0 ? 'alle im Zielbereich' : `${outside} außerhalb des Zielbereichs`
  return `${points.length} Messwerte, zuletzt ${fmt(latest.value)} ${props.unit}; ${range}.`
})
</script>

<template>
  <div class="level-chart" :class="{ 'level-chart--compact': compact }">
    <p v-if="loading && readings.length === 0" class="level-chart-info">Messwerte werden geladen…</p>
    <p v-else-if="failed" class="level-chart-info">Die Messwerte konnten nicht geladen werden.</p>
    <p v-else-if="!data" class="level-chart-info">Noch keine Messwerte erfasst.</p>
    <template v-else>
      <div class="level-chart-canvas" role="img" :aria-label="summary">
        <Chart type="line" :data="data" :options="options" />
      </div>
      <p v-if="!compact" class="level-chart-info">{{ summary }}</p>
    </template>
  </div>
</template>

<style scoped>
.level-chart-canvas {
  position: relative;
  height: 16rem;
}
.level-chart--compact .level-chart-canvas {
  height: 6rem;
}
.level-chart-canvas :deep(.p-chart) {
  height: 100%;
}
.level-chart-info {
  margin: var(--space-1) 0 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
</style>
