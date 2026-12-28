<script setup lang="ts">
/**
 * The bookings that paid a document, with the share of each, the sum of
 * the tax year, what the Finanzamt may stumble over, and the Umsatznachweis
 * as a PDF beside the scan (documentation/plans/zahlungsnachweis.md).
 */
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import {
  downloadDocumentPaymentProofPdf,
  getDocumentPaymentProof,
  linkPremiumDebits,
  setDocumentLinkShare,
  type PaymentProof,
} from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'

export interface LinkedBooking {
  transaction_id: number
  booking_date: string
  amount: string
  counterparty: string | null
  share?: string | null
}

const props = defineProps<{
  documentId: number
  links: LinkedBooking[]
  /** Whether the user may read bookings (the proof needs it). */
  finance: boolean
}>()

const emit = defineEmits<{
  open: [transactionId: number]
  unlink: [transactionId: number]
  share: [transactionId: number, share: string | null]
  /** The server linked debits: the parent reloads the links. */
  relinked: []
}>()

const proof = ref<PaymentProof | null>(null)
const error = ref<string | null>(null)
const downloading = ref(false)
const editing = ref<number | null>(null)
const draft = ref<number | null>(null)
const saving = ref(false)
const searching = ref(false)
/** The list of bookings is folded by default: the sum below says what counts. */
const listOpen = ref(false)
const searchNote = ref<string | null>(null)

const SEARCH_NOTES: Record<string, string> = {
  reference: 'über die Versicherungsnummer',
  mandate: 'über das Lastschriftmandat',
  model: 'vom KI-Modell erkannt, Beitrag stimmt',
}

/** A premium Beleg: let the server find its debits (number, mandate, model). */
async function findDebits() {
  searching.value = true
  searchNote.value = null
  try {
    const res = await linkPremiumDebits(props.documentId)
    if (res.linked > 0) {
      searchNote.value = `${res.linked} Abbuchung${res.linked === 1 ? '' : 'en'} verknüpft (${SEARCH_NOTES[res.via] ?? res.via}).`
      emit('relinked')
    } else if (res.via === 'suggested') {
      searchNote.value = 'Eine passende Lastschrift gefunden, der Betrag weicht aber ab: sie steht als Vorschlag auf der Buchung.'
    } else {
      searchNote.value = res.via === 'none' ? 'Keine passenden Abbuchungen gefunden.' : 'Nichts Neues gefunden.'
    }
  } catch (err: any) {
    error.value = err?.message ?? 'Abbuchungen konnten nicht gesucht werden'
  } finally {
    searching.value = false
  }
}

async function load() {
  if (!props.finance) return
  try {
    proof.value = await getDocumentPaymentProof(props.documentId)
    error.value = null
  } catch (err: any) {
    proof.value = null
    error.value = err?.message ?? 'Umsatznachweis konnte nicht geladen werden'
  }
}

watch(() => [props.documentId, props.links.map(l => `${l.transaction_id}:${l.share ?? ''}`).join(',')], load, { immediate: true })

const euro = (cents: number) => formatCurrency(cents / 100)
const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

/** Hints worth a line here; the PDF carries all of them. */
const hints = computed(() => proof.value?.hints ?? [])
const hasPayments = computed(() => (proof.value?.accounts.length ?? 0) > 0 || (proof.value?.turn_of_year.length ?? 0) > 0)

function startEdit(link: LinkedBooking) {
  editing.value = link.transaction_id
  draft.value = link.share ? Number(link.share) : Math.abs(Number(link.amount))
}

async function saveShare(link: LinkedBooking, value: number | null) {
  saving.value = true
  try {
    const whole = value === null || Math.abs(value - Math.abs(Number(link.amount))) < 0.005
    const res = await setDocumentLinkShare(link.transaction_id, props.documentId, whole ? null : value)
    emit('share', link.transaction_id, res.share)
    editing.value = null
    error.value = null
  } catch (err: any) {
    error.value = err?.message ?? 'Anteil konnte nicht gespeichert werden'
  } finally {
    saving.value = false
  }
}

