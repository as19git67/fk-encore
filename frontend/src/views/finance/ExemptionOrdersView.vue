<script setup lang="ts">
/**
 * Finanzen › Freistellungsaufträge (documentation/plans/freistellungsauftraege.md,
 * stage 1, #1549): which bank holds which order in a tax year, whether
 * the sum fits the household's saver's allowance, and the dialog to enter
 * or change an order. A change for a new year is a new order; the old one
 * ends the year before ("Ab {Jahr} ändern"). An order is shared with the
 * household by default; only its creator and the household's owners change it.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AutoComplete from 'primevue/autocomplete'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import MultiSelect from 'primevue/multiselect'
import Select from 'primevue/select'
import Textarea from 'primevue/textarea'
import ToggleSwitch from 'primevue/toggleswitch'
import PageLayout from '../../components/layout/PageLayout.vue'
import EmptyState from '../../components/layout/EmptyState.vue'
import PageSkeleton from '../../components/layout/PageSkeleton.vue'
import ErrorBanner from '../../components/layout/ErrorBanner.vue'
import ScrollX from '../../components/layout/ScrollX.vue'
import InterestReadings from '../../components/finance/InterestReadings.vue'
import CapitalIncomeForecast from '../../components/finance/CapitalIncomeForecast.vue'
import ExemptionProposal from '../../components/finance/ExemptionProposal.vue'
import { useConfirmAsync } from '../../composables/useConfirmAsync'
import { useAuthStore } from '../../stores/auth'
import { formatCurrency } from '../../utils/financeFormat'
import { searchDocuments, type SearchDocumentSummary } from '../../api/documents'
import {
  createExemptionOrder, deleteExemptionOrder, getExemptionSummary, listAccounts, listExemptionOrders, putChurchTax, updateExemptionOrder,
  type Account, type AllowancePoolKey, type ProposalBank, type ExemptionOrder, type ExemptionOrderOwner, type ExemptionSummary,
} from '../../api/finance'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const askConfirm = useConfirmAsync()
const canSearchDocs = computed(() => authStore.hasPermission('documents.view'))

const thisYear = new Date().getFullYear()
const year = computed({
  get: () => {
    const y = Number(route.query.year)
    return Number.isInteger(y) && y >= 2009 && y <= 2100 ? y : thisYear
  },
  set: (y: number) => {
    void router.replace({ query: { ...route.query, year: y === thisYear ? undefined : String(y) } })
  },
})
const yearOptions = computed(() => {
  const first = Math.min(thisYear - 4, ...allOrders.value.map((o) => o.valid_from_tax_year))
  const out: { label: string; value: number }[] = []
  for (let y = thisYear + 1; y >= first; y--) out.push({ label: String(y), value: y })
  return out
})

const summary = ref<ExemptionSummary | null>(null)
const allOrders = ref<ExemptionOrder[]>([])
const accounts = ref<Account[]>([])
const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)
const forecastRef = ref<InstanceType<typeof CapitalIncomeForecast> | null>(null)
const proposalRef = ref<InstanceType<typeof ExemptionProposal> | null>(null)

function fail(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback
}

async function load() {
  loading.value = true
  error.value = null
  try {
    const [s, all] = await Promise.all([getExemptionSummary(year.value), listExemptionOrders()])
    summary.value = s
    allOrders.value = all.items
    if (loaded.value) {
      void forecastRef.value?.reload()
      void proposalRef.value?.reload()
    }
  } catch (e: unknown) {
    error.value = fail(e, 'Freistellungsaufträge konnten nicht geladen werden')
  } finally {
    loading.value = false
    loaded.value = true
  }
}

onMounted(async () => {
  await load()
  try {
    accounts.value = (await listAccounts()).items.filter((a) => !a.closed_at)
  } catch {
    accounts.value = []
  }
})
watch(year, () => void load())

// ── labels ──────────────────────────────────────────────────────────────

const money = (cents: number) => formatCurrency(cents / 100)

function personName(role: 'self' | 'spouse'): string | null {
  return summary.value?.household.persons.find((p) => p.role === role)?.name ?? null
}

function ownerLabel(owner: ExemptionOrderOwner): string {
  if (owner === 'joint') return 'Gemeinsam'
  const name = personName(owner)
  const base = owner === 'self' ? 'Ich' : 'Ehegatte'
  return name ? `${base} (${name})` : base
}

// Church tax per person: the bank withholds it on top above the order.
const CHURCH_TAX_OPTIONS = [
  { label: 'keine', value: null },
  { label: '8 %', value: 8 },
  { label: '9 %', value: 9 },
]

async function setChurchTax(role: 'self' | 'spouse', pct: number | null) {
  try {
    await putChurchTax(role, pct)
    await load()
  } catch (e: unknown) {
    error.value = fail(e, 'Kirchensteuer konnte nicht gespeichert werden') +
      ' Die Person muss unter Dokumente › Bezugspersonen eingetragen sein.'
  }
}

const POOL_LABEL: Record<AllowancePoolKey, string> = { joint: 'Gemeinsam', self: 'Ich', spouse: 'Ehegatte' }

function span(o: ExemptionOrder): string {
  if (o.valid_to_tax_year === null) return `ab ${o.valid_from_tax_year}`
  if (o.valid_to_tax_year === o.valid_from_tax_year) return String(o.valid_from_tax_year)
  return `${o.valid_from_tax_year}–${o.valid_to_tax_year}`
}

const assessmentText = computed(() => {
  const h = summary.value?.household
  if (!h) return ''
  if (h.joint) return h.assessment === 'zusammen' ? 'Zusammenveranlagung' : 'Zusammenveranlagung (angenommen: Ehegatte ohne eigene Erklärung)'
  return h.persons.length > 1 ? 'Einzelveranlagung, je Person ein Pauschbetrag' : 'Ein Pauschbetrag'
})

const flagged = computed(() => {
  const ids = new Set<number>()
  for (const w of summary.value?.warnings ?? []) for (const id of w.order_ids ?? []) if (w.code !== 'over_allowance') ids.add(id)
  return ids
})

const otherYears = computed(() => {
  const inYear = new Set(summary.value?.banks.flatMap((b) => b.orders.map((o) => o.id)) ?? [])
  return allOrders.value.filter((o) => !inYear.has(o.id))
})

// ── dialog ──────────────────────────────────────────────────────────────

interface OrderForm {
  bank_name: string
  bankcontact_id: number | null
  owner: ExemptionOrderOwner
  amount: number | null
  valid_from_tax_year: number | null
  valid_to_tax_year: number | null
  account_ids: number[]
  document: { id: number; title: string } | null
  note: string
  /** Shared with the household (only offered when there is one). */
  shared: boolean
}

