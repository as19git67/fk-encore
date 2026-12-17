<script setup lang="ts">
/**
 * A write action the assistant proposed (#1529). Nothing has happened yet:
 * "Ausführen" runs it as the user, through the same endpoints the app's own
 * buttons use; "Verwerfen" drops it. Afterwards the card says what became of
 * it and links to the result. A letter (#1534) stays editable on the card
 * until it runs; while a gap is left, the foot says why "Ausführen" waits
 * and leads to the gap. A write that ran at once (a note) arrives done and
 * offers "Rückgängig" instead.
 */
import { computed, inject, ref, watch } from 'vue'
import Button from 'primevue/button'
import Tag from 'primevue/tag'
import { discardProposal, downloadResult, executeProposal, getProposal, undoProposal, type Proposal, type ProposalEdits } from '../../api/assistant'
import { letterGaps } from '../../utils/letterGaps'
import { CONTINUE_AFTER_PROPOSAL, continuationQuestion, refreshAfterProposal } from '../../utils/proposalEffects'
import { decidedProposal, isOlder, latestProposal, rememberProposal } from '../../utils/proposalStates'
import LetterEditor, { type LetterForm } from './LetterEditor.vue'
import CollageProposal, { type CollageForm } from './CollageProposal.vue'
import MarkdownView from '../documents/MarkdownView.vue'

const props = defineProps<{ proposal: Proposal }>()

// A card arrives with the state its answer carried; what this session saw
// it become since (another copy of the same card was executed) wins.
const current = ref<Proposal>({ ...latestProposal(props.proposal) })
watch(() => props.proposal, (p) => { current.value = { ...latestProposal(p) } })
watch(() => decidedProposal(current.value.proposal_id), (d) => {
  if (d && isOlder(current.value, d)) {
    current.value = { ...d, count: d.count ?? current.value.count }
  }
})

function formOf(p: Proposal): LetterForm | null {
  const l = p.letter
  if (!l) return null
  return {
    sender: l.sender,
    recipient: l.recipient,
    subject: l.subject,
    body: l.body,
    destinations: [...l.destinations],
    attachmentIds: l.attachments.map((a) => a.id),
    photoIds: (l.photos ?? []).map((p) => p.id),
  }
}

const letterForm = ref<LetterForm | null>(formOf(props.proposal))
const letterEditor = ref<InstanceType<typeof LetterEditor> | null>(null)
watch(() => props.proposal, (p) => { letterForm.value = formOf(p) })
const gaps = computed(() => {
  const f = letterForm.value
  return f && current.value.letter ? letterGaps(f.sender, f.recipient, f.subject, f.body) : []
})

function letterEdits(): ProposalEdits | undefined {
  const f = letterForm.value
  if (!f) return undefined
  return {
    sender: f.sender,
    recipient: f.recipient,
    subject: f.subject,
    body: f.body,
    destinations: f.destinations,
    attachment_ids: f.attachmentIds,
    ...(current.value.letter?.photos?.length ? { photo_ids: f.photoIds } : {}),
  }
}

function collageFormOf(p: Proposal): CollageForm | null {
  const c = p.collage
  return c ? { layout: c.layout, text: c.text, text_position: c.text_position, text_size: c.text_size } : null
}

const collageForm = ref<CollageForm | null>(collageFormOf(props.proposal))
watch(() => props.proposal, (p) => { collageForm.value = collageFormOf(p) })

function collageEdits(): ProposalEdits | undefined {
  const f = collageForm.value
  return f ? { collage: { ...f } } : undefined
}

/** The confirmed letter as an e-mail draft; the PDF has to be attached by hand. */
const mailto = computed(() => {
  const f = letterForm.value
  if (!f || current.value.status !== 'executed') return null
  return `mailto:?subject=${encodeURIComponent(f.subject)}&body=${encodeURIComponent(f.body)}`
})

const busy = ref<'execute' | 'discard' | 'undo' | null>(null)
const continueConversation = inject(CONTINUE_AFTER_PROPOSAL, null)
const requestError = ref<string | null>(null)

const STATUS: Record<Proposal['status'], { label: string; severity: 'info' | 'success' | 'secondary' | 'warn' }> = {
  pending: { label: 'Wartet auf Bestätigung', severity: 'info' },
  executing: { label: 'Läuft', severity: 'warn' },
  executed: { label: 'Ausgeführt', severity: 'success' },
  discarded: { label: 'Verworfen', severity: 'secondary' },
  undone: { label: 'Rückgängig gemacht', severity: 'secondary' },
}

const status = computed(() =>
  current.value.immediate && current.value.status === 'executed'
    ? { label: 'Erledigt', severity: 'success' as const }
    : STATUS[current.value.status],
)
const downloading = ref(false)

async function download() {
  const path = current.value.result_download
  if (!path || downloading.value) return
  downloading.value = true
  requestError.value = null
  try {
    await downloadResult(path)
  } catch (e) {
    requestError.value = e instanceof Error ? e.message : 'Der Download ist fehlgeschlagen.'
  } finally {
    downloading.value = false
  }
}
const error = computed(() => requestError.value ?? current.value.error)

