<script setup lang="ts">
/**
 * Everything one Beleg means for the tax return, fixed in one place without
 * leaving the page it was opened from: the document with the focused value
 * marked, which kind of evidence it is (the model's guess or the user's
 * choice, read again on change), the tax year, the Bezugspersonen, every
 * value of the kind (confirm, correct, or state one the model missed), the
 * payment where the Finanzamt asks for it, and "Kein Steuerbeleg".
 *
 * Enter in a value saves it and moves to the next value still open; after
 * the last one, "Nächster Beleg" goes on when the host has more.
 *
 * `documentId` null keeps it closed. The host reloads its list on `changed`.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useConfirm } from 'primevue/useconfirm'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import MultiSelect from 'primevue/multiselect'
import Select from 'primevue/select'
import SelectButton from 'primevue/selectbutton'
import Tag from 'primevue/tag'
import PdfViewer from '../PdfViewer.vue'
import BelegPaymentLine from '../finance/BelegPaymentLine.vue'
import {
  assignTaxProperty,
  confirmTaxValue,
  createTaxProperty,
  fetchDocumentBytes,
  findDocumentTextBoxes,
  getTaxBeleg,
  listSubjectPersons,
  setTaxEvidenceKind,
  stateTaxValue,
  updateDocument,
  updateDocumentTax,
  type BelegField,
  type SubjectPerson,
  type TaxBeleg,
} from '../../api/documents'
import { getPaymentProofGaps, linkPremiumDebits, type PaymentProofGaps } from '../../api/finance'
import { useAuthStore } from '../../stores/auth'
import { useMediaQuery } from '../../composables/useBreakpoint'
import { formatCurrency } from '../../utils/financeFormat'
import { amountQuery, marksForPage, type PdfHighlight } from '../../utils/pdfHighlight'
import { TAX_VALUE_STATUS_LABEL, taxValueSeverity } from '../../utils/taxFormValues'
import { formatBelegMonth, parseBelegMonth, isOpenField } from '../../utils/taxBeleg'

const props = defineProps<{
  documentId: number | null
  /** The value to start on (and to mark on the page). */
  focusField?: string | null
  /** Belege the host has after this one: offers "Nächster Beleg". */
  remaining?: number
  /** How many of `remaining` are rented properties after the last Beleg. */
  objects?: number
}>()
const belegeLeft = computed(() => (props.remaining ?? 0) - (props.objects ?? 0))
const emit = defineEmits<{
  close: []
  /** Something about the Beleg changed: the host reloads what it shows. */
  changed: []
  next: []
}>()

const router = useRouter()
const auth = useAuthStore()
const confirm = useConfirm()
const canEdit = computed(() => auth.hasPermission('documents.edit'))
const touch = useMediaQuery('(pointer: coarse)')

const visible = computed({
  get: () => props.documentId !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})

const beleg = ref<TaxBeleg | null>(null)
const loadError = ref('')
const actionError = ref('')
const busy = ref<string | null>(null)
const people = ref<SubjectPerson[]>([])
const personIds = ref<number[]>([])
/** The rented property of an Anlage V Beleg; `NEW_PROPERTY` opens the name field. */
const NEW_PROPERTY = -1
const propertyId = ref<number | null>(null)
const newPropertyName = ref('')
const addingProperty = ref(false)
const year = ref<number | null>(null)
const gaps = ref<PaymentProofGaps | null>(null)
const premiumNote = ref('')

const pdfData = ref<Uint8Array | null>(null)
const pdfError = ref('')
const marks = ref<PdfHighlight[]>([])
const markNote = ref('')
const focused = ref<string | null>(null)

/** What the user typed per field, before it is saved. */
const drafts = ref<Record<string, number | null>>({})
const monthDrafts = ref<Record<string, string>>({})
const listRef = ref<HTMLElement | null>(null)

let loadingFor: number | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}
onBeforeUnmount(stopPolling)

function docHref(id: number): string {
  return router.resolve({ name: 'dokumente-detail', params: { id: String(id) } }).href
}

const cents = (n: number) => formatCurrency((n / 100).toFixed(2))

