<script setup lang="ts">
/**
 * Profil › Verbindungen (Haus › Anlagen, stages 6 and 7): personal access
 * tokens an AI client sends to /mcp, connections a client made through
 * OAuth, and what was written through them, with "Rückgängig" per entry.
 */
import { computed, onMounted, ref } from 'vue'
import Button from 'primevue/button'
import Card from 'primevue/card'
import Checkbox from 'primevue/checkbox'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import Select from 'primevue/select'
import Tag from 'primevue/tag'
import { useConfirm } from 'primevue/useconfirm'
import { RouterLink } from 'vue-router'
import {
  createMcpToken,
  deleteMcpToken,
  getMcpConnections,
  listMcpChanges,
  mcpEndpointUrl,
  revokeMcpToken,
  undoMcpChange,
  type McpChange,
  type McpCreatedToken,
  type McpScope,
  type McpScopeChoice,
  type McpToken,
} from '../../api/mcp'

const confirm = useConfirm()

const tokens = ref<McpToken[]>([])
const scopes = ref<McpScopeChoice[]>([])
const changes = ref<McpChange[]>([])
const endpoint = ref('')
const error = ref<string | null>(null)
const loaded = ref(false)

const name = ref('')
const chosen = ref<McpScope[]>(['home:read'])
const expiry = ref<number | null>(365)
const creating = ref(false)
const created = ref<McpCreatedToken | null>(null)
const copied = ref<'token' | 'url' | null>(null)
const busy = ref<number | null>(null)

const EXPIRY = [
  { label: '30 Tage', value: 30 },
  { label: '90 Tage', value: 90 },
  { label: '1 Jahr', value: 365 },
  { label: 'Unbegrenzt', value: null },
]

const anyAvailable = computed(() => scopes.value.some((s) => s.available))
const scopeLabel = (s: McpScope) => scopes.value.find((x) => x.scope === s)?.label ?? s

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function when(iso: string | null): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })
}

function state(t: McpToken): { label: string; severity: 'success' | 'secondary' | 'danger' } {
  if (t.revokedAt) return { label: 'Widerrufen', severity: 'danger' }
  if (t.expiresAt && Date.parse(t.expiresAt) <= Date.now()) return { label: 'Abgelaufen', severity: 'secondary' }
  return { label: 'Aktiv', severity: 'success' }
}

async function load() {
  try {
    const [c, ch] = await Promise.all([getMcpConnections(), listMcpChanges()])
    tokens.value = c.tokens
    scopes.value = c.scopes
    endpoint.value = mcpEndpointUrl(c.endpointPath)
    chosen.value = chosen.value.filter((s) => c.scopes.some((x) => x.scope === s && x.available))
    changes.value = ch
    error.value = null
  } catch (e) {
    error.value = message(e)
  } finally {
    loaded.value = true
  }
}

async function create() {
  if (!name.value.trim() || !chosen.value.length) return
  creating.value = true
  try {
    created.value = await createMcpToken({ name: name.value.trim(), scopes: chosen.value, expiresInDays: expiry.value })
    name.value = ''
    await load()
  } catch (e) {
    error.value = message(e)
  } finally {
    creating.value = false
  }
}

async function copy(text: string, what: 'token' | 'url') {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = what
    setTimeout(() => { if (copied.value === what) copied.value = null }, 2000)
  } catch {
    /* the field stays selectable */
  }
}

function revoke(t: McpToken) {
  confirm.require({
    header: 'Verbindung widerrufen',
    message: `„${t.name}“ widerrufen? Der Client kann danach nichts mehr lesen oder schreiben.`,
    icon: 'pi pi-exclamation-triangle',
    rejectLabel: 'Abbrechen',
    acceptLabel: 'Widerrufen',
    acceptClass: 'p-button-danger',
    accept: async () => {
      busy.value = t.id
      try {
        await revokeMcpToken(t.id)
        await load()
      } catch (e) {
        error.value = message(e)
      } finally {
        busy.value = null
      }
    },
  })
}

