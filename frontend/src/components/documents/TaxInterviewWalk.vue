<script setup lang="ts">
/**
 * The guided tax return, one question per screen
 * (documentation/plans/steuer-durchgang.md, stage 2). The server decides the
 * order (`steps`) and what it proposes; this component asks, stores each
 * answer at once and goes on where the walk was left.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import Button from 'primevue/button'
import DatePicker from 'primevue/datepicker'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import ProgressBar from 'primevue/progressbar'
import RadioButton from 'primevue/radiobutton'
import Tag from 'primevue/tag'
import TaxAnswerItems from './TaxAnswerItems.vue'
import { useAuthStore } from '../../stores/auth'
import {
  getTaxInterview,
  runTaxCheck,
  saveTaxInterviewAnswer,
  type InterviewItem,
  type InterviewStep,
  type InterviewValue,
  type TaxInterview,
} from '../../api/documents'
import { parseLocalDate, toLocalIsoDate } from '../../utils/dateFormat'
import {
  blockOf,
  deferredGates,
  overview,
  progressOf,
  proposalOf,
  questionOf,
  scopeLabel,
  stepAfter,
  stepBefore,
  stepKey,
  itemsLabel,
  valueLabel,
  worthOf,
} from '../../utils/taxInterview'

const props = defineProps<{
  year: number
  personId: number | null
  canEdit: boolean
  /** For stories and tests: start with this walk instead of loading it. */
  initial?: TaxInterview | null
}>()

const emit = defineEmits<{
  (e: 'open-worksheet'): void
  (e: 'changed', walk: TaxInterview): void
  (e: 'pause'): void
}>()

const walk = ref<TaxInterview | null>(props.initial ?? null)
/**
 * The check after the walk (stage 5): the rules and the local model look at
 * the values read off the Belege; then the Ausfüllhilfe shows what went
 * through and what wants a look.
 */
const checking = ref(false)
async function checkAndOpen() {
  checking.value = true
  error.value = ''
  try {
    await runTaxCheck(props.year, props.personId)
    emit('open-worksheet')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Prüfung konnte nicht gestartet werden'
  } finally {
    checking.value = false
  }
}
const loading = ref(!props.initial)
const saving = ref(false)
const error = ref('')
/** The question on screen, by `question|scope`; null shows the end of the walk. */
const currentKey = ref<string | null>(null)
const showAll = ref(false)
const questionRef = ref<HTMLElement | null>(null)

/** The entered value of an amount, count or date question, before "Weiter". */
const amount = ref<number | null>(null)
const count = ref<number | null>(null)
const date = ref<Date | null>(null)
/** The option picked for a flag or choice question, before "Weiter". */
const picked = ref<InterviewValue | null>(null)
const formId = 'walk-answer-form'
const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })
const FLAG_OPTIONS = [{ value: true, label: 'Ja' }, { value: false, label: 'Nein' }] as const

async function load() {
  loading.value = true
  error.value = ''
  try {
    walk.value = await getTaxInterview(props.year, props.personId)
    currentKey.value = walk.value.next ? stepKey(walk.value.next) : null
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Der Durchgang konnte nicht geladen werden.'
  } finally {
    loading.value = false
  }
}

if (props.initial) currentKey.value = props.initial.next ? stepKey(props.initial.next) : null
else void load()
watch(() => [props.year, props.personId], () => void load())

const step = computed<InterviewStep | null>(() => {
  if (!walk.value || currentKey.value === null) return null
  return walk.value.steps.find((s) => stepKey(s) === currentKey.value) ?? null
})
const question = computed(() => (walk.value && step.value ? questionOf(walk.value, step.value) : undefined))
const block = computed(() => (walk.value && step.value ? blockOf(walk.value, step.value) : undefined))
const proposal = computed(() => (walk.value && step.value ? proposalOf(walk.value, step.value) : undefined))
const worth = computed(() => (walk.value && step.value ? worthOf(walk.value, step.value) : undefined))
const who = computed(() => (walk.value && step.value ? scopeLabel(walk.value, step.value.scope) : null))
const progress = computed(() => progressOf(walk.value?.steps ?? []))
const percent = computed(() => (progress.value.total ? Math.round((progress.value.answered / progress.value.total) * 100) : 0))
/**
 * The closing list: every gate the app could not answer in advance, on one
 * screen. Kept by key while it is on screen: an answered gate leaves the
 * deferred part of the walk for its block's place, but stays in the list.
 */