const kindOptions = computed(() => beleg.value?.kinds ?? [])
const currentKind = computed(() => beleg.value?.kinds.find((k) => k.key === beleg.value?.kind?.key) ?? null)
const openCount = computed(() => (beleg.value?.fields ?? []).filter(isOpenField).length)

watch(() => props.documentId, (id) => {
  stopPolling()
  beleg.value = null
  gaps.value = null
  premiumNote.value = ''
  actionError.value = ''
  loadError.value = ''
  marks.value = []
  markNote.value = ''
  pdfData.value = null
  pdfError.value = ''
  if (id === null) { loadingFor = null; return }
  loadingFor = id
  void loadPdf(id)
  void load(id, props.focusField ?? null)
  if (!people.value.length) listSubjectPersons().then((r) => { people.value = r.items }).catch(() => {})
}, { immediate: true })

async function loadPdf(id: number) {
  try {
    const bytes = await fetchDocumentBytes(id)
    if (loadingFor === id) pdfData.value = bytes
  } catch (err: any) {
    if (loadingFor === id) pdfError.value = err?.message ?? 'Der Beleg konnte nicht geladen werden.'
  }
}

async function load(id: number, focus: string | null) {
  try {
    const b = await getTaxBeleg(id)
    if (loadingFor !== id) return
    apply(b)
    const start = focus && b.fields.some((f) => f.key === focus) ? focus : b.fields.find(isOpenField)?.key ?? b.fields[0]?.key ?? null
    if (start) void focusField(start, !focus)
    void loadGaps()
  } catch (err: any) {
    if (loadingFor === id) loadError.value = err?.message ?? 'Der Beleg konnte nicht geladen werden.'
  }
}

/** Take a fresh read, keeping what the user is typing in fields that did not change. */
function apply(b: TaxBeleg) {
  beleg.value = b
  personIds.value = [...b.subject_person_ids]
  propertyId.value = b.property?.assigned ?? null
  addingProperty.value = false
  year.value = b.tax_year
  const d: Record<string, number | null> = {}
  const m: Record<string, string> = {}
  for (const f of b.fields) {
    d[f.key] = f.value ? (f.kind === 'amount' ? f.value.value / 100 : f.value.value) : null
    m[f.key] = f.kind === 'month' && f.value ? formatBelegMonth(f.value.value) : ''
  }
  drafts.value = d
  monthDrafts.value = m
  stopPolling()
  if (b.reading === 'pending') pollTimer = setTimeout(() => void poll(b.document_id), 2500)
}

async function poll(id: number) {
  try {
    const b = await getTaxBeleg(id)
    if (loadingFor !== id) return
    const was = beleg.value?.reading
    apply(b)
    if (was === 'pending' && b.reading !== 'pending') {
      emit('changed')
      const first = b.fields.find(isOpenField)?.key
      if (first) void focusField(first, true)
    }
  } catch {
    if (loadingFor === id) pollTimer = setTimeout(() => void poll(id), 5000)
  }
}

async function loadGaps() {
  const b = beleg.value
  if (!b?.tax_year || currentKind.value?.payment !== 'required' || !auth.hasPermission('finance.view')) {
    gaps.value = null
    return
  }
  try {
    const g = await getPaymentProofGaps(b.tax_year)
    if (beleg.value?.document_id === b.document_id) gaps.value = g
  } catch {
    gaps.value = null
  }
}
const gap = computed(() => gaps.value?.documents.find((d) => d.document_id === beleg.value?.document_id) ?? null)
const covered = computed(() => gaps.value?.covered.find((d) => d.document_id === beleg.value?.document_id) ?? null)

/** The value typed differs from the stored one (or there is none yet). */
function changed(f: BelegField): boolean {
  const v = draftValue(f)
  if (v === undefined) return false
  return v !== null && v !== f.value?.value
}

/** The draft in the field's unit (cents, 0/1, yyyymm); null for empty, undefined for unreadable. */
function draftValue(f: BelegField): number | null | undefined {
  if (f.kind === 'month') {
    const text = monthDrafts.value[f.key]?.trim() ?? ''
    if (!text) return null
    return parseBelegMonth(text) ?? undefined
  }
  const d = drafts.value[f.key]
  if (d === null || d === undefined) return null
  return f.kind === 'amount' ? Math.round(d * 100) : d
}