async function remove(t: McpToken) {
  busy.value = t.id
  try {
    await deleteMcpToken(t.id)
    await load()
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function undo(c: McpChange) {
  busy.value = -c.id
  try {
    await undoMcpChange(c.id)
    await load()
  } catch (e) {
    error.value = `Nicht rückgängig gemacht: ${message(e)}`
  } finally {
    busy.value = null
  }
}

onMounted(load)
</script>

<template>
  <Card class="mcp">
    <template #title>Verbindungen</template>
    <template #content>
      <p class="description">
        Ein KI-Assistent, der MCP versteht (eine Chat-App, ein Sprachassistent), kann mit einem Zugriffstoken
        das Hausbuch lesen und hineinschreiben: Notizen, Messwerte, Bestände. Jeder Eintrag trägt den Namen der
        Verbindung und lässt sich hier rückgängig machen.
      </p>
      <p class="description">
        In einer Chat-App, die eigene Connectors mit Anmeldung kennt, genügt die Adresse unten: die App fragt
        hier nach, du erlaubst den Zugriff, und die Verbindung erscheint in dieser Liste. Andere Clients
        bekommen ein Zugriffstoken.
      </p>

      <Message v-if="error" severity="error" :closable="true" class="mb" @close="error = null">{{ error }}</Message>

      <div v-if="endpoint" class="endpoint mb">
        <span class="label">Adresse</span>
        <code>{{ endpoint }}</code>
        <Button
          :icon="copied === 'url' ? 'pi pi-check' : 'pi pi-copy'"
          text
          rounded
          size="small"
          aria-label="Adresse kopieren"
          @click="copy(endpoint, 'url')"
        />
      </div>

      <Message v-if="created" severity="success" :closable="true" class="mb" @close="created = null">
        <div class="created">
          <span>Token für „{{ created.name }}“ — nur jetzt sichtbar. Im Client als <code>Authorization: Bearer …</code> eintragen.</span>
          <div class="token-row">
            <code class="token">{{ created.token }}</code>
            <Button
              :icon="copied === 'token' ? 'pi pi-check' : 'pi pi-copy'"
              text
              rounded
              size="small"
              aria-label="Token kopieren"
              @click="copy(created.token, 'token')"
            />
          </div>
        </div>
      </Message>

      <Message v-if="loaded && !anyAvailable" severity="info" :closable="false" class="mb">
        Für eine Verbindung braucht es Zugriff auf das Haus oder die Zähler.
      </Message>

      <form v-else-if="loaded" class="create mb" @submit.prevent="create">
        <InputText v-model="name" placeholder="Name, z. B. „Telefon“" aria-label="Name der Verbindung" class="name-input" />
        <div class="scopes" role="group" aria-label="Was die Verbindung darf">
          <label v-for="s in scopes" :key="s.scope" class="scope" :class="{ unavailable: !s.available }">
            <Checkbox v-model="chosen" :value="s.scope" :disabled="!s.available" :input-id="`scope-${s.scope}`" />
            <span>{{ s.label }}</span>
          </label>
        </div>
        <Select v-model="expiry" :options="EXPIRY" option-label="label" option-value="value" aria-label="Gültig für" />
        <Button
          type="submit"
          label="Token erstellen"
          icon="pi pi-key"
          :loading="creating"
          :disabled="!name.trim() || !chosen.length"
        />
      </form>

      <ul v-if="tokens.length" class="tokens">
        <li v-for="t in tokens" :key="t.id" class="token-item">
          <div class="token-main">
            <strong>{{ t.name }}</strong>
            <Tag :value="state(t).label" :severity="state(t).severity" />
            <span v-if="t.viaOAuth" class="muted">angemeldet über die App</span>
          </div>
          <div class="muted">{{ t.scopes.map(scopeLabel).join(' · ') }}</div>
          <div class="muted">
            Erstellt {{ when(t.createdAt) }} · zuletzt benutzt {{ when(t.lastUsedAt) }}<template v-if="t.expiresAt"> · gültig bis {{ when(t.expiresAt) }}</template>
          </div>
          <div class="token-actions">
            <Button
              v-if="state(t).label === 'Aktiv'"
              label="Widerrufen"
              severity="danger"
              text
              size="small"
              :loading="busy === t.id"
              @click="revoke(t)"
            />
            <Button v-else label="Entfernen" text size="small" :loading="busy === t.id" @click="remove(t)" />
          </div>
        </li>
      </ul>

      <template v-if="changes.length">
        <h3 class="sub">Zuletzt geschrieben</h3>
        <ul class="changes">
          <li v-for="c in changes" :key="c.id" class="change" :class="{ undone: c.undoneAt }">
            <div class="change-text">
              <RouterLink v-if="c.route && !c.undoneAt" :to="c.route">{{ c.summary }}</RouterLink>
              <span v-else>{{ c.summary }}</span>
              <span class="muted">via {{ c.clientName }} · {{ when(c.createdAt) }}<template v-if="c.undoneAt"> · rückgängig gemacht</template></span>
            </div>
            <Button
              v-if="!c.undoneAt"
              label="Rückgängig"
              icon="pi pi-undo"
              text
              size="small"
              :loading="busy === -c.id"
              @click="undo(c)"
            />
          </li>
        </ul>
      </template>
    </template>
  </Card>
</template>

<style scoped>
.description,
.muted {
  color: var(--p-text-muted-color);
}

.description {
  margin-bottom: var(--space-4);
}

.muted {
  font-size: var(--text-sm);
}

.mb {
  margin-bottom: var(--space-4);
}

.endpoint,
.token-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.endpoint .label {
  font-weight: 600;
  color: var(--p-text-muted-color);
}

code {
  overflow-wrap: anywhere;
}

.created {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.token {
  font-size: var(--text-sm);
}

.create {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.name-input {
  min-width: 14rem;
  flex: 1 1 14rem;
}

.scopes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  flex-basis: 100%;
}

.scope {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.scope.unavailable {
  color: var(--p-text-muted-color);
}

.tokens,
.changes {
  list-style: none;
  margin: 0;
  padding: 0;
}

.token-item,
.change {
  border-top: 1px solid var(--p-content-border-color);
  padding: var(--space-3) 0;
}

.token-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.token-actions {
  margin-top: var(--space-1);
}

.sub {
  font-size: var(--text-base);
  margin: var(--space-4) 0 var(--space-2);
}

.change {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
}

.change-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.change.undone .change-text > :first-child {
  text-decoration: line-through;
  color: var(--p-text-muted-color);
}
</style>
