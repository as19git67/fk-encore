<script setup lang="ts">
/**
 * Belegwerte nachlesen: queues the reading of the form values for every
 * Beleg that was not read yet (documents/tax-values-api.ts). It used to sit
 * on Finanzen › Steuer as a button only admins saw; it is maintenance, so it
 * lives with the other document jobs (documentation/plans/steuer-ablauf.md,
 * stage 5). Without a year it covers every year.
 */
import { ref } from 'vue'
import Button from 'primevue/button'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import { backfillTaxValues } from '../../api/documents'

const year = ref<number | null>(null)
const running = ref(false)
const info = ref('')
const error = ref('')

async function run() {
  if (running.value) return
  running.value = true
  info.value = ''
  error.value = ''
  try {
    const res = await backfillTaxValues(year.value ?? undefined)
    const scope = year.value != null ? ` für ${year.value}` : ''
    const rest = res.remaining > res.queued
      ? ` ${res.remaining - res.queued} Beleg(e) ohne lesbare Belegart bleiben offen.`
      : ''
    info.value =
      res.queued === 0
        ? `Alle Belege${scope} sind bereits ausgelesen.${rest}`
        : `${res.queued} Beleg(e)${scope} zum Auslesen der Werte eingereiht.${rest}`
  } catch (err: any) {
    error.value = err?.message || 'Auslesen der Belegwerte fehlgeschlagen'
  } finally {
    running.value = false
  }
}
</script>

<template>
  <div class="data-management-group">
    <h3>Belegwerte nachlesen</h3>
    <p>
      Liest die Beträge für die Ausfüllhilfe aus allen Steuerbelegen, die noch nicht
      ausgelesen sind. Ohne Jahr gilt es für alle Jahre.
    </p>

    <Message v-if="error" severity="error" class="data-management-group__item" @close="error = ''">
      {{ error }}
    </Message>
    <Message v-if="info" severity="success" class="data-management-group__item" @close="info = ''">
      {{ info }}
    </Message>

    <div class="data-management-group__item values-actions">
      <label class="values-year">
        <span class="values-year__label">Steuerjahr (optional)</span>
        <InputNumber
          v-model="year"
          :use-grouping="false"
          :min="1990"
          :max="2100"
          placeholder="alle"
          aria-label="Steuerjahr"
          input-class="values-year__input"
        />
      </label>
      <Button
        icon="pi pi-calculator"
        label="Nachlesen"
        :loading="running"
        @click="run"
      />
    </div>
  </div>
</template>

<style scoped>
.values-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-2);
}
.values-year {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.values-year__label {
  color: var(--p-text-muted-color);
  font-size: var(--text-sm);
}
:deep(.values-year__input) {
  width: 8rem;
}
</style>