const fieldError = ref<Record<string, string>>({})

async function save(f: BelegField, advance: boolean) {
  const b = beleg.value
  if (!b || busy.value || !canEdit.value) return
  const v = draftValue(f)
  if (v === undefined) {
    fieldError.value = { ...fieldError.value, [f.key]: 'Monat als MM.JJJJ eingeben' }
    return
  }
  fieldError.value = { ...fieldError.value, [f.key]: '' }
  busy.value = f.key
  actionError.value = ''
  try {
    if (v !== null && v !== f.value?.value) await stateTaxValue(b.document_id, f.key, v)
    else if (f.value?.status === 'read') await confirmTaxValue(f.value.id)
    // The checks refused it, the user says it is right: stated as their value.
    else if (f.value?.status === 'rejected' && v !== null) await stateTaxValue(b.document_id, f.key, v)
    else if (!advance) return
    if (v !== null || f.value) {
      apply(await getTaxBeleg(b.document_id))
      emit('changed')
    }
    if (advance) advanceFrom(f.key)
  } catch (err: any) {
    actionError.value = err?.message ?? 'Der Wert konnte nicht gespeichert werden'
  } finally {
    busy.value = null
  }
}

/** On to the next value still open after `key`; past the last, to the next Beleg. */
function advanceFrom(key: string) {
  const fields = beleg.value?.fields ?? []
  const at = fields.findIndex((f) => f.key === key)
  const next = [...fields.slice(at + 1), ...fields.slice(0, at)].find(isOpenField)
  if (next) void focusField(next.key, true)
  else if ((props.remaining ?? 0) > 0) emit('next')
}

function onEnter(f: BelegField, event: KeyboardEvent) {
  if (event.repeat) return
  void save(f, true)
}

/** Mark the field's value on the page and, from the keyboard, put the cursor into it. */
async function focusField(key: string, moveCursor: boolean) {
  focused.value = key
  const f = beleg.value?.fields.find((x) => x.key === key)
  if (f) void loadMarks(f)
  if (!moveCursor || touch.value) return
  await nextTick()
  // An amount or a month has an input; a flag has the buttons of its choice.
  const box = listRef.value?.querySelector<HTMLElement>(`[data-field="${key}"]`)
  const target = box?.querySelector<HTMLElement>('input, [role="radio"][tabindex="0"], button')
  target?.focus()
  if (target instanceof HTMLInputElement) target.select()
}

async function loadMarks(f: BelegField) {
  const id = beleg.value?.document_id
  marks.value = []
  markNote.value = ''
  if (!id || !f.value) return
  const queries: string[] = []
  if (f.kind === 'amount' && f.value.value > 0 && currentKind.value?.amount_from !== 'bookings') queries.push(amountQuery(f.value.value))
  if (f.value.printed && f.value.printed.length <= 200) queries.push(f.value.printed)
  if (f.value.quote && f.value.quote.length <= 200) queries.push(f.value.quote)
  for (const q of queries) {
    try {
      const found = await findDocumentTextBoxes(id, q)
      if (focused.value !== f.key) return
      if (found.status === 'no_words') {
        markNote.value = 'Für diesen Beleg sind noch keine Wortpositionen gespeichert; der Wert ist deshalb nicht markiert.'
        return
      }
      if (found.boxes.length) {
        marks.value = marksForPage(found.boxes, f.value.page)
        return
      }
    } catch {
      break
    }
  }
  if (focused.value === f.key && queries.length) markNote.value = `„${f.label}“ wurde auf dem Beleg nicht wiedergefunden.`
}

const focusPage = computed(() => beleg.value?.fields.find((f) => f.key === focused.value)?.value?.page ?? null)

async function run(what: string, action: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = what
  actionError.value = ''
  try {
    await action()
  } catch (err: any) {
    actionError.value = err?.message ?? 'Das hat nicht geklappt'
  } finally {
    busy.value = null
  }
}

function chooseKind(key: string) {
  const b = beleg.value
  if (!b || key === b.kind?.key) return
  void run('kind', async () => {
    apply(await setTaxEvidenceKind(b.document_id, key, year.value ?? undefined))
    marks.value = []
    markNote.value = ''
    emit('changed')
    void loadGaps()
  })
}

