<script setup lang="ts">
/**
 * The assistant (documentation/plans/ki-assistent.md, stage 3, #1528).
 *
 * One chat over everything the user may see. A question is posted to the
 * server, which runs the model and the tools as this user; the answer streams
 * in over a WebSocket that only watches the turn, and the rows the tools found
 * render beside it with the module's own rows and a link to the list page.
 *
 * The open conversation lives in `?c=<id>`, so a reload or a link shows it.
 * `?context=document:12,…` (from a selection or "Antwort entwerfen", #1534)
 * starts a new conversation with that working set, `?prompt=` fills the
 * question field.
 */
import { computed, nextTick, onMounted, provide, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Button from 'primevue/button'
import Drawer from 'primevue/drawer'
import Message from 'primevue/message'
import Menu from 'primevue/menu'
import type { MenuItem } from 'primevue/menuitem'
import { useConfirm } from 'primevue/useconfirm'
import PageLayout from '../components/layout/PageLayout.vue'
import { navigatedFromHistory } from '../utils/scrollMemory'
import ErrorBanner from '../components/layout/ErrorBanner.vue'
import AssistantComposer from '../components/assistant/AssistantComposer.vue'
import AssistantMessage from '../components/assistant/AssistantMessage.vue'
import ConversationList from '../components/assistant/ConversationList.vue'
import ContextMeter from '../components/assistant/ContextMeter.vue'
import {
  askStreaming,
  cancelTurn,
  createConversation,
  deleteConversation,
  getConversation,
  getAssistantSettings,
  getModelGate,
  listConversations,
  newTurnId,
  setConversationContext,
  updateAssistantSettings,
  TURN_LOST,
  type AssistantSettings,
  type ContextItem,
  type ConversationMessage,
  type ConversationSummary,
  type ModelGate,
} from '../api/assistant'
import { parseContextQuery } from '../utils/assistantContext'
import { ApiError } from '../api/client'
import { useAuthStore } from '../stores/auth'
import { draftTitleOf, TEXT_DRAFT_STATE_KEY, type TextDraft } from '../utils/markdown'
import { useAtLeast } from '../composables/useBreakpoint'
import { applyEvent, emptyTurn, suggestedQuestions, type LiveTurn, type TurnDraft } from '../utils/assistantTurn'
import { latestUsage } from '../utils/contextUsage'
import { CONTINUE_AFTER_PROPOSAL } from '../utils/proposalEffects'
import { continuationNote } from '../utils/continuationNote'

/** How long the server usually needs to name a new conversation. */
const TITLE_RELOAD_MS = 8000

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

// An answer worth keeping opens as a new text document, ready to edit and save.
const mayKeep = computed(() => auth.hasPermission('module.documents') && auth.hasPermission('documents.upload'))
function keepAsDocument(content: string) {
  const draft: TextDraft = { title: draftTitleOf(content, new Date().toLocaleDateString('de-DE')), markdown: content }
  void router.push({ name: 'dokumente-text-neu', state: { [TEXT_DRAFT_STATE_KEY]: { ...draft } } })
}
const confirm = useConfirm()
const wide = useAtLeast('lg')

const conversations = ref<ConversationSummary[]>([])
/**
 * The drafts of an answer given in this visit stay with it (folded): what the
 * user read while it was written does not vanish when it is done. The server
 * keeps only the answer, so a reload shows that alone.
 */
const messages = ref<(ConversationMessage & { drafts?: TurnDraft[] })[]>([])
/** The working set of the open conversation. */
const context = ref<ContextItem[]>([])
const live = ref<LiveTurn | null>(null)
/** Whether the loaded model takes questions; a failed lookup says nothing. */
const gate = ref<ModelGate | null>(null)

async function loadGate() {
  try {
    gate.value = await getModelGate()
  } catch {
    gate.value = null
  }
}
/** The conversation the running turn belongs to. */
const liveFor = ref<number | null>(null)
const draft = ref('')
const busy = ref(false)
/** The running turn, for "Abbrechen". */
const turnId = ref<string | null>(null)
const cancelling = ref(false)
const loaded = ref(false)
const loadError = ref<string | null>(null)
const sendError = ref<string | null>(null)
const drawerOpen = ref(false)
/** The assistant's settings; the menu shows them only where this installation runs programs. */
const settings = ref<AssistantSettings | null>(null)
const settingsMenu = ref<InstanceType<typeof Menu> | null>(null)
const settingsItems = computed<MenuItem[]>(() => settings.value?.scripts_available
  ? [{
      label: 'Programme vor dem Ausführen zeigen',
      icon: settings.value.review_scripts ? 'pi pi-check-square' : 'pi pi-stop',
      command: () => { void toggleReviewScripts() },
    }]
  : [])

async function loadSettings(): Promise<void> {
  try {
    settings.value = await getAssistantSettings()
  } catch {
    settings.value = null
  }
}

async function toggleReviewScripts(): Promise<void> {
  if (!settings.value) return
  try {
    settings.value = await updateAssistantSettings({ review_scripts: !settings.value.review_scripts })
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : 'Die Einstellung konnte nicht gespeichert werden.'
  }
}

const composer = ref<InstanceType<typeof AssistantComposer> | null>(null)

const activeId = computed<number | null>(() => {
  const id = Number(route.query.c)
  return Number.isInteger(id) && id > 0 ? id : null
})

const suggestions = computed(() => suggestedQuestions((p) => auth.hasPermission(p)))
/** How full the window got in the newest answer of the open conversation. */
const usage = computed(() => latestUsage(messages.value))

/** The document scrolls (issue #1674); the newest message is at its end. */
function scrollToEnd() {
  void nextTick(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
  })
}

