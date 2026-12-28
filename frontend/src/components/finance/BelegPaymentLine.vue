<script setup lang="ts">
/**
 * Beside a Beleg on the tax page: whether the payment the Finanzamt asks
 * for (Handwerker, Dienstleistungen, Kinderbetreuung) is linked, and if not,
 * the matcher's suggestions and a search to link a booking right there
 * (documentation/plans/zahlungsnachweis.md).
 */
import { ref } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { decideDocumentMatch, type PaymentProofGaps } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'
import LinkBookingDialog from './LinkBookingDialog.vue'

type Gap = PaymentProofGaps['documents'][number]
type Covered = PaymentProofGaps['covered'][number]

const props = defineProps<{
  documentId: number
  year: number
  title: string
  sender: string | null
  gap: Gap | null
  covered: Covered | null
}>()
const emit = defineEmits<{ changed: [] }>()

const deciding = ref<number | null>(null)
const searching = ref(false)
const error = ref<string | null>(null)

async function accept(suggestionId: number) {
  deciding.value = suggestionId
  try {
    await decideDocumentMatch(suggestionId, 'accepted')
    emit('changed')
  } catch (err: any) {
    error.value = err?.message ?? 'Verknüpfen fehlgeschlagen'
  } finally {
    deciding.value = null
  }
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
const euro = (cents: number) => formatCurrency(cents / 100)
</script>

<template>
  <!-- Inside a clickable card: keep clicks and keys here from opening the document. -->
  <div class="pay" @click.stop @keydown.enter.stop>
    <div v-if="covered" class="pay__ok">
      <i class="pi pi-check-circle" aria-hidden="true" />
      <span>Bezahlt {{ euro(covered.paid_cents) }} ({{ covered.bookings === 1 ? '1 Buchung' : `${covered.bookings} Buchungen` }})</span>
    </div>
    <template v-else-if="gap">
      <div class="pay__head">
        <span v-for="(h, i) in gap.hints" :key="i" :class="h.serious ? 'pay__serious' : 'pay__muted'">
          <i :class="h.serious ? 'pi pi-exclamation-triangle' : 'pi pi-info-circle'" aria-hidden="true" />
          {{ h.text }}
        </span>
      </div>
      <ul v-if="gap.suggestions.length" class="pay__suggestions">
        <li v-for="s in gap.suggestions" :key="s.suggestion_id">
          <span>{{ s.counterparty ?? 'Buchung' }} · {{ day(s.booking_date) }} · {{ formatCurrency(s.amount) }}</span>
          <Button
            label="Verknüpfen"
            icon="pi pi-link"
            size="small"
            text
            :loading="deciding === s.suggestion_id"
            @click="accept(s.suggestion_id)"
          />
        </li>
      </ul>
      <Button
        label="Buchung suchen"
        icon="pi pi-search"
        size="small"
        text
        class="pay__search"
        @click="searching = true"
      />
    </template>
    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
    <LinkBookingDialog
      v-if="searching"
      v-model:visible="searching"
      :document-id="documentId"
      :year="year"
      :title="title"
      :query="sender ?? ''"
      :expected-cents="gap?.expected_cents ?? null"
      @linked="emit('changed')"
    />
  </div>
</template>

<style scoped>
.pay {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-1);
  font-size: var(--text-sm);
  cursor: default;
}
.pay__ok {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--p-text-muted-color);
}
.pay__ok i {
  color: var(--p-green-500, var(--p-primary-color));
}
.pay__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pay__head span {
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
}
.pay__muted {
  color: var(--p-text-muted-color);
}
.pay__serious {
  color: var(--p-red-600, var(--p-text-color));
}
.pay__suggestions {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.pay__suggestions li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.pay__search {
  align-self: flex-start;
}
</style>