const dialogVisible = ref(false)
const saving = ref(false)
const saveError = ref<string | null>(null)
const editing = ref<ExemptionOrder | null>(null)
/** Set by "Ab {Jahr} ändern": the order this new one replaces from `year`. */
const supersedes = ref<ExemptionOrder | null>(null)
const form = ref<OrderForm>(emptyForm())

function emptyForm(): OrderForm {
  return {
    bank_name: '', bankcontact_id: null, owner: summary.value?.household.joint ? 'joint' : 'self', amount: null,
    valid_from_tax_year: year.value, valid_to_tax_year: null, account_ids: [], document: null, note: '',
    shared: !!summary.value?.share_group,
  }
}

function formOf(o: ExemptionOrder): OrderForm {
  return {
    bank_name: o.bank_name, bankcontact_id: o.bankcontact_id, owner: o.owner, amount: o.amount_cents / 100,
    valid_from_tax_year: o.valid_from_tax_year, valid_to_tax_year: o.valid_to_tax_year,
    account_ids: o.accounts.map((a) => a.id),
    document: o.document_id !== null ? { id: o.document_id, title: o.document_title ?? `Dokument ${o.document_id}` } : null,
    note: o.note ?? '',
    shared: o.group_id !== null,
  }
}

const dialogHeader = computed(() => {
  if (supersedes.value) return `Ab ${form.value.valid_from_tax_year} ändern`
  return editing.value ? 'Freistellungsauftrag bearbeiten' : 'Neuer Freistellungsauftrag'
})

function openCreate() {
  editing.value = null
  supersedes.value = null
  form.value = emptyForm()
  saveError.value = null
  dialogVisible.value = true
}

function openEdit(o: ExemptionOrder) {
  editing.value = o
  supersedes.value = null
  form.value = formOf(o)
  saveError.value = null
  dialogVisible.value = true
}

/** A new order from the shown year on; the old one ends the year before. */
/**
 * "Übernehmen" in the proposal: the bank's order opened with the proposed
 * amount — edited in place when it starts this year, otherwise changed from
 * this year on; a bank without an order gets a new one with its accounts.
 */
