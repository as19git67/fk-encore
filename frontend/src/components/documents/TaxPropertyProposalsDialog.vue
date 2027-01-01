<script setup lang="ts">
/**
 * What old tax returns and contracts say about a rented property, field by
 * field with the documents behind it (steuer-vermietung, stage 4). No detail
 * is stored before "Übernehmen"; which address and which documents are this
 * property's is remembered at once, so it is asked only once. Opened on Finanzen › Steuer › Vermietete
 * Objekte and at the end of "Noch offen" on the tax page.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import Message from 'primevue/message'
import RadioButton from 'primevue/radiobutton'
import DocumentPreviewDialog from './DocumentPreviewDialog.vue'
import {
  answerPropertyProposals, assignTaxProperty, getPropertyProposals, pickPropertyAddress, readPropertyDocuments,
  type PropertyProposal, type PropertyProposals, type PropertyProposalsResponse,
} from '../../api/documents'
import { choicesOf, firstAnswer, PROPOSAL_LABEL, proposalValue, type Answer } from '../../utils/propertyProposals'

const props = defineProps<{
  propertyId: number | null
  /** Look for documents not read yet when opening. */
  read?: boolean
  /** Properties still to come in a walk. */
  remaining?: number
}>()
const emit = defineEmits<{ close: []; saved: [] }>()

const entry = ref<PropertyProposals | null>(null)
const pending = ref(0)
const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const answers = ref<Record<string, Answer>>({})
const previewId = ref<number | null>(null)

const POLL_MS = 5000
let timer: ReturnType<typeof setTimeout> | undefined
function stopPolling() {
  clearTimeout(timer)
  timer = undefined
}
onBeforeUnmount(stopPolling)

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback)

async function load(first = false, request: () => Promise<PropertyProposalsResponse> = getPropertyProposals) {
  const id = props.propertyId
  if (id === null) return
  if (first) loading.value = true
  try {
    if (first && props.read) await readPropertyDocuments()
    const res = await request()
    if (id !== props.propertyId) return
    error.value = null
    entry.value = res.properties.find((p) => p.property_id === id) ?? null
    pending.value = res.pending
    // A field the user already answered keeps the answer while more documents arrive.
    const next: Record<string, Answer> = {}
    for (const p of entry.value?.proposals ?? []) {
      const before = touched.value.has(p.field) ? answers.value[p.field] : undefined
      const still = before && (before.kind !== 'take' || p.options.some((o) => o.value === before.value))
      next[p.field] = still ? before : firstAnswer(p)
    }
    answers.value = next
  } catch (e: unknown) {
    error.value = message(e, 'Vorschläge konnten nicht geladen werden')
  } finally {
    if (id === props.propertyId) {
      loading.value = false
      stopPolling()
      if (pending.value > 0 && !error.value) timer = setTimeout(() => void load(), POLL_MS)
    }
  }
}

const touched = ref(new Set<string>())
watch(() => props.propertyId, (id) => {
  stopPolling()
  entry.value = null
  pending.value = 0
  error.value = null
  answers.value = {}
  touched.value = new Set()
  if (id !== null) void load(true)
}, { immediate: true })

// A poll that is under way must not bring back the state before the answer.
const settling = ref(false)
async function settle(change: (id: number) => Promise<PropertyProposalsResponse>) {
  const id = props.propertyId
  if (id === null || settling.value) return
  stopPolling()
  settling.value = true
  await load(false, () => change(id))
  settling.value = false
}
const chooseAddress = (street: string | null) => settle((id) => pickPropertyAddress(id, street))
const takeDocument = (documentId: number) => settle(async (id) => {
  await assignTaxProperty(documentId, id)
  return getPropertyProposals()
})

/** Radio values are strings: `take:<value>` or `none`. */
const radio = (p: PropertyProposal): string => {
  const a = answers.value[p.field]
  return a?.kind === 'take' ? `take:${a.value}` : a?.kind ?? 'open'
}
function setRadio(p: PropertyProposal, v: string) {
  touched.value.add(p.field)
  answers.value[p.field] = v === 'none' ? { kind: 'none' } : { kind: 'take', value: v.slice('take:'.length) }
}

const choices = computed(() => choicesOf(entry.value?.proposals ?? [], answers.value))
const canSave = computed(() => choices.value.accept.length + choices.value.dismiss.length > 0)
const saveLabel = computed(() => (!props.remaining ? 'Übernehmen' : canSave.value ? 'Übernehmen und weiter' : 'Weiter'))
/** Fields without an answer: they stay empty, which must not happen unnoticed. */
const unanswered = computed(() =>
  (entry.value?.proposals ?? []).filter((p) => (answers.value[p.field]?.kind ?? 'open') === 'open').map((p) => PROPOSAL_LABEL[p.field]))
