<script setup lang="ts">
/**
 * A farm, its fixed assets and its parcels as the user's documents name them
 * (steuer-landwirtschaft, "Proposals from documents"). Nothing is entered
 * before "Übernehmen"; "Nicht mehr vorschlagen" is remembered at once. Opened
 * on Finanzen › Betriebe while there is no farm, and on a farm's page.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Button from 'primevue/button'
import Checkbox from 'primevue/checkbox'
import DatePicker from 'primevue/datepicker'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import Select from 'primevue/select'
import DocumentPreviewDialog from '../documents/DocumentPreviewDialog.vue'
import {
  dismissBusinessProposal, getBusinessProposals, readBusinessDocuments, takeBusinessProposals,
  type BusinessAssetProposal, type BusinessParcelProposal, type BusinessProposalSource, type BusinessProposalsResponse,
} from '../../api/documents'
import { assetKindLabel, FISCAL_YEAR_OPTIONS, parcelUsageLabel } from '../../utils/businessLabels'
import { parseLocalDate, toLocalIsoDate } from '../../utils/dateFormat'

const props = defineProps<{
  visible: boolean
  /** The farm the proposals go to; null while there is none. */
  businessId: number | null
}>()
const emit = defineEmits<{ close: []; taken: [businessId: number] }>()

interface Choice {
  take: boolean
  date: Date | null
  cost: number | null
  gemarkung: string
}

const data = ref<BusinessProposalsResponse | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const choices = ref<Record<string, Choice>>({})
const farmName = ref('')
const farmYear = ref(7)
const farmTouched = ref(false)
const previewId = ref<number | null>(null)

const POLL_MS = 5000
let timer: ReturnType<typeof setTimeout> | undefined
function stopPolling() {
  clearTimeout(timer)
  timer = undefined
}
onBeforeUnmount(stopPolling)

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback)

/** Counts openings, so an answer to a closed dialog is dropped. */
let round = 0
async function load(first = false) {
  const mine = round
  if (first) loading.value = true
  stopPolling()
  try {
    if (first) await readBusinessDocuments()
    const res = await getBusinessProposals(props.businessId)
    if (mine !== round) return
    data.value = res
    error.value = null
    // What the user already ticked or typed stays while more documents arrive.
    const next: Record<string, Choice> = {}
    for (const p of [...res.assets, ...res.parcels]) next[p.key] = choices.value[p.key] ?? { take: p.sure, date: null, cost: null, gemarkung: '' }
    choices.value = next
    if (res.farm && !farmTouched.value) {
      farmName.value = res.farm.name
      farmYear.value = res.farm.fiscal_year_start
    }
  } catch (e: unknown) {
    if (mine === round) error.value = message(e, 'Vorschläge konnten nicht geladen werden')
  } finally {
    if (mine === round) {
      loading.value = false
      if (data.value && data.value.pending > 0 && !error.value && !saving.value) timer = setTimeout(() => void load(), POLL_MS)
    }
  }
}

watch(() => props.visible, (open) => {
  round++
  stopPolling()
  if (!open) return
  data.value = null
  choices.value = {}
  error.value = null
  farmTouched.value = false
  void load(true)
}, { immediate: true })

const eur = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })
const num = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })
const money = (cents: number) => eur.format(cents / 100)
const day = (iso: string) => parseLocalDate(iso).toLocaleDateString('de-DE')

