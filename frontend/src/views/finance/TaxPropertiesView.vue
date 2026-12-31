<script setup lang="ts">
/**
 * Finanzen › Steuer › Vermietete Objekte (documentation/plans/steuer-vermietung.md,
 * stages 2 and 3): one Anlage V per property. What the Belege cannot give is
 * entered here: the address (Zeilen 4/5), the building's cost with purchase
 * date and year of completion for the AfA (Zeile 33), the tags of the incoming
 * rent bookings with the lease's monthly split (Zeilen 13/20), and whether it
 * is let to relatives (Zeilen 19/22).
 */
import { computed, onMounted, ref } from 'vue'
import Button from 'primevue/button'
import Checkbox from 'primevue/checkbox'
import DatePicker from 'primevue/datepicker'
import Dialog from 'primevue/dialog'
import InputNumber from 'primevue/inputnumber'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import PageLayout from '../../components/layout/PageLayout.vue'
import EmptyState from '../../components/layout/EmptyState.vue'
import PageSkeleton from '../../components/layout/PageSkeleton.vue'
import ErrorBanner from '../../components/layout/ErrorBanner.vue'
import TaxPropertyProposalsDialog from '../../components/documents/TaxPropertyProposalsDialog.vue'
import TagAutoComplete from '../../components/finance/TagAutoComplete.vue'
import { useConfirmAsync } from '../../composables/useConfirmAsync'
import { useAuthStore } from '../../stores/auth'
import { useTagsStore } from '../../stores/finance/tags'
import { tagText } from '../../utils/propertyProposals'
import { formatCurrency } from '../../utils/financeFormat'
import { parseLocalDate, toLocalIsoDate } from '../../utils/dateFormat'
import {
  createTaxProperty, deleteTaxProperty, getTaxProperties, updateTaxProperty,
  type TaxProperty,
} from '../../api/documents'

const authStore = useAuthStore()
const askConfirm = useConfirmAsync()
const canEdit = computed(() => authStore.hasPermission('documents.edit'))

const properties = ref<TaxProperty[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)

function fail(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback
}

async function load() {
  error.value = null
  try {
    properties.value = (await getTaxProperties()).properties
  } catch (e: unknown) {
    error.value = fail(e, 'Objekte konnten nicht geladen werden')
  } finally {
    loaded.value = true
  }
}
onMounted(load)
// Suggestions for the tag field; without them a tag can still be typed.
const tagsStore = useTagsStore()
onMounted(() => {
  if (authStore.hasPermission('finance.view') && !tagsStore.items.length) tagsStore.refresh('all').catch(() => {})
})

/** The property whose proposals from old returns and contracts are open. */
const proposing = ref<number | null>(null)
async function proposalsSaved() {
  proposing.value = null
  await load()
}

const money = (cents: number | null) => (cents === null ? '–' : formatCurrency(cents / 100))

/** The rate of § 7 Abs. 4 EStG, as the server takes it. */
function lawRate(year: number | null): number | null {
  if (year === null) return null
  if (year < 1925) return 2.5
  if (year >= 2023) return 3
  return 2
}

function builtText(p: TaxProperty): string {
  const built = p.completed_year === null ? 'Baujahr fehlt' : `Baujahr ${p.completed_year}`
  return p.acquired_on ? `${built} · angeschafft am ${parseLocalDate(p.acquired_on).toLocaleDateString('de-DE')}` : built
}

function afaText(p: TaxProperty): string {
  const rate = p.afa_rate_bp !== null ? p.afa_rate_bp / 100 : lawRate(p.completed_year)
  const missing: string[] = []
  if (p.building_cost_cents === null) missing.push('Gebäudewert')
  if (!p.acquired_on) missing.push('Anschaffungsdatum')
  if (rate === null) missing.push('Baujahr')
  if (missing.length) return `AfA: ${missing.join(', ')} fehlt`
  const yearly = Math.round((p.building_cost_cents! * rate!) / 100)
  return `AfA ${rate!.toLocaleString('de-DE')} % von ${money(p.building_cost_cents)} = ${money(yearly)} im Jahr`
}

