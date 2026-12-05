<script setup lang="ts">
import AddToCollectionDialog from '../../components/collections/AddToCollectionDialog.vue'
import { useBasketStore } from '../../stores/basket'
import type { MemberRef } from '../../api/collections'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ShareLinkButton from '../../components/ShareLinkButton.vue'
import Button from 'primevue/button'
import Chart from 'primevue/chart'
import SelectButton from 'primevue/selectbutton'
import Message from 'primevue/message'
import { useConfirm } from 'primevue/useconfirm'
import PageLayout from '../../components/layout/PageLayout.vue'
import ScrollX from '../../components/layout/ScrollX.vue'
import EmptyState from '../../components/layout/EmptyState.vue'
import PageSkeleton from '../../components/layout/PageSkeleton.vue'
import ErrorBanner from '../../components/layout/ErrorBanner.vue'
import DepotTxSources from '../../components/finance/DepotTxSources.vue'
import SettlementDocumentDialog from '../../components/finance/SettlementDocumentDialog.vue'
import PortfolioPerformance from '../../components/finance/PortfolioPerformance.vue'
import { useModuleBack } from '../../composables/useModuleBack'
import { useMediaQuery } from '../../composables/useBreakpoint'
import { compactDateLabels, fullDateLabel } from '../../utils/financeChartDates'
import {
  getPortfolioPosition,
  getPositionNews,
  markPositionNewsSeen,
  removePositionFromDepot,
  type PortfolioPositionResponse,
  type PositionDepotSecurity,
  type PortfolioTransaction,
  type PositionNewsResponse,
  type PositionSale,
} from '../../api/finance'
import {
  depotKindLabel,
  formatCurrency,
  formatIsoDate,
  formatPercent,
  formatQuantity,
  formatSplitRatio,
  formatSignedCurrency,
  formatSignedPercent,
  gainSign,
  priceOriginLabel,
  SAVINGS_PLAN_INTERVAL_LABELS,
} from '../../utils/financeFormat'

/**
 * One security in detail (issue #1336, stage 3): the figures of the
 * position across depots, its value or price over time with the buys,
 * sells and dividends marked on the curve, each sale with the cost it was
 * matched against, income and costs per year, and every transaction.
 *
 * The key is COALESCE(isin, wkn, name), as on the portfolio page; an
 * `accounts` query narrows the depots exactly as it does there.
 */

const route = useRoute()
const { goBack } = useModuleBack('/finanzen', 'finance-portfolio')

