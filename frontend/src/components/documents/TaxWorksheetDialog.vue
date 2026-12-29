<script setup lang="ts">
/**
 * The Ausfüllhilfe for one tax year, opened from the Steuer page: the
 * values read off the evidence by Anlage, line and Kennzahl (documentation/
 * plans/steuer-ausfuellhilfe.md, stage 3), each traceable to the documents
 * it came from and confirmable or correctable here; then per Anlage the
 * flagged documents, the tax-relevant bookings by tag, the businesses' EÜR,
 * the depot's figures and the hints — what the assistant's `tax_worksheet`
 * tool reads, without a chat. "Als PDF ablegen" stores it as a document
 * linked to the flagged documents, the same PDF the assistant proposes.
 */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import Message from 'primevue/message'
import Tag from 'primevue/tag'
import { getTaxWorksheet, storeTaxWorksheetPdf, type TaxWorksheet, type TaxWorksheetPdfResult } from '../../api/assistant'
import { confirmTaxValue, correctTaxValue } from '../../api/documents'
import { downloadFieldPaymentProofPdf, getFieldPaymentProofs, type FieldProofSummary } from '../../api/finance'
import { formatCurrency } from '../../utils/financeFormat'
import DocumentPreviewDialog from './DocumentPreviewDialog.vue'
import TaxBelegDialog from './TaxBelegDialog.vue'
import TaxFindBelegDialog, { type FindBelegTarget } from './TaxFindBelegDialog.vue'
import TaxValueCheckDialog from './TaxValueCheckDialog.vue'
import {
  groupFormValues,
  nextOpenItem,
  openCheckItems,
  TAX_VALUE_STATUS_LABEL,
  taxValueSeverity,
  type TaxValueCheckItem,
} from '../../utils/taxFormValues'
import type { TaxFormMissing, TaxFormSkipped, TaxFormUnit } from '../../api/assistant'

const props = defineProps<{
  visible: boolean
  year: number
  /** A household member's own Steuerakte; null for the user's own return. */
  personId: number | null
  canStore: boolean
  /** May confirm and correct the values read off the documents. */
  canEdit?: boolean
  /** May read bookings, so the Umsatznachweis of a value can be downloaded. */
  canProof?: boolean
}>()
const emit = defineEmits<{ 'update:visible': [value: boolean] }>()

const router = useRouter()

/**
 * A document link opens a quick preview over the Ausfüllhilfe instead of
 * leaving it; the link keeps its real address, so Ctrl/Cmd-click or the
 * middle button still opens the detail page in a new tab.
 */
const previewId = ref<number | null>(null)
function docHref(id: number): string {
  return router.resolve({ name: 'dokumente-detail', params: { id: String(id) } }).href
}
function preview(event: MouseEvent, id: number) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  previewId.value = id
}

/**
 * The Beleg behind a value, opened over the Ausfüllhilfe with everything that
 * can be wrong about it: kind, year, person, every value, payment. Without
 * the right to edit, the link shows the quick preview instead.
 */
const belegOpen = ref<{ documentId: number; fieldKey: string | null } | null>(null)
function openBeleg(event: MouseEvent, documentId: number, fieldKey: string | null) {
  if (!props.canEdit) return preview(event, documentId)
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  checking.value = null
  belegOpen.value = { documentId, fieldKey }
}
/** The Belege with values still open, in the worksheet's order. */
const openDocuments = computed(() => [...new Set(openItems.value.map((i) => i.document_id))])
const belegRemaining = computed(() => openDocuments.value.filter((id) => id !== belegOpen.value?.documentId).length)
function nextBeleg() {
  const docs = openDocuments.value
  const at = docs.indexOf(belegOpen.value?.documentId ?? -1)
  const next = [...docs.slice(at + 1), ...docs.slice(0, Math.max(at, 0))].find((id) => id !== belegOpen.value?.documentId)
  if (next === undefined) { belegOpen.value = null; return }
  const field = openItems.value.find((i) => i.document_id === next)?.field_key ?? null
  belegOpen.value = { documentId: next, fieldKey: field }
}
/**
 * A field with a value last year and none this year: search this year's
 * documents for its Beleg, with last year's sender and kind filled in. The
 * one taken opens in the Beleg dialog, read as that kind.
 */