function saveYear() {
  const b = beleg.value
  if (!b || year.value === null || year.value === b.tax_year) return
  const y = year.value
  void run('year', async () => {
    await updateDocumentTax(b.document_id, { tax_role: 'beleg', tax_year: y, tax_sections: b.sections, tax_reviewed: true })
    apply(await getTaxBeleg(b.document_id))
    emit('changed')
    void loadGaps()
  })
}

const propertyOptions = computed(() => [
  ...(beleg.value?.property?.options ?? []),
  { id: NEW_PROPERTY, name: 'Neues Objekt …' },
])

/** With one property and no choice, the values go there; the field says so. */
const propertyPlaceholder = computed(() => {
  const options = beleg.value?.property?.options ?? []
  if (options.length === 1) return `${options[0]!.name} (einziges Objekt)`
  return options.length ? 'Nicht zugeordnet' : 'Noch kein Objekt angelegt'
})

function chooseProperty(id: number | null) {
  const b = beleg.value
  if (!b) return
  if (id === NEW_PROPERTY) {
    propertyId.value = NEW_PROPERTY
    addingProperty.value = true
    newPropertyName.value = ''
    void nextTick(() => document.getElementById('beleg-property-name')?.focus())
    return
  }
  if (id === (b.property?.assigned ?? null)) return
  void run('property', async () => {
    await assignTaxProperty(b.document_id, id)
    apply(await getTaxBeleg(b.document_id))
    emit('changed')
  })
}

function cancelProperty() {
  addingProperty.value = false
  propertyId.value = beleg.value?.property?.assigned ?? null
}

function addProperty() {
  const b = beleg.value
  const name = newPropertyName.value.trim()
  if (!b || !name) return
  void run('property', async () => {
    const created = await createTaxProperty(name)
    await assignTaxProperty(b.document_id, created.id)
    apply(await getTaxBeleg(b.document_id))
    emit('changed')
  })
}

function savePersons() {
  const b = beleg.value
  if (!b) return
  const ids = [...personIds.value].sort()
  if (ids.join(',') === [...b.subject_person_ids].sort().join(',')) return
  void run('persons', async () => {
    await updateDocument(b.document_id, { subject_person_ids: ids })
    apply(await getTaxBeleg(b.document_id))
    emit('changed')
  })
}

/**
 * Classified below 75 % and nobody looked yet: the dialog asks once. Choosing
 * a kind, changing the year or "Passt so" answers it; the "Noch offen" bar
 * counts the Beleg until then.
 */
const uncertain = computed(() => {
  const b = beleg.value
  return !!b && b.tax_role === 'beleg' && !b.tax_reviewed && b.confidence !== null && b.confidence < 0.75
})

function markReviewed() {
  const b = beleg.value
  if (!b || b.tax_year === null) return
  void run('reviewed', async () => {
    await updateDocumentTax(b.document_id, { tax_role: 'beleg', tax_year: b.tax_year, tax_sections: b.sections, tax_reviewed: true })
    apply(await getTaxBeleg(b.document_id))
    emit('changed')
  })
}

function findPremiums() {
  const b = beleg.value
  if (!b) return
  void run('premiums', async () => {
    const r = await linkPremiumDebits(b.document_id)
    premiumNote.value = r.linked === 0
      ? 'Keine passenden Abbuchungen gefunden.'
      : r.linked === 1 ? '1 Abbuchung verknüpft.' : `${r.linked} Abbuchungen verknüpft.`
    emit('changed')
  })
}

function notEvidence() {
  const b = beleg.value
  if (!b) return
  confirm.require({
    header: 'Kein Steuerbeleg',
    message: `„${b.title}“ wird nicht mehr als Steuerbeleg geführt. Seine gelesenen Werte fallen aus der Ausfüllhilfe.`,
    acceptLabel: 'Kein Steuerbeleg',
    rejectLabel: 'Abbrechen',
    acceptProps: { severity: 'danger' },
    rejectProps: { severity: 'secondary', text: true },
    accept: () => run('none', async () => {
      await updateDocumentTax(b.document_id, { tax_role: 'keine', tax_sections: [], tax_reviewed: true })
      emit('changed')
      if ((props.remaining ?? 0) > 0) emit('next')
      else emit('close')
    }),
  })
}