const positionKey = computed(() => String(route.params.key ?? ''))
const accountIds = computed<number[]>(() => {
  const raw = route.query.accounts
  return (typeof raw === 'string' ? raw : '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0)
})

const data = ref<PortfolioPositionResponse | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

async function load() {
  if (!positionKey.value) return
  loading.value = true
  error.value = null
  try {
    data.value = await getPortfolioPosition(positionKey.value, {
      accounts: accountIds.value,
      closed: route.query.closedDepots === '1',
    })
  } catch (e: any) {
    data.value = null
    error.value = e?.message ?? 'Position konnte nicht geladen werden'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch([positionKey, () => accountIds.value.join(','), () => route.query.closedDepots], () => void load())

// ── Taking a security out of a depot ────────────────────────────────
// A security added by mistake (a booking or a paper read wrong, a
// proposal taken in too quickly) leaves the depot here: from then on it is
// ignored there, and the rows readings booked for it go. The user's own
// rows and the bank's stay; what the bank still holds cannot be removed.
// "Zu prüfen › Ignoriertes zeigen" on the portfolio page undoes it.

const confirm = useConfirm()
const removing = ref<number | null>(null)
const removeNotice = ref<string | null>(null)
/** The depot statement behind a stand in the holdings check, shown in a dialog. */
const openStatement = ref<number | null>(null)

function depotStatusText(d: PositionDepotSecurity): string {
  if (d.bank_held) return `von der Bank gemeldet (Stand ${formatIsoDate(d.bank_as_of)})`
  const status = (() => {
    switch (d.status) {
      case 'confirmed': return 'aufgenommen'
      case 'proposed': return 'vorgeschlagen'
      case 'ignored': return 'entfernt'
      default: return 'ohne Eintrag im Wertpapier-Stamm'
    }
  })()
  // The bank's last snapshot still lists it, but a newer statement does not.
  if (d.bank_as_of && d.status !== 'ignored') return `${status} · Bankbestand vom ${formatIsoDate(d.bank_as_of)} ist überholt`
  return status
}

/** What readings booked for it in the depot: transactions from papers and bookings, holdings from statements. */
function readRows(d: PositionDepotSecurity): string {
  const tx = `${d.removable_transactions} Transaktion${d.removable_transactions === 1 ? '' : 'en'}`
  if (d.removable_holdings === 0) return tx
  return `${tx}, ${d.removable_holdings} Bestandsst${d.removable_holdings === 1 ? 'and' : 'ände'}`
}

// "Ablegen" (#1548): the member is this depot's master row. One dialog for
// the page, opened from a depot's row.
const basket = useBasketStore()
const collectionDialogOpen = ref(false)
const collectionMembers = ref<MemberRef[]>([])
function securityRef(id: number): MemberRef {
  return { entity_type: 'security', entity_id: id }
}
function securityInBasket(id: number): boolean {
  return basket.has(securityRef(id))
}
function openSecurityCollection(id: number) {
  collectionMembers.value = [securityRef(id)]
  collectionDialogOpen.value = true
}

function canRemove(d: PositionDepotSecurity): boolean {
  return d.writable && !d.bank_held && d.status !== 'ignored'
}

function askRemove(d: PositionDepotSecurity) {
  const name = position.value?.name ?? position.value?.isin ?? position.value?.wkn ?? positionKey.value
  const what: string[] = []
  if (d.removable_transactions > 0) {
    what.push(`${d.removable_transactions} Transaktion${d.removable_transactions === 1 ? '' : 'en'} aus Belegen und Buchungen`)
  }
  if (d.removable_holdings > 0) {
    what.push(`${d.removable_holdings} Bestandsst${d.removable_holdings === 1 ? 'and' : 'ände'} aus Depotauszügen`)
  }
  confirm.require({
    header: 'Wertpapier aus Depot entfernen',
    message:
      `„${name}“ wird aus „${d.account_label}“ entfernt. ` +
      (what.length > 0 ? `Gelöscht werden ${what.join(' und ')}. ` : 'Es gibt keine eingelesenen Zeilen zu löschen. ') +
      (d.bank_as_of ? `Der überholte Bankbestand vom ${formatIsoDate(d.bank_as_of)} bleibt gespeichert, zählt aber nicht mehr. ` : '') +
      'Eigene Einträge bleiben. Künftige Buchungen und Belege zu diesem Wertpapier werden in diesem Depot ignoriert; ' +
      'rückgängig machen lässt es sich auf der Portfolio-Seite unter „Zu prüfen“ mit „Ignoriertes zeigen“.',
    icon: 'pi pi-exclamation-triangle',
    rejectProps: { label: 'Abbrechen', severity: 'secondary', outlined: true },
    acceptProps: { label: 'Entfernen', severity: 'danger' },
    accept: () => { void remove(d) },
  })
}

async function remove(d: PositionDepotSecurity) {
  removing.value = d.account_id
  try {
    const r = await removePositionFromDepot(positionKey.value, d.account_id)
    removeNotice.value =
      `Aus „${d.account_label}“ entfernt: ${r.transactions_removed} Transaktionen, ${r.holdings_removed} Bestandsstände.`
    await load()
    // Nothing of the position is left in scope: back to the portfolio.
    if (!data.value) goBack()
  } catch (e: any) {
    error.value = e?.message ?? 'Wertpapier konnte nicht entfernt werden'
  } finally {
    removing.value = null
  }
}

// ── News ─────────────────────────────────────────────────────────────
// What the news provider brought about this security (`documentation/plans/
// kurse.md`). Loading them marks them seen, so the quotes tile stops
// counting; the items that were new to this visit keep their marker
// until the page is left. No news provider configured (never fetched,
// nothing stored): the section stays away.

const news = ref<PositionNewsResponse | null>(null)

async function loadNews() {
  const key = positionKey.value
  if (!key) return
  try {
    const resp = await getPositionNews(key)
    if (key !== positionKey.value) return
    news.value = resp
    if (resp.items.length > 0) void markPositionNewsSeen(key).catch(() => {})
    if (route.hash === '#nachrichten') {
      await nextTick()
      document.getElementById('nachrichten')?.scrollIntoView({ block: 'start' })
    }
  } catch {
    // News are an extra; the page stands without them.
    news.value = null
  }
}

onMounted(loadNews)
watch(positionKey, () => void loadNews())

const showNews = computed(() => !!news.value && (news.value.items.length > 0 || news.value.checked_at !== null))

function isNewItem(at: string): boolean {
  const seen = news.value?.seen_at
  return !seen || at > seen
}

function sentimentOf(value: number | null): { label: string; cls: string } | null {
  if (value === null) return null
  if (value >= 0.2) return { label: 'positiv', cls: 'gain-pos' }
  if (value <= -0.2) return { label: 'negativ', cls: 'gain-neg' }
  return { label: 'neutral', cls: 'pp-sentiment-neutral' }
}

const newsTimeFormat = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
function formatNewsTime(at: string): string {
  return newsTimeFormat.format(new Date(at))
}

const position = computed(() => data.value?.position ?? null)
const currency = computed(() => position.value?.currency ?? data.value?.currency ?? 'EUR')
const title = computed(() => position.value?.name ?? positionKey.value ?? 'Position')

const hint = computed(() => {
  const p = position.value
  if (!p) return undefined
  const parts: string[] = []
  if (p.isin) parts.push(`ISIN ${p.isin}`)
  if (p.wkn) parts.push(`WKN ${p.wkn}`)
  parts.push(p.open ? 'offen' : 'geschlossen')
  const origin = priceOriginLabel(p)
  if (origin) parts.push(origin)
  return parts.join(' · ')
})

function signClass(val: string | null): string {
  return `gain-${gainSign(val)}`
}

/** When the shares a sale consumed were bought (FIFO), with the count when it spans several buys. */
function lotDates(s: PositionSale): string {
  const lots = s.lots ?? []
  if (lots.length === 0) return '—'
  if (lots.length === 1) return formatIsoDate(lots[0]!.acquired_at)
  return lots.map((l) => `${formatIsoDate(l.acquired_at)} (${formatQuantity(l.quantity)})`).join(', ')
}

// ── Chart ────────────────────────────────────────────────────────────
// Value or price as a line, with every buy, sell and dividend as a dot
// on the day it happened. The marker sits at the curve's level that day
// (or the nearest earlier snapshot), so it reads as "this happened here".

const metricOptions = [
  { label: 'Wert', value: 'value' },
  { label: 'Kurs', value: 'price' },
]
const metric = ref<'value' | 'price'>('value')

const isDark = useMediaQuery('(prefers-color-scheme: dark)')

const history = computed(() => data.value?.history ?? [])
const hasChart = computed(() => history.value.length >= 2)
const hasQuotePoints = computed(() => history.value.some((p) => p.source === 'quote'))

function seriesValue(point: { value: string | null; price: string | null }): number | null {
  const raw = metric.value === 'value' ? point.value : point.price
  if (raw === null) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

/**
 * Index of the last history point on or before the day. A transaction
 * older than the first snapshot (the depot was synced later than it was
 * traded) sits on the first point rather than vanishing from the chart.
 */
function indexOnOrBefore(day: string): number {
  const points = history.value
  let idx = 0
  for (let i = 0; i < points.length; i++) {
    if ((points[i]?.as_of ?? '') <= day) idx = i
    else break
  }
  return idx
}

interface MarkerSpec {
  kind: 'buy' | 'sell' | 'dividend'
  label: string
  color: string
}

const MARKERS: MarkerSpec[] = [
  { kind: 'buy', label: 'Kauf', color: '#2563eb' },
  { kind: 'sell', label: 'Verkauf', color: '#d97706' },
  { kind: 'dividend', label: 'Dividende', color: '#16a34a' },
]

const chartData = computed(() => {
  if (!hasChart.value) return null
  const points = history.value
  const line = points.map(seriesValue)
  const lineColor = isDark.value ? '#fbbf24' : '#2563eb'

  const markerSets = MARKERS.map((spec) => {
    const dots: Array<number | null> = points.map(() => null)
    const notes: Array<string[]> = points.map(() => [])
    for (const tx of data.value?.transactions ?? []) {
      if (tx.kind !== spec.kind) continue
      const idx = indexOnOrBefore(tx.executed_at)
      dots[idx] = line[idx] ?? null
      notes[idx]?.push(markerNote(tx))
    }
    return {
      label: spec.label,
      data: dots,
      type: 'scatter' as const,
      showLine: false,
      pointRadius: 5,
      pointHoverRadius: 7,
      pointBackgroundColor: spec.color,
      pointBorderColor: isDark.value ? '#0f172a' : '#ffffff',
      pointBorderWidth: 1.5,
      notes,
    }
  })

  return {
    labels: compactDateLabels(points.map((p) => p.as_of)),
    datasets: [
      {
        label: metric.value === 'value' ? 'Wert' : 'Kurs',
        data: line,
        borderColor: lineColor,
        backgroundColor: 'transparent',
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHitRadius: 8,
        spanGaps: false,
        // After the bank's last snapshot the line follows the stored
        // quotes at today's shares: drawn dashed.
        segment: {
          borderDash: (ctx: { p1DataIndex: number }) =>
            points[ctx.p1DataIndex]?.source === 'quote' ? [6, 4] : undefined,
        },
        order: 2,
      },
      ...markerSets.map((set) => ({ ...set, order: 1 })),
    ],
  }
})

function markerNote(tx: PortfolioTransaction): string {
  const parts = [`${formatIsoDate(tx.executed_at)} ${depotKindLabel(tx.kind)}`]
  if (tx.amount !== null) parts.push(`${formatQuantity(tx.amount)} Stk`)
  if (tx.net_amount !== null) parts.push(formatSignedCurrency(tx.net_amount, tx.currency))
  else if (tx.gross_amount !== null) parts.push(formatCurrency(tx.gross_amount, tx.currency))
  return parts.join(' · ')
}

const chartOptions = computed(() => {
  const tick = isDark.value ? '#94a3b8' : '#64748b'
  const grid = isDark.value ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'
  const fmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: currency.value })
  const isoDates = history.value.map((p) => p.as_of)
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'nearest' as const, intersect: false },
    plugins: {
      legend: { display: true, labels: { color: tick, usePointStyle: true, boxWidth: 8 } },
      tooltip: {
        callbacks: {
          title: (ctx: Array<{ dataIndex: number }>) =>
            fullDateLabel(isoDates[ctx[0]?.dataIndex ?? 0] ?? ''),
          label: (ctx: { parsed: { y: number }; dataset: { label?: string; notes?: string[][] }; dataIndex: number }) => {
            const notes = ctx.dataset.notes?.[ctx.dataIndex]
            if (notes && notes.length > 0) return notes
            return `${ctx.dataset.label ?? ''}: ${fmt.format(ctx.parsed.y)}`
          },
        },
      },
    },
    scales: {
      x: {
        ticks: { color: tick, maxRotation: 0, autoSkip: true, autoSkipPadding: 12 },
        grid: { color: grid },
      },
      y: {
        ticks: {
          color: tick,
          callback: (val: number | string) => fmt.format(typeof val === 'number' ? val : Number(val)),
        },
        grid: { color: grid },
      },
    },
  }
})