const finding = ref<FindBelegTarget | null>(null)
function findMissing(m: TaxFormMissing) {
  const previous = worksheet.value?.form?.previous
  if (!previous) return
  finding.value = {
    year: props.year,
    previousYear: previous.year,
    field: `${m.anlage_name} · ${m.owner_label}: ${m.place} ${m.label}`,
    previousCents: m.previous_cents,
    kinds: m.kinds,
    previousDocuments: m.previous_documents,
  }
}
function onFound(documentId: number) {
  finding.value = null
  belegOpen.value = { documentId, fieldKey: null }
  void reloadWorksheet()
}

async function reloadWorksheet() {
  try {
    worksheet.value = await getTaxWorksheet(props.year, props.personId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Ausfüllhilfe konnte nicht geladen werden'
  }
}

const worksheet = ref<TaxWorksheet | null>(null)
const loading = ref(false)
const error = ref('')
const storing = ref(false)
const stored = ref<TaxWorksheetPdfResult | null>(null)

/**
 * Which values have linked bookings of the year, by `key|owner`. The PDF is
 * offered only for those: without bookings there is nothing to prove.
 */
const proofs = ref<Map<string, FieldProofSummary>>(new Map())
async function loadProofs() {
  if (!props.canProof) return
  try {
    const fields = await getFieldPaymentProofs(props.year, props.personId)
    proofs.value = new Map(fields.map((f) => [`${f.key}|${f.owner}`, f]))
  } catch {
    // Without the summary the worksheet still stands; it just offers no proof.
    proofs.value = new Map()
  }
}
const proofOf = (key: string, owner: string) => {
  const p = proofs.value.get(`${key}|${owner}`)
  return p && p.bookings > 0 ? p : null
}

/** The value whose Umsatznachweis is being made, as `key|owner`. */
const proofing = ref<string | null>(null)
async function downloadProof(key: string, owner: string) {
  proofing.value = `${key}|${owner}`
  try {
    await downloadFieldPaymentProofPdf(props.year, key, owner, props.personId)
  } catch (err: any) {
    error.value = err?.message ?? 'Umsatznachweis konnte nicht erstellt werden'
  } finally {
    proofing.value = null
  }
}

/** The worksheet's amounts are EUR. */
function eur(n: number): string {
  return formatCurrency(n.toFixed(2))
}

/** The form values' amounts are cents. */
function cents(n: number): string {
  return formatCurrency((n / 100).toFixed(2))
}

/** A form value in its unit: euros, or the bare number of days, kilometres or a Grad der Behinderung. */
function formAmount(n: number, unit: TaxFormUnit): string {
  return unit === 'count' ? n.toLocaleString('de-DE') : cents(n)
}

const formGroups = computed(() => groupFormValues(worksheet.value?.form?.values ?? []))
const openValues = computed(() => (worksheet.value?.form?.values ?? []).reduce((n, v) => n + v.open, 0))

/** The value whose change is being stored. */
const saving = ref<number | null>(null)

/**
 * The value being checked against its Beleg in the check dialog. Checking
 * happens over the worksheet, so closing the dialog leaves the user on the
 * line they were at.
 */
const checking = ref<TaxValueCheckItem | null>(null)
const checkError = ref('')
const openItems = computed(() => openCheckItems(worksheet.value?.form?.values ?? []))
const remaining = computed(() => openItems.value.filter((i) => i.value_id !== checking.value?.value_id).length)

function startCheck(item: TaxValueCheckItem) {
  checkError.value = ''
  checking.value = item
}

/** A skipped value has no page and is never a sum of bookings. */
function skippedItem(s: TaxFormSkipped): TaxValueCheckItem {
  return { ...s, page: null, basis: null }
}

/** Confirm or correct from the check dialog, then stay on it with the next open value or close it. */
async function submitCheck({ valueId, cents, next }: { valueId: number; cents: number | null; next: boolean }) {
  if (saving.value !== null) return
  const before = openItems.value
  saving.value = valueId
  checkError.value = ''
  try {
    if (cents === null) await confirmTaxValue(valueId)
    else await correctTaxValue(valueId, cents)
    worksheet.value = await getTaxWorksheet(props.year, props.personId)
    checking.value = next ? nextOpenItem(before, valueId, openItems.value) : null
  } catch (e) {
    checkError.value = e instanceof Error ? e.message : 'Der Wert konnte nicht gespeichert werden'
  } finally {
    saving.value = null
  }
}

/** Store the change, then read the worksheet again: the sums and notes follow from it. */
async function change(valueId: number, action: () => Promise<unknown>) {
  if (saving.value !== null) return
  saving.value = valueId
  error.value = ''
  try {
    await action()
    worksheet.value = await getTaxWorksheet(props.year, props.personId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Der Wert konnte nicht gespeichert werden'
  } finally {
    saving.value = null
  }
}

function confirmValue(valueId: number) {
  void change(valueId, () => confirmTaxValue(valueId))
}

/** The invoice was not paid in cash: the cash flag read off it becomes 0. */
function notCash(flagId: number) {
  void change(flagId, () => correctTaxValue(flagId, 0))
}

async function load() {
  loading.value = true
  error.value = ''
  stored.value = null
  try {
    const [sheet] = await Promise.all([getTaxWorksheet(props.year, props.personId), loadProofs()])
    worksheet.value = sheet
  } catch (e) {
    worksheet.value = null
    error.value = e instanceof Error ? e.message : 'Die Ausfüllhilfe konnte nicht geladen werden'
  } finally {
    loading.value = false
  }
}

async function storePdf() {
  if (storing.value) return
  storing.value = true
  error.value = ''
  try {
    stored.value = await storeTaxWorksheetPdf(props.year, props.personId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Das PDF konnte nicht abgelegt werden'
  } finally {
    storing.value = false
  }
}

watch(() => [props.visible, props.year, props.personId] as const, ([visible]) => {
  if (visible) void load()
}, { immediate: true })
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="`Ausfüllhilfe Steuererklärung ${year}`"
    class="dialog-lg"
    :close-on-escape="previewId === null && checking === null && belegOpen === null && finding === null"
    @update:visible="emit('update:visible', $event)"
  >
    <Message v-if="error" severity="error" :closable="false">{{ error }}</Message>
    <Message v-if="stored" severity="success" :closable="false">
      Als Dokument abgelegt.
      <a :href="docHref(stored.document_id)" @click="preview($event, stored.document_id)">Ausfüllhilfe ansehen</a>
    </Message>
    <p v-if="loading" class="hint">Wird zusammengestellt …</p>

    <template v-else-if="worksheet">
      <p class="hint">
        {{ worksheet.documentCount }} markierte Dokumente in {{ worksheet.sections.length }} Anlagen,
        {{ worksheet.bookingCount }} steuerrelevante Buchungen.
        <template v-if="worksheet.form?.values.length">
          Die Werte unten sind von den Belegen ausgelesen;
          <template v-if="openValues">{{ openValues }} davon noch ungeprüft — bitte je Wert am Dokument prüfen.</template>
          <template v-else>alle sind geprüft.</template>
        </template>
        <template v-else>Von den Belegen sind noch keine Werte ausgelesen: jede Zahl bitte direkt aus dem Dokument übernehmen.</template>
      </p>

      <section v-if="formGroups.length || worksheet.form?.previous?.missing.length" class="part">
        <h3>Werte nach Kennzahl</h3>
        <p v-if="worksheet.form && !worksheet.form.exact" class="hint">
          Für {{ worksheet.year }} gibt es noch keinen geprüften Formularkatalog: Zeilen und Kennzahlen am Vordruck
          {{ worksheet.year }} prüfen.
        </p>
        <div v-for="g in formGroups" :key="g.id" class="form-group">
          <h4>{{ g.anlage }} <span class="owner">· {{ g.owner }}</span></h4>
          <table class="sheet form-sheet">
            <thead>
              <tr>
                <th class="place">Zeile · Kz</th><th>Bezeichnung</th><th class="num">Wert</th>
                <th v-if="worksheet.form?.previous" class="num prev">{{ worksheet.form.previous.year }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="v in g.values" :key="`${v.key}|${v.owner}`">
                <td class="place" :class="{ unchecked: !v.checked }">{{ v.place }}</td>
                <td class="label">
                  {{ v.label }}
                  <Tag v-if="v.prefilled" class="chip" severity="secondary" value="vorausgefüllt" />
                  <ul class="contribs">
                    <li v-for="c in v.contributions" :key="c.value_id">
                      <div class="contrib-head">
                        <a :href="docHref(c.document_id)" @click="openBeleg($event, c.document_id, c.field_key)">{{ c.document_title }}</a>
                        <span class="amount">{{ cents(c.cents) }}<template v-if="!c.basis && c.cents !== c.value_cents"> (Hälfte von {{ cents(c.value_cents) }})</template></span>
                        <button
                          v-if="canEdit"
                          type="button"
                          class="status-button"
                          :aria-label="`${c.field_label} am Beleg prüfen`"
                          v-tooltip.top="'Am Beleg prüfen'"
                          @click="startCheck(c)"
                        >
                          <Tag class="chip" :severity="taxValueSeverity(c.status)" :value="TAX_VALUE_STATUS_LABEL[c.status]" />
                        </button>
                        <Tag v-else class="chip" :severity="taxValueSeverity(c.status)" :value="TAX_VALUE_STATUS_LABEL[c.status]" />
                        <template v-if="canEdit">
                          <Button
                            v-if="c.status === 'read'"
                            icon="pi pi-check"
                            text
                            rounded
                            size="small"
                            :loading="saving === c.value_id"
                            :aria-label="`${c.field_label} bestätigen`"
                            v-tooltip.top="'Bestätigen'"
                            @click="confirmValue(c.value_id)"
                          />
                          <Button
                            icon="pi pi-search"
                            text
                            rounded
                            size="small"
                            :aria-label="`${c.field_label} am Beleg prüfen oder korrigieren`"
                            v-tooltip.top="'Am Beleg prüfen oder korrigieren'"
                            @click="startCheck(c)"
                          />
                        </template>
                      </div>
                      <span class="sub">
                        {{ c.evidence_kind_name }}: {{ c.field_label }}<template v-if="c.page">, Seite {{ c.page }}</template>
                        <template v-if="c.quote"> — „{{ c.quote }}“</template>
                      </span>
                      <span v-if="c.basis" class="sub">Jahreswert: {{ c.basis }}</span>
                      <span v-if="c.note" class="sub">{{ c.note }}</span>
                    </li>
                    <li v-for="a in v.answers ?? []" :key="a.question">
                      <div class="contrib-head">
                        <span>Angabe im Durchgang</span>
                        <span class="amount">{{ formAmount(a.cents, v.unit) }}</span>
                      </div>
                      <span class="sub">{{ a.label }}, ohne Beleg</span>
                    </li>
                  </ul>
                  <div v-if="canProof && proofOf(v.key, v.owner)" class="proof-line">
                    <Button
                      label="Umsatznachweis"
                      icon="pi pi-file-pdf"
                      text
                      size="small"
                      :loading="proofing === `${v.key}|${v.owner}`"
                      v-tooltip.top="'PDF mit den Zahlungen zu diesen Belegen und ihrer Summe'"
                      @click="downloadProof(v.key, v.owner)"
                    />
                    <span class="sub">
                      {{ proofOf(v.key, v.owner)!.bookings === 1 ? '1 Buchung' : `${proofOf(v.key, v.owner)!.bookings} Buchungen` }},
                      gezahlt {{ cents(proofOf(v.key, v.owner)!.paid_cents) }}<template v-if="proofOf(v.key, v.owner)!.serious"> · mit Hinweis</template>
                    </span>
                  </div>
                  <span v-if="v.form_note" class="sub">Vordruck: {{ v.form_note }}</span>
                  <span v-for="n in v.notes" :key="n" class="sub">{{ n }}</span>
                </td>
                <td class="num">{{ formAmount(v.cents, v.unit) }}</td>
                <td v-if="worksheet.form?.previous" class="num prev" :data-year="worksheet.form.previous.year">{{ v.previous_cents === null ? '–' : formAmount(v.previous_cents, v.unit) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <template v-if="worksheet.form?.previous?.missing.length">
          <h4>{{ worksheet.form.previous.year }} vorhanden, {{ worksheet.year }} noch ohne Wert</h4>
          <p class="hint">Fehlt hier noch ein Beleg?</p>
          <ul class="plain">
            <li v-for="m in worksheet.form.previous.missing" :key="`${m.key}|${m.owner_label}`">
              {{ m.anlage_name }} · {{ m.owner_label }}: {{ m.place }} {{ m.label }} —
              {{ worksheet.form.previous.year }} {{ formAmount(m.previous_cents, m.unit) }}
              <template v-for="(d, i) in m.previous_documents" :key="d.document_id">
                {{ i === 0 ? 'aus ' : ', ' }}<a :href="docHref(d.document_id)" @click="preview($event, d.document_id)">{{ d.document_title }}</a>
              </template>
              <Button
                v-if="canEdit && m.kinds.length"
                label="Beleg suchen"
                icon="pi pi-search"
                text
                size="small"
                @click="findMissing(m)"
              />
            </li>
          </ul>
        </template>

        <template v-if="worksheet.form?.skipped.length">
          <h4>Nicht übernommen</h4>
          <ul class="plain">
            <li v-for="s in worksheet.form.skipped" :key="s.value_id">
              <a :href="docHref(s.document_id)" @click="openBeleg($event, s.document_id, s.field_key)">{{ s.document_title }}</a>:
              {{ s.field_label }}<template v-if="s.printed"> „{{ s.printed }}“</template> — {{ s.reason }}
              <Button
                v-if="canEdit && s.cash_flag_value_id !== null"
                label="Nicht bar bezahlt"
                text
                size="small"
                :loading="saving === s.cash_flag_value_id"
                v-tooltip.top="'Überwiesen oder per Lastschrift bezahlt: der Betrag zählt'"
                @click="notCash(s.cash_flag_value_id)"
              />
              <Button
                v-if="canEdit && s.status === 'rejected'"
                icon="pi pi-pencil"
                text
                rounded
                size="small"
                :aria-label="`${s.field_label} korrigieren`"
                v-tooltip.top="'Wert laut Beleg eintragen'"
                @click="startCheck(skippedItem(s))"
              />
            </li>
          </ul>
        </template>
      </section>

      <section v-if="worksheet.sections.length" class="part">
        <h3>Anlagen</h3>
        <table class="sheet">
          <thead>
            <tr><th>Anlage</th><th class="num">Dokumente</th></tr>
          </thead>
          <tbody>
            <tr v-for="s in worksheet.sections" :key="s.slug">
              <td>
                {{ s.name }}
                <ul class="docs">
                  <li v-for="d in s.documents" :key="d.id">
                    <a :href="docHref(d.id)" @click="preview($event, d.id)">{{ d.title }}</a>
                    <span class="sub">{{ [d.date, d.from].filter(Boolean).join(' · ') }}</span>
                  </li>
                </ul>
              </td>
              <td class="num">{{ s.documents.length }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section v-if="worksheet.tags.length" class="part">
        <h3>Steuerrelevante Buchungen {{ worksheet.year }} nach Tag</h3>
        <table class="sheet">
          <thead><tr><th>Tag</th><th class="num">Buchungen</th><th class="num">Summe</th></tr></thead>
          <tbody>
            <tr v-for="t in worksheet.tags" :key="t.tag">
              <td>{{ t.tag }}</td><td class="num">{{ t.count }}</td><td class="num">{{ eur(t.sum) }}</td>
            </tr>
            <tr class="total"><td>Gesamt</td><td class="num">{{ worksheet.bookingCount }}</td><td class="num">{{ eur(worksheet.bookingTotal) }}</td></tr>
          </tbody>
        </table>
      </section>

      <section v-if="worksheet.businesses.length" class="part">
        <h3>Betriebe (EÜR {{ worksheet.year }})</h3>
        <ul class="plain">
          <li v-for="b in worksheet.businesses" :key="b.id">
            <RouterLink :to="`/finanzen/betriebe/${b.id}`">{{ b.name }}</RouterLink> ({{ b.tax_section }}):
            <template v-if="b.exempt === true">steuerfrei nach § 3 Nr. 72 EStG, nur zur Information Einnahmen {{ eur(b.income) }}, Ausgaben {{ eur(b.expenses) }}</template>
            <template v-else>Einnahmen {{ eur(b.income) }}, Ausgaben {{ eur(b.expenses) }} (davon AfA {{ eur(b.afa) }}), {{ b.result >= 0 ? 'Gewinn' : 'Verlust' }} {{ eur(b.result) }}</template>
            <ul v-if="b.hints.length" class="plain sub"><li v-for="h in b.hints" :key="h">{{ h }}</li></ul>
          </li>
        </ul>
      </section>

      <section v-if="worksheet.depot" class="part">
        <h3>Depot {{ worksheet.year }} (Anlage KAP)</h3>
        <p>
          Erträge {{ formatCurrency(worksheet.depot.income) }} aus {{ worksheet.depot.dividend_count }} Zahlungen,
          realisierter Gewinn {{ formatCurrency(worksheet.depot.realized) }}<template v-if="!worksheet.depot.realized_complete"> (unvollständig)</template>
          aus {{ worksheet.depot.sell_count }} Verkäufen, einbehaltene Steuern {{ formatCurrency(worksheet.depot.taxes) }},
          Gebühren {{ formatCurrency(worksheet.depot.fees) }}.
        </p>
      </section>

      <section v-if="worksheet.hints.length" class="part">
        <h3>Hinweise</h3>
        <ul class="plain"><li v-for="h in worksheet.hints" :key="h">{{ h }}</li></ul>
      </section>

      <p v-if="!worksheet.documentCount && !worksheet.bookingCount" class="hint">
        Für {{ worksheet.year }} ist nichts markiert. Markiere zuerst Dokumente auf dieser Seite.
      </p>
    </template>

    <template #footer>
      <Button label="Schließen" severity="secondary" text @click="emit('update:visible', false)" />
      <Button
        v-if="canStore"
        label="Als PDF ablegen"
        icon="pi pi-file-pdf"
        :loading="storing"
        :disabled="loading || !worksheet || (!worksheet.documentCount && !worksheet.bookingCount) || stored !== null"
        @click="storePdf"
      />
    </template>
    <DocumentPreviewDialog :document-id="previewId" @close="previewId = null" />
    <TaxValueCheckDialog
      :item="checking"
      :remaining="remaining"
      :saving="saving !== null"
      :error="checkError"
      @close="checking = null"
      @submit="submitCheck"
      @beleg="(b) => { checking = null; belegOpen = b }"
    />
    <TaxFindBelegDialog
      :target="finding"
      :person-id="personId"
      :can-edit="!!canEdit"
      @close="finding = null"
      @linked="onFound"
    />
    <TaxBelegDialog
      :document-id="belegOpen?.documentId ?? null"
      :focus-field="belegOpen?.fieldKey ?? null"
      :remaining="belegRemaining"
      @close="belegOpen = null"
      @changed="reloadWorksheet"
      @next="nextBeleg"
    />
  </Dialog>
</template>

<style scoped>
.proof-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.hint {
  margin: 0 0 var(--space-3);
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}

.part {
  margin-bottom: var(--space-4);
}

.part h3 {
  margin: 0 0 var(--space-2);
  font-size: var(--text-base);
  font-weight: 600;
}

.sheet {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.sheet th,
.sheet td {
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--p-content-border-color);
  text-align: left;
  vertical-align: top;
}

/* Titles are often file names: let them break anywhere rather than
   push the dialog sideways on a phone. */
.sheet td,
.plain li,
.hint,
.sub {
  overflow-wrap: anywhere;
}

.sheet th {
  color: var(--p-text-muted-color);
  font-weight: 600;
}

.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.total td {
  font-weight: 600;
}

.form-group {
  margin-bottom: var(--space-3);
}

.form-group h4,
.part h4 {
  margin: var(--space-2) 0 var(--space-1);
  font-size: var(--text-sm);
  font-weight: 600;
}

.owner {
  color: var(--p-text-muted-color);
  font-weight: 400;
}

.place {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.prev {
  color: var(--p-text-muted-color);
}

.place.unchecked {
  color: var(--p-text-muted-color);
  font-style: italic;
}

.chip {
  margin-left: var(--space-1);
  font-size: var(--text-xs);
}

.contribs {
  margin: var(--space-1) 0 0;
  padding-left: var(--space-3);
}

.contribs li {
  margin-bottom: var(--space-1);
}

.contrib-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
}

.amount {
  font-variant-numeric: tabular-nums;
}

.status-button {
  padding: 0;
  border: 0;
  background: none;
  border-radius: var(--p-tag-border-radius, 6px);
  cursor: pointer;
}

.status-button:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}

.docs {
  margin: var(--space-1) 0 0;
  padding-left: var(--space-4);
}

.docs li {
  margin-bottom: 2px;
}

.sub {
  display: block;
  color: var(--p-text-muted-color);
  font-size: var(--text-xs);
}

.plain {
  margin: 0;
  padding-left: var(--space-4);
}

.plain.sub {
  margin-top: var(--space-1);
}
/* Below sm four columns don't fit 360px: the row becomes place, value and
   last year on one line, the label with its Belege underneath. */
@media (max-width: 639px) {
  .form-sheet thead {
    display: none;
  }

  .form-sheet tr {
    display: grid;
    grid-template-columns: 1fr auto auto;
    column-gap: var(--space-2);
    padding: var(--space-1) 0;
    border-bottom: 1px solid var(--p-content-border-color);
  }

  .form-sheet td {
    border-bottom: 0;
    padding: 0;
  }

  .form-sheet .place {
    white-space: normal;
  }

  .form-sheet .label {
    grid-column: 1 / -1;
    grid-row: 2;
  }

  .form-sheet .prev::before {
    content: attr(data-year) ': ';
  }
}
</style>
