<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import Card from 'primevue/card'
import Chip from 'primevue/chip'
import Button from 'primevue/button'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import InputText from 'primevue/inputtext'
import Password from 'primevue/password'
import Message from 'primevue/message'
import ToggleSwitch from 'primevue/toggleswitch'
import Textarea from 'primevue/textarea'
import PageLayout from '../components/layout/PageLayout.vue'
import McpConnections from '../components/profile/McpConnections.vue'
import ScrollX from '../components/layout/ScrollX.vue'
import { useAuthStore } from '../stores/auth'
import {
  listPasskeys,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  deletePasskey,
  type PasskeyInfo,
} from '../api/passkeys'
import { changePassword, getPostalAddress, setPostalAddress } from '../api/users'
import {
  getGroupReviewAdoption,
  setGroupReviewAdoption,
  getCollapseOrientationVariants,
  setCollapseOrientationVariants,
} from '../api/photos'
import { formatDateShort } from '../utils/dateFormat'
import {
  startRegistration,
  browserSupportsWebAuthn,
} from '@simplewebauthn/browser'
import { usePushNotifications } from '../composables/usePushNotifications'
import {
  getPushPreferences,
  updatePushPreferences,
  listPushSubscriptions,
  deletePushSubscription,
  deleteAllPushSubscriptions,
  type NotificationKind,
  type NotificationPrefs,
  type PushSubscriptionSummary,
} from '../api/push'

const auth = useAuthStore()
// Profil › Verbindungen: AI clients over MCP need the house or the meters.
const mayConnect = computed(() => {
  const p = auth.user?.permissions ?? []
  return p.includes('home.view') || p.includes('meters.view')
})

// ── Orientation variants (portrait + landscape of one motif) ───────────────
// Global switch, documentation/plans/orientierungs-varianten.md. On: every list
// shows only the side of a format group that fits the screen.
const variantsEnabled = ref(true)
const variantsBusy = ref(false)
const variantsError = ref('')

async function handleVariantsToggle(value: boolean) {
  variantsBusy.value = true
  variantsError.value = ''
  try {
    const res = await setCollapseOrientationVariants(value)
    variantsEnabled.value = res.enabled
  } catch (err) {
    variantsEnabled.value = !value
    variantsError.value = (err as Error).message || 'Einstellung konnte nicht gespeichert werden.'
  } finally {
    variantsBusy.value = false
  }
}

// ── Adopting other people's group reviews ─────────────────────────────────
// Global default; documentation/group-review-adoption.md. Albums can override it.
const adoptionEnabled = ref(true)
const adoptionBusy = ref(false)
const adoptionError = ref('')

async function handleAdoptionToggle(value: boolean) {
  adoptionBusy.value = true
  adoptionError.value = ''
  try {
    const res = await setGroupReviewAdoption(value)
    adoptionEnabled.value = res.enabled
  } catch (err) {
    // Put the switch back where it was — the server decides, not the UI.
    adoptionEnabled.value = !value
    adoptionError.value = (err as Error).message || 'Einstellung konnte nicht gespeichert werden.'
  } finally {
    adoptionBusy.value = false
  }
}

const passkeys = ref<PasskeyInfo[]>([])
const loading = ref(true)
const error = ref('')
const passkeyName = ref('')
const registering = ref(false)
const supportsPasskey = browserSupportsWebAuthn()

async function loadPasskeys() {
  loading.value = true
  error.value = ''
  try {
    const res = await listPasskeys()
    passkeys.value = res.passkeys
  } catch (err: any) {
    error.value = err.message || 'Fehler beim Laden der Passkeys'
  } finally {
    loading.value = false
  }
}

async function handleRegisterPasskey() {
  error.value = ''
  registering.value = true
  try {
    const { challengeId, options } = await passkeyRegisterOptions()
    const credential = await startRegistration({ optionsJSON: options })
    await passkeyRegisterVerify(challengeId, credential, passkeyName.value || undefined)
    passkeyName.value = ''
    await loadPasskeys()
  } catch (err: any) {
    if (err.name === 'NotAllowedError') {
      error.value = 'Passkey-Registrierung abgebrochen'
    } else {
      error.value = err.message || 'Passkey-Registrierung fehlgeschlagen'
    }
  } finally {
    registering.value = false
  }
}

async function handleDeletePasskey(credentialId: string) {
  error.value = ''
  try {
    await deletePasskey(credentialId)
    await loadPasskeys()
  } catch (err: any) {
    error.value = err.message || 'Passkey konnte nicht gelöscht werden'
  }
}