const closingKeys = ref<string[] | null>(null)
const closing = computed(() =>
  (closingKeys.value ?? []).flatMap((k) => walk.value?.steps.filter((s) => stepKey(s) === k) ?? []),
)
watch(step, (s) => {
  if (s?.deferred && closingKeys.value === null && walk.value) closingKeys.value = deferredGates(walk.value.steps).map(stepKey)
  else if (s && !s.deferred && closingKeys.value !== null && !closingKeys.value.includes(stepKey(s))) closingKeys.value = null
}, { immediate: true })
function leaveClosing() {
  closingKeys.value = null
  const after = walk.value ? stepAfter(walk.value.steps, null) : null
  currentKey.value = after ? stepKey(after) : null
}
const blocks = computed(() => (walk.value ? overview(walk.value) : []))
const laterSteps = computed(() => walk.value?.steps.filter((s) => s.value === null && s.later) ?? [])

// Each new question starts with its own answer, else the proposal, in the field.
watch(step, (s) => {
  const v = s?.value ?? proposal.value?.value ?? null
  amount.value = question.value?.kind === 'amount' && typeof v === 'number' ? v / 100 : null
  count.value = question.value?.kind === 'count' && typeof v === 'number' ? v : null
  date.value = question.value?.kind === 'date' && typeof v === 'string' ? parseLocalDate(v) : null
  picked.value = question.value?.kind === 'flag' || question.value?.kind === 'choice' ? v : null
  void nextTick(() => questionRef.value?.focus())
}, { immediate: true })

async function save(s: InterviewStep, value: InterviewValue | null, later = false, items?: InterviewItem[]): Promise<TaxInterview | null> {
  saving.value = true
  error.value = ''
  try {
    const next = await saveTaxInterviewAnswer({
      year: props.year,
      tax_return_person: props.personId,
      question: s.question,
      scope: s.scope,
      value,
      later,
      ...(items ? { items } : {}),
    })
    walk.value = next
    emit('changed', next)
    return next
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Antwort konnte nicht gespeichert werden.'
    return null
  } finally {
    saving.value = false
  }
}

/** Answer the question on screen and go on. */
async function answer(value: InterviewValue | null, later = false, items?: InterviewItem[]) {
  const s = step.value
  if (!s || !props.canEdit) return
  const key = stepKey(s)
  const next = await save(s, value, later, items)
  if (next) {
    const after = stepAfter(next.steps, key)
    currentKey.value = after ? stepKey(after) : null
  }
}

function typedValue(): InterviewValue | null {
  switch (question.value?.kind) {
    case 'amount':
      return amount.value === null ? null : Math.round(amount.value * 100)
    case 'count':
      return count.value
    case 'date':
      return date.value ? toLocalIsoDate(date.value) : null
    case 'flag':
    case 'choice':
      return picked.value
    default:
      return null
  }
}
/** The radio options of a flag or choice question. */
const radioOptions = computed<readonly { value: InterviewValue; label: string }[]>(() => {
  if (question.value?.kind === 'flag') return FLAG_OPTIONS
  if (question.value?.kind === 'choice') return question.value.options ?? []
  return []
})

/** The posts of a list question: the editor holds them until "Weiter". */
const itemsRef = ref<{ items: InterviewItem[]; incomplete: boolean } | null>(null)
const auth = useAuthStore()
const canSearchBookings = computed(() => auth.hasPermission('finance.view'))
const initialItems = computed<InterviewItem[]>(() => {
  const s = step.value
  if (!s) return []
  if (s.items) return s.items
  return s.value === null ? proposal.value?.items ?? [] : []
})
/** "Weiter" can go: a value is picked or typed, or the list is complete. */
const canWeiter = computed(() => {
  if (question.value?.kind === 'items') return !(itemsRef.value?.incomplete ?? false)
  return typedValue() !== null
})

/**
 * "Weiter" at the foot, for every kind of question: stores what is picked or
 * typed, or goes on without a save when it is the stored answer unchanged.
 */
function onWeiter() {
  const s = step.value
  if (!s || !canWeiter.value) return
  if (question.value?.kind === 'items') {
    if (itemsRef.value) void answer(null, false, itemsRef.value.items)
    return
  }
  const v = typedValue()
  if (v === null) return
  if (s.value !== null && s.value === v) goOn()
  else void answer(v)
}

