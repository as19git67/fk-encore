<script setup lang="ts">
/**
 * The posts of a list answer in the tax walk ("Weitere Werbungskosten"):
 * one row per post with text, amount and date, "+ Posten" for another, and
 * the Beleg or booking behind a post through a search. The parent saves the
 * list with "Weiter"; an empty list answers "keine".
 */
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import DatePicker from 'primevue/datepicker'
import InputNumber from 'primevue/inputnumber'
import InputText from 'primevue/inputtext'
import TaxItemSourceDialog, { type ItemSource } from './TaxItemSourceDialog.vue'
import type { InterviewItem } from '../../api/documents'
import { parseLocalDate, toLocalIsoDate } from '../../utils/dateFormat'
import { itemsLabel } from '../../utils/taxInterview'

const props = defineProps<{
  /** The stored posts, else the proposal's, else none. */
  initial: InterviewItem[]
  year: number
  disabled?: boolean
  /** Bookings can be searched only with finance access. */
  canSearchBookings?: boolean
}>()

interface Row {
  key: number
  text: string
  euros: number | null
  date: Date | null
  document_id: number | null
  transaction_id: number | null
}

let nextKey = 0
const toRow = (i: InterviewItem): Row => ({
  key: nextKey++,
  text: i.text,
  euros: i.cents / 100,
  date: i.date ? parseLocalDate(i.date) : null,
  document_id: i.document_id,
  transaction_id: i.transaction_id,
})
const emptyRow = (): Row => ({ key: nextKey++, text: '', euros: null, date: null, document_id: null, transaction_id: null })

const rows = ref<Row[]>([])
watch(() => props.initial, (items) => { rows.value = items.map(toRow) }, { immediate: true })

/** A row counts once it has a text and an amount; a row with only one of them stops "Weiter". */
const items = computed<InterviewItem[]>(() => rows.value
  .filter((r) => r.text.trim() && r.euros !== null && r.euros > 0)
  .map((r) => ({
    text: r.text.trim(),
    cents: Math.round(r.euros! * 100),
    date: r.date ? toLocalIsoDate(r.date) : null,
    document_id: r.document_id,
    transaction_id: r.transaction_id,
  })))
const incomplete = computed(() => rows.value.some((r) => {
  const hasText = !!r.text.trim()
  const hasAmount = r.euros !== null && r.euros > 0
  return hasText !== hasAmount || (!hasText && (r.document_id || r.transaction_id))
}))
defineExpose({ items, incomplete })

function add() {
  rows.value.push(emptyRow())
}
function remove(key: number) {
  rows.value = rows.value.filter((r) => r.key !== key)
}

const searching = ref<{ key: number; mode: 'document' | 'transaction' } | null>(null)
const searchQuery = computed(() => rows.value.find((r) => r.key === searching.value?.key)?.text ?? '')
function picked(source: ItemSource) {
  const row = rows.value.find((r) => r.key === searching.value?.key)
  searching.value = null
  if (!row) return
  if (!row.text.trim()) row.text = source.text
  if (source.date && !row.date) row.date = parseLocalDate(source.date)
  if (source.kind === 'document') row.document_id = source.id
  else {
    row.transaction_id = source.id
    if (source.cents !== null && row.euros === null) row.euros = source.cents / 100
  }
}
</script>

<template>
  <div class="items">
    <ul v-if="rows.length" class="items__list">
      <li v-for="(r, n) in rows" :key="r.key" class="items__row">
        <InputText
          v-model="r.text"
          class="items__text"
          placeholder="Wofür?"
          :aria-label="`Posten ${n + 1}: Bezeichnung`"
          :disabled="disabled"
        />
        <InputNumber
          v-model="r.euros"
          class="items__amount"
          mode="currency"
          currency="EUR"
          locale="de-DE"
          :min="0"
          placeholder="Betrag"
          :aria-label="`Posten ${n + 1}: Betrag in Euro`"
          :disabled="disabled"
          @input="r.euros = typeof $event.value === 'number' ? $event.value : null"
        />
        <DatePicker
          v-model="r.date"
          class="items__date"
          date-format="dd.mm.yy"
          placeholder="Datum"
          :aria-label="`Posten ${n + 1}: Datum (freiwillig)`"
          :disabled="disabled"
        />
        <div class="items__sources">
          <RouterLink v-if="r.document_id" :to="`/dokumente/${r.document_id}`" class="items__chip">
            <i class="pi pi-file" aria-hidden="true" /> Beleg
          </RouterLink>
          <Button
            v-if="r.document_id"
            icon="pi pi-times"
            text
            rounded
            size="small"
            :aria-label="`Posten ${n + 1}: Beleg lösen`"
            :disabled="disabled"
            @click="r.document_id = null"
          />
          <Button
            v-else
            icon="pi pi-file"
            label="Beleg"
            text
            size="small"
            :aria-label="`Posten ${n + 1}: Beleg suchen`"
            :disabled="disabled"
            @click="searching = { key: r.key, mode: 'document' }"
          />
          <RouterLink v-if="r.transaction_id" :to="`/finanzen/umsaetze/${r.transaction_id}`" class="items__chip">
            <i class="pi pi-wallet" aria-hidden="true" /> Buchung
          </RouterLink>
          <Button
            v-if="r.transaction_id"
            icon="pi pi-times"
            text
            rounded
            size="small"
            :aria-label="`Posten ${n + 1}: Buchung lösen`"
            :disabled="disabled"
            @click="r.transaction_id = null"
          />
          <Button
            v-else-if="canSearchBookings"
            icon="pi pi-wallet"
            label="Buchung"
            text
            size="small"
            :aria-label="`Posten ${n + 1}: Buchung suchen`"
            :disabled="disabled"
            @click="searching = { key: r.key, mode: 'transaction' }"
          />
          <Button
            icon="pi pi-trash"
            text
            rounded
            size="small"
            severity="secondary"
            :aria-label="`Posten ${n + 1} entfernen`"
            :disabled="disabled"
            @click="remove(r.key)"
          />
        </div>
      </li>
    </ul>
    <div class="items__foot">
      <Button label="Posten" icon="pi pi-plus" size="small" outlined :disabled="disabled" @click="add" />
      <span class="items__sum" aria-live="polite">{{ itemsLabel(items) }}</span>
    </div>
    <p v-if="incomplete" class="items__hint">Jeder Posten braucht eine Bezeichnung und einen Betrag.</p>
    <TaxItemSourceDialog
      :mode="searching?.mode ?? null"
      :year="year"
      :query="searchQuery"
      @close="searching = null"
      @picked="picked"
    />
  </div>
</template>

<style scoped>
.items {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.items__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.items__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 9rem 8rem;
  gap: var(--space-2);
  align-items: center;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--p-content-border-color);
}
.items__text {
  min-width: 0;
}
.items__amount :deep(input),
.items__date :deep(input) {
  width: 100%;
}
.items__sources {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
}
.items__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2);
  border-radius: 999px;
  background: var(--p-content-hover-background);
  color: var(--p-text-color);
  font-size: var(--text-sm);
  text-decoration: none;
}
.items__chip:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.items__foot {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.items__sum {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.items__hint {
  margin: 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
@media (max-width: 639px) {
  .items__row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .items__text {
    grid-column: 1 / -1;
  }
}
</style>