/** How long a card waits on another click that is still executing it. */
const EXECUTING_POLL_MS = 1000
const EXECUTING_POLLS = 120

/** The proposal once it is no longer being executed; reading never runs it. */
async function settled(p: Proposal): Promise<Proposal> {
  let next = p
  for (let i = 0; next.status === 'executing' && i < EXECUTING_POLLS; i++) {
    await new Promise((r) => setTimeout(r, EXECUTING_POLL_MS))
    next = await getProposal(p.proposal_id)
  }
  return next
}

function show(next: Proposal) {
  current.value = { ...next, count: next.count ?? current.value.count }
}

/** A card that ran: the app's caches, and the rest of the question if the assistant said it goes on. */
function afterExecuted(next: Proposal) {
  refreshAfterProposal(next.tool)
  if (next.continuation && continueConversation) {
    continueConversation(continuationQuestion(next.result_summary ?? next.summary, next.continuation))
  }
}

/** Takes back a write that ran at once; a refusal (the note changed since) comes back as `error`. */
async function undo() {
  if (busy.value) return
  busy.value = 'undo'
  requestError.value = null
  try {
    const next = await settled(await undoProposal(current.value.proposal_id))
    show(next)
    rememberProposal(next)
    if (next.status === 'undone') refreshAfterProposal(next.tool)
  } catch (e) {
    requestError.value = e instanceof Error ? e.message : 'Das ließ sich nicht rückgängig machen.'
  } finally {
    busy.value = null
  }
}