function formatDate(dateStr: string) {
  return formatDateShort(dateStr)
}

// ── Password change ──────────────────────────────────────────────────────────
const pwCurrent = ref('')
const pwNew = ref('')
const pwConfirm = ref('')
const pwLoading = ref(false)
const pwError = ref('')
const pwSuccess = ref(false)

// ── Postal address: the sender block of the assistant's letters ─────────────
const address = ref('')
const addressBusy = ref(false)
const addressError = ref('')
const addressSaved = ref(false)

async function handleSaveAddress() {
  addressBusy.value = true
  addressError.value = ''
  addressSaved.value = false
  try {
    address.value = (await setPostalAddress(address.value)).postal_address ?? ''
    addressSaved.value = true
  } catch (err: any) {
    addressError.value = err.message || 'Die Anschrift konnte nicht gespeichert werden.'
  } finally {
    addressBusy.value = false
  }
}

async function handleChangePassword() {
  pwError.value = ''
  pwSuccess.value = false

  if (pwNew.value !== pwConfirm.value) {
    pwError.value = 'Neues Passwort und Bestätigung stimmen nicht überein.'
    return
  }
  if (pwNew.value.length < 8) {
    pwError.value = 'Das neue Passwort muss mindestens 8 Zeichen lang sein.'
    return
  }

  pwLoading.value = true
  try {
    await changePassword(pwCurrent.value, pwNew.value)
    pwSuccess.value = true
    pwCurrent.value = ''
    pwNew.value = ''
    pwConfirm.value = ''
  } catch (err: any) {
    pwError.value = err.message || 'Passwort konnte nicht geändert werden.'
  } finally {
    pwLoading.value = false
  }
}

// ── Push notifications ──────────────────────────────────────────────────────
const push = usePushNotifications()

const pushLabel = computed(() => {
  switch (push.status.value) {
    case 'unsupported':
      return 'Dein Browser unterstützt keine Push-Nachrichten.'
    case 'disabled-server':
      return 'Push ist auf dem Server nicht konfiguriert.'
    case 'denied':
      return 'Benachrichtigungen wurden im Browser blockiert. Bitte in den Browser-Einstellungen freigeben.'
    case 'subscribed':
      return 'Push-Nachrichten sind auf diesem Gerät aktiv.'
    case 'unsubscribed':
    default:
      if (otherDeviceSubscriptions.value.length > 0) {
        const n = otherDeviceSubscriptions.value.length
        return n === 1
          ? 'Push-Nachrichten sind auf diesem Gerät nicht aktiv, aber auf einem anderen Gerät weiterhin eingerichtet.'
          : `Push-Nachrichten sind auf diesem Gerät nicht aktiv, aber auf ${n} weiteren Geräten weiterhin eingerichtet.`
      }
      return 'Push-Nachrichten sind auf diesem Gerät nicht aktiv.'
  }
})

async function togglePush() {
  if (push.status.value === 'subscribed') {
    await push.unsubscribe()
  } else {
    await push.subscribe()
  }
  await loadServerSubscriptions()
}

// ── Server-side subscriptions (across devices) ─────────────────────────────
//
// The push.status above reflects only the *local* browser. Without this
// list a user who subscribed on another device sees "not active" on
// the current device and is confused why notifications still arrive.
const serverSubscriptions = ref<PushSubscriptionSummary[]>([])
const serverSubsLoading = ref(false)
const serverSubsError = ref('')
const removingSubId = ref<number | null>(null)
const removingAllSubs = ref(false)

const otherDeviceSubscriptions = computed(() =>
  serverSubscriptions.value.filter((s) => s.endpoint !== push.currentEndpoint.value),
)

const hasServerSubs = computed(() => serverSubscriptions.value.length > 0)

function describeUserAgent(ua: string | null): string {
  if (!ua) return 'Unbekanntes Gerät'
  const lower = ua.toLowerCase()
  let browser = 'Browser'
  if (lower.includes('edg/')) browser = 'Edge'
  else if (lower.includes('firefox/')) browser = 'Firefox'
  else if (lower.includes('chrome/')) browser = 'Chrome'
  else if (lower.includes('safari/')) browser = 'Safari'
  let platform = ''
  if (lower.includes('android')) platform = 'Android'
  else if (lower.includes('iphone') || lower.includes('ipad') || lower.includes('ios')) platform = 'iOS'
  else if (lower.includes('mac os')) platform = 'macOS'
  else if (lower.includes('windows')) platform = 'Windows'
  else if (lower.includes('linux')) platform = 'Linux'
  return platform ? `${browser} auf ${platform}` : browser
}

