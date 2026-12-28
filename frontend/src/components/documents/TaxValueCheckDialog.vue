<script setup lang="ts">
/**
 * Checking one value of the Ausfüllhilfe against its Beleg without leaving
 * the worksheet: the document opens on the page the value was read from,
 * with the amount marked, and the value is confirmed or corrected right
 * below it. "… und nächster" moves on to the next value still open, so a
 * whole year can be checked in one sitting; closing returns to the line the
 * check started from.
 *
 * The mark comes from the stored word positions (`GET /documents/:id/text-boxes`):
 * the amount in any printed form, else the quoted text. A document read
 * before positions were kept, or an amount the OCR garbled, opens on the page
 * without a mark and says so.
 *
 * `item` null keeps it closed. The host turns its own `close-on-escape` off
 * while this one is open (PrimeVue closes every dialog on Escape).
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import Tag from 'primevue/tag'
import PdfViewer from '../PdfViewer.vue'
import { fetchDocumentBytes, findDocumentTextBoxes } from '../../api/documents'
import { useMediaQuery } from '../../composables/useBreakpoint'
import { formatCurrency } from '../../utils/financeFormat'
import { amountQuery, marksForPage, type PdfHighlight } from '../../utils/pdfHighlight'
import { eurosToCents, readAsWhole, TAX_VALUE_STATUS_LABEL, taxValueSeverity, type TaxValueCheckItem } from '../../utils/taxFormValues'

const props = defineProps<{
  item: TaxValueCheckItem | null
  /** Values still open after this one: offers "… und nächster". */
  remaining: number
  saving: boolean
  /** Shown under the input when the last save failed. */
  error?: string
}>()
const emit = defineEmits<{
  close: []
  /** `cents` null confirms the value as read; a number corrects it. */
  submit: [payload: { valueId: number; cents: number | null; next: boolean }]
  /** Kind, year or person are wrong: open the whole Beleg on this value. */
  beleg: [target: { documentId: number; fieldKey: string | null }]
}>()

const router = useRouter()
/** The document's detail page, opened in a new tab so the check stays where it is. */
function docHref(id: number): string {
  return router.resolve({ name: 'dokumente-detail', params: { id: String(id) } }).href
}

const visible = computed({
  get: () => props.item !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})

const pdfData = ref<Uint8Array | null>(null)
const pdfError = ref('')
const marks = ref<PdfHighlight[]>([])
/** Why nothing is marked, when nothing is. */
const markNote = ref('')
/**
 * The amount in the field, kept in step with every keystroke. InputNumber
 * alone reports it on blur only, and until then any re-render puts the old
 * amount back into the field — which would then be the one confirmed.
 */
const amount = ref<number | null>(null)
const footRef = ref<HTMLElement | null>(null)
/** On a touch screen the focus stays off the field: the keyboard would cover the Beleg. */
const touch = useMediaQuery('(pointer: coarse)')
/** Nothing is confirmed before the Beleg is on screen (or could not be loaded). */
const ready = computed(() => pdfData.value !== null || pdfError.value !== '')

/**
 * Into the amount for the next value, selected: Enter confirms it, typing
 * replaces it. On opening, PrimeVue does it through `autofocus`.
 */
async function focusAmount() {
  await nextTick()
  if (touch.value) return
  const input = footRef.value?.querySelector('input')
  input?.focus()
  input?.select()
}
const inputError = ref('')

/** The id the in-flight loads belong to; "… und nächster" starts new ones. */
let loadingFor: number | null = null

function cents(n: number): string {
  return formatCurrency((n / 100).toFixed(2))
}

/** The typed amount differs from what was read: saving corrects instead of confirming. */
const changed = computed(() => {
  const item = props.item
  if (!item) return false
  const value = eurosToCents(amount.value)
  return value !== null && value !== item.value_cents
})

const confirmable = computed(() => props.item?.status === 'read')

const primaryLabel = computed(() => (changed.value ? 'Korrigieren' : 'Bestätigen'))

