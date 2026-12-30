<script setup lang="ts">
/**
 * Find the Beleg or the booking behind one post of a list answer in the
 * tax walk ("Weitere Werbungskosten"). Picking fills the post: text, date
 * and, from a booking, the amount. Nothing is linked or stored here; the
 * post is saved with the answer.
 */
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import { searchDocuments, type SearchDocumentSummary } from '../../api/documents'
import { listTransactions, type Transaction } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'
import { searchInputAttrs } from '../../utils/searchInputAttrs'

export interface ItemSource {
  kind: 'document' | 'transaction'
  id: number
  text: string
  /** Only a booking says how much was paid. */
  cents: number | null
  date: string | null
}

const props = defineProps<{
  /** Which search is open; null closes the dialog. */
  mode: 'document' | 'transaction' | null
  year: number
  /** First search: the post's text. */
  query: string
}>()
const emit = defineEmits<{ close: []; picked: [source: ItemSource] }>()

const visible = computed({
  get: () => props.mode !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})
const term = ref('')
const documentsFound = ref<SearchDocumentSummary[]>([])
const bookings = ref<Transaction[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

async function search() {
  if (!props.mode) return
  loading.value = true
  error.value = null
  try {
    if (props.mode === 'document') {
      const q = term.value.trim()
      documentsFound.value = q
        ? (await searchDocuments(q, 'hybrid', 30, { date_from: `${props.year}-01-01`, date_to: `${props.year + 1}-12-31` })).items
        : []
    } else {
      bookings.value = (await listTransactions({
        q: term.value,
        direction: 'out',
        from: `${props.year}-01-01`,
        to: `${props.year}-12-31`,
        limit: 50,
      })).items
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Suche fehlgeschlagen'
  } finally {
    loading.value = false
  }
}

watch(() => props.mode, (m) => {
  documentsFound.value = []
  bookings.value = []
  error.value = null
  term.value = props.query
  if (m && (m === 'transaction' || term.value.trim())) void search()
}, { immediate: true })

function pickDocument(d: SearchDocumentSummary) {
  emit('picked', { kind: 'document', id: d.id, text: d.title ?? d.original_filename, cents: null, date: d.doc_date })
}
function pickBooking(tx: Transaction) {
  const cents = Math.round(Math.abs(Number(tx.amount)) * 100)
  emit('picked', {
    kind: 'transaction',
    id: tx.id,
    text: tx.counterparty ?? tx.purpose ?? 'Buchung',
    cents: Number.isFinite(cents) && cents > 0 ? cents : null,
    date: tx.booking_date.slice(0, 10),
  })
}

const day = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '')
</script>

<template>
  <Dialog
    v-model:visible="visible"
    modal
    class="dialog-md"
    :header="mode === 'transaction' ? 'Buchung suchen' : 'Beleg suchen'"
  >
    <form class="src__search" @submit.prevent="search">
      <InputText
        v-bind="searchInputAttrs"
        v-model="term"
        :placeholder="mode === 'transaction' ? 'Empfänger, Verwendungszweck oder Betrag' : 'Titel, Absender oder Text'"
        :aria-label="mode === 'transaction' ? 'Buchung suchen' : 'Beleg suchen'"
        class="src__input"
      />
      <Button type="submit" label="Suchen" icon="pi pi-search" :loading="loading" />
    </form>
    <p class="src__muted">
      {{ mode === 'transaction' ? `Abbuchungen ${year}.` : `Dokumente vom Jahr ${year} an.` }}
    </p>
    <ul v-if="mode === 'document' && documentsFound.length" class="src__list">
      <li v-for="d in documentsFound" :key="d.id">
        <div class="src__text">
          <span>{{ d.title ?? d.original_filename }}</span>
          <span class="src__muted">{{ [d.correspondent_display, day(d.doc_date)].filter(Boolean).join(' · ') }}</span>
        </div>
        <Button label="Übernehmen" icon="pi pi-check" size="small" text @click="pickDocument(d)" />
      </li>
    </ul>
    <ul v-else-if="mode === 'transaction' && bookings.length" class="src__list">
      <li v-for="tx in bookings" :key="tx.id">
        <div class="src__text">
          <span>{{ tx.counterparty ?? 'Buchung' }} · {{ day(tx.booking_date) }}</span>
          <span v-if="tx.purpose" class="src__muted">{{ tx.purpose }}</span>
        </div>
        <span class="src__amount">{{ formatCurrency(tx.amount, tx.currency_code) }}</span>
        <Button label="Übernehmen" icon="pi pi-check" size="small" text @click="pickBooking(tx)" />
      </li>
    </ul>
    <p v-else-if="!loading && (mode === 'transaction' || term.trim())" class="src__muted">Nichts gefunden.</p>
    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
  </Dialog>
</template>

<style scoped>
.src__search {
  display: flex;
  gap: var(--space-2);
}
.src__input {
  flex: 1;
  min-width: 0;
}
.src__muted {
  margin: var(--space-1) 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.src__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.src__list li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  border-top: 1px solid var(--p-content-border-color);
}
.src__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.src__amount {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