const flagOptions = [{ label: 'Nein', value: 0 }, { label: 'Ja', value: 1 }]

function displayValue(f: BelegField): string {
  if (!f.value) return ''
  if (f.kind === 'amount') return cents(f.value.value)
  if (f.kind === 'flag') return f.value.value ? 'Ja' : 'Nein'
  return formatBelegMonth(f.value.value)
}

function saveLabel(f: BelegField): string {
  if (changed(f)) return f.value ? 'Korrigieren' : 'Eintragen'
  return f.value?.status === 'rejected' ? 'Übernehmen' : 'Bestätigen'
}
</script>

<template>
  <Dialog
    v-model:visible="visible"
    class="dialog-lg"
    modal
    :draggable="false"
    :header="beleg ? beleg.title : 'Beleg'"
  >
    <p v-if="loadError" class="sub" role="alert">{{ loadError }}</p>
    <div v-else class="beleg">
      <div class="beleg__pdf">
        <PdfViewer :data="pdfData" :error-message="pdfError || null" :highlights="marks" :focus-page="focusPage" />
        <p v-if="markNote" class="sub">{{ markNote }}</p>
      </div>

      <div v-if="beleg" ref="listRef" class="beleg__side">
        <div class="beleg__source">
          <a :href="docHref(beleg.document_id)" target="_blank" rel="noopener">Dokument öffnen</a>
          <span v-if="beleg.sender || beleg.doc_date" class="sub">
            {{ [beleg.sender, beleg.doc_date ? `${beleg.doc_date.slice(8, 10)}.${beleg.doc_date.slice(5, 7)}.${beleg.doc_date.slice(0, 4)}` : null].filter(Boolean).join(' · ') }}
          </span>
        </div>

        <Message v-if="uncertain" severity="warn" size="small" class="beleg__uncertain">
          <span>Unsicher eingeordnet ({{ Math.round((beleg.confidence ?? 0) * 100) }} %). Stimmen Belegart, Jahr und Personen?</span>
          <Button
            v-if="canEdit && beleg.tax_year !== null"
            label="Passt so"
            size="small"
            severity="secondary"
            :loading="busy === 'reviewed'"
            :disabled="busy !== null"
            @click="markReviewed"
          />
        </Message>

        <div class="beleg__grid">
          <label for="beleg-kind" class="label">Belegart</label>
          <div class="stack">
            <Select
              input-id="beleg-kind"
              :model-value="beleg.kind?.key ?? null"
              :options="kindOptions"
              option-label="name"
              option-value="key"
              filter
              placeholder="Nicht erkannt"
              :disabled="!canEdit || busy !== null"
              @update:model-value="chooseKind"
            />
            <span class="sub">
              <template v-if="beleg.reading === 'pending'"><i class="pi pi-spin pi-spinner" aria-hidden="true" /> wird gelesen …</template>
              <template v-else-if="beleg.kind?.chosen_by === 'user'">von dir festgelegt</template>
              <template v-else-if="beleg.kind">vom Modell erkannt</template>
              <template v-else-if="beleg.reading === 'done'">Keine Belegart passte. Wähle sie, dann wird der Beleg danach gelesen.</template>
            </span>
          </div>

          <label for="beleg-year" class="label">Steuerjahr</label>
          <InputNumber
            v-model="year"
            input-id="beleg-year"
            :use-grouping="false"
            :min="2000"
            :max="2100"
            :disabled="!canEdit || busy !== null || beleg.tax_role !== 'beleg'"
            @blur="saveYear"
            @keydown.enter="saveYear"
          />

          <label for="beleg-persons" class="label">Bezugspersonen</label>
          <MultiSelect
            v-model="personIds"
            input-id="beleg-persons"
            :options="people"
            option-label="full_name"
            option-value="id"
            display="chip"
            :show-toggle-all="false"
            placeholder="Keine"
            :disabled="!canEdit || busy !== null"
            @hide="savePersons"
          />

          <template v-if="beleg.property">
            <label for="beleg-property" class="label">Objekt</label>
            <div class="stack">
              <Select
                :model-value="propertyId"
                input-id="beleg-property"
                :options="propertyOptions"
                option-label="name"
                option-value="id"
                :placeholder="propertyPlaceholder"
                :show-clear="propertyId !== null && propertyId !== NEW_PROPERTY"
                :disabled="!canEdit || busy !== null"
                @update:model-value="chooseProperty"
              />
              <form v-if="addingProperty" class="property-new" @submit.prevent="addProperty">
                <InputText
                  id="beleg-property-name"
                  v-model="newPropertyName"
                  aria-label="Name des vermieteten Objekts"
                  placeholder="z. B. Wohnung Beispielstraße"
                  maxlength="120"
                />
                <Button type="submit" label="Anlegen" size="small" :disabled="!newPropertyName.trim() || busy !== null" />
                <Button type="button" label="Abbrechen" size="small" text @click="cancelProperty" />
              </form>
              <small class="property-hint">Die Anlage V gibt es je vermietetem Objekt einmal.</small>
            </div>
          </template>
        </div>

        <Message v-if="beleg.tax_role !== 'beleg'" severity="info" size="small">
          Das Dokument ist kein Steuerbeleg. Mit einer Belegart wird es wieder einer.
        </Message>

        <section v-if="beleg.fields.length" class="beleg__values" aria-label="Werte des Belegs">
          <h3 class="section-title">
            Werte
            <span class="sub">{{ openCount === 0 ? 'alle geprüft' : openCount === 1 ? '1 offen' : `${openCount} offen` }}</span>
          </h3>
          <div
            v-for="f in beleg.fields"
            :key="f.key"
            class="value"
            :class="{ 'value--focus': focused === f.key }"
            :data-field="f.key"
            @focusin="focused !== f.key && focusField(f.key, false)"
          >
            <div class="value__head">
              <span class="value__label">{{ f.label }}</span>
              <Tag v-if="f.value" :severity="taxValueSeverity(f.value.status)" :value="TAX_VALUE_STATUS_LABEL[f.value.status]" />
              <Tag v-else severity="secondary" value="nicht gelesen" />
            </div>
            <span v-if="f.form" class="sub">{{ f.form }}</span>
            <span v-if="f.help" class="sub">{{ f.help }}</span>
            <span v-if="f.part_of" class="sub">Teil von „{{ f.part_of.label }}“</span>
            <div class="value__edit">
              <InputNumber
                v-if="f.kind === 'amount'"
                :model-value="drafts[f.key] ?? null"
                mode="currency"
                currency="EUR"
                locale="de-DE"
                :min="0"
                :aria-label="`${f.label} in Euro`"
                :disabled="!canEdit"
                @input="drafts[f.key] = typeof $event.value === 'number' ? $event.value : null"
                @focus="($event.target as HTMLInputElement).select()"
                @keydown.enter.prevent="onEnter(f, $event)"
              />
              <SelectButton
                v-else-if="f.kind === 'flag'"
                :model-value="drafts[f.key] ?? null"
                :options="flagOptions"
                option-label="label"
                option-value="value"
                :aria-label="f.label"
                :disabled="!canEdit"
                @update:model-value="drafts[f.key] = $event"
              />
              <InputText
                v-else
                v-model="monthDrafts[f.key]"
                placeholder="MM.JJJJ"
                :aria-label="`${f.label} als MM.JJJJ`"
                :invalid="!!fieldError[f.key]"
                :disabled="!canEdit"
                @keydown.enter.prevent="onEnter(f, $event)"
              />
              <Button
                v-if="canEdit && (changed(f) || f.value?.status === 'read' || f.value?.status === 'rejected')"
                :label="saveLabel(f)"
                :icon="changed(f) ? 'pi pi-pencil' : 'pi pi-check'"
                size="small"
                :outlined="!changed(f)"
                :loading="busy === f.key"
                :disabled="busy !== null && busy !== f.key"
                @click="save(f, false)"
              />
            </div>
            <span v-if="f.value?.status === 'rejected' && f.value.note" class="sub">Gelesen {{ displayValue(f) }}: {{ f.value.note }}</span>
            <span v-else-if="f.value?.quote" class="sub">„{{ f.value.quote }}“</span>
            <span v-if="fieldError[f.key]" class="error" role="alert">{{ fieldError[f.key] }}</span>
          </div>
        </section>

        <section v-if="currentKind?.payment === 'required' && beleg.tax_year && gaps" class="beleg__pay" aria-label="Zahlung">
          <h3 class="section-title">Zahlung</h3>
          <BelegPaymentLine
            :document-id="beleg.document_id"
            :year="beleg.tax_year"
            :title="beleg.title"
            :sender="beleg.sender"
            :gap="gap"
            :covered="covered"
            @changed="loadGaps(); emit('changed')"
          />
          <span v-if="!gap && !covered" class="sub">Für {{ beleg.tax_year }} ist keine Zahlung offen.</span>
        </section>

        <section v-if="currentKind?.amount_from === 'bookings' && auth.hasPermission('finance.view')" class="beleg__pay" aria-label="Abbuchungen">
          <h3 class="section-title">Abbuchungen</h3>
          <span class="sub">Der Jahreswert ist die Summe der verknüpften Abbuchungen des Jahres.</span>
          <div>
            <Button label="Abbuchungen suchen" icon="pi pi-link" size="small" outlined :loading="busy === 'premiums'" :disabled="busy !== null" @click="findPremiums" />
          </div>
          <span v-if="premiumNote" class="sub" role="status">{{ premiumNote }}</span>
        </section>
      </div>
    </div>

    <template #footer>
      <div class="foot">
        <Button
          v-if="beleg && canEdit && beleg.tax_role !== 'keine'"
          label="Kein Steuerbeleg"
          icon="pi pi-times"
          severity="danger"
          text
          :disabled="busy !== null"
          @click="notEvidence"
        />
        <span class="spacer" />
        <span v-if="actionError" class="error" role="alert">{{ actionError }}</span>
        <Button label="Schließen" severity="secondary" text @click="emit('close')" />
        <Button
          v-if="(remaining ?? 0) > 0"
          :label="belegeLeft > 0 ? 'Nächster Beleg' : 'Weiter zum Objekt'"
          icon="pi pi-arrow-right"
          icon-pos="right"
          :disabled="busy !== null"
          v-tooltip.top="belegeLeft < 1 ? 'Angaben aus Belegen für das vermietete Objekt' : belegeLeft === 1 ? 'Noch 1 Beleg offen' : `Noch ${belegeLeft} Belege offen`"
          @click="emit('next')"
        />
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.beleg {
  /* Room for the focus rings of the first row: the dialog's body clips at its top edge. */
  padding-top: var(--focus-ring-reach);
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: var(--space-4);
}