async function loadConversations() {
  try {
    conversations.value = (await listConversations()).conversations
    loadError.value = null
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : 'Unterhaltungen konnten nicht geladen werden'
  }
}

/** Set while a new conversation is being opened by its first question. */
let openedBySend: number | null = null

async function loadConversation(id: number | null) {
  if (id === null) {
    messages.value = []
    context.value = []
    return
  }
  if (id === openedBySend) return
  try {
    const detail = await getConversation(id)
    messages.value = detail.messages
    context.value = detail.context ?? []
    loadError.value = null
    // Coming back from a row opened out of an answer, `PageLayout` puts the
    // reader on that row (or the offset they left); anything else starts at
    // the newest message.
    if (!navigatedFromHistory()) scrollToEnd()
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : 'Die Unterhaltung konnte nicht geladen werden'
    messages.value = []
  }
}

watch(activeId, (id) => void loadConversation(id))

/** A selection handed over in the URL becomes a new conversation's working set. */
async function startFromQuery(): Promise<void> {
  const refs = parseContextQuery(route.query.context)
  const prompt = typeof route.query.prompt === 'string' ? route.query.prompt : ''
  if (!refs.length && !prompt && route.query.context === undefined) return
  const { context: _c, prompt: _p, ...rest } = route.query
  if (prompt) draft.value = prompt
  if (!refs.length) {
    await router.replace({ query: rest })
    return
  }
  try {
    const created = await createConversation(undefined, refs)
    await router.replace({ query: { ...rest, c: String(created.id) } })
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : 'Die Unterhaltung konnte nicht angelegt werden'
    await router.replace({ query: rest })
  }
}

async function removeFromContext(item: ContextItem) {
  const id = activeId.value
  if (id === null) return
  const next = context.value.filter((c) => !(c.type === item.type && c.id === item.id))
  try {
    context.value = (await setConversationContext(id, next.map((c) => ({ type: c.type, id: c.id })))).context
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : 'Der Kontext konnte nicht geändert werden'
  }
}

const CONTEXT_ICONS: Record<ContextItem['type'], string> = {
  document: 'pi pi-file',
  photo: 'pi pi-image',
  transaction: 'pi pi-euro',
}

onMounted(async () => {
  await startFromQuery()
  await Promise.all([loadConversations(), loadConversation(activeId.value), loadGate(), loadSettings()])
  loaded.value = true
  void nextTick(() => composer.value?.focus())
})

