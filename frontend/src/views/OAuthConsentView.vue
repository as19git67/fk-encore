<script setup lang="ts">
/**
 * Verbindung erlauben (Haus › Anlagen, stage 7): an AI client — a custom
 * connector in a chat app — asks to read and write the house handbook over
 * MCP. The server checked the request before sending the browser here; this
 * page shows who asks and for what, and sends the browser back to the
 * client with a code or with "declined".
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import Button from 'primevue/button'
import Card from 'primevue/card'
import Checkbox from 'primevue/checkbox'
import Message from 'primevue/message'
import PageLayout from '../components/layout/PageLayout.vue'
import {
  answerOAuthConsent,
  getOAuthConsentInfo,
  type McpScope,
  type OAuthConsentInfo,
  type OAuthRequest,
} from '../api/mcp'

const KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'scope',
  'state',
  'resource',
] as const

const route = useRoute()

const request = computed<OAuthRequest>(() => {
  const out: OAuthRequest = {}
  for (const k of KEYS) {
    const v = route.query[k]
    if (typeof v === 'string') out[k] = v
  }
  return out
})

const info = ref<OAuthConsentInfo | null>(null)
const chosen = ref<McpScope[]>([])
const error = ref<string | null>(null)
const busy = ref<'allow' | 'deny' | null>(null)
const anyAvailable = computed(() => info.value?.scopes.some((s) => s.available) ?? false)

onMounted(async () => {
  try {
    info.value = await getOAuthConsentInfo(request.value)
    chosen.value = info.value.scopes.filter((s) => s.available).map((s) => s.scope)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
})

async function answer(allow: boolean) {
  busy.value = allow ? 'allow' : 'deny'
  try {
    const { redirectTo } = await answerOAuthConsent(request.value, allow, allow ? chosen.value : undefined)
    window.location.assign(redirectTo)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    busy.value = null
  }
}
</script>

<template>
  <PageLayout title="Verbindung erlauben" width="normal">
    <Card class="consent">
      <template #content>
        <Message v-if="error" severity="error" :closable="false" class="mb">
          Diese Anfrage lässt sich nicht beantworten: {{ error }}
        </Message>

        <template v-if="info">
          <p class="lead">
            <strong>„{{ info.clientName }}“</strong> möchte als Verbindung auf dein Hausbuch zugreifen.
            Danach geht es zurück zu <strong>{{ info.redirectHost }}</strong>.
          </p>
          <p class="muted">
            Die Verbindung handelt mit deinen Rechten. Was sie schreibt, trägt ihren Namen und lässt sich
            unter Profil › Verbindungen rückgängig machen; dort lässt sie sich auch jederzeit widerrufen.
          </p>

          <Message v-if="!anyAvailable" severity="warn" :closable="false" class="mb">
            Für eine Verbindung braucht es Zugriff auf das Haus oder die Zähler.
          </Message>

          <div class="scopes" role="group" aria-label="Was die Verbindung darf">
            <label v-for="s in info.scopes" :key="s.scope" class="scope" :class="{ unavailable: !s.available }">
              <Checkbox v-model="chosen" :value="s.scope" :disabled="!s.available" :input-id="`consent-${s.scope}`" />
              <span>{{ s.label }}<template v-if="!s.available"> (fehlt dir)</template></span>
            </label>
          </div>

          <div class="actions">
            <Button
              label="Ablehnen"
              severity="secondary"
              outlined
              :loading="busy === 'deny'"
              :disabled="busy !== null"
              @click="answer(false)"
            />
            <Button
              label="Erlauben"
              icon="pi pi-check"
              :loading="busy === 'allow'"
              :disabled="busy !== null || !chosen.length"
              @click="answer(true)"
            />
          </div>
        </template>
      </template>
    </Card>
  </PageLayout>
</template>

<style scoped>
.consent {
  max-width: 40rem;
}

.lead {
  margin: 0 0 var(--space-3);
}

.muted {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
  margin: 0 0 var(--space-4);
}

.mb {
  margin-bottom: var(--space-4);
}

.scopes {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.scope {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.scope.unavailable {
  color: var(--p-text-muted-color);
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
}
</style>
