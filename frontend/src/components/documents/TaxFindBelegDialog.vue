<script setup lang="ts">
/**
 * Finding a missing Beleg (stage 3 of the tax flow): the worksheet says a
 * field had a value last year and has none this year. This dialog searches
 * this year's documents with last year's sender and kind already filled in,
 * and takes the right one as that kind of Beleg for the year — the document
 * is read again as that kind, and the host opens the Beleg dialog on it.
 *
 * `target` null keeps it closed.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import IconField from 'primevue/iconfield'
import InputIcon from 'primevue/inputicon'
import InputText from 'primevue/inputtext'
import Select from 'primevue/select'
import { findTaxBeleg, setTaxEvidenceKind, type TaxFindCandidate } from '../../api/documents'
import { formatCurrency } from '../../utils/financeFormat'
import { searchInputAttrs } from '../../utils/searchInputAttrs'

export interface FindBelegTarget {
  year: number
  previousYear: number
  /** "Sonderausgaben · Zeile 5 · Kz 123 Zuwendungen …" */
  field: string
  previousCents: number
  kinds: { key: string; name: string }[]
  previousDocuments: { document_id: number; document_title: string; issuer: string | null }[]
}

const props = defineProps<{
  target: FindBelegTarget | null
  personId?: number | null
  canEdit: boolean
}>()
const emit = defineEmits<{
  close: []
  /** The document was taken as the Beleg: the host opens it. */
  linked: [documentId: number]
}>()

const router = useRouter()
function docHref(id: number): string {
  return router.resolve({ name: 'dokumente-detail', params: { id: String(id) } }).href
}

const visible = computed({
  get: () => props.target !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})

const kindKey = ref<string | null>(null)
const kindName = computed(() => props.target?.kinds.find((k) => k.key === kindKey.value)?.name ?? 'Beleg')
const issuer = computed(() => props.target?.previousDocuments.find((d) => d.issuer)?.issuer ?? null)
const query = ref('')
const candidates = ref<TaxFindCandidate[]>([])
const loading = ref(false)
const error = ref('')
const taking = ref<number | null>(null)

let seq = 0
async function search() {
  const t = props.target
  if (!t || !kindKey.value) return
  const mine = ++seq
  loading.value = true
  error.value = ''
  try {
    const res = await findTaxBeleg({ year: t.year, kind: kindKey.value, issuer: issuer.value, q: query.value, taxReturnPerson: props.personId ?? null })
    if (mine === seq) candidates.value = res.candidates
  } catch (err: any) {
    if (mine === seq) error.value = err.message || 'Suche fehlgeschlagen'
  } finally {
    if (mine === seq) loading.value = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  clearTimeout(timer)
  timer = setTimeout(() => void search(), 300)
})
watch(kindKey, () => void search())
watch(() => props.target, (t) => {
  candidates.value = []
  query.value = ''
  error.value = ''
  kindKey.value = t?.kinds[0]?.key ?? null
  void search()
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))

async function take(c: TaxFindCandidate) {
  const t = props.target
  if (!t || !kindKey.value || taking.value !== null) return
  taking.value = c.document_id
  error.value = ''
  try {
    await setTaxEvidenceKind(c.document_id, kindKey.value, t.year)
    emit('linked', c.document_id)
  } catch (err: any) {
    error.value = err.message || 'Übernehmen fehlgeschlagen'
  } finally {
    taking.value = null
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return ''
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
}

function status(c: TaxFindCandidate): string {
  if (c.tax_role === 'beleg') return c.kind_name ? `Beleg: ${c.kind_name}` : 'Beleg ohne Belegart'
  if (c.tax_role === 'bezug') return 'Steuerbezug'
  return 'kein Steuerbeleg'
}
</script>

<template>
  <Dialog
    v-model:visible="visible"
    class="dialog-md"
    modal
    :draggable="false"
    header="Fehlenden Beleg suchen"
  >
    <div v-if="target" class="find">
      <p class="find__what">
        <strong>{{ target.field }}</strong><br>
        <span class="sub">
          {{ target.previousYear }}: {{ formatCurrency(target.previousCents / 100) }}
          <template v-for="(d, i) in target.previousDocuments" :key="d.document_id">
            {{ i === 0 ? 'aus ' : ', ' }}<a :href="docHref(d.document_id)" target="_blank" rel="noopener">{{ d.document_title }}</a>
          </template>
        </span>
      </p>

      <div class="find__controls">
        <Select
          v-if="target.kinds.length > 1"
          v-model="kindKey"
          :options="target.kinds"
          option-label="name"
          option-value="key"
          aria-label="Belegart"
        />
        <IconField class="find__search">
          <InputIcon class="pi pi-search" />
          <InputText v-bind="searchInputAttrs" v-model="query" placeholder="Titel, Absender oder Text" aria-label="Dokumente durchsuchen" autofocus />
        </IconField>
      </div>
      <p class="sub">
        Dokumente aus {{ target.year }} und {{ target.year + 1 }}<template v-if="issuer">, {{ issuer }} zuerst</template>.
      </p>

      <p v-if="error" class="find__error" role="alert">{{ error }}</p>

      <ul v-if="candidates.length" class="find__list" :aria-busy="loading">
        <li v-for="c in candidates" :key="c.document_id" class="find__row">
          <div class="find__doc">
            <a :href="docHref(c.document_id)" target="_blank" rel="noopener">{{ c.title }}</a>
            <span class="sub">{{ [c.sender, formatDate(c.doc_date), status(c)].filter(Boolean).join(' · ') }}</span>
            <span v-if="c.reasons.length" class="find__why">{{ c.reasons.join(' · ') }}</span>
          </div>
          <Button
            v-if="canEdit"
            label="Übernehmen"
            :aria-label="`${c.title} als ${kindName} übernehmen`"
            v-tooltip.top="`Als ${kindName} für ${target.year} übernehmen und neu lesen`"
            size="small"
            severity="secondary"
            :loading="taking === c.document_id"
            :disabled="taking !== null"
            @click="take(c)"
          />
        </li>
      </ul>
      <p v-else-if="loading" class="sub"><i class="pi pi-spin pi-spinner" aria-hidden="true" /> Suche läuft …</p>
      <p v-else class="sub">
        Kein passendes Dokument aus {{ target.year }}. Ist der Beleg noch nicht eingegangen oder noch nicht hochgeladen,
        taucht er hier auf, sobald er im Dokumentenbestand ist.
      </p>
    </div>
    <template #footer>
      <Button label="Schließen" severity="secondary" text @click="emit('close')" />
    </template>
  </Dialog>
</template>

<style scoped>
.find {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.find__what { margin: 0; }
.sub {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.find__controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.find__search { flex: 1 1 14rem; }
.find__search :deep(input) { width: 100%; }
.find__error { color: var(--p-red-500); margin: 0; }
.find__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.find__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--p-content-border-color);
}
.find__doc {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 16rem;
}
.find__doc a { overflow-wrap: anywhere; }
.find__why {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
</style>