async function loadServerSubscriptions() {
  serverSubsLoading.value = true
  serverSubsError.value = ''
  try {
    const res = await listPushSubscriptions()
    serverSubscriptions.value = res.subscriptions
  } catch (err: any) {
    serverSubsError.value = err?.message || 'Geräteliste konnte nicht geladen werden.'
  } finally {
    serverSubsLoading.value = false
  }
}

async function removeServerSub(id: number) {
  removingSubId.value = id
  serverSubsError.value = ''
  try {
    await deletePushSubscription(id)
    serverSubscriptions.value = serverSubscriptions.value.filter((s) => s.id !== id)
  } catch (err: any) {
    serverSubsError.value = err?.message || 'Abmelden fehlgeschlagen.'
  } finally {
    removingSubId.value = null
  }
}

async function removeAllServerSubs() {
  removingAllSubs.value = true
  serverSubsError.value = ''
  try {
    await deleteAllPushSubscriptions()
    serverSubscriptions.value = []
    // The local browser also had a sub (if it was on the current
    // device). Unsubscribe locally so the OS-level permission state
    // matches the backend state.
    if (push.status.value === 'subscribed') {
      await push.unsubscribe()
    }
  } catch (err: any) {
    serverSubsError.value = err?.message || 'Abmelden fehlgeschlagen.'
  } finally {
    removingAllSubs.value = false
  }
}

// ── Per-type notification preferences ──────────────────────────────────────
interface NotificationTypeConfig {
  kind: NotificationKind
  label: string
  description: string
}

const NOTIFICATION_TYPES: NotificationTypeConfig[] = [
  { kind: 'photo_added', label: 'Neue Fotos', description: 'Jemand hat Fotos zu einem geteilten Album hinzugefügt' },
  { kind: 'album_shared', label: 'Album geteilt', description: 'Jemand hat ein Album mit dir geteilt' },
  { kind: 'photo_commented', label: 'Kommentare', description: 'Jemand hat ein Foto kommentiert' },
  { kind: 'photo_favorited', label: 'Favoriten', description: 'Jemand hat ein Foto favorisiert' },
  { kind: 'album_left', label: 'Freigabe verlassen', description: 'Jemand hat eine Albumfreigabe verlassen' },
  { kind: 'document_low_confidence', label: 'Dokumentklassifikation unsicher', description: 'Ein Dokument wurde mit niedriger Konfidenz klassifiziert und sollte geprüft werden' },
  { kind: 'document_failed', label: 'Dokumentverarbeitung fehlgeschlagen', description: 'Ein Dokument konnte nicht automatisch verarbeitet werden' },
  { kind: 'assistant_answer', label: 'Assistent', description: 'Der Assistent hat eine Frage beantwortet, während niemand zugeschaut hat' },
  { kind: 'hotel_price', label: 'Hotelpreise', description: 'Ein Hotelpreis-Wächter hat einen Preis unter deiner Grenze gefunden' },
  { kind: 'flight_price', label: 'Flugpreise', description: 'Ein Flugpreis-Wächter hat einen Preis unter deiner Grenze gefunden' },
]

const notifPrefs = ref<NotificationPrefs>({})
const notifPrefsLoading = ref(false)
const notifPrefsError = ref('')

function isNotifEnabled(kind: NotificationKind): boolean {
  const val = notifPrefs.value[kind]
  return val !== false
}

async function toggleNotifKind(kind: NotificationKind) {
  const current = isNotifEnabled(kind)
  const updated: NotificationPrefs = { ...notifPrefs.value, [kind]: !current }
  notifPrefs.value = updated
  try {
    await updatePushPreferences(updated)
  } catch (err: any) {
    notifPrefsError.value = err.message || 'Einstellungen konnten nicht gespeichert werden.'
    notifPrefs.value = { ...notifPrefs.value, [kind]: current }
  }
}

async function loadNotifPrefs() {
  notifPrefsLoading.value = true
  notifPrefsError.value = ''
  try {
    const res = await getPushPreferences()
    notifPrefs.value = res.preferences
  } catch { /* ignore – defaults to all enabled */ }
  finally { notifPrefsLoading.value = false }
}