/** Past an answered question without changing it. */
function goOn() {
  if (!walk.value || !step.value) return
  const after = stepAfter(walk.value.steps, stepKey(step.value))
  currentKey.value = after ? stepKey(after) : null
}

function back() {
  if (!walk.value) return
  if (currentKey.value === null) {
    const last = walk.value.steps[walk.value.steps.length - 1]
    currentKey.value = last ? stepKey(last) : null
    return
  }
  const before = stepBefore(walk.value.steps, currentKey.value)
  if (before) currentKey.value = stepKey(before)
}
const canGoBack = computed(() => {
  if (!walk.value?.steps.length) return false
  if (currentKey.value === null) return true
  return stepBefore(walk.value.steps, currentKey.value) !== null
})

function jumpTo(s: InterviewStep) {
  closingKeys.value = null
  currentKey.value = stepKey(s)
  showAll.value = false
}

/** One gate of the closing list; the screen stays until every gate has an answer. */
async function answerClosing(s: InterviewStep, value: boolean) {
  const next = await save(s, value)
  if (!next) return
  // A "ja" brings its block back in its place: once all are answered, go to the first open question.
  if (closing.value.every((g) => g.value !== null || g.later)) leaveClosing()
}
async function restNo() {
  for (const g of closing.value.filter((g) => g.value === null && !g.later)) {
    if (!(await save(g, false))) return
  }
  leaveClosing()
}
function backFromClosing() {
  const first = closing.value[0]
  closingKeys.value = null
  if (!walk.value || !first) return
  const before = stepBefore(walk.value.steps, stepKey(first))
  if (before) currentKey.value = stepKey(before)
}

const gateTitle = (s: InterviewStep) => (walk.value ? blockOf(walk.value, s)?.title ?? s.block : s.block)
const gateLabel = (s: InterviewStep) => (walk.value ? questionOf(walk.value, s)?.label ?? s.question : s.question)
const stepLabel = (s: InterviewStep) => {
  const label = gateLabel(s)
  const whom = walk.value ? scopeLabel(walk.value, s.scope) : null
  return whom ? `${label} (${whom})` : label
}

const STATE_LABEL = { skipped: 'übersprungen', done: 'fertig', open: 'offen', later: 'auf später' } as const
const STATE_SEVERITY = { skipped: 'secondary', done: 'success', open: 'info', later: 'warn' } as const

defineExpose({ reload: load })
</script>

