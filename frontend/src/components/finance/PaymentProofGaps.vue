<script setup lang="ts">
/**
 * Where the payment proof of a tax year is still missing: Belege that need a
 * payment without one (with the matcher's suggestions to link), other
 * hints that would weaken the proof, and tax-relevant bookings without a
 * Beleg (documentation/plans/zahlungsnachweis.md).
 */
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import Tag from 'primevue/tag'
import { decideDocumentMatch, getPaymentProofGaps, linkAllPremiumDebits, type PaymentProofGaps } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'

const props = defineProps<{
  year: number
  personId: number | null
}>()

const gaps = ref<PaymentProofGaps | null>(null)
const error = ref<string | null>(null)
const loading = ref(false)
const deciding = ref<number | null>(null)
const open = ref(false)

async function load() {
  loading.value = true
  try {
    gaps.value = await getPaymentProofGaps(props.year, props.personId)
    error.value = null
  } catch (err: any) {
    gaps.value = null
    error.value = err?.message ?? 'Zahlungsnachweise konnten nicht geprüft werden'
  } finally {
    loading.value = false
  }
}

watch(() => [props.year, props.personId], load, { immediate: true })

async function link(suggestionId: number) {
  deciding.value = suggestionId
  try {
    await decideDocumentMatch(suggestionId, 'accepted')
    await load()
  } catch (err: any) {
    error.value = err?.message ?? 'Verknüpfen fehlgeschlagen'
  } finally {
    deciding.value = null
  }
}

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
    await load()
  } catch (err: any) {
    error.value = err?.message ?? 'Abbuchungen konnten nicht gesucht werden'
  } finally {
    premiumBusy.value = false
  }
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
const euro = (cents: number) => formatCurrency(cents / 100)

const missing = computed(() => (gaps.value?.documents.length ?? 0) + (gaps.value?.bookings.length ?? 0))
const allGood = computed(() => gaps.value !== null && missing.value === 0)
</script>

<template>
  <section v-if="gaps && (gaps.documents_total > 0 || gaps.bookings.length > 0)" class="gaps" aria-label="Zahlungsnachweise">
    <button
      type="button"
      class="gaps__head"
      :aria-expanded="open"
      @click="open = !open"
    >
      <i :class="open ? 'pi pi-chevron-down' : 'pi pi-chevron-right'" aria-hidden="true" />
      <span class="gaps__title">Zahlungsnachweise {{ year }}</span>
      <Tag
        :severity="allGood ? 'success' : 'warn'"
        :value="`${gaps.documents_ok} von ${gaps.documents_total} Belegen belegt`"
      />
      <Tag v-if="gaps.bookings.length" severity="secondary" :value="`${gaps.bookings.length} Buchungen ohne Beleg`" />
    </button>

    <div v-if="open" class="gaps__body">
      <p class="gaps__hint">
        Für Handwerker, Dienstleistungen im Haushalt und Kinderbetreuung verlangt das Finanzamt eine Zahlung aufs Konto.
        Zu jedem Beleg gibt es auf seiner Seite den Umsatznachweis als PDF.
      </p>
      <div class="gaps__premiums">
        <Button
          label="Versicherungsbeiträge verknüpfen"
          icon="pi pi-link"
          size="small"
          text
          :loading="premiumBusy"
          v-tooltip.bottom="'Sucht zu jedem Versicherungsschein und jeder Beitragsrechnung die Abbuchungen (Versicherungsnummer, Mandat, KI-Modell) und verknüpft sie'"
          @click="linkPremiums"
        />
        <span v-if="premiumNote" class="gaps__muted">{{ premiumNote }}</span>
      </div>
      <p v-if="gaps.unread" class="gaps__hint">
        {{ gaps.unread === 1 ? 'Ein Beleg ist' : `${gaps.unread} Belege sind` }} noch nicht ausgelesen; ob dort eine Zahlung nötig ist, steht noch nicht fest.
      </p>

      <ul v-if="gaps.documents.length" class="gaps__list">
        <li v-for="d in gaps.documents" :key="d.document_id" class="gaps__doc">
          <div class="gaps__doc-head">
            <RouterLink :to="{ name: 'dokumente-detail', params: { id: String(d.document_id) } }">{{ d.title }}</RouterLink>
            <span v-if="d.evidence_kind_name" class="gaps__muted">{{ d.evidence_kind_name }}</span>
            <span v-if="d.expected_cents !== null" class="gaps__muted">· laut Beleg {{ euro(d.expected_cents) }}</span>
            <span v-if="d.paid_cents" class="gaps__muted">· bezahlt {{ euro(Math.abs(d.paid_cents)) }}</span>
          </div>
          <ul class="gaps__hints">
            <li v-for="(h, i) in d.hints" :key="i" :class="{ 'gaps__hint--serious': h.serious }">
              <i :class="h.serious ? 'pi pi-exclamation-triangle' : 'pi pi-info-circle'" aria-hidden="true" />
              {{ h.text }}
            </li>
          </ul>
          <ul v-if="d.suggestions.length" class="gaps__suggestions">
            <li v-for="s in d.suggestions" :key="s.suggestion_id">
              <span>Passt vielleicht: {{ s.counterparty ?? 'Buchung' }} · {{ day(s.booking_date) }} · {{ formatCurrency(s.amount) }}</span>
              <Button
                label="Verknüpfen"
                icon="pi pi-link"
                size="small"
                text
                :loading="deciding === s.suggestion_id"
                @click="link(s.suggestion_id)"
              />
            </li>
          </ul>
        </li>
      </ul>

      <template v-if="gaps.bookings.length">
        <h4 class="gaps__sub">Steuerrelevante Buchungen ohne Beleg</h4>
        <ul class="gaps__list">
          <li v-for="b in gaps.bookings" :key="b.transaction_id" class="gaps__booking">
            <RouterLink :to="{ name: 'finance-transaction-detail', params: { id: String(b.transaction_id) } }">
              {{ b.counterparty ?? b.purpose ?? 'Buchung' }}
            </RouterLink>
            <span class="gaps__muted">{{ day(b.booking_date) }} · {{ b.account_label }}</span>
            <span class="gaps__amount">{{ formatCurrency(b.amount) }}</span>
          </li>
        </ul>
      </template>

      <p v-if="allGood" class="gaps__hint">Alles belegt.</p>
    </div>

    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
  </section>
  <Message v-else-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
</template>

<style scoped>
.gaps__premiums {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.gaps {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  background: var(--p-content-background);
}
.gaps__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: 0;
  border: 0;
  background: none;
  color: var(--p-text-color);
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: 4px;
}
.gaps__head:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.gaps__title {
  font-weight: 600;
}
.gaps__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.gaps__hint,
.gaps__muted {
  margin: 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.gaps__sub {
  margin: var(--space-2) 0 0;
  font-size: var(--text-sm);
}
.gaps__list,
.gaps__hints,
.gaps__suggestions {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.gaps__doc {
  padding: var(--space-2) 0;
  border-top: 1px solid var(--p-content-border-color);
}
.gaps__doc-head,
.gaps__booking {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.gaps__hints li,
.gaps__suggestions li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.gaps__hint--serious {
  color: var(--p-red-600, var(--p-text-color)) !important;
}
.gaps__amount {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
</style>
