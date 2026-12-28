<script setup lang="ts">
/**
 * Tax-relevant bookings of the year without any Beleg, and the one-click
 * search for insurance debits. Whether a Beleg's payment is in order shows
 * beside the Beleg itself on the tax page (`BelegPaymentLine`), not here
 * (documentation/plans/zahlungsnachweis.md).
 */
import { ref } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { linkAllPremiumDebits, type PaymentProofGaps } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'

defineProps<{ gaps: PaymentProofGaps }>()
const emit = defineEmits<{ changed: [] }>()

const open = ref(false)
const error = ref<string | null>(null)
const premiumBusy = ref(false)
const premiumNote = ref<string | null>(null)

/** Versicherungsscheine and Beitragsrechnungen: the server finds their debits. */
async function linkPremiums() {
  premiumBusy.value = true
  premiumNote.value = null
  try {
    const res = await linkAllPremiumDebits()
    premiumNote.value = res.documents === 0
      ? 'Keine Versicherungsbelege gefunden.'
      : `${res.linked} Abbuchung${res.linked === 1 ? '' : 'en'} zu ${res.documents} Versicherungsbeleg${res.documents === 1 ? '' : 'en'} verknüpft.`
    emit('changed')
  } catch (err: any) {
    error.value = err?.message ?? 'Abbuchungen konnten nicht gesucht werden'
  } finally {
    premiumBusy.value = false
  }
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
</script>

<template>
  <section class="loose" aria-label="Buchungen ohne Beleg">
    <div class="loose__head">
      <button
        v-if="gaps.bookings.length"
        type="button"
        class="loose__toggle"
        :aria-expanded="open"
        @click="open = !open"
      >
        <i :class="open ? 'pi pi-chevron-down' : 'pi pi-chevron-right'" aria-hidden="true" />
        <span>{{ gaps.bookings.length === 1 ? '1 steuerrelevante Buchung' : `${gaps.bookings.length} steuerrelevante Buchungen` }} ohne Beleg</span>
      </button>
      <span v-else class="loose__muted">Jede steuerrelevante Buchung {{ gaps.year }} hat einen Beleg.</span>
      <Button
        label="Versicherungsbeiträge verknüpfen"
        icon="pi pi-link"
        size="small"
        text
        :loading="premiumBusy"
        v-tooltip.bottom="'Sucht zu jedem Versicherungsschein und jeder Beitragsrechnung die Abbuchungen (Versicherungsnummer, Mandat, KI-Modell) und verknüpft sie'"
        @click="linkPremiums"
      />
      <span v-if="premiumNote" class="loose__muted">{{ premiumNote }}</span>
    </div>

    <span v-if="gaps.unread" class="loose__muted">
      {{ gaps.unread === 1 ? '1 Beleg ist' : `${gaps.unread} Belege sind` }} noch nicht ausgelesen. Ob dafür eine Zahlung nötig ist, steht erst danach fest.
    </span>

    <ul v-if="open && gaps.bookings.length" class="loose__list">
      <li v-for="b in gaps.bookings" :key="b.transaction_id" class="loose__booking">
        <RouterLink :to="{ name: 'finance-transaction-detail', params: { id: String(b.transaction_id) } }">
          {{ b.counterparty ?? b.purpose ?? 'Buchung' }}
        </RouterLink>
        <span class="loose__muted">{{ day(b.booking_date) }} · {{ b.account_label }}</span>
        <span class="loose__amount">{{ formatCurrency(b.amount) }}</span>
      </li>
    </ul>

    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
  </section>
</template>

<style scoped>
.loose {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}
.loose__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.loose__toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0;
  border: 0;
  background: none;
  color: var(--p-text-color);
  font: inherit;
  cursor: pointer;
  border-radius: 4px;
}
.loose__toggle:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.loose__muted {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.loose__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.loose__booking {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.loose__amount {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
</style>