async function decide(action: 'execute' | 'discard') {
  if (busy.value) return
  busy.value = action
  requestError.value = null
  const id = current.value.proposal_id
  try {
    const edits = action === 'execute' ? letterEdits() ?? collageEdits() : undefined
    const answer = action === 'execute'
      ? await (edits ? executeProposal(id, edits) : executeProposal(id))
      : await discardProposal(id)
    const next = await settled(answer)
    show(next)
    rememberProposal(next)
    if (action === 'execute' && next.status === 'executed') afterExecuted(next)
  } catch (e) {
    // The answer may be lost while the action ran (a dropped connection):
    // the card asks what became of it before it offers to try again.
    const now = await getProposal(id).then(settled).catch(() => null)
    if (now && now.status !== 'pending') {
      show(now)
      rememberProposal(now)
      if (action === 'execute' && now.status === 'executed') afterExecuted(now)
    } else {
      requestError.value = e instanceof Error ? e.message : 'Der Vorschlag konnte nicht bearbeitet werden.'
    }
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <section class="proposal" :class="`proposal--${current.status}`" :aria-label="current.immediate ? 'Aktion' : 'Vorschlag'">
    <header class="proposal-head">
      <span class="proposal-title">
        <i :class="current.immediate ? 'pi pi-check-circle' : 'pi pi-bolt'" aria-hidden="true" />
        {{ current.immediate ? 'Erledigt' : 'Vorschlag' }}
      </span>
      <Tag :value="status.label" :severity="status.severity" />
    </header>

    <div class="proposal-body">
      <!-- Once it ran, the result says what became of it; the proposal's own line may name gaps that are filled by now. -->
      <p v-if="!((current.status === 'executed' || current.status === 'undone') && current.result_summary)" class="proposal-summary">{{ current.summary }}</p>
      <LetterEditor
        ref="letterEditor"
        v-if="letterForm && current.letter && current.status === 'pending'"
        v-model="letterForm"
        :letter="current.letter"
        :disabled="busy !== null"
        :id-prefix="`letter-${current.proposal_id}`"
      />
      <div
        v-if="current.text_document && current.status === 'pending'"
        class="proposal-text"
        tabindex="0"
        :aria-label="`Text von „${current.text_document.title}“`"
      >
        <MarkdownView :source="current.text_document.markdown" />
      </div>
      <div v-if="current.script" class="proposal-script">
        <p class="proposal-script-purpose">{{ current.script.purpose }}</p>
        <pre
          class="proposal-script-code"
          tabindex="0"
          :aria-label="`Programm: ${current.script.purpose}`"
        ><code>{{ current.script.code }}</code></pre>
        <p v-if="current.status === 'pending'" class="proposal-script-note">
          Das Programm liest nur, als du, und legt höchstens Fotos für die nächste Karte beiseite. Es läuft erst, wenn du „Ausführen“ drückst.
        </p>
      </div>
      <p v-if="current.continuation && current.status === 'pending'" class="proposal-next">
        <i class="pi pi-arrow-right" aria-hidden="true" />
        <span>Nach dem Ausführen mache ich weiter: {{ current.continuation }}</span>
      </p>
      <p v-if="(current.status === 'executed' || current.status === 'undone') && current.result_summary" class="proposal-result">
        <i class="pi pi-check" aria-hidden="true" />
        <span>{{ current.result_summary }}</span>
      </p>
      <CollageProposal
        v-if="collageForm && current.collage && current.status !== 'discarded'"
        v-model="collageForm"
        :collage="current.collage"
        :editable="current.status === 'pending'"
        :disabled="busy !== null"
        :id-prefix="`collage-${current.proposal_id}`"
      />
      <!-- One row, one look: links stay links (navigation, mailto), the download stays a button. -->
      <div
        v-if="current.status === 'executed' && (current.result_route || current.result_download || current.undoable)"
        class="proposal-actions"
      >
        <Button
          v-if="current.result_route"
          as="router-link"
          :to="current.result_route"
          label="Ansehen"
          icon="pi pi-arrow-right"
          severity="secondary"
          outlined
          class="proposal-action"
        />
        <Button
          v-if="current.result_download"
          label="PDF herunterladen"
          icon="pi pi-download"
          severity="secondary"
          outlined
          class="proposal-action"
          :loading="downloading"
          @click="download"
        />
        <Button
          v-if="current.undoable"
          label="Rückgängig"
          icon="pi pi-undo"
          severity="secondary"
          text
          class="proposal-action"
          :loading="busy === 'undo'"
          :disabled="busy !== null"
          @click="undo"
        />
        <Button
          v-if="mailto"
          as="a"
          :href="mailto"
          label="Als E-Mail-Entwurf"
          icon="pi pi-envelope"
          severity="secondary"
          outlined
          class="proposal-action"
        />
      </div>
      <p v-if="error && current.status === 'executed'" class="proposal-error" role="alert">
        <i class="pi pi-exclamation-circle" aria-hidden="true" />
        {{ error }}
      </p>
      <p v-if="error && current.status !== 'executed'" class="proposal-error" role="alert">
        <i class="pi pi-exclamation-circle" aria-hidden="true" />
        {{ error }}
      </p>
    </div>

    <footer v-if="current.status === 'pending'" class="proposal-foot">
      <p v-if="gaps.length" :id="`proposal-${current.proposal_id}-wait`" class="proposal-wait">
        <i class="pi pi-info-circle" aria-hidden="true" />
        <span>
          {{ gaps.length === 1 ? 'Erst die Lücke ausfüllen' : `Erst die ${gaps.length} Lücken ausfüllen` }},
          dann geht „Ausführen“.
        </span>
        <Button
          label="Zur Lücke"
          icon="pi pi-arrow-up"
          size="small"
          severity="warn"
          text
          @click="letterEditor?.focusGap()"
        />
      </p>
      <Button
        label="Verwerfen"
        severity="secondary"
        text
        size="small"
        :loading="busy === 'discard'"
        :disabled="busy !== null"
        @click="decide('discard')"
      />
      <Button
        :label="error ? 'Erneut ausführen' : 'Ausführen'"
        icon="pi pi-play"
        size="small"
        :loading="busy === 'execute'"
        :disabled="busy !== null || gaps.length > 0"
        :aria-describedby="gaps.length ? `proposal-${current.proposal_id}-wait` : undefined"
        @click="decide('execute')"
      />
    </footer>
  </section>
</template>

<style scoped>
/* The text a proposed document would get, readable before "Ausführen". */
.proposal-text {
  max-height: 20rem;
  overflow-y: auto;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
  outline-offset: var(--focus-ring-offset-inset);
}
.proposal-text:focus-visible {
  outline: var(--focus-ring);
}

.proposal-script-purpose {
  margin: 0 0 var(--space-2);
  color: var(--p-text-muted-color);
}
.proposal-script-code {
  margin: 0;
  max-height: 20rem;
  overflow: auto;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
  background: var(--p-content-hover-background);
  font-size: var(--text-xs);
  white-space: pre;
  outline-offset: var(--focus-ring-offset-inset);
}
.proposal-script-code:focus-visible {
  outline: var(--focus-ring);
}
.proposal-script-note {
  margin: var(--space-2) 0 0;
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}

.proposal {
  border: 1px solid var(--p-primary-color);
  border-radius: 0.5rem;
  background: var(--p-content-background);
  min-width: 0;
}

.proposal--executed,
.proposal--discarded,
.proposal--undone {
  border-color: var(--p-content-border-color);
}

.proposal-head,
.proposal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
}

.proposal-head {
  border-bottom: 1px solid var(--p-content-border-color);
}

.proposal-foot {
  justify-content: flex-end;
  flex-wrap: wrap;
  border-top: 1px solid var(--p-content-border-color);
}

/* Why "Ausführen" is greyed out: a gap is left in the letter. */
.proposal-wait {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
  margin: 0 auto 0 0;
  font-size: var(--text-sm);
  color: var(--p-orange-600);
}

.proposal-title {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-weight: 600;
  font-size: var(--text-sm);
}

.proposal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
}

.proposal-body p {
  margin: 0;
}

.proposal--discarded .proposal-summary,
.proposal--undone .proposal-result {
  color: var(--p-text-muted-color);
  text-decoration: line-through;
}

.proposal-result,
.proposal-next,
.proposal-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
  font-size: var(--text-sm);
}

.proposal-result {
  color: var(--p-green-600);
}

.proposal-next {
  color: var(--p-text-muted-color);
}


.proposal-error {
  color: var(--p-red-600);
}

.proposal-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* A thumb-sized target (44px), the same for link and button. */
.proposal-action {
  min-height: 44px;
  text-decoration: none;
}
</style>
