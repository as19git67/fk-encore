<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Select from 'primevue/select'
import ErrorBanner from '../layout/ErrorBanner.vue'
import ScrollX from '../layout/ScrollX.vue'
import { getPortfolioTax, type PortfolioTaxResponse, type TaxKind, type TaxPot } from '../../api/finance'
import { formatCurrency, formatIsoDate, formatQuantity, formatSignedCurrency } from '../../utils/financeFormat'

/**
 * The German tax view of the depots in scope per year (#1701): sales
 * matched FIFO per depot and split into the stock pot and the other pot,
 * the losses carried from year to year, dividends before taxes, the taxes
 * withheld by kind, and the banks' Jahressteuerbescheinigungen beside it.
 * Informational, not tax advice. The year lives in `route.query.taxYear`.
 */

const props = defineProps<{
  accounts: number[]
}>()

const route = useRoute()
const router = useRouter()

const data = ref<PortfolioTaxResponse | null>(null)
const error = ref<string | null>(null)
let request = 0

const yearParam = computed(() => {
  const raw = Number(route.query.taxYear)
  return Number.isInteger(raw) && raw > 1900 ? raw : undefined
})

async function load() {
  const id = ++request
  error.value = null
  try {
    const res = await getPortfolioTax({ year: yearParam.value, accounts: props.accounts })
    if (id !== request) return
    data.value = res
  } catch (e: any) {
    if (id !== request) return
    error.value = e?.message ?? 'Steuersicht konnte nicht geladen werden'
  }
}

onMounted(load)
watch(() => `${props.accounts.join(',')}|${yearParam.value ?? ''}`, () => void load())

const yearOptions = computed(() => {
  const years = new Set(data.value?.years ?? [])
  if (data.value) years.add(data.value.year)
  return [...years].sort((a, b) => b - a).map((y) => ({ label: String(y), value: y }))
})

function setYear(y: number) {
  void router.replace({ query: { ...route.query, taxYear: String(y) } })
}

const POT_LABELS: Record<TaxPot, string> = { stock: 'Aktien', other: 'Sonstige' }
const TAX_LABELS: Record<TaxKind, string> = {
  kapitalertragsteuer: 'Kapitalertragsteuer',
  solidaritaetszuschlag: 'Solidaritätszuschlag',
  kirchensteuer: 'Kirchensteuer',
  quellensteuer: 'Ausländische Quellensteuer',
  sonstige: 'Sonstige Steuern',
  unsplit: 'Nicht aufgeteilt',
}

const taxRows = computed(() => {
  if (!data.value) return []
  return (Object.keys(TAX_LABELS) as TaxKind[])
    .map((k) => ({ kind: k, label: TAX_LABELS[k], value: data.value!.taxes[k] }))
    .filter((r) => Number(r.value) !== 0)
})

const guessedCount = computed(() => data.value?.sales.filter((s) => s.pot_guessed).length ?? 0)
const hasActivity = computed(() => (data.value?.years.length ?? 0) > 0)

function signClass(val: string | null): string {
  if (val === null) return ''
  const n = Number(val)
  return n > 0 ? 'pt-pos' : n < 0 ? 'pt-neg' : ''
}

function differs(line: { certificates: string | null; depots: string | null }): boolean {
  if (line.certificates === null || line.depots === null) return false
  return Math.abs(Number(line.certificates) - Number(line.depots)) >= 0.01
}
</script>