<template>
  <div class="walk">
    <Message v-if="error" severity="error" :closable="false">{{ error }}</Message>
    <p v-if="loading" class="walk__muted">Durchgang wird geladen …</p>

    <template v-else-if="walk">
      <div class="walk__progress">
        <ProgressBar :value="percent" :show-value="false" class="walk__bar" aria-hidden="true" />
        <span class="walk__muted" role="status">
          {{ progress.answered }} von {{ progress.total }} Fragen beantwortet<template v-if="progress.later">, {{ progress.later }} auf später</template>
        </span>
      </div>

      <!-- The closing list: gates without last year's answer or a Beleg (decision 2). -->
      <section v-if="closingKeys !== null && closing.length" class="walk__card" aria-labelledby="walk-closing-title">
        <p class="walk__block">Zum Schluss</p>
        <h2 id="walk-closing-title" ref="questionRef" tabindex="-1" class="walk__question">Gab es {{ year }} noch etwas davon?</h2>
        <p class="walk__muted">
          Dazu kennt die App weder einen Beleg noch eine Antwort aus dem Vorjahr. Ein „Ja“ holt den Abschnitt an seinen Platz zurück.
        </p>
        <ul class="walk__closing">
          <li v-for="g in closing" :key="stepKey(g)" class="walk__closing-row">
            <span>
              <strong>{{ gateTitle(g) }}</strong>
              <span class="walk__muted">{{ stepLabel(g) }}</span>
            </span>
            <span class="walk__yesno" role="radiogroup" :aria-label="gateTitle(g)">
              <span v-for="o in FLAG_OPTIONS" :key="String(o.value)" class="walk__radio">
                <RadioButton
                  :model-value="g.value"
                  :input-id="`walk-closing-${stepKey(g)}-${o.value}`"
                  :name="`walk-closing-${stepKey(g)}`"
                  :value="o.value"
                  :disabled="!canEdit || saving"
                  @update:model-value="answerClosing(g, o.value)"
                />
                <label :for="`walk-closing-${stepKey(g)}-${o.value}`">{{ o.label }}</label>
              </span>
            </span>
          </li>
        </ul>
        <div class="walk__foot">
          <Button label="Zurück" icon="pi pi-arrow-left" text :disabled="saving" @click="backFromClosing" />
          <span class="walk__spacer" />
          <Button label="Alle übrigen: Nein" severity="secondary" :disabled="!canEdit || saving" @click="restNo" />
        </div>
      </section>

      <!-- One question. -->
      <section v-else-if="step && question" class="walk__card" aria-labelledby="walk-question">
        <p class="walk__block">
          {{ block?.number }}. {{ block?.title }}<template v-if="who"> · <strong class="walk__who">{{ who }}</strong></template>
        </p>
        <h2 id="walk-question" ref="questionRef" tabindex="-1" class="walk__question">{{ question.label }}</h2>
        <p v-if="question.help" class="walk__muted">{{ question.help }}</p>
        <p v-if="step.gate" class="walk__muted">Mit „Nein“ überspringt der Durchgang den ganzen Abschnitt.</p>

        <p v-if="worth" class="walk__worth" :class="`walk__worth--${worth.pays === true ? 'pays' : worth.pays === false ? 'not' : 'info'}`" role="note">
          <i :class="worth.pays === true ? 'pi pi-check-circle' : worth.pays === false ? 'pi pi-minus-circle' : 'pi pi-info-circle'" aria-hidden="true" />
          <span>
            <strong>{{ worth.pays === true ? 'Lohnt sich' : worth.pays === false ? 'Wirkt sich voraussichtlich nicht aus' : 'Gut zu wissen' }}:</strong>
            {{ worth.reason }}
          </span>
        </p>

        <p v-if="question.kind === 'items' && proposal && step.value === null" class="walk__muted">
          Schon eingetragen: {{ (proposal.items ?? []).map((i) => i.text).join(', ') }} · {{ proposal.reason }}
        </p>
        <p v-else-if="question.kind === 'items' && step.value !== null" class="walk__muted">
          Bisher: <strong>{{ itemsLabel(step.items ?? []) }}</strong>
        </p>
        <p v-else-if="proposal && step.value === null" class="walk__proposal">
          Vorschlag: <strong>{{ valueLabel(question, proposal.value) }}</strong>
          <span class="walk__muted"> · {{ proposal.reason }}<template v-if="radioOptions.length"> · schon ausgewählt</template></span>
        </p>
        <p v-else-if="step.value !== null && question.kind !== 'flag' && question.kind !== 'choice'" class="walk__muted">
          Bisher: <strong>{{ valueLabel(question, step.value) }}</strong>
        </p>

        <ul v-if="step.documents?.length" class="walk__documents" aria-label="Gefundene Belege">
          <li v-for="d in step.documents" :key="d.document_id" class="walk__document">
            <RouterLink :to="`/dokumente/${d.document_id}`" class="walk__document-title">{{ d.title }}</RouterLink>
            <span v-if="d.cents !== null" class="walk__document-amount">{{ d.label }}: {{ euro.format(d.cents / 100) }}</span>
          </li>
        </ul>
        <ul v-else-if="step.businesses?.length" class="walk__documents" aria-label="Gewinn der Betriebe">
          <li v-for="b in step.businesses" :key="`${b.business_id}-${b.year}-${b.label}`" class="walk__document">
            <RouterLink :to="`/finanzen/betriebe/${b.business_id}?year=${b.year}`" class="walk__document-title">{{ b.label }}</RouterLink>
            <span class="walk__document-amount">{{ euro.format(b.cents / 100) }}</span>
          </li>
        </ul>
        <p v-else-if="question.shows" class="walk__muted">Für {{ year }} ist dazu noch kein Beleg gelesen.</p>

        <form :id="formId" class="walk__form" @submit.prevent="onWeiter">
          <div
            v-if="radioOptions.length"
            class="walk__radios"
            role="radiogroup"
            aria-labelledby="walk-question"
          >
            <div v-for="(o, i) in radioOptions" :key="String(o.value)" class="walk__radio">
              <RadioButton
                v-model="picked"
                :input-id="`walk-option-${i}`"
                name="walk-answer"
                :value="o.value"
                :disabled="!canEdit || saving"
              />
              <label :for="`walk-option-${i}`">{{ o.label }}</label>
            </div>
          </div>
          <TaxAnswerItems
            v-else-if="question.kind === 'items'"
            ref="itemsRef"
            :key="stepKey(step)"
            :initial="initialItems"
            :year="year"
            :disabled="!canEdit"
            :can-search-bookings="canSearchBookings"
          />
          <InputNumber
            v-else-if="question.kind === 'amount'"
            v-model="amount"
            mode="currency"
            currency="EUR"
            locale="de-DE"
            :min="0"
            :aria-label="`${question.label} in Euro`"
            :disabled="!canEdit"
            @input="amount = typeof $event.value === 'number' ? $event.value : null"
          />
          <InputNumber
            v-else-if="question.kind === 'count'"
            v-model="count"
            locale="de-DE"
            :min="0"
            :max="100000"
            :aria-label="question.label"
            :disabled="!canEdit"
            @input="count = typeof $event.value === 'number' ? $event.value : null"
          />
          <DatePicker
            v-else-if="question.kind === 'date'"
            v-model="date"
            date-format="dd.mm.yy"
            :aria-label="question.label"
            :disabled="!canEdit"
          />
        </form>
        <p v-if="question.onNo && picked === false" class="walk__note" role="note">
          <i class="pi pi-info-circle" aria-hidden="true" />
          <span>{{ question.onNo }}</span>
        </p>

        <div class="walk__foot">
          <Button v-if="canGoBack" label="Zurück" icon="pi pi-arrow-left" text :disabled="saving" @click="back" />
          <Button
            label="Pausieren"
            icon="pi pi-pause"
            text
            severity="secondary"
            :disabled="saving"
            title="Alle Antworten sind gespeichert; „Weitermachen“ beginnt bei der ersten offenen Frage"
            @click="emit('pause')"
          />
          <span class="walk__spacer" />
          <Button
            v-if="step.value === null"
            label="Weiß ich noch nicht"
            text
            severity="secondary"
            :disabled="!canEdit || saving"
            title="Die Frage wartet unter „Noch offen“, der Durchgang geht weiter"
            @click="answer(null, true)"
          />
          <Button
            type="submit"
            :form="formId"
            label="Weiter"
            icon="pi pi-arrow-right"
            icon-pos="right"
            :disabled="!canEdit || saving || !canWeiter"
          />
        </div>
      </section>

      <!-- The end of the walk. -->
      <section v-else class="walk__card" aria-labelledby="walk-done">
        <h2 id="walk-done" ref="questionRef" tabindex="-1" class="walk__question">
          <i class="pi pi-check-circle walk__done-icon" aria-hidden="true" />
          Durchgang {{ year }} fertig
        </h2>
        <p v-if="laterSteps.length" class="walk__muted">
          {{ laterSteps.length === 1 ? 'Eine Frage wartet' : `${laterSteps.length} Fragen warten` }} noch auf eine Antwort:
        </p>
        <ul v-if="laterSteps.length" class="walk__later">
          <li v-for="s in laterSteps" :key="stepKey(s)">
            <Button :label="stepLabel(s)" link class="walk__link" @click="jumpTo(s)" />
          </li>
        </ul>
        <p v-else class="walk__muted">Alle Fragen sind beantwortet. Die Beträge stehen in der Ausfüllhilfe.</p>
        <p v-if="canEdit" class="walk__muted">
          Jetzt kann die App die von den Belegen gelesenen Werte prüfen: Was Regeln und KI-Modell für sicher halten,
          geht ohne Rückfrage durch und ist in der Ausfüllhilfe farbig markiert.
        </p>
        <div class="walk__foot">
          <Button v-if="canGoBack" label="Zurück" icon="pi pi-arrow-left" text @click="back" />
          <span class="walk__spacer" />
          <Button
            :label="canEdit ? 'Nur Ausfüllhilfe öffnen' : 'Ausfüllhilfe öffnen'"
            icon="pi pi-list-check"
            :text="canEdit"
            @click="emit('open-worksheet')"
          />
          <Button v-if="canEdit" label="Werte prüfen lassen" icon="pi pi-verified" :loading="checking" @click="checkAndOpen" />
        </div>
      </section>

      <Button
        :label="showAll ? 'Übersicht schließen' : 'Alle Fragen'"
        :icon="showAll ? 'pi pi-chevron-up' : 'pi pi-chevron-down'"
        text
        size="small"
        class="walk__toggle"
        :aria-expanded="showAll"
        @click="showAll = !showAll"
      />
      <ol v-if="showAll" class="walk__overview">
        <li v-for="b in blocks" :key="b.block.key">
          <div class="walk__overview-head">
            <span>{{ b.block.number }}. {{ b.block.title }}</span>
            <Tag :value="STATE_LABEL[b.state]" :severity="STATE_SEVERITY[b.state]" />
          </div>
          <ul v-if="b.state !== 'skipped' && b.steps.length" class="walk__overview-steps">
            <li v-for="s in b.steps" :key="stepKey(s)">
              <Button
                link
                class="walk__link"
                :class="{ 'walk__link--current': stepKey(s) === currentKey }"
                :aria-current="stepKey(s) === currentKey ? 'step' : undefined"
                @click="jumpTo(s)"
              >
                <span>{{ stepLabel(s) }}</span>
                <span class="walk__muted walk__answer">
                  {{ s.value !== null ? (s.items ? itemsLabel(s.items) : valueLabel(questionOf(walk!, s), s.value)) : s.later ? 'auf später' : 'offen' }}
                </span>
              </Button>
            </li>
          </ul>
        </li>
      </ol>
    </template>
  </div>