function applyProposal(b: ProposalBank) {
  if (b.proposed_cents === null) return
  const order = b.order_id !== null ? allOrders.value.find((o) => o.id === b.order_id) : undefined
  proposalNotice.value = null
  if (order && !order.may_manage) {
    proposalNotice.value =
      `Den Auftrag bei ${b.bank_name} hat ${order.created_by ?? 'jemand anderes'} eingetragen. ` +
      'Ändern können ihn nur diese Person und die Besitzer des Haushalts.'
    return
  }
  if (order) {
    if (order.valid_from_tax_year === year.value) openEdit(order)
    else openChangeFrom(order)
  } else {
    openCreate()
    form.value.bank_name = b.bank_name
    form.value.owner = b.pool
    form.value.account_ids = b.account_ids.filter((id) => accounts.value.some((a) => a.id === id))
  }
  form.value.amount = b.proposed_cents / 100
}

function openChangeFrom(o: ExemptionOrder) {
  editing.value = null
  supersedes.value = o
  form.value = { ...formOf(o), valid_from_tax_year: year.value, valid_to_tax_year: o.valid_to_tax_year }
  saveError.value = null
  dialogVisible.value = true
}

function canChangeFrom(o: ExemptionOrder): boolean {
  return o.may_manage && o.valid_from_tax_year < year.value
}

/** Shown in place of a change the caller may not make (from "Übernehmen"). */
const proposalNotice = ref<string | null>(null)

/** Who else sees the order, or who entered it, under the owner. */
function shareText(o: ExemptionOrder): string | null {
  if (o.created_by) return `eingetragen von ${o.created_by}`
  return o.group_id !== null ? 'mit Haushalt geteilt' : null
}

const shareLabel = computed(() => {
  const g = summary.value?.share_group
  return g ? `Mit Haushalt „${g.name}“ teilen` : ''
})

const ownerOptions = computed(() => {
  const opts: { label: string; value: ExemptionOrderOwner }[] = [{ label: ownerLabel('self'), value: 'self' }]
  const h = summary.value?.household
  if (h && h.persons.some((p) => p.role === 'spouse')) opts.push({ label: ownerLabel('spouse'), value: 'spouse' })
  if (h?.joint || form.value.owner === 'joint') opts.push({ label: 'Gemeinsam (Ehegatten)', value: 'joint' })
  return opts
})

const bankcontactOptions = computed(() => {
  const seen = new Map<number, string>()
  for (const a of accounts.value) if (a.bankcontact_id !== null && a.bankcontact_name) seen.set(a.bankcontact_id, a.bankcontact_name)
  return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'de'))
})

