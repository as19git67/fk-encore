<script setup lang="ts">
// Comparison and proposal (#1549, stage 4): per bank the order against the
// expected income, the tax the bank will withhold on the overshoot, and a
// proposed distribution of the allowance in proportion to the income.
// "Übernehmen" hands one bank to the page, which opens the order dialog
// filled with the proposed amount; nothing is changed by itself.
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import Message from 'primevue/message'
import ScrollX from '../layout/ScrollX.vue'
import ErrorBanner from '../layout/ErrorBanner.vue'
import { formatCurrency } from '../../utils/financeFormat'
import { getExemptionProposal, type ExemptionProposal, type ProposalBank } from '../../api/finance'

const props = defineProps<{ year: number }>()
const emit = defineEmits<{ apply: [bank: ProposalBank] }>()

const proposal = ref<ExemptionProposal | null>(null)
const loaded = ref(false)
const error = ref<string | null>(null)

async function load() {
  error.value = null
  try {
    proposal.value = await getExemptionProposal(props.year)
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : 'Der Vorschlag konnte nicht geladen werden'
  } finally {
    loaded.value = true
  }
}
watch(() => props.year, () => void load(), { immediate: true })
defineExpose({ reload: load })

const money = (cents: number | null) => (cents === null ? '–' : formatCurrency(cents / 100))
const signed = (cents: number | null) => (cents === null ? '–' : `${cents > 0 ? '+' : ''}${formatCurrency(cents / 100)}`)

const ratePercent = computed(() =>
  proposal.value ? (proposal.value.withholding_rate * 100).toLocaleString('de-DE', { maximumFractionDigits: 3 }) : '',
)
/** Church tax of the household as the hint names it, empty without. */
const churchText = computed(() => {
  const withTax = (proposal.value?.church_tax ?? []).filter((c) => c.church_tax_pct !== null)
  if (withTax.length === 0) return 'ohne Kirchensteuer'
  const who = (role: 'self' | 'spouse') => (role === 'self' ? 'dich' : 'den Ehegatten')
  return `dazu Kirchensteuer ${withTax.map((c) => `${c.church_tax_pct} % für ${who(c.role)}`).join(' und ')}`
})
const anyChange = computed(() => proposal.value?.banks.some((b) => b.change_cents !== null && b.change_cents !== 0) ?? false)

function applyTitle(b: ProposalBank): string {
  if (b.order_count > 1) return 'Mehrere Aufträge, bitte von Hand aufteilen'
  return b.has_order ? `Auftrag bei ${b.bank_name} auf ${money(b.proposed_cents)} ändern` : `Auftrag bei ${b.bank_name} über ${money(b.proposed_cents)} anlegen`
}
</script>

<template>
  <section class="exp" aria-labelledby="exp-title">
    <h2 id="exp-title" class="exp-title">Vergleich und Vorschlag {{ year }}</h2>
    <p class="exp-hint">
      Der Vorschlag verteilt den Pauschbetrag im Verhältnis der erwarteten Erträge, in Schritten von 10 €. Die Steuer rechnet mit
      {{ ratePercent }} % (Kapitalertragsteuer und Solidaritätszuschlag, {{ churchText }}). „Übernehmen“ öffnet den Auftrag
      zum Prüfen; gespeichert wird erst dort.
    </p>

    <ErrorBanner v-if="error" :message="error" @retry="load" />

    <template v-if="loaded && proposal">
      <p v-if="proposal.banks.length === 0" class="exp-muted">Ohne erwartete Erträge gibt es nichts zu vergleichen.</p>
      <template v-else>
        <ul v-if="proposal.warnings.length" class="exp-warnings">
          <li v-for="(w, i) in proposal.warnings" :key="i">
            <Message size="small" :severity="w.code === 'tax_expected' || w.code === 'joint_account_single_order' || w.code === 'holder_not_covered' || w.code.endsWith('over_order') ? 'warn' : 'info'" :closable="false">
              {{ w.message }}
            </Message>
          </li>
        </ul>

        <ScrollX>
          <table class="exp-table">
            <thead>
              <tr>
                <th scope="col">Bank</th>
                <th scope="col" class="num">Auftrag</th>
                <th scope="col" class="num">Erwartet</th>
                <th scope="col" class="num">Steuer ohne Änderung</th>
                <th scope="col" class="num">Vorschlag</th>
                <th scope="col" class="num">Änderung</th>
                <th scope="col"><span class="sr-only">Übernehmen</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="b in proposal.banks" :key="b.bank_name">
                <td>
                  {{ b.bank_name }}
                  <span v-if="!b.has_order" class="exp-sub">ohne Auftrag</span>
                  <span v-for="c in b.certificates" :key="c.document_id" class="exp-sub">
                    <RouterLink :to="`/dokumente/${c.document_id}`">Steuerbescheinigung</RouterLink>:
                    {{ money(c.allowance_used_cents) }} Pauschbetrag genutzt
                  </span>
                  <span v-if="b.readings_allowance_cents > 0" class="exp-sub">
                    laut Kontoauszügen {{ money(b.readings_allowance_cents) }} freigestellt
                  </span>
                </td>
                <td class="num">{{ money(b.order_cents) }}</td>
                <td class="num">{{ money(b.expected_cents) }}<span v-if="b.incomplete" class="exp-sub">unvollständig</span></td>
                <td class="num" :class="{ 'exp-tax': b.tax_expected_cents > 0 }">{{ money(b.tax_expected_cents) }}</td>
                <td class="num">{{ money(b.proposed_cents) }}</td>
                <td class="num">{{ signed(b.change_cents) }}</td>
                <td class="exp-actions">
                  <Button
                    v-if="b.change_cents !== null && b.change_cents !== 0"
                    label="Übernehmen"
                    size="small"
                    text
                    :disabled="b.order_count > 1"
                    :aria-label="applyTitle(b)"
                    v-tooltip.top="applyTitle(b)"
                    @click="emit('apply', b)"
                  />
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colspan="3">Steuer zusammen</th>
                <td class="num">{{ money(proposal.tax_expected_cents) }}</td>
                <td class="num" colspan="2">mit Vorschlag {{ money(proposal.tax_after_proposal_cents) }}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </ScrollX>
        <p v-if="!anyChange" class="exp-muted">Die Aufträge passen zu den erwarteten Erträgen; der Vorschlag ändert nichts.</p>
        <p v-if="proposal.unmatched_certificates.length" class="exp-muted">
          Keiner Bank zugeordnet:
          <template v-for="(c, i) in proposal.unmatched_certificates" :key="c.document_id">
            <template v-if="i > 0">, </template>
            <RouterLink :to="`/dokumente/${c.document_id}`">{{ c.sender ?? c.title ?? 'Steuerbescheinigung' }}</RouterLink>
          </template>
        </p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.exp {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.exp-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
.exp-hint,
.exp-muted,
.exp-sub {
  font-size: var(--text-xs);
  color: var(--p-text-muted-color);
}
.exp-hint,
.exp-muted {
  margin: 0;
}
.exp-sub {
  display: block;
}
.exp-warnings {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.exp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}
.exp-table th,
.exp-table td {
  padding: var(--space-2);
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--p-content-border-color);
}
.exp-table th {
  font-weight: 600;
  color: var(--p-text-muted-color);
}
.exp-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.exp-tax {
  color: var(--p-red-500);
}
.exp-actions {
  text-align: right;
  white-space: nowrap;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