function rentText(p: TaxProperty): string {
  if (!p.booking_tags.length) return 'Miete nur aus Belegen (kein Tag für Buchungen)'
  const split = p.rent_cold_cents && p.rent_utilities_cents
    ? `, aufgeteilt ${money(p.rent_cold_cents)} Kaltmiete + ${money(p.rent_utilities_cents)} Nebenkosten`
    : ', ohne Aufteilung in Kaltmiete und Nebenkosten'
  return `Miete aus Buchungen mit ${p.booking_tags.length === 1 ? 'dem Tag' : 'allen Tags'} ${tagText(p.booking_tags)}${split}`
}

// ── Dialog ───────────────────────────────────────────────────────────────

interface PropertyForm {
  name: string
  street: string
  postal_city: string
  acquired_on: Date | null
  completed_year: number | null
  building_cost: number | null
  own_rate: number | null
  booking_tags: string[]
  rent_cold: number | null
  rent_utilities: number | null
  relatives: boolean
}

const dialogVisible = ref(false)
const editing = ref<TaxProperty | null>(null)
const saving = ref(false)
const dialogError = ref<string | null>(null)
const form = ref<PropertyForm>(emptyForm())

function emptyForm(): PropertyForm {
  return {
    name: '', street: '', postal_city: '', acquired_on: null, completed_year: null, building_cost: null,
    own_rate: null, booking_tags: [], rent_cold: null, rent_utilities: null, relatives: false,
  }
}

const euros = (cents: number | null) => (cents === null ? null : cents / 100)
const cents = (euro: number | null) => (euro === null ? null : Math.round(euro * 100))

function openCreate() {
  editing.value = null
  form.value = emptyForm()
  dialogError.value = null
  dialogVisible.value = true
}

function openEdit(p: TaxProperty) {
  editing.value = p
  form.value = {
    name: p.name,
    street: p.street ?? '',
    postal_city: p.postal_city ?? '',
    acquired_on: p.acquired_on ? parseLocalDate(p.acquired_on) : null,
    completed_year: p.completed_year,
    building_cost: euros(p.building_cost_cents),
    own_rate: p.afa_rate_bp === null ? null : p.afa_rate_bp / 100,
    booking_tags: [...p.booking_tags],
    rent_cold: euros(p.rent_cold_cents),
    rent_utilities: euros(p.rent_utilities_cents),
    relatives: p.relatives,
  }
  dialogError.value = null
  dialogVisible.value = true
}

const formRate = computed(() => form.value.own_rate ?? lawRate(form.value.completed_year))

async function save() {
  saving.value = true
  dialogError.value = null
  try {
    const f = form.value
    const id = editing.value?.id ?? (await createTaxProperty(f.name)).id
    await updateTaxProperty(id, {
      name: f.name,
      street: f.street || null,
      postal_city: f.postal_city || null,
      acquired_on: f.acquired_on ? toLocalIsoDate(f.acquired_on) : null,
      completed_year: f.completed_year,
      building_cost_cents: cents(f.building_cost),
      afa_rate_bp: f.own_rate === null ? null : Math.round(f.own_rate * 100),
      booking_tags: f.booking_tags,
      rent_cold_cents: cents(f.rent_cold),
      rent_utilities_cents: cents(f.rent_utilities),
      relatives: f.relatives,
    })
    dialogVisible.value = false
    await load()
  } catch (e: unknown) {
    dialogError.value = fail(e, 'Speichern fehlgeschlagen')
  } finally {
    saving.value = false
  }
}