function openConversation(id: number | null) {
  drawerOpen.value = false
  sendError.value = null
  const { c: _c, ...rest } = route.query
  void router.push({ query: id === null ? rest : { ...rest, c: String(id) } })
  void nextTick(() => composer.value?.focus())
}

function sendErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined
  if (code === 'unavailable') return 'Das Modell ist gerade beschäftigt oder wird neu geladen. Bitte gleich noch einmal versuchen.'
  if (code === 'resource_exhausted') return 'Zu viele Fragen in kurzer Zeit. Bitte einen Moment warten.'
  if (code === 'failed_precondition') return 'Diese Unterhaltung ist zu lang geworden. Bitte eine neue beginnen.'
  if (code === TURN_LOST) return 'Die Verbindung zur laufenden Antwort ist abgerissen. Sobald sie fertig ist, steht sie in der Unterhaltung – bitte die Seite gleich neu laden.'
  return e instanceof Error ? e.message : 'Die Frage konnte nicht beantwortet werden.'
}

async function cancel() {
  const id = turnId.value
  if (!id || cancelling.value) return
  cancelling.value = true
  try {
    // False only in the moment before the question reached the server.
    if (!(await cancelTurn(id)).cancelled) cancelling.value = false
  } catch {
    // The answer goes on; the button is there to try again.
    cancelling.value = false
  }
}

async function send(question: string) {
  if (busy.value) return
  busy.value = true
  sendError.value = null
  let conversationId = activeId.value
  try {
    if (conversationId === null) {
      const created = await createConversation()
      conversations.value = [created, ...conversations.value]
      conversationId = created.id
      openedBySend = created.id
      messages.value = []
      await router.replace({ query: { ...route.query, c: String(created.id) } })
    }

    messages.value = [...messages.value, {
      id: -Date.now(), role: 'user', content: question, blocks: [], created_at: new Date().toISOString(),
    }]
    live.value = emptyTurn()
    liveFor.value = conversationId
    scrollToEnd()

    // The stream is opened before the turn starts and replays what it
    // missed; the answer comes over it, so no request waits for the model
    // (a proxy cuts one off after 100 s).
    const thisTurn = newTurnId()
    turnId.value = thisTurn
    const res = await askStreaming(conversationId, question, thisTurn, (event) => {
      if (!live.value || activeId.value !== conversationId) return
      live.value = applyEvent(live.value, event)
      scrollToEnd()
    })
    // Someone may have opened another conversation meanwhile; the answer is
    // stored with its own and shows when that one is opened again.
    if (activeId.value === conversationId) {
      messages.value = [...messages.value, {
        id: res.message_id,
        role: 'assistant',
        content: res.answer,
        blocks: res.blocks,
        context_usage: res.context_usage ?? null,
        drafts: live.value?.drafts,
        created_at: new Date().toISOString(),
      }]
    }
    void loadConversations()
    // The server names a new conversation after its first answer, in the
    // background; look again once that has had time to finish.
    if (openedBySend === conversationId) setTimeout(() => void loadConversations(), TITLE_RELOAD_MS)
  } catch (e) {
    if (e instanceof ApiError && e.code === TURN_LOST && conversationId !== null) {
      // The turn may still finish on the server and be stored; what is
      // stored so far shows, and the question stays in the field.
      sendError.value = sendErrorText(e)
      if (!draft.value && !continuationNote(question)) draft.value = question
      if (activeId.value === conversationId) {
        openedBySend = null
        await loadConversation(conversationId)
      }
      return
    }
    // The loaded model may have been refused since the page opened.
    if (e instanceof ApiError && e.code === 'failed_precondition') await loadGate()
    // Stopped on purpose: no error, only the question back in the field.
    if (gate.value?.state === 'blocked') sendError.value = gate.value.message
    else if (!(e instanceof ApiError && e.code === 'canceled')) sendError.value = sendErrorText(e)
    // The question stays in the field, so asking again is one key away.
    if (!draft.value && !continuationNote(question)) draft.value = question
    messages.value = messages.value.filter((m) => m.id >= 0)
  } finally {
    live.value = null
    liveFor.value = null
    turnId.value = null
    cancelling.value = false
    busy.value = false
    openedBySend = null
    scrollToEnd()
    void nextTick(() => composer.value?.focus())
  }
  // A continuation that waited for this answer goes on, in its own conversation.
  const next = queuedContinuation
  queuedContinuation = null
  if (next && next.conversationId === activeId.value) void send(next.message)
}