async function download() {
  downloading.value = true
  try {
    await downloadDocumentPaymentProofPdf(props.documentId)
  } catch (err: any) {
    error.value = err?.message ?? 'PDF konnte nicht erstellt werden'
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <section class="proof" aria-label="Zahlung und Umsatznachweis">
    <div class="proof__head">
      <button
        v-if="links.length"
        type="button"
        class="proof__toggle"
        :aria-expanded="listOpen"
        aria-controls="proof-list"
        @click="listOpen = !listOpen"
      >
        <i :class="listOpen ? 'pi pi-chevron-down' : 'pi pi-chevron-right'" aria-hidden="true" />
        <span class="label">Verknüpfte Buchungen ({{ links.length }})</span>
      </button>
      <span v-else class="label">Zahlung</span>
      <Button
        v-if="finance && hasPayments"
        label="Umsatznachweis"
        icon="pi pi-file-pdf"
        size="small"
        text
        :loading="downloading"
        v-tooltip.bottom="'PDF mit den Buchungen und der Summe, zum Beleg fürs Finanzamt'"
        @click="download"
      />
      <Button
        v-if="finance && proof?.recurring"
        label="Abbuchungen suchen"
        icon="pi pi-search"
        size="small"
        text
        :loading="searching"
        v-tooltip.bottom="'Sucht die Lastschriften dieses Beitrags über Versicherungsnummer, Mandat oder das KI-Modell und verknüpft sie'"
        @click="findDebits"
      />
    </div>
    <p v-if="searchNote" class="proof__note">{{ searchNote }}</p>

    <ul v-if="links.length && listOpen" id="proof-list" class="proof__list">
      <li v-for="tx in links" :key="tx.transaction_id" class="proof__row">
        <Button
          :label="`${tx.counterparty ?? 'Buchung'} · ${day(tx.booking_date)}`"
          size="small"
          text
          icon="pi pi-external-link"
          class="proof__open"
          @click="emit('open', tx.transaction_id)"
        />
        <template v-if="editing === tx.transaction_id">
          <InputNumber
            v-model="draft"
            mode="currency"
            currency="EUR"
            locale="de-DE"
            :min="0.01"
            :max="Math.abs(Number(tx.amount))"
            size="small"
            class="proof__share-input"
            aria-label="Anteil an der Buchung"
            @keydown.enter="saveShare(tx, draft)"
          />
          <Button icon="pi pi-check" size="small" text :loading="saving" aria-label="Anteil speichern" @click="saveShare(tx, draft)" />
          <Button icon="pi pi-times" size="small" text severity="secondary" aria-label="Abbrechen" @click="editing = null" />
        </template>
        <template v-else>
          <span class="proof__amount">
            <template v-if="tx.share">
              {{ formatCurrency(Number(tx.amount) < 0 ? -Number(tx.share) : Number(tx.share)) }}
              <span class="proof__muted">von {{ formatCurrency(tx.amount) }}</span>
            </template>
            <template v-else>{{ formatCurrency(tx.amount) }}</template>
          </span>
          <Button
            v-if="finance"
            icon="pi pi-percentage"
            size="small"
            text
            severity="secondary"
            v-tooltip.bottom="'Anteil für diesen Beleg (z. B. bei einer Sammelüberweisung)'"
            aria-label="Anteil für diesen Beleg eintragen"
            @click="startEdit(tx)"
          />
          <Button
            icon="pi pi-times"
            size="small"
            text
            severity="secondary"
            aria-label="Buchungsverknüpfung trennen"
            @click="emit('unlink', tx.transaction_id)"
          />
        </template>
      </li>
    </ul>

    <div v-if="proof && hasPayments" class="proof__sum">
      <span>Gezahlt {{ proof.year }}</span>
      <strong>{{ euro(Math.abs(proof.sum_cents)) }}</strong>
      <template v-if="proof.form_cents !== null && Math.abs(Math.abs(proof.sum_cents) - proof.form_cents) > 100">
        <span class="proof__muted">· fürs Formular {{ euro(proof.form_cents) }}</span>
      </template>
    </div>

    <ul v-if="hints.length" class="proof__hints">
      <li v-for="(h, i) in hints" :key="i" :class="{ 'proof__hint--serious': h.serious }">
        <i :class="h.serious ? 'pi pi-exclamation-triangle' : 'pi pi-info-circle'" aria-hidden="true" />
        <span>{{ h.text }}</span>
      </li>
    </ul>

    <Message v-if="error" severity="error" size="small" variant="simple">{{ error }}</Message>
  </section>
</template>

<style scoped>
.proof {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: 0.6rem 0.75rem;
  background: color-mix(in srgb, var(--p-primary-color) 6%, transparent);
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
}
.proof__toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  border-radius: 4px;
}
.proof__toggle:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.proof__toggle .pi {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.proof__note {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.proof__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.proof__list,
.proof__hints {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.proof__row {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  flex-wrap: wrap;
}
.proof__open {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
}
.proof__amount {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.proof__muted {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.proof__share-input {
  width: 9rem;
}
.proof__sum {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding-top: var(--space-1);
  border-top: 1px solid var(--p-content-border-color);
}
.proof__hints li {
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.proof__hints i {
  margin-top: 0.15rem;
}
.proof__hint--serious {
  color: var(--p-red-600, var(--p-text-color));
}
</style>