const accountOptions = computed(() =>
  accounts.value
    .map((a) => ({ value: a.id, label: a.bankcontact_name ? `${a.label} · ${a.bankcontact_name}` : a.label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'de')),
)

function onBankcontact(id: number | null) {
  const prev = bankcontactOptions.value.find((o) => o.value === form.value.bankcontact_id)?.label
  form.value.bankcontact_id = id
  if (id === null) return
  const name = bankcontactOptions.value.find((o) => o.value === id)?.label ?? ''
  if (!form.value.bank_name.trim() || form.value.bank_name === prev) form.value.bank_name = name
  const ofContact = accounts.value.filter((a) => a.bankcontact_id === id).map((a) => a.id)
  form.value.account_ids = [...new Set([...form.value.account_ids, ...ofContact])]
}

// Document search for the bank's confirmation.
const docSuggestions = ref<{ id: number; title: string; sub: string }[]>([])

async function searchDocs(e: { query: string }) {
  try {
    const res = await searchDocuments(e.query.trim(), 'hybrid', 10)
    docSuggestions.value = res.items.map((d: SearchDocumentSummary) => ({
      id: d.id,
      title: d.title ?? d.original_filename,
      sub: [d.doc_date, d.correspondent_display ?? d.sender].filter(Boolean).join(' · '),
    }))
  } catch {
    docSuggestions.value = []
  }
}

async function save() {
  const f = form.value
  if (!f.bank_name.trim()) return void (saveError.value = 'Der Name der Bank fehlt.')
  if (f.amount === null || f.amount < 0) return void (saveError.value = 'Der Betrag fehlt.')
  if (!f.valid_from_tax_year) return void (saveError.value = 'Das Jahr „gültig ab“ fehlt.')
  if (f.valid_to_tax_year !== null && f.valid_to_tax_year < f.valid_from_tax_year) {
    return void (saveError.value = '„Gültig bis“ liegt vor „gültig ab“.')
  }
  const input = {
    bank_name: f.bank_name.trim(),
    bankcontact_id: f.bankcontact_id,
    owner: f.owner,
    amount_cents: Math.round(f.amount * 100),
    valid_from_tax_year: f.valid_from_tax_year,
    valid_to_tax_year: f.valid_to_tax_year,
    account_ids: f.account_ids,
    document_id: f.document?.id ?? null,
    note: f.note.trim() || null,
    ...(summary.value?.share_group || !f.shared ? { shared: f.shared } : {}),
  }
  saving.value = true
  saveError.value = null
  try {
    if (editing.value) {
      await updateExemptionOrder(editing.value.id, input)
    } else {
      const old = supersedes.value
      if (old) {
        if (f.valid_from_tax_year <= old.valid_from_tax_year) {
          saveError.value = `Der neue Auftrag muss nach ${old.valid_from_tax_year} beginnen.`
          return
        }
        await updateExemptionOrder(old.id, { valid_to_tax_year: f.valid_from_tax_year - 1 })
      }
      await createExemptionOrder(input)
    }
    dialogVisible.value = false
    await load()
  } catch (e: unknown) {
    saveError.value = fail(e, 'Speichern fehlgeschlagen')
  } finally {
    saving.value = false
  }
}

async function remove(o: ExemptionOrder) {
  const ok = await askConfirm({
    header: 'Auftrag löschen',
    message: `Den Freistellungsauftrag bei „${o.bank_name}“ über ${money(o.amount_cents)} (${span(o)}) löschen? Gilt er nur ab einem Jahr nicht mehr, trage stattdessen „gültig bis“ ein.`,
    acceptLabel: 'Löschen',
    danger: true,
  })
  if (!ok) return
  try {
    await deleteExemptionOrder(o.id)
    dialogVisible.value = false
    await load()
  } catch (e: unknown) {
    error.value = fail(e, 'Löschen fehlgeschlagen')
  }
}
</script>

<template>
  <PageLayout
    title="Freistellungsaufträge"
    hint="Welche Bank welchen Freistellungsauftrag hat und ob die Summe in den Sparer-Pauschbetrag des Haushalts passt."
    :ready="loaded"
  >
    <template #actions>
      <Select
        :model-value="year"
        :options="yearOptions"
        option-label="label"
        option-value="value"
        size="small"
        aria-label="Steuerjahr"
        @update:model-value="(y: number) => (year = y)"
      />
      <Button label="Neuer Auftrag" icon="pi pi-plus" size="small" @click="openCreate" />
    </template>

    <template #notice>
      <ErrorBanner v-if="error" :message="error" closable @retry="load" @close="error = null" />
    </template>

    <PageSkeleton v-if="loading && !summary" variant="list" :count="3" />

    <div v-else-if="summary" class="fsa">
      <div class="fsa-grid">
        <div class="fsa-tile">
          <span class="fsa-label">Sparer-Pauschbetrag {{ summary.year }}</span>
          <span class="fsa-value">{{ summary.allowance ? money(summary.limit_cents) : '–' }}</span>
          <span class="fsa-sub">{{ assessmentText }}</span>
          <div v-for="p in summary.household.persons" :key="p.role" class="fsa-church">
            <label :for="`fsa-church-${p.role}`" class="fsa-sub">Kirchensteuer {{ p.role === 'self' ? 'ich' : 'Ehegatte' }}</label>
            <Select
              :input-id="`fsa-church-${p.role}`"
              :model-value="p.church_tax_pct"
              :options="CHURCH_TAX_OPTIONS"
              option-label="label"
              option-value="value"
              size="small"
              @update:model-value="(v: number | null) => setChurchTax(p.role, v)"
            />
          </div>
        </div>
        <div class="fsa-tile">
          <span class="fsa-label">Erteilt</span>
          <span class="fsa-value">{{ money(summary.used_cents) }}</span>
          <span class="fsa-sub">{{ summary.banks.length }} {{ summary.banks.length === 1 ? 'Bank' : 'Banken' }}</span>
        </div>
        <div class="fsa-tile">
          <span class="fsa-label">{{ summary.remaining_cents < 0 ? 'Zu viel erteilt' : 'Noch frei' }}</span>
          <span class="fsa-value" :class="{ 'fsa-over': summary.remaining_cents < 0 }">{{ money(Math.abs(summary.remaining_cents)) }}</span>
          <template v-if="summary.pools.length > 1">
            <span v-for="p in summary.pools" :key="p.key" class="fsa-sub">
              {{ POOL_LABEL[p.key] }}: {{ money(p.used_cents) }} von {{ money(p.limit_cents) }}
            </span>
          </template>
        </div>
      </div>

      <Message size="small" v-for="w in summary.warnings" :key="w.code + (w.pool ?? '')" severity="warn" :closable="false">{{ w.message }}</Message>

      <EmptyState
        v-if="summary.banks.length === 0"
        icon="pi pi-percentage"
        :title="`Für ${summary.year} ist kein Auftrag eingetragen`"
        message="Trage je Bank den Freistellungsauftrag ein, mit dem Betrag und ab welchem Jahr er gilt."
      />

      <ScrollX v-else>
        <table class="fsa-table">
          <thead>
            <tr>
              <th scope="col">Bank</th>
              <th scope="col">Für</th>
              <th scope="col" class="num">Betrag</th>
              <th scope="col">Gültig</th>
              <th scope="col">Konten</th>
              <th scope="col">Bestätigung</th>
              <th scope="col"><span class="sr-only">Aktionen</span></th>
            </tr>
          </thead>
          <tbody v-for="b in summary.banks" :key="b.bank_name">
            <tr v-for="(o, i) in b.orders" :key="o.id" :class="{ 'fsa-flagged': flagged.has(o.id) }">
              <td>
                <span v-if="i === 0" class="fsa-bank">{{ b.bank_name }}</span>
                <span v-if="o.note" class="fsa-note">{{ o.note }}</span>
              </td>
              <td>
                {{ ownerLabel(o.owner) }}
                <span v-if="shareText(o)" class="fsa-note">{{ shareText(o) }}</span>
              </td>
              <td class="num">{{ money(o.amount_cents) }}</td>
              <td>{{ span(o) }}</td>
              <td>
                <span v-if="o.accounts.length === 0" class="fsa-muted">–</span>
                <span v-else class="fsa-accounts">{{ o.accounts.map((a) => a.label).join(', ') }}</span>
              </td>
              <td>
                <RouterLink v-if="o.document_id" :to="`/dokumente/${o.document_id}`">{{ o.document_title ?? 'Dokument' }}</RouterLink>
                <span v-else class="fsa-muted">–</span>
              </td>
              <td class="fsa-actions">
                <Button v-if="o.may_manage" icon="pi pi-pencil" text rounded size="small" aria-label="Auftrag bearbeiten" @click="openEdit(o)" />
                <Button
                  v-if="canChangeFrom(o)"
                  icon="pi pi-calendar-plus"
                  text
                  rounded
                  size="small"
                  :aria-label="`Ab ${year} ändern`"
                  v-tooltip.top="`Ab ${year} ändern`"
                  @click="openChangeFrom(o)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </ScrollX>

      <details v-if="otherYears.length > 0" class="fsa-other">
        <summary>Aufträge anderer Jahre ({{ otherYears.length }})</summary>
        <ul>
          <li v-for="o in otherYears" :key="o.id">
            <span>{{ o.bank_name }} · {{ ownerLabel(o.owner) }} · {{ money(o.amount_cents) }} · {{ span(o) }}</span>
            <Button v-if="o.may_manage" icon="pi pi-pencil" text rounded size="small" aria-label="Auftrag bearbeiten" @click="openEdit(o)" />
          </li>
        </ul>
      </details>

      <CapitalIncomeForecast ref="forecastRef" :year="year" />
      <Message size="small" v-if="proposalNotice" severity="info" @close="proposalNotice = null">{{ proposalNotice }}</Message>
      <ExemptionProposal ref="proposalRef" :year="year" @apply="applyProposal" />
      <InterestReadings :year="year" :accounts="accounts" />
    </div>

    <Dialog v-model:visible="dialogVisible" modal :header="dialogHeader" class="dialog-md">
      <Message size="small" v-if="saveError" severity="error" :closable="false">{{ saveError }}</Message>
      <Message size="small" v-if="supersedes" severity="info" :closable="false">
        Der bisherige Auftrag ({{ money(supersedes.amount_cents) }}, {{ span(supersedes) }}) endet {{ (form.valid_from_tax_year ?? year) - 1 }}.
      </Message>
      <div class="fsa-form">
        <div v-if="bankcontactOptions.length > 0" class="field">
          <label for="fsa-contact">Bankkontakt (optional)</label>
          <Select
            id="fsa-contact"
            :model-value="form.bankcontact_id"
            :options="bankcontactOptions"
            option-label="label"
            option-value="value"
            show-clear
            placeholder="Keiner"
            @update:model-value="onBankcontact"
          />
        </div>
        <div class="field">
          <label for="fsa-bank">Bank</label>
          <InputText id="fsa-bank" v-model="form.bank_name" placeholder="z. B. Beispielbank" />
        </div>
        <div class="field">
          <label for="fsa-owner">Für</label>
          <Select id="fsa-owner" v-model="form.owner" :options="ownerOptions" option-label="label" option-value="value" />
        </div>
        <div class="field">
          <label for="fsa-amount">Betrag</label>
          <InputNumber id="fsa-amount" v-model="form.amount" mode="currency" currency="EUR" locale="de-DE" :min="0" />
        </div>
        <div class="field-row">
          <div class="field">
            <label for="fsa-from">Gültig ab Jahr</label>
            <InputNumber id="fsa-from" v-model="form.valid_from_tax_year" :use-grouping="false" :min="2009" :max="2100" />
          </div>
          <div class="field">
            <label for="fsa-to">Gültig bis Jahr</label>
            <InputNumber id="fsa-to" v-model="form.valid_to_tax_year" :use-grouping="false" :min="2009" :max="2100" placeholder="unbefristet" />
          </div>
        </div>
        <div class="field">
          <label for="fsa-accounts">Konten bei dieser Bank</label>
          <MultiSelect
            id="fsa-accounts"
            v-model="form.account_ids"
            :options="accountOptions"
            option-label="label"
            option-value="value"
            filter
            display="chip"
            placeholder="Girokonto, Tagesgeld, Depot …"
          />
        </div>
        <div v-if="canSearchDocs" class="field">
          <label for="fsa-doc">Bestätigung der Bank (optional)</label>
          <AutoComplete
            v-model="form.document"
            input-id="fsa-doc"
            :suggestions="docSuggestions"
            option-label="title"
            force-selection
            fluid
            placeholder="Dokument suchen …"
            @complete="searchDocs"
          >
            <template #option="{ option }">
              <span class="fsa-doc-option">
                <span>{{ option.title }}</span>
                <span class="fsa-muted">{{ option.sub }}</span>
              </span>
            </template>
          </AutoComplete>
        </div>
        <div class="field">
          <label for="fsa-note">Notiz</label>
          <Textarea id="fsa-note" v-model="form.note" rows="2" auto-resize />
        </div>
        <div v-if="summary?.share_group" class="fsa-share">
          <ToggleSwitch v-model="form.shared" input-id="fsa-shared" />
          <label for="fsa-shared">{{ shareLabel }}</label>
        </div>
        <p v-if="summary?.share_group" class="fsa-muted fsa-share-hint">
          Geteilt sehen alle im Haushalt den Auftrag. Ändern können ihn nur, wer ihn eingetragen hat, und die Besitzer des Haushalts.
        </p>
      </div>
      <template #footer>
        <Button v-if="editing?.may_manage" label="Löschen" icon="pi pi-trash" severity="danger" text @click="remove(editing)" />
        <span class="fsa-spacer" />
        <Button label="Abbrechen" severity="secondary" text @click="dialogVisible = false" />
        <Button label="Speichern" icon="pi pi-check" :loading="saving" @click="save" />
      </template>
    </Dialog>
  </PageLayout>
</template>

<style scoped>
.fsa {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.fsa-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--space-2);
}
.fsa-tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
  background: var(--p-content-background);
}
.fsa-label {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.fsa-value {
  font-size: var(--text-xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.fsa-over {
  color: var(--p-red-600);
}
.fsa-sub,
.fsa-muted,
.fsa-note {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.fsa-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}
.fsa-table th,
.fsa-table td {
  padding: var(--space-2);
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--p-content-border-color);
}
.fsa-table th {
  font-weight: 600;
  color: var(--p-text-muted-color);
}
.fsa-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.fsa-bank {
  display: block;
  font-weight: 600;
}
.fsa-note {
  display: block;
}
.fsa-flagged td {
  background: var(--p-content-hover-background);
}
.fsa-actions {
  white-space: nowrap;
  text-align: right;
}
.fsa-other summary {
  cursor: pointer;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.fsa-other ul {
  list-style: none;
  margin: var(--space-2) 0 0;
  padding: 0;
}
.fsa-other li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-sm);
}
.fsa-form {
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
.fsa-church {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.fsa-share {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.fsa-share-hint {
  margin: 0;
  font-size: var(--text-xs);
}
.field-row {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}
.fsa-doc-option {
  display: flex;
  flex-direction: column;
}
.fsa-spacer {
  flex: 1;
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