// A card the assistant said it would go on after (create the folder, then
// its PDF): once it ran, the page asks the rest of the question. While an
// answer is still coming, the question waits until it ended — never in the
// question field, where the app's own sentence read like the user's.
let queuedContinuation: { conversationId: number | null; message: string } | null = null
provide(CONTINUE_AFTER_PROPOSAL, (message: string) => {
  if (busy.value) {
    queuedContinuation = { conversationId: activeId.value, message }
    return
  }
  void send(message)
})

function remove(conversation: ConversationSummary) {
  confirm.require({
    message: `Die Unterhaltung „${conversation.title || 'Neue Unterhaltung'}“ mit allen Fragen und Antworten löschen?`,
    header: 'Unterhaltung löschen',
    icon: 'pi pi-exclamation-triangle',
    rejectLabel: 'Abbrechen',
    acceptLabel: 'Löschen',
    acceptClass: 'p-button-danger',
    accept: async () => {
      try {
        await deleteConversation(conversation.id)
        conversations.value = conversations.value.filter((c) => c.id !== conversation.id)
        if (activeId.value === conversation.id) openConversation(null)
      } catch (e) {
        loadError.value = e instanceof Error ? e.message : 'Die Unterhaltung konnte nicht gelöscht werden'
      }
    },
  })
}
</script>

<template>
  <PageLayout
    title="Assistent"
    width="wide"
    :ready="loaded"
  >
    <template #actions>
      <Button
        v-if="!wide"
        icon="pi pi-list"
        label="Unterhaltungen"
        severity="secondary"
        text
        @click="drawerOpen = true"
      />
      <Button
        v-if="activeId !== null"
        icon="pi pi-plus"
        label="Neue Unterhaltung"
        severity="secondary"
        text
        @click="openConversation(null)"
      />
    </template>

    <template v-if="settingsItems.length" #menu>
      <Button
        icon="pi pi-ellipsis-v"
        text
        rounded
        severity="secondary"
        aria-label="Einstellungen des Assistenten"
        aria-haspopup="true"
        v-tooltip.bottom="'Einstellungen des Assistenten'"
        @click="(e: Event) => settingsMenu?.toggle(e)"
      />
      <Menu ref="settingsMenu" :model="settingsItems" :popup="true" />
    </template>

    <template #notice>
      <ErrorBanner v-if="loadError" :message="loadError" closable @retry="loadConversations" @close="loadError = null" />
      <Message v-if="gate?.message" :severity="gate.state === 'blocked' ? 'warn' : 'info'">
        {{ gate.message }}
      </Message>
    </template>

    <div class="assistant">
      <aside v-if="wide" class="side page-aside">
        <ConversationList
          :conversations="conversations"
          :active-id="activeId"
          @select="openConversation"
          @start="openConversation(null)"
          @remove="remove"
        />
      </aside>

      <section class="chat" aria-label="Unterhaltung">
        <div class="messages" aria-live="polite">
          <div v-if="!messages.length && !live" class="intro">
            <i class="pi pi-comments intro-icon" aria-hidden="true" />
            <p class="intro-text">
              Frag in deinen eigenen Worten. Der Assistent sieht nach, was du in der App sehen darfst,
              und zeigt die gefundenen Einträge zum Öffnen.
            </p>
            <ul v-if="suggestions.length" class="suggestions" aria-label="Vorschläge">
              <li v-for="s in suggestions" :key="s">
                <Button :label="s" severity="secondary" outlined size="small" :disabled="busy" @click="send(s)" />
              </li>
            </ul>
          </div>

          <AssistantMessage
            v-for="m in messages"
            :key="m.id"
            :role="m.role"
            :content="m.content"
            :blocks="m.blocks"
            :drafts="m.drafts"
            :message-id="m.id > 0 ? m.id : undefined"
            :keepable="mayKeep"
            @keep="keepAsDocument"
          />
          <AssistantMessage
            v-if="live && liveFor === activeId"
            role="assistant"
            :content="live.text"
            :drafts="live.drafts"
            :steps="live.steps"
            :blocks="live.blocks"
            :error="live.error"
            pending
          />
        </div>

        <!-- The question field stays at the bottom of the screen while the
             conversation scrolls with the document above it. -->
        <div class="dock page-dock">
          <p v-if="sendError" class="send-error" role="alert">
            <i class="pi pi-exclamation-circle" aria-hidden="true" />
            {{ sendError }}
          </p>
          <div v-if="context.length" class="context" aria-label="Arbeitskontext">
            <span class="context-label">Kontext</span>
            <ul class="context-items">
              <li
                v-for="c in context"
                :key="`${c.type}:${c.id}`"
                class="context-item"
                :class="{ 'context-item--hidden': !c.visible }"
              >
                <i :class="CONTEXT_ICONS[c.type]" aria-hidden="true" />
                <span class="context-text">{{ c.label }}</span>
                <Button
                  icon="pi pi-times"
                  text
                  rounded
                  size="small"
                  :aria-label="`${c.label} aus dem Kontext entfernen`"
                  :disabled="busy"
                  @click="removeFromContext(c)"
                />
              </li>
            </ul>
          </div>
          <AssistantComposer
            ref="composer"
            v-model="draft"
            :busy="busy"
            :cancellable="turnId !== null"
            :cancelling="cancelling"
            @send="send"
            @cancel="cancel"
          />
          <ContextMeter v-if="usage && activeId !== null" :usage="usage" />
        </div>
      </section>
    </div>

    <Drawer v-model:visible="drawerOpen" header="Unterhaltungen" position="left" class="conversations-drawer">
      <ConversationList
        :conversations="conversations"
        :active-id="activeId"
        @select="openConversation"
        @start="openConversation(null)"
        @remove="remove"
      />
    </Drawer>
  </PageLayout>