@media (max-width: 767px) {
  .beleg {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* The viewer scrolls its own pages; it needs a definite height for that. */
.beleg__pdf {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  height: min(70dvh, 900px);
  min-height: 0;
}

.beleg__pdf > :first-child {
  flex: 1;
  min-height: 0;
}

@media (max-width: 767px) {
  .beleg__pdf {
    height: 50dvh;
  }
}

.beleg__side {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  /* Room for the focus ring of the first link and the inputs. */
  padding: var(--focus-ring-reach);
  margin: calc(-1 * var(--focus-ring-reach));
}

.beleg__source {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.beleg__uncertain :deep(.p-message-text) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.beleg__grid {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--space-2) var(--space-3);
  align-items: start;
}

.beleg__grid .label {
  padding-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}

.property-hint {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}

.property-new {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  flex-wrap: wrap;
}

.property-new .p-inputtext {
  flex: 1 1 8rem;
  min-width: 0;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.section-title {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-base);
  font-weight: 600;
}

.beleg__values,
.beleg__pay {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.value {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2);
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--p-content-border-radius);
}

.value--focus {
  border-color: var(--p-primary-color);
}

.value__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.value__label {
  font-weight: 600;
}

.value__edit {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.sub {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.error {
  color: var(--p-red-500);
  font-size: var(--text-sm);
}

.foot {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  width: 100%;
}

.spacer {
  flex: 1;
}
</style>