<template>
  <section v-if="data && hasActivity" class="pt" aria-labelledby="pt-heading">
    <div class="pt-head">
      <h2 id="pt-heading">Steuersicht</h2>
      <Select
        :model-value="data.year"
        :options="yearOptions"
        option-label="label"
        option-value="value"
        size="small"
        aria-label="Steuerjahr"
        @update:model-value="setYear"
      />
    </div>
    <ErrorBanner v-if="error" :message="error" closable @retry="load" @close="error = null" />
    <p class="pt-muted">
      Zur Information, keine Steuerberatung. Verkäufe nach FIFO je Depot, Gewinn nach Gebühren und vor Steuern.
      Ein Aktienverlust wird nur mit Aktiengewinnen verrechnet, ein sonstiger Verlust mit allem; was übrig bleibt,
      geht ins nächste Jahr. Die Teilfreistellung von Fonds ist nicht abgezogen. Über alle Depots der Auswahl gerechnet,
      auch geschlossene; die Bank verrechnet nur innerhalb ihres Depots.
    </p>

    <div class="pt-grid">
      <div v-for="pot in (['stock', 'other'] as const)" :key="pot" class="pt-tile">
        <span class="pt-label">Topf {{ POT_LABELS[pot] }}</span>
        <span class="pt-value" :class="signClass(data.pots[pot].net)">{{ formatSignedCurrency(data.pots[pot].net, data.currency) }}</span>
        <span class="pt-sub">
          Gewinne {{ formatCurrency(data.pots[pot].gains, data.currency) }} · Verluste {{ formatCurrency(data.pots[pot].losses, data.currency) }}
          · {{ data.pots[pot].sale_count }} Verk{{ data.pots[pot].sale_count === 1 ? 'auf' : 'äufe' }}
        </span>
        <span v-if="Number(data.carry_in[pot]) > 0" class="pt-sub">Verlustvortrag aus dem Vorjahr {{ formatCurrency(data.carry_in[pot], data.currency) }}</span>
        <span v-if="Number(data.carry_out[pot]) > 0" class="pt-sub">Verlust ins nächste Jahr {{ formatCurrency(data.carry_out[pot], data.currency) }}</span>
      </div>
      <div class="pt-tile">
        <span class="pt-label">Erträge vor Steuern</span>
        <span class="pt-value">{{ formatCurrency(data.income, data.currency) }}</span>
        <span class="pt-sub">{{ data.income_count }} Ausschüttung{{ data.income_count === 1 ? '' : 'en' }}</span>
        <span v-if="data.accumulation_count > 0" class="pt-sub">
          dazu {{ data.accumulation_count }} Vorabpauschale/Thesaurierung, Steuer {{ formatCurrency(data.accumulation_tax, data.currency) }} (Ertrag selbst unbekannt)
        </span>
      </div>
      <div class="pt-tile">
        <span class="pt-label">Kapitalerträge nach Verrechnung</span>
        <span class="pt-value">{{ formatCurrency(data.taxable, data.currency) }}</span>
        <span class="pt-sub">vor Sparer-Pauschbetrag</span>
      </div>
    </div>

    <p v-if="!data.complete || guessedCount > 0 || data.fx_missing.length > 0" class="pt-warn-text">
      <i class="pi pi-exclamation-triangle" aria-hidden="true" />
      <template v-if="!data.complete"> Unvollständig: nicht jeder Verkauf oder jede Ausschüttung trägt Stückzahl, Kurs oder Betrag.</template>
      <template v-if="guessedCount > 0"> {{ guessedCount }} Verk{{ guessedCount === 1 ? 'auf' : 'äufe' }} ohne bekannte Wertpapierart stehen im Topf „Sonstige“.</template>
      <template v-if="data.fx_missing.length > 0"> {{ data.fx_missing.length }} Beträge in Fremdwährung ohne Wechselkurs fehlen.</template>
    </p>

    <div v-if="taxRows.length > 0" class="pt-block">
      <h3>Einbehaltene Steuern</h3>
      <ScrollX>
        <table class="pt-table">
          <tbody>
            <tr v-for="r in taxRows" :key="r.kind">
              <td>{{ r.label }}</td>
              <td class="pt-num">{{ formatCurrency(r.value, data.currency) }}</td>
            </tr>
            <tr class="pt-total">
              <td>Summe</td>
              <td class="pt-num">{{ formatCurrency(data.taxes_total, data.currency) }}</td>
            </tr>
          </tbody>
        </table>
      </ScrollX>
      <p v-if="Number(data.taxes.unsplit) !== 0" class="pt-muted">
        „Nicht aufgeteilt“: Steuern, deren Abrechnung die einzelnen Steuern nicht lesbar aufführt oder die nicht aufgehen.
      </p>
    </div>

    <div v-if="data.cross_check.length > 0" class="pt-block">
      <h3>Gegenprobe Jahressteuerbescheinigung</h3>
      <ScrollX>
        <table class="pt-table">
          <thead>
            <tr>
              <th></th>
              <th class="pt-num">Bescheinigung{{ (data.certificates?.length ?? 0) === 1 ? '' : 'en' }}</th>
              <th class="pt-num">Depots</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in data.cross_check" :key="c.field" :class="{ 'pt-differs': differs(c) }">
              <td>{{ c.label }}</td>
              <td class="pt-num">{{ c.certificates === null ? '—' : formatCurrency(c.certificates, data.currency) }}</td>
              <td class="pt-num">{{ formatCurrency(c.depots, data.currency) }}</td>
            </tr>
          </tbody>
        </table>
      </ScrollX>
      <p class="pt-muted">
        Aus {{ data.certificates?.length }} gelesenen Bescheinigung{{ data.certificates?.length === 1 ? '' : 'en' }}
        {{ data.year }}. Abweichungen sind normal, wenn Konten ohne Depot Zinsen bringen oder Depots fehlen.
      </p>
    </div>

    <div v-if="data.sales.length > 0" class="pt-block">
      <h3>Verkäufe {{ data.year }}</h3>
      <ScrollX>
        <table class="pt-table">
          <thead>
            <tr>
              <th>Datum</th>
              <th>Wertpapier</th>
              <th>Depot</th>
              <th>Topf</th>
              <th class="pt-num">Stück</th>
              <th class="pt-num">Erlös</th>
              <th class="pt-num">Einstand</th>
              <th class="pt-num">G/V</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in data.sales" :key="s.transaction_id">
              <td class="pt-date">{{ formatIsoDate(s.executed_at) }}</td>
              <td>{{ s.name ?? s.key }}</td>
              <td>{{ s.account_label }}</td>
              <td>
                {{ POT_LABELS[s.pot] }}
                <i
                  v-if="s.pot_guessed"
                  class="pi pi-question-circle pt-hint"
                  title="Art des Wertpapiers unbekannt — zählt unter „Sonstige“"
                  aria-label="Art unbekannt"
                />
              </td>
              <td class="pt-num">{{ formatQuantity(s.quantity) }}</td>
              <td class="pt-num">{{ formatCurrency(s.proceeds, data.currency) }}</td>
              <td class="pt-num">{{ formatCurrency(s.cost, data.currency) }}</td>
              <td class="pt-num" :class="signClass(s.gain)">
                {{ s.gain === null ? '—' : formatSignedCurrency(s.gain, data.currency) }}
              </td>
            </tr>
          </tbody>
        </table>
      </ScrollX>
    </div>
  </section>
</template>

<style scoped>
.pt {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.pt h2 {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: 600;
  color: var(--p-text-color);
}
.pt h3 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
.pt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.pt-muted {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.pt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--space-2);
}
.pt-tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
  background: var(--p-content-background);
}
.pt-label {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.pt-value {
  font-size: var(--text-xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pt-sub {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.pt-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.pt-table {
  border-collapse: collapse;
  font-size: var(--text-sm);
  min-width: 100%;
}
.pt-table th,
.pt-table td {
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--p-content-border-color);
  text-align: left;
  white-space: nowrap;
}
.pt-table th {
  font-weight: 600;
  color: var(--p-text-muted-color);
}
.pt-num {
  text-align: right !important;
  font-variant-numeric: tabular-nums;
}
.pt-date {
  font-variant-numeric: tabular-nums;
}
.pt-total td {
  font-weight: 600;
}
.pt-differs td {
  background: var(--p-content-hover-background);
  font-weight: 600;
}
.pt-pos {
  color: var(--p-green-600);
}
.pt-neg {
  color: var(--p-red-600);
}
.pt-hint {
  color: var(--p-text-muted-color);
  font-size: 0.85em;
}
.pt-warn-text {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-color);
}
</style>