</template>

<style scoped>
/* Page frame and title: PageLayout (issue #1272). The conversation scrolls
   with the document (issue #1674), so a tap on the iOS status bar goes back
   to its first message; the menu stays put in the sticky stack and the
   question field at the bottom (`.page-dock`). */
.assistant {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: var(--space-4);
}

@media (min-width: 1024px) {
  .assistant {
    grid-template-columns: 16rem minmax(0, 1fr);
  }
}

.side {
  overscroll-behavior: contain;
  border-right: 1px solid var(--p-content-border-color);
  padding-right: var(--space-2);
}

.chat {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.messages {
  /* The containing block of the visually hidden headings inside, so they
     stay beside their message instead of being placed against <main>. */
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  /* Room for the focus rings of the rows and links inside the scroller. */
  padding: var(--focus-ring-reach);
}

.dock {
  padding-block: var(--space-2);
  background: var(--p-content-hover-background);
}

.intro {
  margin: var(--space-5) 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  text-align: center;
  color: var(--p-text-muted-color);
}

.intro-icon {
  font-size: var(--text-4xl);
}

.intro-text {
  margin: 0;
  max-width: 32rem;
}

.suggestions {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
}

.suggestions :deep(.p-button) {
  white-space: normal;
  text-align: left;
}

.context {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
  font-size: var(--text-sm);
}

.context-label {
  color: var(--p-text-muted-color);
}

.context-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  min-width: 0;
}

.context-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  max-width: 100%;
  padding-left: var(--space-2);
  border: 1px solid var(--p-content-border-color);
  border-radius: 1rem;
  background: var(--p-content-hover-background);
}

.context-item--hidden {
  color: var(--p-text-muted-color);
}

.context-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 16rem;
}

.send-error {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
  font-size: var(--text-sm);
  color: var(--p-red-600);
}
</style>
