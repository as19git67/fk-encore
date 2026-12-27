<script setup lang="ts">
/**
 * A quick look at one document without leaving the page: the read-only
 * preview of the split document list (`DocumentPreviewPane`), in a dialog.
 * For lists of documents inside another surface — the Ausfüllhilfe — where
 * following a link to the detail page would throw away where the user was.
 * "Öffnen" in the preview still leads to the full detail page.
 *
 * `documentId` null keeps it closed. A host that is itself a dialog turns
 * its own `close-on-escape` off while this one is open: PrimeVue closes
 * every open dialog on Escape, not only the topmost.
 */
import { computed } from 'vue'
import Dialog from 'primevue/dialog'
import DocumentPreviewPane from './DocumentPreviewPane.vue'

const props = defineProps<{ documentId: number | null }>()
const emit = defineEmits<{ close: [] }>()

const visible = computed({
  get: () => props.documentId !== null,
  set: (v: boolean) => { if (!v) emit('close') },
})
</script>

<template>
  <Dialog
    v-model:visible="visible"
    class="dialog-lg"
    modal
    dismissable-mask
    :show-header="false"
    :draggable="false"
    aria-label="Dokumentvorschau"
  >
    <DocumentPreviewPane
      :document-id="documentId"
      closable
      class="preview-in-dialog"
      @close="emit('close')"
    />
  </Dialog>
</template>

<style scoped>
/* The pane scrolls its own body; it needs a definite height for that. */
.preview-in-dialog {
  height: min(82dvh, 960px);
  margin-top: var(--space-3);
}
</style>