watch(() => props.item, (item, old) => {
  if (item?.value_id === old?.value_id) return
  amount.value = item ? item.value_cents / 100 : null
  inputError.value = ''
  if (!item) {
    loadingFor = null
    pdfData.value = null
    marks.value = []
    return
  }
  // The same document again ("und nächster" on a second value of it) keeps
  // its pages; only the marks change.
  if (old?.document_id !== item.document_id) void loadPdf(item.document_id)
  void loadMarks(item)
  if (old) void focusAmount()
}, { immediate: true })

async function loadPdf(documentId: number) {
  loadingFor = documentId
  pdfData.value = null
  pdfError.value = ''
  try {
    const bytes = await fetchDocumentBytes(documentId)
    if (loadingFor === documentId) pdfData.value = bytes
  } catch (err: any) {
    if (loadingFor === documentId) pdfError.value = err?.message ?? 'Der Beleg konnte nicht geladen werden.'
  }
}

/** First the amount, then the quoted line: whichever the stored words find. */
async function loadMarks(item: TaxValueCheckItem) {
  marks.value = []
  markNote.value = ''
  const queries: string[] = []
  if (!item.basis && item.value_cents > 0) queries.push(amountQuery(item.value_cents))
  if (item.printed && item.printed.length <= 200) queries.push(item.printed)
  if (item.quote && item.quote.length <= 200) queries.push(item.quote)
  for (const q of queries) {
    try {
      const found = await findDocumentTextBoxes(item.document_id, q)
      if (props.item?.value_id !== item.value_id) return
      if (found.status === 'no_words') {
        markNote.value = 'Für diesen Beleg sind noch keine Wortpositionen gespeichert; der Betrag ist deshalb nicht markiert.'
        return
      }
      if (found.boxes.length) {
        marks.value = marksForPage(found.boxes, item.page)
        if (marks.value.length > 1) markNote.value = `Der Betrag steht an ${marks.value.length} Stellen; alle sind markiert.`
        return
      }
    } catch {
      // Without a mark the page still shows; say so below.
      break
    }
  }
  if (props.item?.value_id !== item.value_id) return
  if (item.basis) markNote.value = 'Der Betrag steht nicht auf dem Beleg: er ist die Summe der verknüpften Buchungen.'
  else markNote.value = item.page
    ? `Der Betrag wurde auf dem Beleg nicht wiedergefunden. Geöffnet ist Seite ${item.page}, auf der er gelesen wurde.`
    : 'Der Betrag wurde auf dem Beleg nicht wiedergefunden.'
}

function submit(next: boolean) {
  const item = props.item
  if (!item || props.saving || !ready.value) return
  const value = eurosToCents(amount.value)
  if (value === null) {
    inputError.value = 'Bitte einen Betrag in Euro eingeben'
    return
  }
  inputError.value = ''
  emit('submit', { valueId: item.value_id, cents: value === item.value_cents && confirmable.value ? null : value, next })
}

/** Enter in the amount saves and, while values are open, goes on to the next. */
function onEnter(event: KeyboardEvent) {
  // A held key must not run through values nobody has looked at.
  if (event.repeat) return
  submit(props.remaining > 0)
}
</script>