const nothing = computed(() => !!entry.value && !entry.value.proposals.length && !entry.value.addresses.length)

async function save() {
  if (props.propertyId === null) return
  // Nothing chosen in a walk: on to the next property.
  if (!canSave.value) return emit('saved')
  saving.value = true
  error.value = null
  try {
    await answerPropertyProposals(props.propertyId, choices.value.accept, choices.value.dismiss)
    emit('saved')
  } catch (e: unknown) {
    error.value = message(e, 'Speichern fehlgeschlagen')
  } finally {
    saving.value = false
  }
}

const sourceText = (s: { title: string; tax_year: number | null }) =>
  s.tax_year !== null && !s.title.includes(String(s.tax_year)) ? `${s.title} (${s.tax_year})` : s.title
</script>

<template>
  <Dialog
    :visible="propertyId !== null"
    modal
    class="dialog-md"
    :header="entry ? `Aus Belegen: ${entry.name}` : 'Aus Belegen'"
    @update:visible="(v: boolean) => { if (!v) emit('close') }"
  >
    <div class="proposals">
      <Message v-if="error" severity="error" size="small" :closable="false">{{ error }}</Message>
      <p v-if="loading" class="hint" role="status">Suche in Steuererklärungen und Verträgen …</p>
      <p v-else-if="pending > 0" class="hint" role="status">
        <i class="pi pi-spin pi-spinner" aria-hidden="true" />
        {{ pending === 1 ? 'Ein Dokument wird noch gelesen.' : `${pending} Dokumente werden noch gelesen.` }}
        Das läuft im Hintergrund weiter, neue Vorschläge erscheinen hier von selbst.
        Du musst nicht warten: Mit „Schließen“ kannst du später weitermachen.
        <template v-if="canSave">Deine Auswahl wird nur mit „{{ saveLabel }}“ gespeichert.</template>
      </p>
      <p v-if="!loading && nothing && pending === 0" class="hint">
        Keine neuen Vorschläge. Gelesen werden frühere Steuererklärungen mit Anlage V, Kaufverträge, Mietverträge und
        Gebäudeversicherungen aus „Kapitalanlage Immobilie“ und jedes Dokument, das die Straße des Objekts und ein
        Baujahr oder einen Gebäudewert nennt. Bereits ausgefüllte Felder bleiben, wie sie sind.
      </p>

      <template v-if="entry">
        <fieldset v-if="entry.addresses.length" class="field-group">
          <legend>Welche Adresse hat dieses Objekt?</legend>
          <p class="hint">Deine Wahl wird sofort gemerkt. Danach kommen die Vorschläge aus diesen Dokumenten.</p>
          <div v-for="(a, i) in entry.addresses" :key="a.street" class="option">
            <RadioButton :input-id="`addr-${i}`" name="address" :value="a.street" :model-value="null" :disabled="settling" @update:model-value="chooseAddress(a.street)" />
            <label :for="`addr-${i}`">
              {{ [a.street, a.postal_city].filter(Boolean).join(', ') }}
              <span class="hint">{{ a.documents === 1 ? '1 Dokument' : `${a.documents} Dokumente` }}</span>
            </label>
          </div>
          <div class="option">
            <RadioButton input-id="addr-none" name="address" value="" :model-value="null" :disabled="settling" @update:model-value="chooseAddress('')" />
            <label for="addr-none" class="hint">Keine davon</label>
          </div>
        </fieldset>
        <p v-else-if="entry.picked_address !== null" class="hint picked">
          {{ entry.picked_address ? `Adresse in den Dokumenten: ${entry.picked_address}` : 'Keine der Adressen in den Dokumenten gehört zu diesem Objekt.' }}
          <Button label="Ändern" text size="small" :disabled="settling" @click="chooseAddress(null)" />
        </p>

        <fieldset v-for="p in entry.proposals" :key="p.field" class="field-group" :class="{ open: radio(p) === 'open' }">
          <legend>{{ PROPOSAL_LABEL[p.field] }}</legend>
          <p v-if="p.suggested === null && p.options.length > 1" class="hint">{{ p.field === 'booking_tags' ? 'Mehrere Tags passen.' : 'Die Dokumente nennen Verschiedenes.' }} Bitte wähle.</p>
          <div v-for="(o, i) in p.options" :key="o.value" class="option">
            <RadioButton
              :input-id="`${p.field}-${i}`"
              :name="p.field"
              :value="`take:${o.value}`"
              :model-value="radio(p)"
              @update:model-value="(v: string) => setRadio(p, v)"
            />
            <div class="option-body">
              <label :for="`${p.field}-${i}`" class="value">{{ proposalValue(p.field, o.value) }}</label>
              <span v-if="o.note" class="hint">{{ o.note }}</span>
              <span v-if="o.sources.length" class="sources">
                <button v-for="s in o.sources.slice(0, 4)" :key="s.document_id" type="button" class="source" @click="previewId = s.document_id">
                  <i class="pi pi-file" aria-hidden="true" /> {{ sourceText(s) }}
                </button>
                <span v-if="o.sources.length > 4" class="hint">und {{ o.sources.length - 4 }} weitere</span>
              </span>
            </div>
          </div>
          <div class="option">
            <RadioButton :input-id="`${p.field}-none`" :name="p.field" value="none" :model-value="radio(p)" @update:model-value="setRadio(p, 'none')" />
            <label :for="`${p.field}-none`" class="hint">Nicht übernehmen</label>
          </div>
          <p v-if="p.field === 'building_cost_cents'" class="hint">
            Hat das Finanzamt die AfA geändert, steht das nur im Steuerbescheid. Vergleiche im Zweifel dort.
          </p>
        </fieldset>

        <section v-if="!loading && !entry.addresses.length && pending === 0 && entry.gaps.length" class="field-group">
          <h3>Nicht gefunden</h3>
          <p class="hint">{{ entry.read ? `Gelesen zu diesem Objekt: ${entry.read}.` : 'Zu diesem Objekt wurde kein passendes Dokument gefunden.' }}</p>
          <dl class="gaps">
            <template v-for="g in entry.gaps" :key="g.field">
              <dt>{{ PROPOSAL_LABEL[g.field] }}</dt>
              <dd class="hint">{{ g.reason }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="!loading && entry.unassigned.length" class="field-group">
          <h3>Gehört das zu diesem Objekt?</h3>
          <p class="hint">In diesen Dokumenten war keine Adresse lesbar, deshalb zählen sie noch nicht mit.</p>
          <div v-for="d in entry.unassigned" :key="d.document_id" class="loose">
            <button type="button" class="source" @click="previewId = d.document_id">
              <i class="pi pi-file" aria-hidden="true" /> {{ sourceText(d) }}
            </button>
            <Button label="Gehört dazu" size="small" outlined :disabled="settling" :aria-label="`${sourceText(d)} gehört zu diesem Objekt`" @click="takeDocument(d.document_id)" />
          </div>
        </section>

        <Message v-for="n in entry.notes" :key="n" severity="info" size="small" :closable="false">{{ n }}</Message>
      </template>
    </div>

    <template #footer>
      <div class="foot">
        <p v-if="!loading && unanswered.length" class="unanswered" role="status">
          <i class="pi pi-exclamation-triangle" aria-hidden="true" />
          Noch nicht gewählt: {{ unanswered.join(', ') }}. Ohne Auswahl bleibt das leer.
        </p>
        <div class="foot-buttons">
          <Button label="Schließen" text @click="emit('close')" />
          <Button
            v-if="entry?.proposals.length || remaining"
            :label="saveLabel"
            :loading="saving"
            :disabled="!canSave && !remaining"
            @click="save"
          />
        </div>
      </div>
    </template>
  </Dialog>
  <DocumentPreviewDialog :document-id="previewId" @close="previewId = null" />
</template>

<style scoped>
.foot {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
}
.foot-buttons {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
.unanswered {
  padding-top: var(--space-2);
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-color);
}
.unanswered .pi {
  color: var(--p-message-warn-color, var(--p-primary-color));
}
.field-group.open {
  border-color: var(--p-message-warn-border-color, var(--p-primary-color));
}
.proposals {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.proposals p {
  margin: 0;
}
.field-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
}
.field-group legend {
  padding: 0 var(--space-1);
  font-weight: 600;
}
.field-group h3 {
  margin: 0;
  font-size: var(--text-base);
  font-weight: 600;
}
.picked {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
}
.gaps {
  display: grid;
  gap: var(--space-1);
  margin: 0;
}
.gaps dd {
  margin: 0 0 var(--space-2);
}
.loose {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.loose .p-button {
  flex-shrink: 0;
}
.option {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  min-width: 0;
}
.option-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.value {
  overflow-wrap: anywhere;
}
.hint {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.sources {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
}
.source {
  padding: 0;
  border: 0;
  background: none;
  color: var(--p-primary-color);
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.source:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
</style>
