<script setup lang="ts">
// Expected capital income per bank (#1549, stage 3): what each bank has
// paid out this year and what is still expected, against its exemption
// order. "Spielraum" is the order minus the expected total; below zero the
// bank will withhold tax on the rest. Every figure opens its sources.
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import Tag from 'primevue/tag'
import ScrollX from '../layout/ScrollX.vue'
import ErrorBanner from '../layout/ErrorBanner.vue'
import { formatCurrency, formatIsoDate } from '../../utils/financeFormat'
import {
  getCapitalIncomeForecast,
  type BankForecast,
  type CapitalIncomeForecast,
  type ForecastAccount,
  type ForecastSourceKind,
} from '../../api/finance'

const props = defineProps<{ year: number }>()

const forecast = ref<CapitalIncomeForecast | null>(null)
const loaded = ref(false)
const error = ref<string | null>(null)
const open = ref<Set<string>>(new Set())

async function load() {
  error.value = null
  try {
    forecast.value = await getCapitalIncomeForecast(props.year)
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : 'Die Prognose konnte nicht geladen werden'
  } finally {
    loaded.value = true
  }
}
watch(() => props.year, () => void load(), { immediate: true })

defineExpose({ reload: load })

const money = (cents: number | null) => (cents === null ? '–' : formatCurrency(cents / 100))
const rate = (bp: number | null) => (bp === null ? '–' : `${(bp / 100).toLocaleString('de-DE', { maximumFractionDigits: 3 })} %`)

const yearIsOver = computed(() => forecast.value !== null && props.year < Number(forecast.value.as_of.slice(0, 4)))

function toggle(b: BankForecast) {
  const next = new Set(open.value)
  if (next.has(b.bank_name)) next.delete(b.bank_name)
  else next.add(b.bank_name)
  open.value = next
}

const SOURCE: Record<ForecastSourceKind, string> = {
  booking: 'Zinsbuchung',
  reading: 'Zinsen laut Auszug',
  projection: 'Zinsen bis Jahresende (geschätzt)',
  dividend: 'Ausschüttung',
  expected_dividend: 'Ausschüttung erwartet (wie im Vorjahr)',
  sale: 'Verkauf, Gewinn/Verlust',
  tax: 'Steuer',
}

function rateText(a: ForecastAccount): string {
  if (a.expected_interest_cents !== null) return `erwartet ${money(a.expected_interest_cents)} im Jahr (von Hand)`
  if (a.rate_bp === null) return 'Zinssatz fehlt'
  const from = a.rate_source === 'reading' ? 'laut Auszug' : 'von Hand'
  return `${rate(a.rate_bp)} ${from}${a.interest_rate_note ? ` · ${a.interest_rate_note}` : ''}`
}

function headroomSeverity(b: BankForecast): 'success' | 'warn' | 'danger' | 'secondary' {
  if (b.headroom_cents === null) return 'secondary'
  if (b.headroom_cents < 0) return 'danger'
  if (b.order_cents && b.headroom_cents < b.order_cents * 0.1) return 'warn'
  return 'success'
}
</script>