async function remove(p: TaxProperty) {
  const ok = await askConfirm({
    header: 'Objekt löschen',
    message: `„${p.name}“ löschen? ${p.documents === 1 ? 'Der zugeordnete Beleg verliert seine Zuordnung.' : p.documents ? `Die ${p.documents} zugeordneten Belege verlieren ihre Zuordnung.` : ''}`,
    acceptLabel: 'Löschen',
    danger: true,
  })
  if (!ok) return
  try {
    properties.value = (await deleteTaxProperty(p.id)).properties
    dialogVisible.value = false
  } catch (e: unknown) {
    dialogError.value = fail(e, 'Löschen fehlgeschlagen')
  }
}
</script>

<template>
  <PageLayout
    title="Vermietete Objekte"
    hint="Je Objekt eine Anlage V: Adresse, AfA des Gebäudes und die Miete aus den Buchungen, wo keine Abrechnung der Mietverwaltung kommt."
    :ready="loaded"
  >
    <template #actions>
      <Button v-if="canEdit" label="Neues Objekt" icon="pi pi-plus" size="small" @click="openCreate" />
    </template>

    <template #notice>
      <ErrorBanner v-if="error" :message="error" closable @retry="load" @close="error = null" />
    </template>

    <PageSkeleton v-if="!loaded" variant="list" :count="2" />

    <EmptyState
      v-else-if="!properties.length"
      icon="pi pi-home"
      title="Noch kein vermietetes Objekt"
      message="Lege je vermieteter Wohnung oder je Haus ein Objekt an. Belege ordnest du im Beleg-Dialog zu."
    />

    <ul v-else class="props">
      <li v-for="p in properties" :key="p.id" class="prop">
        <div class="prop-head">
          <span class="prop-name">{{ p.name }}</span>
          <Button
            v-if="canEdit"
            icon="pi pi-pencil"
            text
            rounded
            size="small"
            :aria-label="`${p.name} bearbeiten`"
            @click="openEdit(p)"
          />
        </div>
        <span class="prop-sub">{{ [p.street, p.postal_city].filter(Boolean).join(', ') || 'Adresse fehlt' }}</span>
        <span class="prop-sub">{{ builtText(p) }}</span>
        <span class="prop-sub">{{ afaText(p) }}</span>
        <span class="prop-sub">{{ rentText(p) }}</span>
        <span v-if="p.relatives" class="prop-sub">An Angehörige vermietet (Zeilen 19 und 22)</span>
        <span class="prop-sub">{{ p.documents === 1 ? '1 Beleg zugeordnet' : `${p.documents} Belege zugeordnet` }}</span>
        <Button
          v-if="canEdit"
          label="Aus Belegen vorschlagen"
          icon="pi pi-sparkles"
          size="small"
          outlined
          class="prop-propose"
          @click="proposing = p.id"
        />
      </li>
    </ul>

    <TaxPropertyProposalsDialog :property-id="proposing" read @close="proposing = null" @saved="proposalsSaved" />

    <Dialog
      v-model:visible="dialogVisible"
      modal
      class="dialog-md"
      :header="editing ? 'Objekt bearbeiten' : 'Neues Objekt'"
    >
      <form class="form" @submit.prevent="save">
        <Message v-if="dialogError" severity="error" size="small" :closable="false">{{ dialogError }}</Message>

        <div class="field">
          <label for="prop-name">Name</label>
          <InputText id="prop-name" v-model="form.name" placeholder="z. B. Wohnung Beispielstraße" autofocus />
        </div>
        <div class="row">
          <div class="field">
            <label for="prop-street">Straße, Hausnummer</label>
            <InputText id="prop-street" v-model="form.street" />
          </div>
          <div class="field">
            <label for="prop-city">PLZ, Ort</label>
            <InputText id="prop-city" v-model="form.postal_city" />
          </div>
        </div>

        <fieldset class="group">
          <legend>AfA des Gebäudes (Zeile 33)</legend>
          <div class="row">
            <div class="field">
              <label for="prop-acquired">Angeschafft oder fertiggestellt am</label>
              <DatePicker id="prop-acquired" v-model="form.acquired_on" date-format="dd.mm.yy" show-icon />
            </div>
            <div class="field">
              <label for="prop-built">Baujahr</label>
              <InputNumber id="prop-built" v-model="form.completed_year" :use-grouping="false" :min="1000" :max="2100" />
            </div>
          </div>
          <div class="row">
            <div class="field">
              <label for="prop-cost">Anschaffungskosten des Gebäudes</label>
              <InputNumber id="prop-cost" v-model="form.building_cost" mode="currency" currency="EUR" locale="de-DE" :min="0" />
              <small class="hint">Ohne den Anteil für Grund und Boden, mit den anteiligen Nebenkosten des Kaufs.</small>
            </div>
            <div class="field">
              <label for="prop-rate">Eigener AfA-Satz</label>
              <InputNumber
                id="prop-rate"
                v-model="form.own_rate"
                suffix=" %"
                :min-fraction-digits="0"
                :max-fraction-digits="2"
                :min="0.01"
                :max="100"
                :placeholder="lawRate(form.completed_year) !== null ? `${lawRate(form.completed_year)!.toLocaleString('de-DE')} % laut Gesetz` : 'aus dem Baujahr'"
              />
              <small class="hint">Nur bei kürzerer Nutzungsdauer laut Gutachten.</small>
            </div>
          </div>
          <small v-if="formRate !== null && form.building_cost" class="hint">
            {{ formRate.toLocaleString('de-DE') }} % im Jahr = {{ money(Math.round(form.building_cost * formRate)) }}, im ersten Jahr anteilig ab dem Monat der Anschaffung.
          </small>
        </fieldset>

        <fieldset class="group">
          <legend>Miete aus den Buchungen (Zeilen 13 und 20)</legend>
          <div class="field">
            <label for="prop-tags">Tags der Mieteingänge</label>
            <TagAutoComplete v-model="form.booking_tags" input-id="prop-tags" placeholder="z. B. Miete" />
            <small class="hint">Gezählt werden nur Eingänge, die alle diese Tags tragen, solange keine Abrechnung der Mietverwaltung für das Jahr vorliegt.</small>
          </div>
          <div class="row">
            <div class="field">
              <label for="prop-cold">Kaltmiete im Monat</label>
              <InputNumber id="prop-cold" v-model="form.rent_cold" mode="currency" currency="EUR" locale="de-DE" :min="0" />
            </div>
            <div class="field">
              <label for="prop-util">Nebenkosten-Vorauszahlung im Monat</label>
              <InputNumber id="prop-util" v-model="form.rent_utilities" mode="currency" currency="EUR" locale="de-DE" :min="0" />
            </div>
          </div>
          <small class="hint">Mit beiden Beträgen aus dem Mietvertrag teilt die App jeden Eingang in Miete und Umlagen.</small>
        </fieldset>

        <div class="check">
          <Checkbox v-model="form.relatives" input-id="prop-relatives" binary />
          <label for="prop-relatives">An Angehörige vermietet</label>
        </div>

        <div class="footer">
          <Button
            v-if="editing"
            label="Löschen"
            icon="pi pi-trash"
            severity="danger"
            text
            @click="remove(editing)"
          />
          <span class="spacer" />
          <Button label="Abbrechen" text @click="dialogVisible = false" />
          <Button type="submit" label="Speichern" :loading="saving" :disabled="!form.name.trim()" />
        </div>
      </form>
    </Dialog>
  </PageLayout>
</template>

<style scoped>
.props {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
  gap: var(--space-2);
}
.prop {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
  background: var(--p-content-background);
}
.prop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.prop-name {
  font-size: var(--text-lg);
  font-weight: 600;
}
.prop-propose {
  align-self: flex-start;
  margin-top: var(--space-1);
}
.prop-sub,
.hint {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
.form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: var(--space-3);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 0.5rem;
}
.group legend {
  padding: 0 var(--space-1);
  font-weight: 600;
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.footer {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.spacer {
  flex: 1;
}
</style>
