<script setup lang="ts">
/**
 * Find the booking that paid a Beleg and link it, from the tax page.
 * Searches the outgoing bookings of the tax year by name or amount.
 */
import { onMounted, ref } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import { linkDocumentsToTransactions, listTransactions, type Transaction } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'
import { searchInputAttrs } from '../../utils/searchInputAttrs'

const props = defineProps<{
  visible: boolean
  documentId: number
  year: number
  title: string
  /** First search: the Beleg's sender. */
  query: string
  /** Amount on the Beleg, offered as a second search. */
  expectedCents: number | null
}>()
const emit = defineEmits<{ 'update:visible': [value: boolean]; linked: [] }>()

const term = ref(props.query)
const results = ref<Transaction[]>([])
const loading = ref(false)
const linking = ref<number | null>(null)
const error = ref<string | null>(null)

async function search() {
  loading.value = true
  error.value = null
  try {
    // The 10-day rule can put a payment into the first days of January.
    const res = await listTransactions({
      q: term.value,
      direction: 'out',
      from: `${props.year}-01-01`,
      to: `${props.year + 1}-01-10`,
      limit: 50,
    })
    results.value = res.items
  } catch (err: any) {
    error.value = err?.message ?? 'Suche fehlgeschlagen'
  } finally {
    loading.value = false
  }
}

function byAmount() {
  if (props.expectedCents === null) return
  term.value = (props.expectedCents / 100).toFixed(2)
  void search()
}

async function link(tx: Transaction) {
  linking.value = tx.id
  try {
    await linkDocumentsToTransactions([tx.id], [props.documentId])
    emit('linked')
    emit('update:visible', false)
  } catch (err: any) {
    error.value = err?.message ?? 'Verknüpfen fehlgeschlagen'
  } finally {
    linking.value = null
  }
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

onMounted(() => {
  if (term.value.trim()) void search()
})
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    class="dialog-md"
    :header="`Buchung zu „${title}“`"
    @update:visible="emit('update:visible', $event)"
  >
    <form class="lb__search" @submit.prevent="search">
      <InputText v-bind="searchInputAttrs" v-model="term" placeholder="Empfänger, Verwendungszweck oder Betrag" aria-label="Buchung suchen" class="lb__input" />
      <Button type="submit" label="Suchen" icon="pi pi-search" :loading="loading" />
    </form>
    <Button
      v-if="expectedCents !== null"
      :label="`Nach Betrag ${formatCurrency(expectedCents / 100)} suchen`"
      size="small"
      text
      @click="byAmount"
    />
    <p class="lb__muted">Abbuchungen {{ year }} (bis 10. Januar {{ year + 1 }}).</p>
    <ul v-if="results.length" class="lb__list">
      <li v-for="tx in results" :key="tx.id">
        <div class="lb__text">
          <span>{{ tx.counterparty ?? 'Buchung' }} · {{ day(tx.booking_date) }}</span>
          <span v-if="tx.purpose" class="lb__muted">{{ tx.purpose }}</span>
        </div>
        <span class="lb__amount">{{ formatCurrency(tx.amount, tx.currency_code) }}</span>
        <Button label="Verknüpfen" icon="pi pi-link" size="small" text :loading="linking === tx.id" @click="link(tx)" />
      </li>
    </ul>
    <p v-else-if="!loading" class="lb__muted">Keine Buchung gefunden.</p>
    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
  </Dialog>
</template>

<style scoped>
.lb__search {
  display: flex;
  gap: var(--space-2);
}
.lb__input {
  flex: 1;
  min-width: 0;
}
.lb__muted {
  margin: var(--space-1) 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.lb__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.lb__list li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  border-top: 1px solid var(--p-content-border-color);
}
.lb__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
}
.lb__amount {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