<template>
  <section class="cif" aria-labelledby="cif-title">
    <div class="cif-head">
      <h2 id="cif-title" class="cif-title">Erwartete Kapitalerträge {{ year }}</h2>
    </div>
    <p class="cif-hint">
      Je Bank: Zinsen und Depoterträge {{ yearIsOver ? 'des Jahres' : 'bisher' }}<template v-if="!yearIsOver">, dazu was bis
      Jahresende noch kommt (Zinsen aus Kontostand und Zinssatz, Ausschüttungen wie im Vorjahr)</template>. Der Spielraum ist
      der Auftrag minus der Summe; darunter behält die Bank Steuer ein.
    </p>

    <ErrorBanner v-if="error" :message="error" @retry="load" />
    <Message size="small" v-if="forecast && forecast.fx_missing > 0" severity="warn" :closable="false">
      Für {{ forecast.fx_missing }} Depotbeträge in fremder Währung fehlt ein EZB-Kurs; sie fehlen in der Summe.
    </Message>

    <p v-if="loaded && forecast && forecast.banks.length === 0" class="cif-muted">
      Für {{ year }} gibt es weder Aufträge noch Kapitalerträge auf deinen Konten.
    </p>

    <ScrollX v-else-if="forecast">
      <table class="cif-table">
        <thead>
          <tr>
            <th scope="col">Bank</th>
            <th scope="col" class="num">Auftrag</th>
            <th scope="col" class="num">{{ yearIsOver ? 'Erträge' : 'Bisher' }}</th>
            <th v-if="!yearIsOver" scope="col" class="num">Noch erwartet</th>
            <th scope="col" class="num">Summe</th>
            <th scope="col" class="num">Spielraum</th>
            <th scope="col"><span class="sr-only">Details</span></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="b in forecast.banks" :key="b.bank_name">
            <tr>
              <td>
                {{ b.bank_name }}
                <span v-if="!b.has_order" class="cif-sub">ohne Auftrag</span>
                <span v-if="b.incomplete" class="cif-sub">unvollständig</span>
              </td>
              <td class="num">{{ money(b.order_cents) }}</td>
              <td class="num">{{ money(b.realised_cents) }}</td>
              <td v-if="!yearIsOver" class="num">{{ money(b.expected_cents) }}</td>
              <td class="num">{{ money(b.total_cents) }}</td>
              <td class="num">
                <Tag v-if="b.headroom_cents !== null" :severity="headroomSeverity(b)" :value="money(b.headroom_cents)" />
                <span v-else class="cif-muted">–</span>
              </td>
              <td class="cif-actions">
                <Button
                  :icon="open.has(b.bank_name) ? 'pi pi-chevron-up' : 'pi pi-chevron-down'"
                  text
                  rounded
                  size="small"
                  :aria-label="open.has(b.bank_name) ? `Herkunft bei ${b.bank_name} zuklappen` : `Herkunft bei ${b.bank_name} zeigen`"
                  :aria-expanded="open.has(b.bank_name)"
                  @click="toggle(b)"
                />
              </td>
            </tr>
            <tr v-if="open.has(b.bank_name)" class="cif-detail">
              <td :colspan="yearIsOver ? 6 : 7">
                <div class="cif-detail-body">
                <ul class="cif-parts">
                  <li>Zinsen: {{ money(b.interest_cents) }}<template v-if="!yearIsOver">, bis Jahresende geschätzt {{ money(b.interest_projected_cents) }}</template></li>
                  <li v-if="b.accounts.some((a) => a.kind === 'depot')">
                    Depot: Ausschüttungen {{ money(b.dividends_cents) }}, Gewinne und Verluste {{ money(b.gains_net_cents) }},
                    steuerpflichtig nach Verlustverrechnung {{ money(b.depot_taxable_cents) }}<template v-if="!yearIsOver">,
                    noch erwartet {{ money(b.dividends_expected_cents) }}</template>
                  </li>
                  <li>Bisher einbehaltene Steuern: {{ money(b.tax_withheld_cents) }}</li>
                </ul>
                <ul v-if="b.accounts.some((a) => a.kind === 'cash')" class="cif-accounts">
                  <li v-for="a in b.accounts.filter((x) => x.kind === 'cash')" :key="a.account_id">
                    <strong>{{ a.label }}</strong>:
                    <template v-if="a.expected_interest_cents === null">Stand {{ money(a.balance_cents) }}<template v-if="a.balance_as_of"> am {{ formatIsoDate(a.balance_as_of) }}</template>,</template>
                    <span :class="{ 'cif-missing': a.rate_bp === null }">{{ rateText(a) }}</span>
                  </li>
                </ul>
                <Message size="small" v-for="n in b.notes" :key="n" severity="info" :closable="false" class="cif-note">{{ n }}</Message>
                <p v-if="b.sources.length === 0" class="cif-muted">Keine Erträge gefunden.</p>
                <table v-else class="cif-sources">
                  <thead>
                    <tr>
                      <th scope="col">Datum</th>
                      <th scope="col">Art</th>
                      <th scope="col">Konto</th>
                      <th scope="col" class="num">Betrag</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(s, i) in b.sources" :key="`${s.kind}-${s.id ?? i}`">
                      <td>{{ formatIsoDate(s.date) }}</td>
                      <td>
                        {{ SOURCE[s.kind] ?? s.kind }}<template v-if="s.label"> · {{ s.label }}</template>
                        <RouterLink v-if="s.document_id" :to="`/dokumente/${s.document_id}`" class="cif-link">Auszug</RouterLink>
                        <RouterLink
                          v-if="s.kind === 'booking' && s.id !== null"
                          :to="{ name: 'finance-transaction-detail', params: { id: s.id } }"
                          class="cif-link"
                        >Buchung</RouterLink>
                      </td>
                      <td>{{ s.account_label }}</td>
                      <td class="num">{{ money(s.amount_cents) }}</td>
                    </tr>
                  </tbody>
                </table>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
        <tfoot v-if="forecast.banks.length > 1">
          <tr>
            <th scope="row">Zusammen</th>
            <td class="num">{{ money(forecast.order_cents) }}</td>
            <td class="num">{{ money(forecast.realised_cents) }}</td>
            <td v-if="!yearIsOver" class="num">{{ money(forecast.expected_cents) }}</td>
            <td class="num">{{ money(forecast.total_cents) }}</td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </ScrollX>
  </section>
</template>

<style scoped>
.cif {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.cif-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.cif-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
.cif-hint,
.cif-muted,
.cif-sub {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.cif-hint {
  margin: 0;
}
.cif-sub {
  display: block;
}
.cif-missing {
  color: var(--p-orange-500);
}
.cif-table,
.cif-sources {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}
.cif-table th,
.cif-table td,
.cif-sources th,
.cif-sources td {
  padding: var(--space-2);
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--p-content-border-color);
}
.cif-table th,
.cif-sources th {
  font-weight: 600;
  color: var(--p-text-muted-color);
}
.cif-table .num,
.cif-sources .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cif-actions {
  text-align: right;
}
.cif-detail > td {
  background: var(--p-content-hover-background);
}
/* The detail row spans a table that may scroll sideways on a phone: its
   body stays at the left edge and as wide as the visible part, so nothing
   in it is cut off or needs scrolling to read. */
.cif-detail-body {
  position: sticky;
  left: var(--space-2);
  max-width: calc(100vw - 2 * var(--page-gutter) - 2 * var(--space-2));
  font-size: var(--text-sm);
}
.cif-detail-body .cif-sources {
  font-size: var(--text-xs);
}
.cif-parts,
.cif-accounts {
  margin: 0 0 var(--space-2);
  padding-left: var(--space-4);
}
.cif-note {
  margin-bottom: var(--space-2);
}
.cif-link {
  margin-left: var(--space-2);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
