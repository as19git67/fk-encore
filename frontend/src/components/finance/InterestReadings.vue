<script setup lang="ts">
// Interest read from bank statements (#1549, stage 2): what the app found
// on the statements of the year, with the booking it matched. The user
// accepts, rejects or corrects each reading; the income forecast of the
// next stage counts the accepted and proposed ones.
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import DatePicker from 'primevue/datepicker'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import Select from 'primevue/select'
import Tag from 'primevue/tag'
import ScrollX from '../layout/ScrollX.vue'
import ErrorBanner from '../layout/ErrorBanner.vue'
import { formatCurrency, formatIsoDate } from '../../utils/financeFormat'
import { parseLocalDate, toLocalIsoDate } from '../../utils/dateFormat'
import {
  acceptInterestReading,
  correctInterestReading,
  listInterestReadings,
  rejectInterestReading,
  rescanInterestStatements,
  type InterestReading,
  type InterestReadingStatus,
} from '../../api/finance'

const props = defineProps<{
  year: number
  accounts: { id: number; label: string }[]
}>()

const readings = ref<InterestReading[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const busy = ref<number | null>(null)
const scanning = ref(false)
const scanNote = ref<string | null>(null)

function fail(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback
}

async function load() {
  error.value = null
  try {
    readings.value = (await listInterestReadings(props.year)).readings
  } catch (e: unknown) {
    error.value = fail(e, 'Zinsen aus Kontoauszügen konnten nicht geladen werden')
  } finally {
    loaded.value = true
  }
}
watch(() => props.year, () => void load(), { immediate: true })

/** Reads every statement without a reading, page by page. */
async function rescan() {
  scanning.value = true
  scanNote.value = null
  error.value = null
  let read = 0
  try {
    let before: number | null = null
    for (let i = 0; i < 20; i++) {
      const r = await rescanInterestStatements(before)
      read += r.read
      if (r.next_before === null) break
      before = r.next_before
    }
    scanNote.value = read === 0 ? 'Keine neuen Zinsen gefunden.' : `${read} ${read === 1 ? 'Auszug' : 'Auszüge'} neu gelesen.`
    await load()
  } catch (e: unknown) {
    error.value = fail(e, 'Kontoauszüge konnten nicht gelesen werden')
  } finally {
    scanning.value = false
  }
}

const money = (cents: number | null) => (cents === null ? '–' : formatCurrency(cents / 100))
const rate = (bp: number | null) => (bp === null ? '–' : `${(bp / 100).toLocaleString('de-DE', { maximumFractionDigits: 3 })} %`)

function period(r: InterestReading): string {
  if (r.period_from && r.period_to) return `${formatIsoDate(r.period_from)} – ${formatIsoDate(r.period_to)}`
  if (r.period_to) return `bis ${formatIsoDate(r.period_to)}`
  return r.doc_date ? `Auszug vom ${formatIsoDate(r.doc_date)}` : '–'
}

function accountText(r: InterestReading): string {
  if (r.account_label) return r.account_label
  const bank = r.bank_name ?? 'Bank unbekannt'
  return r.iban ? `${bank} · ${r.iban}` : bank
}

const STATUS: Record<InterestReadingStatus, { label: string; severity: 'info' | 'success' | 'secondary' }> = {
  proposed: { label: 'Zu prüfen', severity: 'info' },
  accepted: { label: 'Übernommen', severity: 'success' },
  rejected: { label: 'Verworfen', severity: 'secondary' },
}

const METHOD: Record<InterestReading['method'], string> = {
  regex: 'aus dem Text gelesen',
  llm: 'vom KI-Modell gelesen',
  user: 'von Hand korrigiert',
}

const counted = computed(() => readings.value.filter((r) => r.status !== 'rejected'))
const total = computed(() => counted.value.reduce((s, r) => s + r.interest_cents, 0))

async function decide(r: InterestReading, status: 'accepted' | 'rejected') {
  busy.value = r.id
  error.value = null
  try {
    const next = status === 'accepted' ? await acceptInterestReading(r.id) : await rejectInterestReading(r.id)
    readings.value = readings.value.map((x) => (x.id === r.id ? next : x))
  } catch (e: unknown) {
    error.value = fail(e, 'Die Entscheidung konnte nicht gespeichert werden')
  } finally {
    busy.value = null
  }
}

// ── correction ─────────────────────────────────────────────────────────

interface CorrectionForm {
  account_id: number | null
  period_from: Date | null
  period_to: Date | null
  interest: number | null
  rate: number | null
  tax: number | null
  allowance: number | null
  yearTotal: number | null
}

const dialogVisible = ref(false)
const saving = ref(false)
const saveError = ref<string | null>(null)
const editing = ref<InterestReading | null>(null)
const form = ref<CorrectionForm>({
  account_id: null,
  period_from: null,
  period_to: null,
  interest: null,
  rate: null,
  tax: null,
  allowance: null,
  yearTotal: null,
})

const euros = (cents: number | null) => (cents === null ? null : cents / 100)
const cents = (euro: number | null) => (euro === null ? null : Math.round(euro * 100))

function openCorrect(r: InterestReading) {
  editing.value = r
  saveError.value = null
  form.value = {
    account_id: r.account_id,
    period_from: r.period_from ? parseLocalDate(r.period_from) : null,
    period_to: r.period_to ? parseLocalDate(r.period_to) : null,
    interest: euros(r.interest_cents),
    rate: r.rate_bp === null ? null : r.rate_bp / 100,
    tax: euros(r.tax_withheld_cents),
    allowance: euros(r.allowance_used_cents),
    yearTotal: euros(r.year_total_cents),
  }
  dialogVisible.value = true
}

const accountOptions = computed(() => [
  { value: null, label: 'Keinem Konto zugeordnet' },
  ...props.accounts.map((a) => ({ value: a.id, label: a.label })),
])

async function saveCorrection() {
  const r = editing.value
  const f = form.value
  if (!r) return
  if (!f.interest || f.interest <= 0) {
    saveError.value = 'Die Zinsen müssen über 0 € liegen. Ein Auszug ohne Zinsen wird verworfen.'
    return
  }
  saving.value = true
  saveError.value = null
  try {
    const next = await correctInterestReading(r.id, {
      account_id: f.account_id,
      period_from: f.period_from ? toLocalIsoDate(f.period_from) : null,
      period_to: f.period_to ? toLocalIsoDate(f.period_to) : null,
      interest_cents: cents(f.interest)!,
      rate_bp: f.rate === null ? null : Math.round(f.rate * 100),
      tax_withheld_cents: cents(f.tax),
      allowance_used_cents: cents(f.allowance),
      year_total_cents: cents(f.yearTotal),
    })
    readings.value = readings.value.map((x) => (x.id === r.id ? next : x))
    dialogVisible.value = false
  } catch (e: unknown) {
    saveError.value = fail(e, 'Die Korrektur konnte nicht gespeichert werden')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="izr" aria-labelledby="izr-title">
    <div class="izr-head">
      <h2 id="izr-title" class="izr-title">Zinsen aus Kontoauszügen {{ year }}</h2>
      <Button
        label="Auszüge einlesen"
        icon="pi pi-refresh"
        size="small"
        outlined
        :loading="scanning"
        @click="rescan"
      />
    </div>
    <p class="izr-hint">
      Gelesen aus Rechnungsabschlüssen und Zinsabrechnungen unter Dokumente. Ist dieselbe Gutschrift auch als Buchung
      da, zählt die Buchung und der Auszug liefert nur Zinssatz und Zeitraum.
    </p>
    <ErrorBanner v-if="error" :message="error" closable @retry="load" @close="error = null" />
    <Message size="small" v-if="scanNote" severity="secondary" :closable="false">{{ scanNote }}</Message>

    <p v-if="loaded && readings.length === 0" class="izr-muted">Für {{ year }} sind noch keine Zinsen aus Kontoauszügen gelesen.</p>

    <ScrollX v-else-if="readings.length > 0">
      <table class="izr-table">
        <thead>
          <tr>
            <th scope="col">Auszug</th>
            <th scope="col">Konto</th>
            <th scope="col">Zeitraum</th>
            <th scope="col" class="num">Zinsen</th>
            <th scope="col" class="num">Satz</th>
            <th scope="col" class="num">Steuern</th>
            <th scope="col" class="num">Freigestellt</th>
            <th scope="col">Buchung</th>
            <th scope="col">Status</th>
            <th scope="col"><span class="sr-only">Aktionen</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in readings" :key="r.id" :class="{ 'izr-rejected': r.status === 'rejected' }">
            <td>
              <RouterLink :to="`/dokumente/${r.document_id}`">{{ r.document_title }}</RouterLink>
              <span v-if="r.quote" class="izr-sub">„{{ r.quote }}“<template v-if="r.page"> · S. {{ r.page }}</template></span>
              <span class="izr-sub">{{ METHOD[r.method] }}</span>
            </td>
            <td>
              <span :class="{ 'izr-muted': !r.account_label }">{{ accountText(r) }}</span>
            </td>
            <td>{{ period(r) }}</td>
            <td class="num">
              {{ money(r.interest_cents) }}
              <span v-if="r.year_total_cents !== null" class="izr-sub">Jahr: {{ money(r.year_total_cents) }}</span>
            </td>
            <td class="num">{{ rate(r.rate_bp) }}</td>
            <td class="num">{{ money(r.tax_withheld_cents) }}</td>
            <td class="num">{{ money(r.allowance_used_cents) }}</td>
            <td>
              <span v-if="r.transaction_date">gebucht {{ formatIsoDate(r.transaction_date) }}</span>
              <span v-else class="izr-muted">keine</span>
            </td>
            <td><Tag :value="STATUS[r.status].label" :severity="STATUS[r.status].severity" /></td>
            <td class="izr-actions">
              <Button
                v-if="r.status !== 'accepted'"
                icon="pi pi-check"
                text
                rounded
                size="small"
                aria-label="Übernehmen"
                v-tooltip.top="'Übernehmen'"
                :disabled="busy === r.id"
                @click="decide(r, 'accepted')"
              />
              <Button
                v-if="r.status !== 'rejected'"
                icon="pi pi-times"
                text
                rounded
                size="small"
                aria-label="Verwerfen"
                v-tooltip.top="'Verwerfen'"
                :disabled="busy === r.id"
                @click="decide(r, 'rejected')"
              />
              <Button icon="pi pi-pencil" text rounded size="small" aria-label="Korrigieren" @click="openCorrect(r)" />
            </td>
          </tr>
        </tbody>
        <tfoot v-if="counted.length > 1">
          <tr>
            <th scope="row" colspan="3">Summe ohne Verworfene</th>
            <td class="num">{{ money(total) }}</td>
            <td colspan="6" />
          </tr>
        </tfoot>
      </table>
    </ScrollX>

    <Dialog v-model:visible="dialogVisible" modal header="Zinsen korrigieren" class="dialog-md">
      <Message size="small" v-if="saveError" severity="error" :closable="false">{{ saveError }}</Message>
      <div class="izr-form">
        <p v-if="editing?.quote" class="izr-muted">Auf dem Auszug: „{{ editing.quote }}“</p>
        <div class="field">
          <label for="izr-account">Konto</label>
          <Select
            id="izr-account"
            v-model="form.account_id"
            :options="accountOptions"
            option-label="label"
            option-value="value"
            filter
            fluid
          />
        </div>
        <div class="field-row">
          <div class="field">
            <label for="izr-from">Zeitraum von</label>
            <DatePicker id="izr-from" v-model="form.period_from" date-format="dd.mm.yy" show-icon fluid />
          </div>
          <div class="field">
            <label for="izr-to">bis</label>
            <DatePicker id="izr-to" v-model="form.period_to" date-format="dd.mm.yy" show-icon fluid />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="izr-interest">Zinsen vor Steuern</label>
            <InputNumber id="izr-interest" v-model="form.interest" mode="currency" currency="EUR" locale="de-DE" fluid />
          </div>
          <div class="field">
            <label for="izr-rate">Zinssatz p. a.</label>
            <InputNumber
              id="izr-rate"
              v-model="form.rate"
              suffix=" %"
              locale="de-DE"
              :min-fraction-digits="0"
              :max-fraction-digits="3"
              fluid
            />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="izr-tax">Einbehaltene Steuern</label>
            <InputNumber id="izr-tax" v-model="form.tax" mode="currency" currency="EUR" locale="de-DE" fluid />
          </div>
          <div class="field">
            <label for="izr-allowance">Davon freigestellt</label>
            <InputNumber id="izr-allowance" v-model="form.allowance" mode="currency" currency="EUR" locale="de-DE" fluid />
          </div>
        </div>
        <div class="field">
          <label for="izr-year">Zinsen im Jahr bisher</label>
          <InputNumber id="izr-year" v-model="form.yearTotal" mode="currency" currency="EUR" locale="de-DE" fluid />
        </div>
      </div>
      <template #footer>
        <Button label="Abbrechen" text @click="dialogVisible = false" />
        <Button label="Speichern" icon="pi pi-check" :loading="saving" @click="saveCorrection" />
      </template>
    </Dialog>
  </section>
</template>

<style scoped>
.izr {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.izr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.izr-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
.izr-hint,
.izr-muted,
.izr-sub {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.izr-hint {
  margin: 0;
}
.izr-sub {
  display: block;
}
.izr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}
.izr-table th,
.izr-table td {
  padding: var(--space-2);
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--p-content-border-color);
}
.izr-table th {
  font-weight: 600;
  color: var(--p-text-muted-color);
}
.izr-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.izr-rejected td {
  color: var(--p-text-muted-color);
}
.izr-actions {
  white-space: nowrap;
  text-align: right;
}
.izr-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  flex: 1;
}
.field label {
  font-size: var(--text-sm);
  font-weight: 600;
}
.field-row {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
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
