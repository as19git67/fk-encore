<script setup lang="ts">
import { ref } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { repairShiftedCaptureTimes } from '../../api/photos'

/**
 * Puts the time from the storage path back as capture time for iOS uploads
 * whose capture time drifted a whole time-zone step. First counts, then
 * repairs on a second click.
 */
const found = ref<number | null>(null)
const result = ref<{ repaired: number; failed: number } | null>(null)
const busy = ref(false)
const error = ref('')

async function check() {
  busy.value = true
  error.value = ''
  result.value = null
  try {
    found.value = (await repairShiftedCaptureTimes(true)).found
  } catch (err: any) {
    error.value = err.message || 'Prüfung fehlgeschlagen'
  } finally {
    busy.value = false
  }
}

async function repair() {
  busy.value = true
  error.value = ''
  try {
    const res = await repairShiftedCaptureTimes(false)
    result.value = { repaired: res.repaired, failed: res.failed }
    found.value = null
  } catch (err: any) {
    error.value = err.message || 'Reparatur fehlgeschlagen'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="data-management-group">
    <h3>Verschobene Aufnahmezeiten reparieren</h3>
    <p>
      Fotos aus der iOS-App, deren Aufnahmezeit um eine Zeitzonen-Differenz vom Dateinamen abweicht,
      bekommen die Zeit aus dem Dateinamen zurück, in der Datenbank und in der Datei.
      Wer die Zeit eines solchen Fotos absichtlich um volle Stunden geändert hat, verliert diese Änderung.
    </p>

    <Message v-if="error" severity="error" class="data-management-group__item" @close="error = ''">{{ error }}</Message>
    <Message v-if="result" severity="success" class="data-management-group__item" @close="result = null">
      {{ result.repaired }} Fotos repariert<template v-if="result.failed">, {{ result.failed }} fehlgeschlagen</template>.
    </Message>

    <span v-if="found !== null" class="data-management-group__item">
      {{ found === 0 ? 'Keine Fotos mit verschobener Aufnahmezeit.' : `${found} Fotos mit verschobener Aufnahmezeit gefunden.` }}
    </span>

    <Button v-if="found === null || found === 0" class="data-management-group__item"
      icon="pi pi-search" outlined label="Prüfen"
      :loading="busy" :disabled="busy" @click="check" />
    <Button v-else class="data-management-group__item"
      icon="pi pi-wrench" label="Jetzt reparieren"
      :loading="busy" :disabled="busy" @click="repair" />
  </div>
</template>

<style scoped src="./adminPanels.css"></style>