<template>
  <Dialog
    v-model:visible="visible"
    class="dialog-lg"
    modal
    :draggable="false"
    :header="item ? `${item.field_label} prüfen` : 'Wert prüfen'"
  >
    <template v-if="item">
      <div class="check-head">
        <div class="check-source">
          <a :href="docHref(item.document_id)" target="_blank" rel="noopener" class="doc-link">{{ item.document_title }}</a>
          <span class="sub">
            {{ item.evidence_kind_name }}<template v-if="item.page">, Seite {{ item.page }}</template>
            <template v-if="item.quote"> — „{{ item.quote }}“</template>
          </span>
          <span v-if="item.basis" class="sub">Jahreswert: {{ item.basis }}</span>
          <span v-if="item.note" class="sub">{{ item.note }}</span>
          <Button
            class="beleg-link"
            label="Belegart, Jahr oder Person falsch?"
            icon="pi pi-file-edit"
            link
            size="small"
            @click="emit('beleg', { documentId: item.document_id, fieldKey: item.field_key ?? null })"
          />
        </div>
        <div class="check-read">
          <span class="read-amount">{{ cents(item.value_cents) }}</span>
          <Tag :severity="taxValueSeverity(item.status)" :value="TAX_VALUE_STATUS_LABEL[item.status]" />
        </div>
      </div>

      <div v-if="item.field_help || item.part_of" class="check-meaning">
        <p v-if="item.field_help">{{ item.field_help }}</p>
        <p v-if="item.part_of && item.part_of.cents !== null">
          Enthalten in „{{ item.part_of.label }}“: <strong>{{ cents(item.part_of.cents) }}</strong>
        </p>
        <Message v-if="readAsWhole(item)" severity="warn" size="small">
          Gelesen wurde derselbe Betrag wie bei „{{ item.part_of!.label }}“. Prüfe, ob er auf dem Beleg
          wirklich auch in der eigenen Zeile steht.
        </Message>
      </div>

      <div class="check-pdf">
        <PdfViewer :data="pdfData" :error-message="pdfError || null" :highlights="marks" :focus-page="item.page" />
      </div>
      <p v-if="markNote" class="sub note">{{ markNote }}</p>
    </template>

    <template #footer>
      <div v-if="item" ref="footRef" class="check-foot">
        <Button label="Abbrechen" severity="secondary" text @click="emit('close')" />
        <span class="spacer" />
        <label class="amount-field">
          <span class="sub">Betrag laut Beleg</span>
          <InputNumber
            v-model="amount"
            mode="currency"
            currency="EUR"
            locale="de-DE"
            :min="0"
            :aria-label="`${item.field_label} laut Beleg in Euro`"
            :pt="{ pcInputText: { root: { autofocus: touch ? undefined : true } } }"
            @focus="($event.target as HTMLInputElement).select()"
            :invalid="!!inputError"
            @input="amount = typeof $event.value === 'number' ? $event.value : null"
            @keydown.enter.prevent="onEnter"
          />
        </label>
        <Button
          :label="primaryLabel"
          :severity="remaining > 0 ? 'secondary' : undefined"
          :outlined="remaining > 0"
          :icon="changed ? 'pi pi-pencil' : 'pi pi-check'"
          :loading="saving"
          :disabled="!ready"
          @click="submit(false)"
        />
        <Button
          v-if="remaining > 0"
          :label="`${primaryLabel} und nächster`"
          icon="pi pi-arrow-right"
          icon-pos="right"
          :loading="saving"
          :disabled="!ready"
          v-tooltip.top="remaining === 1 ? 'Noch 1 Wert offen' : `Noch ${remaining} Werte offen`"
          @click="submit(true)"
        />
      </div>
      <p v-if="inputError || error" class="foot-error" role="alert">{{ inputError || error }}</p>
    </template>
  </Dialog>
</template>

<style scoped>
.check-head {
  /* Room for the link's focus ring: the dialog's body clips at its top edge. */
  padding-top: var(--focus-ring-reach);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-2);
}

.check-source {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.beleg-link {
  align-self: flex-start;
  padding-left: 0;
}

.check-meaning {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-bottom: var(--space-2);
  font-size: var(--text-sm);
}

.check-meaning p {
  margin: 0;
}

.check-read {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.read-amount {
  font-size: var(--text-xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sub {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

/* The viewer scrolls its own pages; it needs a definite height for that. */
.check-pdf {
  display: flex;
  flex-direction: column;
  height: min(62dvh, 900px);
  min-height: 0;
}

.check-pdf > * {
  flex: 1;
  min-height: 0;
}

.note {
  margin: var(--space-2) 0 0;
}

.check-foot {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
  width: 100%;
}

.spacer {
  flex: 1;
}

.amount-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.foot-error {
  width: 100%;
  margin: var(--space-2) 0 0;
  color: var(--p-red-500);
  font-size: var(--text-sm);
}
</style>