onMounted(async () => {
  await loadPasskeys()
  await push.refreshState()
  await loadNotifPrefs()
  await loadServerSubscriptions()
  try {
    adoptionEnabled.value = (await getGroupReviewAdoption()).enabled
  } catch {
    // A failed read leaves the switch at the server default (on); the
    // toggle itself still reports its own errors.
  }
  try {
    address.value = (await getPostalAddress()).postal_address ?? ''
  } catch {
    // The field stays empty; saving reports its own errors.
  }
  try {
    variantsEnabled.value = (await getCollapseOrientationVariants()).enabled
  } catch {
    // Same as above: the switch stays at the server default (on).
  }
})
</script>

<template>
  <PageLayout title="Mein Profil" width="normal" :ready="!loading">
    <template #notice>
      <Message v-if="error" severity="error" :closable="false">{{ error }}</Message>
    </template>

    <Card class="mb">
      <template #title>Kontoinformationen</template>
      <template #content>
        <div class="detail-grid">
          <div class="detail-label">Name</div>
          <div>{{ auth.user?.name }}</div>
          <div class="detail-label">E-Mail</div>
          <div>{{ auth.user?.email }}</div>
          <div class="detail-label">Rollen</div>
          <div class="roles-chips">
            <Chip v-for="role in auth.user?.roles" :key="role.id" :label="role.name" />
            <span v-if="!auth.user?.roles?.length" class="no-roles">Keine Rollen zugewiesen.</span>
          </div>
        </div>
      </template>
    </Card>

    <Card class="mb">
      <template #title>Anschrift</template>
      <template #content>
        <p class="description">
          Steht als Absender über den Briefen, die der Assistent entwirft.
          Straße und Ort, je eine Zeile; der Name kommt aus dem Konto.
        </p>
        <Message v-if="addressError" severity="error" :closable="false" class="mb">{{ addressError }}</Message>
        <Message v-if="addressSaved" severity="success" :closable="false" class="mb">Anschrift gespeichert.</Message>
        <div class="address-form">
          <label for="profile-address" class="detail-label">Postanschrift</label>
          <Textarea
            id="profile-address"
            v-model="address"
            rows="3"
            auto-resize
            placeholder="Straße Hausnummer&#10;PLZ Ort"
            @input="addressSaved = false"
          />
          <Button
            label="Anschrift speichern"
            icon="pi pi-check"
            :loading="addressBusy"
            @click="handleSaveAddress"
          />
        </div>
      </template>
    </Card>

    <Card class="mb">
      <template #title>Passwort ändern</template>
      <template #content>
        <Message v-if="pwError" severity="error" :closable="false" class="mb">{{ pwError }}</Message>
        <Message v-if="pwSuccess" severity="success" :closable="false" class="mb">Passwort erfolgreich geändert.</Message>
        <div class="pw-form">
          <Password
            v-model="pwCurrent"
            placeholder="Aktuelles Passwort"
            :feedback="false"
            toggleMask
            class="pw-input"
          />
          <Password
            v-model="pwNew"
            placeholder="Neues Passwort"
            toggleMask
            class="pw-input"
          />
          <Password
            v-model="pwConfirm"
            placeholder="Neues Passwort bestätigen"
            :feedback="false"
            toggleMask
            class="pw-input"
          />
          <Button
            label="Passwort ändern"
            icon="pi pi-lock"
            :loading="pwLoading"
            @click="handleChangePassword"
          />
        </div>
      </template>
    </Card>

    <Card class="mb">
      <template #title>Ähnliche Fotos</template>
      <template #content>
        <p class="description">
          Hat jemand anderes einen Stapel ähnlicher Fotos schon bereinigt, gilt
          dessen Ergebnis bei dir als Voreinstellung. Sobald du einen Stapel
          selbst prüfst, gehört er dir. Einzelne Alben können davon abweichen.
        </p>
        <Message v-if="adoptionError" severity="error" :closable="false" class="mb">
          {{ adoptionError }}
        </Message>
        <div class="push-row">
          <span class="push-label">
            {{ adoptionEnabled
              ? 'Bereinigte Stapel der anderen werden übernommen.'
              : 'Du prüfst jeden Stapel selbst.' }}
          </span>
          <ToggleSwitch
            v-model="adoptionEnabled"
            :disabled="adoptionBusy"
            @update:modelValue="handleAdoptionToggle"
          />
        </div>
      </template>
    </Card>

    <Card class="mb">
      <template #title>Hoch- und Querformat</template>
      <template #content>
        <p class="description">
          Zeigt ein Stapel dasselbe Motiv hochkant und quer, siehst du in Raster,
          Vollbild und Diashow nur die Seite, die zur Drehung deines Bildschirms
          passt. Die andere Seite ist einen Tipp entfernt. Ausgeschaltet stehen
          beide wie bisher nebeneinander.
        </p>
        <Message v-if="variantsError" severity="error" :closable="false" class="mb">
          {{ variantsError }}
        </Message>
        <div class="push-row">
          <span class="push-label">
            {{ variantsEnabled
              ? 'Nur die passende Seite wird gezeigt.'
              : 'Beide Formate werden nebeneinander gezeigt.' }}
          </span>
          <ToggleSwitch
            v-model="variantsEnabled"
            :disabled="variantsBusy"
            @update:modelValue="handleVariantsToggle"
          />
        </div>
      </template>
    </Card>

    <Card class="mb">
      <template #title>Benachrichtigungen</template>
      <template #content>
        <p class="description">
          Erhalte Push-Nachrichten auf diesem Gerät, wenn jemand Fotos zu geteilten Alben hinzufügt,
          kommentiert oder ein Album mit dir teilt.
        </p>
        <Message v-if="push.error.value" severity="error" :closable="false" class="mb">
          {{ push.error.value }}
        </Message>
        <div class="push-row">
          <span class="push-label">{{ pushLabel }}</span>
          <Button
            v-if="push.canToggle.value"
            :label="push.status.value === 'subscribed' ? 'Deaktivieren' : 'Aktivieren'"
            :icon="push.status.value === 'subscribed' ? 'pi pi-bell-slash' : 'pi pi-bell'"
            :loading="push.busy.value"
            :severity="push.status.value === 'subscribed' ? 'secondary' : 'primary'"
            @click="togglePush"
          />
        </div>

        <Message v-if="serverSubsError" severity="error" :closable="false" class="mb">
          {{ serverSubsError }}
        </Message>
        <div v-if="hasServerSubs" class="device-list">
          <div class="device-list-header">
            <span class="device-list-title">Aktive Geräte</span>
            <Button
              label="Alle abmelden"
              icon="pi pi-bell-slash"
              size="small"
              severity="secondary"
              text
              :loading="removingAllSubs"
              @click="removeAllServerSubs"
            />
          </div>
          <div class="device-list-items">
            <div
              v-for="sub in serverSubscriptions"
              :key="sub.id"
              class="device-row"
            >
              <div class="device-info">
                <span class="device-name">
                  {{ describeUserAgent(sub.userAgent) }}
                  <span
                    v-if="sub.endpoint === push.currentEndpoint.value"
                    class="device-current"
                  >· dieses Gerät</span>
                </span>
                <span class="device-meta">Eingerichtet am {{ formatDateShort(sub.createdAt) }}</span>
              </div>
              <Button
                icon="pi pi-times"
                severity="secondary"
                text
                rounded
                size="small"
                aria-label="Gerät abmelden"
                v-tooltip="'Gerät abmelden'"
                :loading="removingSubId === sub.id"
                @click="removeServerSub(sub.id)"
              />
            </div>
          </div>
        </div>

        <template v-if="push.status.value === 'subscribed' || push.status.value === 'unsubscribed'">
          <div class="notif-types-header">
            <span class="notif-types-title">Benachrichtigungstypen</span>
            <span class="notif-types-hint">Wähle, welche Ereignisse du per Push erhalten möchtest.</span>
          </div>
          <Message v-if="notifPrefsError" severity="error" :closable="false" class="mb">
            {{ notifPrefsError }}
          </Message>
          <div class="notif-types-list">
            <div
              v-for="type in NOTIFICATION_TYPES"
              :key="type.kind"
              class="notif-type-row"
            >
              <div class="notif-type-info">
                <span class="notif-type-label">{{ type.label }}</span>
                <span class="notif-type-desc">{{ type.description }}</span>
              </div>
              <Button
                :icon="isNotifEnabled(type.kind) ? 'pi pi-check-circle' : 'pi pi-circle'"
                :severity="isNotifEnabled(type.kind) ? 'primary' : 'secondary'"
                text
                rounded
                size="small"
                :loading="notifPrefsLoading"
                :aria-label="isNotifEnabled(type.kind) ? 'Deaktivieren' : 'Aktivieren'"
                v-tooltip="isNotifEnabled(type.kind) ? 'Klicken zum Deaktivieren' : 'Klicken zum Aktivieren'"
                @click="toggleNotifKind(type.kind)"
              />
            </div>
          </div>
        </template>
      </template>
    </Card>

    <McpConnections v-if="mayConnect" class="mb" />

    <Card v-if="supportsPasskey">
      <template #title>Passkeys</template>
      <template #content>
        <p class="description">
          Passkeys ermöglichen eine sichere, passwortlose Anmeldung mit Fingerabdruck, Gesichtserkennung oder Sicherheitsschlüssel.
        </p>

        <div class="register-form mb">
          <InputText
            v-model="passkeyName"
            placeholder="Name für den Passkey (optional)"
            class="name-input"
          />
          <Button
            label="Neuen Passkey registrieren"
            icon="pi pi-key"
            :loading="registering"
            @click="handleRegisterPasskey"
          />
        </div>

        <ScrollX>
        <DataTable
          :value="passkeys"
          :loading="loading"
          striped-rows
        >
          <template #empty>Keine Passkeys registriert.</template>
          <Column field="name" header="Name" />
          <Column field="device_type" header="Gerätetyp" class="mobile-hidden" headerClass="mobile-hidden">
            <template #body="{ data }">
              {{ data.device_type === 'multiDevice' ? 'Multi-Gerät' : 'Einzel-Gerät' }}
            </template>
          </Column>
          <Column header="Backup" class="mobile-hidden" headerClass="mobile-hidden">
            <template #body="{ data }">
              <i :class="data.backed_up ? 'pi pi-check-circle' : 'pi pi-times-circle'"
                 :style="{ color: data.backed_up ? 'var(--p-green-500)' : 'var(--p-red-500)' }" />
            </template>
          </Column>
          <Column field="created_at" header="Erstellt am">
            <template #body="{ data }">
              {{ formatDate(data.created_at) }}
            </template>
          </Column>
          <Column header="Aktionen" style="width: 6rem">
            <template #body="{ data }">
              <Button
                icon="pi pi-trash"
                aria-label="Passkey löschen"
                severity="danger"
                text
                rounded
                @click="handleDeletePasskey(data.credential_id)"
              />
            </template>
          </Column>
        </DataTable>
        </ScrollX>
      </template>
    </Card>

    <Message v-else severity="warn" :closable="false">
      Ihr Browser unterstützt keine Passkeys.
    </Message>
  </PageLayout>