// ── Tables ───────────────────────────────────────────────────────────
const accountLabelById = computed(() => {
  const m = new Map<number, string>()
  for (const a of data.value?.accounts ?? []) m.set(a.account_id, a.account_label)
  for (const t of data.value?.transactions ?? []) m.set(t.account_id, t.account_label)
  return m
})

function transactionCash(tx: PortfolioTransaction): string {
  if (tx.net_amount !== null) return formatSignedCurrency(tx.net_amount, tx.currency)
  if (tx.gross_amount !== null) return formatCurrency(tx.gross_amount, tx.currency)
  return '–'
}
</script>

<template>
  <PageLayout :title="title" :hint="hint" width="wide" :ready="!loading" sticky-header>
    <template #back>
      <Button icon="pi pi-arrow-left" text rounded aria-label="Zurück" @click="goBack" />
    </template>

    <template #actions>
      <ShareLinkButton
        v-if="position"
        :to="{ name: 'finance-portfolio-position', params: { key: positionKey } }"
        :title="title"
      />
      <Button
        icon="pi pi-refresh"
        label="Aktualisieren"
        severity="secondary"
        text
        :disabled="loading"
        @click="load"
      />
    </template>

    <template #notice>
      <ErrorBanner v-if="error" :message="error" closable @retry="load" @close="error = null" />
      <Message v-if="removeNotice" severity="success" closable @close="removeNotice = null">{{ removeNotice }}</Message>
    </template>

    <PageSkeleton v-if="loading && !data" variant="list" :count="6" />

    <EmptyState
      v-else-if="!data || !position"
      icon="pi pi-briefcase"
      title="Position nicht gefunden"
      message="Kein Depot in deinem Zugriff kennt dieses Wertpapier."
    />

    <div class="pp-sections" v-else>
      <!-- ── Key figures ──────────────────────────────────────────── -->
      <section class="pp-section" aria-labelledby="pp-kpi-heading">
        <h2 id="pp-kpi-heading" class="visually-hidden">Kennzahlen</h2>
        <div class="pp-kpis">
          <div class="pp-kpi">
            <span class="pp-kpi-label">Bestand</span>
            <span class="pp-kpi-value">{{ formatQuantity(position.amount) }} Stk</span>
            <span class="pp-kpi-sub">Kurs {{ formatCurrency(position.price, currency) }}</span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Wert</span>
            <span class="pp-kpi-value">{{ formatCurrency(position.value, currency) }}</span>
            <span v-if="position.weight_pct !== null" class="pp-kpi-sub">{{ formatPercent(position.weight_pct) }} des Portfolios</span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Einstand</span>
            <span class="pp-kpi-value">{{ formatCurrency(position.cost_basis, currency) }}</span>
            <span class="pp-kpi-sub">
              <template v-if="position.cost_basis_per_unit !== null">{{ formatCurrency(position.cost_basis_per_unit, currency) }} je Stück</template>
              <template v-if="position.cost_basis_source === 'tx-fifo'"> · aus offenen Käufen (FIFO)</template>
              <template v-if="position.open && position.cost_basis === null">
                <i class="pi pi-exclamation-triangle pp-warn" aria-hidden="true" /> unbekannt
              </template>
            </span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Unrealisiert</span>
            <span class="pp-kpi-value" :class="signClass(position.unrealized_gain)">
              {{ formatSignedCurrency(position.unrealized_gain, currency) }}
            </span>
            <span class="pp-kpi-sub">{{ formatSignedPercent(position.unrealized_gain_pct) }}</span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Realisiert</span>
            <span class="pp-kpi-value" :class="signClass(position.realized_gain)">
              {{ formatSignedCurrency(position.realized_gain, currency) }}
            </span>
            <span class="pp-kpi-sub">
              {{ position.sell_count }} Verkauf{{ position.sell_count === 1 ? '' : 'e' }}
              <i
                v-if="!position.realized_gain_complete"
                class="pi pi-exclamation-triangle pp-warn"
                title="Nicht jeder Kauf oder Verkauf trägt Stückzahl und Kurs — der Wert ist unvollständig"
                aria-label="Unvollständig"
              />
            </span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Erträge</span>
            <span class="pp-kpi-value" :class="signClass(position.income)">
              {{ formatSignedCurrency(position.income, currency) }}
            </span>
            <span class="pp-kpi-sub">
              {{ position.dividend_count }} Ausschüttung{{ position.dividend_count === 1 ? '' : 'en' }}
              <template v-if="position.yield_on_cost_pct !== null"> · {{ formatPercent(position.yield_on_cost_pct, 2) }} auf Einstand</template>
            </span>
          </div>
          <div class="pp-kpi">
            <span class="pp-kpi-label">Gebühren · Steuern</span>
            <span class="pp-kpi-value">{{ formatCurrency(position.fees ?? '0', currency) }}</span>
            <span class="pp-kpi-sub">Steuern {{ formatCurrency(position.taxes ?? '0', currency) }}</span>
          </div>
          <div class="pp-kpi pp-kpi-total">
            <span class="pp-kpi-label">Gesamtrendite</span>
            <span class="pp-kpi-value" :class="signClass(position.total_return)">
              {{ formatSignedCurrency(position.total_return, currency) }}
            </span>
            <span class="pp-kpi-sub">{{ formatSignedPercent(position.total_return_pct) }} · unrealisiert + realisiert + Erträge</span>
          </div>
        </div>
      </section>

      <!-- ── Performance ──────────────────────────────────────────── -->
      <PortfolioPerformance
        :accounts="accountIds"
        :closed="route.query.closedDepots === '1'"
        :position="position.key"
      />

      <!-- ── Savings plans ──────────────────────────────────────────── -->
      <section v-if="data.savings_plans?.length" class="pp-section" aria-labelledby="pp-plans-heading">
        <div class="pp-section-head">
          <h2 id="pp-plans-heading">Sparplan</h2>
        </div>
        <ul class="pp-plans">
          <li v-for="p in data.savings_plans" :key="`${p.account_id}-${p.first}`">
            {{ formatCurrency(p.amount, currency) }} {{ SAVINGS_PLAN_INTERVAL_LABELS[p.interval] }}
            · {{ p.account_label }}
            · {{ p.executions }} Ausführungen seit {{ formatIsoDate(p.first) }}
            · <template v-if="p.active && p.next">nächste um den {{ formatIsoDate(p.next) }}</template>
            <template v-else>ruht seit {{ formatIsoDate(p.last) }}</template>
          </li>
        </ul>
      </section>

      <!-- ── Chart ────────────────────────────────────────────────── -->
      <section class="pp-section" aria-labelledby="pp-chart-heading">
        <div class="pp-section-head">
          <h2 id="pp-chart-heading">Verlauf</h2>
          <SelectButton
            v-if="hasChart"
            v-model="metric"
            :options="metricOptions"
            option-label="label"
            option-value="value"
            :allow-empty="false"
            size="small"
            aria-label="Wert oder Kurs zeigen"
          />
        </div>
        <div v-if="hasChart" class="pp-chart-wrap">
          <Chart type="line" :data="chartData ?? undefined" :options="chartOptions" class="pp-chart" />
        </div>
        <p v-if="hasChart && hasQuotePoints" class="pp-muted">
          Gestrichelt: nach dem letzten Stand der Bank aus den Kursen, mit dem heutigen Bestand.
        </p>
        <p v-else class="pp-muted">
          Der Verlauf erscheint, sobald mindestens zwei Tage dieses Wertpapiers vorliegen.
        </p>
      </section>

      <!-- ── News ─────────────────────────────────────────────────── -->
      <section
        v-if="showNews && news"
        id="nachrichten"
        class="pp-section scroll-anchor"
        aria-labelledby="pp-news-heading"
      >
        <h2 id="pp-news-heading">Nachrichten</h2>
        <p v-if="news.items.length === 0" class="pp-muted">
          Zu diesem Wertpapier gab es zuletzt keine Nachrichten.
        </p>
        <ul v-else class="pp-news">
          <li v-for="item in news.items" :key="item.id" class="pp-news-item">
            <a class="pp-news-title" :href="item.url" target="_blank" rel="noopener noreferrer">
              {{ item.title }}
              <i class="pi pi-external-link" aria-hidden="true" />
              <span class="visually-hidden">(öffnet in neuem Tab)</span>
            </a>
            <span class="pp-news-meta">
              <span v-if="isNewItem(item.at)" class="pp-news-new">Neu</span>
              <time :datetime="item.at">{{ formatNewsTime(item.at) }}</time>
              <template v-if="item.source"> · {{ item.source }}</template>
              <template v-if="sentimentOf(item.sentiment)">
                · <span :class="sentimentOf(item.sentiment)!.cls">Stimmung {{ sentimentOf(item.sentiment)!.label }}</span>
              </template>
            </span>
            <p v-if="item.summary" class="pp-news-summary">{{ item.summary }}</p>
          </li>
        </ul>
      </section>

      <!-- ── Depots ───────────────────────────────────────────────── -->
      <section v-if="data.accounts.length > 0" class="pp-section" aria-labelledby="pp-accounts-heading">
        <h2 id="pp-accounts-heading">Depots</h2>
        <ScrollX>
          <table class="pp-table">
            <thead>
              <tr>
                <th>Depot</th>
                <th class="pp-col-num">Stück</th>
                <th class="pp-col-num">Wert</th>
                <th class="pp-col-num">Einstand</th>
                <th>Stand</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in data.accounts" :key="a.account_id">
                <td>
                  <RouterLink
                    class="pp-link"
                    :to="{ name: 'finance-account-transactions', params: { id: a.account_id } }"
                  >{{ a.account_label }}</RouterLink>
                </td>
                <td class="pp-col-num">{{ formatQuantity(a.amount) }}</td>
                <td class="pp-col-num">{{ formatCurrency(a.value, currency) }}</td>
                <td class="pp-col-num">
                  {{ formatCurrency(a.cost_basis, currency) }}
                  <span v-if="a.cost_basis_source === 'tx-fifo'" class="pp-cost-source" title="Aus den noch offenen Käufen berechnet (FIFO)">FIFO</span>
                </td>
                <td class="pp-date">{{ formatIsoDate(a.as_of) }}</td>
              </tr>
            </tbody>
          </table>
        </ScrollX>
      </section>

      <!-- ── Securities master per depot ─────────────────────────── -->
      <section v-if="data.depots?.length" class="pp-section" aria-labelledby="pp-master-heading">
        <h2 id="pp-master-heading">Zuordnung zu Depots</h2>
        <p class="pp-master-hint">
          Wurde das Wertpapier fälschlich einem Depot zugeordnet, nimm es hier heraus. Was die Bank im Bestand meldet, bleibt.
        </p>
        <ScrollX>
          <table class="pp-table">
            <thead>
              <tr>
                <th>Depot</th>
                <th>Stand</th>
                <th class="pp-col-num">Eingelesen</th>
                <th><span class="visually-hidden">Aktion</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in data.depots" :key="d.account_id">
                <td>{{ d.account_label }}</td>
                <td>{{ depotStatusText(d) }}</td>
                <td class="pp-col-num">{{ readRows(d) }}</td>
                <td class="pp-depot-actions">
                  <!-- The security in this depot, filed (#1548). -->
                  <Button
                    v-if="d.security_id != null"
                    icon="pi pi-file-import"
                    size="small"
                    text
                    rounded
                    :severity="securityInBasket(d.security_id) ? 'success' : 'secondary'"
                    aria-haspopup="dialog"
                    :aria-label="`Ablegen: ${d.account_label}`"
                    v-tooltip.left="securityInBasket(d.security_id) ? 'Ablegen – liegt im Basket' : 'Ablegen: Basket oder Sammelmappe'"
                    @click="openSecurityCollection(d.security_id)"
                  />
                  <Button
                    v-if="canRemove(d)"
                    label="Aus Depot entfernen"
                    icon="pi pi-trash"
                    size="small"
                    text
                    severity="danger"
                    :loading="removing === d.account_id"
                    @click="askRemove(d)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </ScrollX>
      </section>

      <!-- ── Holding gaps ─────────────────────────────────────────── -->
      <section
        v-if="data.holding_gaps.length > 0 || data.unverifiable_changes > 0"
        class="pp-section"
        aria-labelledby="pp-gaps-heading"
      >
        <h2 id="pp-gaps-heading">Bestandsabgleich</h2>
        <template v-if="data.holding_gaps.length > 0">
          <p class="pp-muted">
            Zwischen diesen Depotständen hat sich die Stückzahl geändert, ohne dass eine Transaktion das erklärt — etwa ein Depotübertrag, ein Split oder eine fehlende Abrechnung.
            Der Zeitraum reicht von einem Depotstand zum nächsten, in dem sich die Stückzahl geändert hat; „Erklärt“ ist, was die Transaktionen dazwischen bewegen.
            <template v-if="data.holding_gaps.some((g) => g.split_ratio !== null)">
              Passt ein üblicher Split genau, steht er dabei — als Transaktion „Split“ mit der offenen Stückzahl eingetragen, ist die Lücke geschlossen.
            </template>
            Stammt ein Stand aus einem alten Auszug, den du nicht mehr betrachten willst: Portfolio › ⋮ › „Betrachten ab …“.
          </p>
          <ScrollX>
            <table class="pp-table">
              <thead>
                <tr>
                  <th>Zeitraum</th>
                  <th>Depot</th>
                  <th class="pp-col-num">Bestand</th>
                  <th class="pp-col-num">Erklärt</th>
                  <th class="pp-col-num">Offen</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in data.holding_gaps" :key="`${g.account_id}|${g.to}`">
                  <td class="pp-date">
                    <template v-for="(stand, i) in [{ day: g.from, doc: g.from_document_id }, { day: g.to, doc: g.to_document_id }]" :key="i">
                      <template v-if="i === 1"> – </template>
                      <button
                        v-if="stand.doc !== null"
                        type="button"
                        class="pp-stand-doc"
                        :aria-label="`Depotauszug vom ${formatIsoDate(stand.day)} ansehen`"
                        @click="openStatement = stand.doc"
                      >{{ formatIsoDate(stand.day) }}</button>
                      <template v-else>{{ formatIsoDate(stand.day) }}</template>
                    </template>
                  </td>
                  <td>{{ accountLabelById.get(g.account_id) ?? `#${g.account_id}` }}</td>
                  <td class="pp-col-num">{{ formatQuantity(g.amount_before) }} → {{ formatQuantity(g.amount_after) }}</td>
                  <td class="pp-col-num">{{ formatQuantity(g.explained) }}</td>
                  <td class="pp-col-num pp-strong">
                    {{ Number(g.unexplained) > 0 ? '+' : '' }}{{ formatQuantity(g.unexplained) }} Stk
                    <span v-if="g.split_ratio !== null" class="pp-split">vermutlich Split {{ formatSplitRatio(g.split_ratio) }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </ScrollX>
          <SettlementDocumentDialog
            v-if="openStatement !== null"
            :document-id="openStatement"
            @close="openStatement = null"
          />
        </template>
        <p v-if="data.unverifiable_changes > 0" class="pp-muted">
          {{ data.unverifiable_changes }} Bestandsänderung{{ data.unverifiable_changes === 1 ? '' : 'en' }}
          lass{{ data.unverifiable_changes === 1 ? 't' : 'en' }} sich nicht prüfen, weil einer Transaktion die Stückzahl fehlt.
        </p>
      </section>

      <!-- ── Sales ────────────────────────────────────────────────── -->
      <section v-if="data.sales.length > 0" class="pp-section" aria-labelledby="pp-sales-heading">
        <h2 id="pp-sales-heading">Verkäufe</h2>
        <p class="pp-muted">
          Jeder Verkauf gegen die ältesten noch offenen Käufe samt Kaufgebühren im selben Depot (FIFO); ein Depotübertrag nimmt seine Käufe mit. Erlös netto nach Gebühren und Steuern.
        </p>
        <ScrollX>
          <table class="pp-table">
            <thead>
              <tr>
                <th>Datum</th>
                <th>Depot</th>
                <th>Gekauft</th>
                <th class="pp-col-num">Stück</th>
                <th class="pp-col-num">Einstand je Stück</th>
                <th class="pp-col-num">Einstand</th>
                <th class="pp-col-num">Erlös</th>
                <th class="pp-col-num">G/V</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in data.sales" :key="s.transaction_id">
                <td class="pp-date">{{ formatIsoDate(s.executed_at) }}</td>
                <td>{{ accountLabelById.get(s.account_id) ?? `#${s.account_id}` }}</td>
                <td class="pp-date">{{ lotDates(s) }}</td>
                <td class="pp-col-num">{{ formatQuantity(s.quantity) }}</td>
                <td class="pp-col-num">{{ formatCurrency(s.cost_per_unit, currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(s.cost, currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(s.proceeds, currency) }}</td>
                <td class="pp-col-num pp-strong" :class="signClass(s.gain)">
                  {{ formatSignedCurrency(s.gain, currency) }}
                  <i
                    v-if="s.gain === null"
                    class="pi pi-exclamation-triangle pp-warn"
                    title="Einstand unbekannt — ein Kauf davor trägt keine Stückzahl oder keinen Kurs"
                    aria-label="Einstand unbekannt"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </ScrollX>
      </section>

      <!-- ── Per year ─────────────────────────────────────────────── -->
      <section v-if="data.years.length > 0" class="pp-section" aria-labelledby="pp-years-heading">
        <h2 id="pp-years-heading">Pro Jahr</h2>
        <ScrollX>
          <table class="pp-table">
            <thead>
              <tr>
                <th>Jahr</th>
                <th class="pp-col-num">Realisiert</th>
                <th class="pp-col-num">Verkäufe</th>
                <th class="pp-col-num">Erträge</th>
                <th class="pp-col-num">Ausschüttungen</th>
                <th class="pp-col-num">Gebühren</th>
                <th class="pp-col-num">Steuern</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="y in data.years" :key="y.year">
                <td>{{ y.year }}</td>
                <td class="pp-col-num" :class="signClass(y.realized)">
                  {{ formatSignedCurrency(y.realized, currency) }}
                  <i
                    v-if="!y.realized_complete"
                    class="pi pi-exclamation-triangle pp-warn"
                    title="Unvollständig — nicht jeder Verkauf hat einen bekannten Einstand"
                    aria-label="Unvollständig"
                  />
                </td>
                <td class="pp-col-num">{{ y.sell_count }}</td>
                <td class="pp-col-num" :class="signClass(y.income)">{{ formatSignedCurrency(y.income, currency) }}</td>
                <td class="pp-col-num">{{ y.dividend_count }}</td>
                <td class="pp-col-num">{{ formatCurrency(y.fees, currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(y.taxes, currency) }}</td>
              </tr>
            </tbody>
          </table>
        </ScrollX>
      </section>

      <!-- ── Transactions ─────────────────────────────────────────── -->
      <section class="pp-section" aria-labelledby="pp-tx-heading">
        <h2 id="pp-tx-heading">Transaktionen</h2>
        <EmptyState
          v-if="data.transactions.length === 0"
          icon="pi pi-list"
          title="Keine Transaktionen"
          message="Zu diesem Wertpapier liegen nur Bestandsmeldungen vor, keine Käufe, Verkäufe oder Dividenden."
        />
        <ScrollX v-else>
          <table class="pp-table">
            <thead>
              <tr>
                <th>Datum</th>
                <th>Art</th>
                <th class="pp-col-num">Stück</th>
                <th class="pp-col-num">Kurs</th>
                <th class="pp-col-num">Brutto</th>
                <th class="pp-col-num">Gebühren</th>
                <th class="pp-col-num">Steuern</th>
                <th class="pp-col-num">Betrag</th>
                <th>Depot</th>
                <th>Quelle</th>
                <th>Notiz</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="tx in data.transactions" :key="tx.id">
                <td class="pp-date">{{ formatIsoDate(tx.executed_at) }}</td>
                <td><span class="pp-kind" :class="`pp-kind-${tx.kind}`">{{ depotKindLabel(tx.kind) }}</span></td>
                <td class="pp-col-num">{{ formatQuantity(tx.amount) }}</td>
                <td class="pp-col-num">{{ formatCurrency(tx.price, tx.currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(tx.gross_amount, tx.currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(tx.fees, tx.currency) }}</td>
                <td class="pp-col-num">{{ formatCurrency(tx.tax, tx.currency) }}</td>
                <td class="pp-col-num pp-strong" :class="signClass(tx.net_amount)">{{ transactionCash(tx) }}</td>
                <td>{{ tx.account_label }}</td>
                <td class="pp-source">
                  <DepotTxSources
                    :source="tx.source"
                    :linked-transaction-id="tx.linked_transaction_id"
                    :document-ids="tx.document_ids"
                  />
                </td>
                <td class="pp-note">{{ tx.note ?? '' }}</td>
              </tr>
            </tbody>
          </table>
        </ScrollX>
      </section>
    </div>
    <AddToCollectionDialog
      v-model:visible="collectionDialogOpen"
      :members="collectionMembers"
      :title="data?.position.name ?? undefined"
    />
  </PageLayout>
</template>

<style scoped>
/* A stand read from a depot statement: its date opens the paper. */
.pp-stand-doc {
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  color: var(--p-primary-color);
  cursor: pointer;
}
/* Space between the page's sections; each section spaces its own parts. */
.pp-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
/* Page frame and title: PageLayout (issue #1272). */
.pp-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.pp-master-hint {
  margin: 0 0 var(--space-2);
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.pp-section h2 {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: 600;
  color: var(--p-text-color);
}
.pp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.pp-muted {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}

.pp-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: var(--space-2);
}
.pp-kpi {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: var(--space-2) var(--space-3);
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
  min-width: 0;
}
.pp-kpi-total {
  border-color: var(--p-primary-color);
}
.pp-kpi-label {
  font-size: var(--text-sm);
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--p-text-muted-color);
}
.pp-kpi-value {
  font-size: var(--text-xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.pp-kpi-sub {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.pp-warn {
  color: var(--p-yellow-500);
}

.pp-plans {
  margin: 0;
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.pp-chart-wrap {
  height: 18rem;
  padding: var(--space-2);
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
}
.pp-chart {
  height: 100%;
}

.pp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-base);
}
.pp-table th {
  text-align: left;
  font-weight: 600;
  padding: 0.4rem 0.6rem;
  border-bottom: 2px solid var(--p-content-border-color);
  white-space: nowrap;
}
.pp-table td {
  padding: 0.4rem 0.6rem;
  border-bottom: 1px solid var(--p-content-border-color);
  vertical-align: top;
  white-space: nowrap;
}
.pp-col-num {
  text-align: right !important;
  font-variant-numeric: tabular-nums;
}
.pp-strong {
  font-weight: 600;
}
.pp-split {
  display: block;
  font-weight: normal;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.pp-date {
  font-variant-numeric: tabular-nums;
  color: var(--p-text-muted-color);
}
.pp-note {
  white-space: normal !important;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
  min-width: 10rem;
}
.pp-cost-source {
  margin-left: 0.2em;
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.pp-link {
  color: var(--p-primary-color);
}
.pp-news {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.pp-news-item {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--p-content-border-color);
}
.pp-news-item:last-child {
  border-bottom: 0;
}
.pp-news-title {
  font-weight: 600;
  color: var(--p-text-color);
  text-decoration: none;
  overflow-wrap: anywhere;
}
.pp-news-title:hover {
  text-decoration: underline;
}
.pp-news-title:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.pp-news-title .pi {
  font-size: 0.75em;
  color: var(--p-text-muted-color);
}
.pp-news-meta {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.pp-news-new {
  display: inline-block;
  margin-right: 0.4rem;
  padding: 0 0.4rem;
  border-radius: 999px;
  background: var(--p-primary-color);
  color: var(--p-primary-contrast-color);
  font-size: var(--text-xs);
  font-weight: 600;
}
.pp-news-summary {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-color);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.pp-sentiment-neutral {
  color: var(--p-text-muted-color);
}
.pp-source {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.gain-pos {
  color: var(--p-green-600);
}
.gain-neg {
  color: var(--p-red-600);
}
.gain-flat {
  color: var(--p-text-muted-color);
}

.pp-kind {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  font-size: var(--text-sm);
  background: var(--p-tag-secondary-background);
  color: var(--p-tag-secondary-color);
}
.pp-kind-buy {
  background: var(--p-tag-info-background);
  color: var(--p-tag-info-color);
}
.pp-kind-sell {
  background: var(--p-tag-warn-background);
  color: var(--p-tag-warn-color);
}
.pp-kind-dividend {
  background: var(--p-tag-success-background);
  color: var(--p-tag-success-color);
}

@media (max-width: 639px) {
  .pp-table {
    font-size: var(--text-sm);
  }
  .pp-table th,
  .pp-table td {
    padding: 0.35rem 0.4rem;
  }
  .pp-chart-wrap {
    height: 14rem;
  }
}
.pp-depot-actions {
  white-space: nowrap;
}
</style>