function assetFacts(a: BusinessAssetProposal): string {
  return [
    assetKindLabel(a.kind),
    a.acquisition_date ? `angeschafft ${day(a.acquisition_date)}` : 'Anschaffungsdatum fehlt',
    a.cost_cents !== null ? `${money(a.cost_cents)}${a.cost_derived ? ' (berechnet)' : ''}` : 'Anschaffungskosten fehlen',
    a.rate_bp !== null && `AfA ${num.format(a.rate_bp / 100)} %`,
    a.disposal_date && `abgegangen ${day(a.disposal_date)}`,
  ].filter(Boolean).join(' · ')
}
function parcelName(p: BusinessParcelProposal): string {
  return [p.gemarkung ?? 'Gemarkung fehlt', p.parcel_id === null && p.flur && `Flur ${p.flur}`, `Flst. ${p.flurstueck}`].filter(Boolean).join(', ')
}
function parcelFacts(p: BusinessParcelProposal): string {
  const facts = [
    p.parcel_id !== null && p.flur && `Flur ${p.flur}`,
    p.usage && parcelUsageLabel(p.usage),
    p.area_m2 !== null && `${num.format(p.area_m2)} m²`,
    p.lessee && `Pächter ${p.lessee}`,
    p.lease_from && `ab ${day(p.lease_from)}`,
    p.lease_to && `bis ${day(p.lease_to)}`,
    p.annual_rent_cents !== null && `${money(p.annual_rent_cents)} im Jahr`,
    p.value_cents !== null && `Wert ${money(p.value_cents)}${p.acquisition_date ? `, angeschafft ${day(p.acquisition_date)}` : ''}`,
  ].filter(Boolean).join(' · ')
  return p.parcel_id === null ? facts : `Schon eingetragen, wird ergänzt: ${facts}`
}

/** A register prints no Gemarkung for dozens of parcels: one entry for all of them. */
const sharedGemarkung = ref('')
const withoutGemarkung = computed(() => (data.value?.parcels ?? []).filter((p) => p.gemarkung === null))
function applyGemarkung() {
  const name = sharedGemarkung.value.trim()
  if (!name) return
  for (const p of withoutGemarkung.value) {
    const c = choices.value[p.key]!
    c.take = true
    if (!c.gemarkung.trim()) c.gemarkung = name
  }
}

const isEmpty = computed(() => !!data.value && !data.value.farm && !data.value.assets.length && !data.value.parcels.length)

const chosenAssets = computed(() => (data.value?.assets ?? []).filter((a) => choices.value[a.key]?.take))
const chosenParcels = computed(() => (data.value?.parcels ?? []).filter((p) => choices.value[p.key]?.take))
const count = computed(() => chosenAssets.value.length + chosenParcels.value.length)
const incomplete = computed(() => [
  ...chosenAssets.value.filter((a) => {
    const c = choices.value[a.key]!
    return (a.acquisition_date === null && !c.date) || (a.cost_cents === null && !c.cost)
  }).map((a) => a.name),
  ...chosenParcels.value.filter((p) => p.gemarkung === null && !choices.value[p.key]!.gemarkung.trim()).map(parcelName),
])
const canSave = computed(() => !incomplete.value.length && (data.value?.farm ? !!farmName.value.trim() : count.value > 0))
const saveLabel = computed(() => (data.value?.farm ? (count.value ? `Betrieb mit ${count.value} ${count.value === 1 ? 'Eintrag' : 'Einträgen'} anlegen` : 'Betrieb anlegen') : count.value ? `${count.value} übernehmen` : 'Übernehmen'))

async function save() {
  stopPolling()
  saving.value = true
  error.value = null
  try {
    const res = await takeBusinessProposals({
      business_id: props.businessId,
      ...(data.value?.farm ? { name: farmName.value.trim(), fiscal_year_start: farmYear.value } : {}),
      assets: chosenAssets.value.map((a) => {
        const c = choices.value[a.key]!
        return {
          key: a.key,
          ...(a.acquisition_date === null && c.date ? { acquisition_date: toLocalIsoDate(c.date) } : {}),
          ...(a.cost_cents === null && c.cost ? { cost_cents: Math.round(c.cost * 100) } : {}),
        }
      }),
      parcels: chosenParcels.value.map((p) => ({ key: p.key, ...(p.gemarkung === null ? { gemarkung: choices.value[p.key]!.gemarkung.trim() } : {}) })),
    })
    emit('taken', res.business_id)
  } catch (e: unknown) {
    const text = message(e, 'Übernehmen fehlgeschlagen')
    saving.value = false
    // Another document may have been read since: show the proposals as they are now.
    await load()
    error.value = text
  } finally {
    saving.value = false
  }
}

async function dismiss(kind: 'asset' | 'parcel', key: string) {
  try {
    await dismissBusinessProposal(kind, key)
    await load()
  } catch (e: unknown) {
    error.value = message(e, 'Das konnte nicht gemerkt werden')
  }
}