</template>

<style scoped>
/* Page frame and title: PageLayout (issue #1272). */
.detail-grid {
  display: grid;
  grid-template-columns: 8rem 1fr;
  gap: 0.5rem 1rem;
}

.detail-label {
  font-weight: 600;
  color: var(--p-text-muted-color);
}

.description {
  color: var(--p-text-muted-color);
  margin-bottom: 1rem;
}

.register-form {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}

.name-input {
  min-width: 250px;
}

.mb {
  margin-bottom: 1rem;
}

.address-form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  max-width: 28rem;
}

.address-form :deep(textarea) {
  width: 100%;
}

.roles-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  align-items: center;
}

.no-roles {
  color: var(--p-text-muted-color);
  font-style: italic;
}

.pw-form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-width: 22rem;
}

.pw-input {
  width: 100%;
}

.push-row {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
}

.push-label {
  flex: 1;
  min-width: 0;
}

.notif-types-header {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  margin-top: 1.25rem;
  margin-bottom: 0.5rem;
  padding-top: 1rem;
  border-top: 1px solid var(--p-content-border-color);
}

.notif-types-title {
  font-weight: 600;
  font-size: var(--text-base);
}

.notif-types-hint {
  font-size: var(--text-md);
  color: var(--p-text-muted-color);
}

.notif-types-list {
  display: flex;
  flex-direction: column;
}

.notif-type-row {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--p-content-border-color);
}

.notif-type-row:last-child {
  border-bottom: none;
}

.notif-type-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.notif-type-label {
  font-size: var(--text-base);
  font-weight: 500;
}

.notif-type-desc {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}

.device-list {
  margin-top: 1rem;
  padding-top: 1rem;
  border-top: 1px solid var(--p-content-border-color);
}

.device-list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.device-list-title {
  font-weight: 600;
  font-size: var(--text-base);
}

.device-list-items {
  display: flex;
  flex-direction: column;
}

.device-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--p-content-border-color);
}

.device-row:last-child {
  border-bottom: none;
}

.device-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.device-name {
  font-size: var(--text-base);
  font-weight: 500;
}

.device-current {
  margin-left: 0.35rem;
  font-weight: 400;
  font-size: var(--text-sm);
  color: var(--p-primary-color);
}

.device-meta {
  font-size: var(--text-sm);
  color: var(--p-text-muted-color);
}
</style>