</template>

<style scoped>
.walk {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.walk__progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.walk__bar {
  height: 0.4rem;
}
.walk__muted {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.walk__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--p-border-radius-md);
  background: var(--p-content-background);
}
.walk__who {
  color: var(--p-text-color);
  font-size: var(--text-lg);
  font-weight: 700;
}
.walk__block {
  margin: 0;
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
.walk__question {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: 600;
  color: var(--p-text-color);
}
.walk__question:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.walk__worth {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-color);
}
.walk__worth i {
  margin-top: 0.15em;
}
.walk__worth--pays i {
  color: var(--p-tag-success-color);
}
.walk__worth--not i,
.walk__worth--info i {
  color: var(--p-text-muted-color);
}
.walk__proposal {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--p-border-radius-md);
  background: var(--p-content-hover-background);
}
.walk__form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}
.walk__form > :deep(.items) {
  align-self: stretch;
}
.walk__radios {
  display: flex;
  flex-direction: column;
  align-self: stretch;
  gap: var(--space-3);
}
.walk__radio {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.walk__radio :deep(.p-radiobutton) {
  flex-shrink: 0;
}
.walk__radio label {
  flex: 1;
  min-width: 0;
  text-align: left;
  cursor: pointer;
  color: var(--p-text-color);
}
.walk__note {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-sm);
  color: var(--p-text-color);
}
.walk__note i {
  margin-top: 0.15em;
  color: var(--p-primary-color);
}
.walk__documents {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: var(--space-2) var(--space-3);
  list-style: none;
  border-radius: var(--p-border-radius-md);
  background: var(--p-content-hover-background);
}
.walk__document {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--space-2);
}
.walk__document-title {
  color: var(--p-primary-color);
}
.walk__document-amount {
  color: var(--p-text-muted-color);
  font-variant-numeric: tabular-nums;
}
.walk__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.walk__spacer {
  flex: 1;
}
.walk__closing,
.walk__later,
.walk__overview,
.walk__overview-steps {
  margin: 0;
  padding: 0;
  list-style: none;
}
.walk__closing {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.walk__closing-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--p-content-border-color);
}
.walk__closing-row > span:first-child {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.walk__yesno {
  display: flex;
  gap: var(--space-4);
}
.walk__done-icon {
  color: var(--p-primary-color);
}
.walk__toggle {
  align-self: flex-start;
}
.walk__overview {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.walk__overview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-weight: 600;
}
.walk__overview-steps {
  padding-left: var(--space-3);
}
.walk__link {
  display: flex;
  justify-content: flex-start;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  text-align: left;
}
/* In the overview the answer stands on the right of its question, also when the question wraps. */
.walk__overview-steps .walk__link {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  width: 100%;
}
.walk__answer {
  max-width: 16rem;
  text-align: right;
}
.walk__link--current {
  font-weight: 600;
}
</style>