const MAX_SOURCES = 4
const shown = (s: readonly BusinessProposalSource[]) => s.slice(0, MAX_SOURCES)
</script>

<template>
  <Dialog :visible="visible" modal class="dialog-lg" header="Aus Dokumenten übernehmen" @update:visible="(v: boolean) => { if (!v) emit('close') }">
    <div class="proposals">
      <Message v-if="error" severity="error" size="small" :closable="false">{{ error }}</Message>
      <p v-if="loading" class="hint" role="status">Suche in Anlagenverzeichnissen, Pachtverträgen und Grundstücksunterlagen …</p>
      <p v-else-if="data && data.pending > 0" class="hint" role="status">
        <i class="pi pi-spin pi-spinner" aria-hidden="true" />
        {{ data.pending === 1 ? 'Ein Dokument wird noch gelesen.' : `${data.pending} Dokumente werden noch gelesen.` }}
        Neue Vorschläge erscheinen hier von selbst. Du kannst den Dialog schließen und später weitermachen.
      </p>
      <p v-if="!loading && isEmpty && data?.pending === 0" class="hint">
        Keine neuen Vorschläge. Gelesen werden Anlagenverzeichnisse (auch Anlage AVEÜR und Einnahmenüberschussrechnungen), Pachtverträge, Grundbuchauszüge und
        andere Unterlagen mit Flurstücken sowie Rechnungen für Maschinen aus der Kategorie „Landwirtschaft“.
        Was schon eingetragen ist, wird nicht noch einmal vorgeschlagen.
      </p>

      <template v-if="data">
        <section v-if="data.farm" class="group">
          <h3>Betrieb</h3>
          <p class="hint">
            {{ data.farm.document_count === 1 ? 'Ein Dokument spricht' : `${data.farm.document_count} Dokumente sprechen` }} für einen land- und forstwirtschaftlichen Betrieb:
          </p>
          <span class="sources">
            <button v-for="s in shown(data.farm.sources)" :key="s.document_id" type="button" class="source" @click="previewId = s.document_id">
              <i class="pi pi-file" aria-hidden="true" /> {{ s.title }}
            </button>
          </span>
          <div class="farm-fields">
            <div class="field">
              <label for="farm-name">Name</label>
              <InputText id="farm-name" v-model="farmName" @update:model-value="farmTouched = true" />
            </div>
            <div class="field">
              <label for="farm-year">Wirtschaftsjahr</label>
              <Select v-model="farmYear" input-id="farm-year" :options="FISCAL_YEAR_OPTIONS" option-label="label" option-value="value" @update:model-value="farmTouched = true" />
              <span class="hint">{{ data.farm.year_source ? `Laut „${data.farm.year_source.title}“` : 'Kein Dokument nennt es, das ist der gesetzliche Normalfall.' }}</span>
            </div>
          </div>
        </section>

        <section v-if="data.assets.length" class="group">
          <h3>Anlagegüter</h3>
          <div v-for="a in data.assets" :key="a.key" class="row">
            <Checkbox v-model="choices[a.key]!.take" :input-id="`take-${a.key}`" binary />
            <div class="row-body">
              <label :for="`take-${a.key}`" class="name">{{ a.name }}</label>
              <span class="facts">{{ assetFacts(a) }}</span>
              <div v-if="choices[a.key]!.take && (a.acquisition_date === null || a.cost_cents === null)" class="missing">
                <div v-if="a.acquisition_date === null" class="field">
                  <label :for="`date-${a.key}`">Anschaffungsdatum (steht in keinem Dokument)</label>
                  <DatePicker v-model="choices[a.key]!.date" :input-id="`date-${a.key}`" date-format="dd.mm.yy" show-icon />
                </div>
                <div v-if="a.cost_cents === null" class="field">
                  <label :for="`cost-${a.key}`">Anschaffungskosten (stehen in keinem Dokument)</label>
                  <InputNumber v-model="choices[a.key]!.cost" :input-id="`cost-${a.key}`" mode="currency" currency="EUR" locale="de-DE" :min="0" />
                </div>
              </div>
              <span v-for="n in a.notes" :key="n" class="hint">{{ n }}</span>
              <span class="sources">
                <button v-for="s in shown(a.sources)" :key="s.document_id" type="button" class="source" @click="previewId = s.document_id">
                  <i class="pi pi-file" aria-hidden="true" /> {{ s.title }}
                </button>
                <span v-if="a.sources.length > MAX_SOURCES" class="hint">und {{ a.sources.length - MAX_SOURCES }} weitere</span>
              </span>
            </div>
            <Button v-tooltip.left="'Nicht mehr vorschlagen'" icon="pi pi-times" text rounded size="small" severity="secondary" :aria-label="`${a.name} nicht mehr vorschlagen`" @click="dismiss('asset', a.key)" />
          </div>
        </section>

        <section v-if="data.parcels.length" class="group">
          <h3>Flächen</h3>
          <form v-if="withoutGemarkung.length > 1" class="missing shared" @submit.prevent="applyGemarkung">
            <div class="field">
              <label for="gemarkung-alle">Gemarkung für {{ withoutGemarkung.length }} Flächen ohne Angabe</label>
              <InputText id="gemarkung-alle" v-model="sharedGemarkung" />
            </div>
            <Button type="submit" label="Eintragen und auswählen" size="small" outlined :disabled="!sharedGemarkung.trim()" />
          </form>
          <div v-for="p in data.parcels" :key="p.key" class="row">
            <Checkbox v-model="choices[p.key]!.take" :input-id="`take-${p.key}`" binary />
            <div class="row-body">
              <label :for="`take-${p.key}`" class="name">{{ parcelName(p) }}</label>
              <span class="facts">{{ parcelFacts(p) }}</span>
              <div v-if="choices[p.key]!.take && p.gemarkung === null" class="missing">
                <div class="field">
                  <label :for="`gemarkung-${p.key}`">Gemarkung (steht in keinem Dokument)</label>
                  <InputText :id="`gemarkung-${p.key}`" v-model="choices[p.key]!.gemarkung" />
                </div>
              </div>
              <span v-for="n in p.notes" :key="n" class="hint">{{ n }}</span>
              <span class="sources">
                <button v-for="s in shown(p.sources)" :key="s.document_id" type="button" class="source" @click="previewId = s.document_id">
                  <i class="pi pi-file" aria-hidden="true" /> {{ s.title }}
                </button>
                <span v-if="p.sources.length > MAX_SOURCES" class="hint">und {{ p.sources.length - MAX_SOURCES }} weitere</span>
              </span>
            </div>
            <Button v-tooltip.left="'Nicht mehr vorschlagen'" icon="pi pi-times" text rounded size="small" severity="secondary" :aria-label="`${parcelName(p)} nicht mehr vorschlagen`" @click="dismiss('parcel', p.key)" />
          </div>
        </section>

        <Message v-for="n in data.notes" :key="n" severity="info" size="small" :closable="false">{{ n }}</Message>
      </template>
    </div>

    <template #footer>
      <div class="foot">
        <p v-if="incomplete.length" class="foot-hint" role="status">Es fehlen noch Angaben zu: {{ incomplete.join(', ') }}.</p>
        <div class="foot-buttons">
          <Button label="Schließen" text @click="emit('close')" />
          <Button v-if="data && !isEmpty" :label="saveLabel" icon="pi pi-check" :loading="saving" :disabled="!canSave" @click="save" />
        </div>
      </div>
    </template>
  </Dialog>
  <DocumentPreviewDialog :document-id="previewId" @close="previewId = null" />
</template>

<style scoped>
.proposals {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.proposals p {
  margin: 0;
}
.group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
}
.group h3 {
  margin: 0;
  font-size: var(--text-base);
  font-weight: 600;
}
.row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--p-content-border-color);
}
.row-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.facts {
  overflow-wrap: anywhere;
}
.farm-fields,
.missing {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: var(--space-3);
}
.shared {
  align-items: end;
  justify-items: start;
}
.shared .field {
  width: 100%;
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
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
.foot {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
}
.foot-hint {
  margin: 0;
  font-size: var(--text-sm);
}
.foot-buttons {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
