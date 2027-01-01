/**
 * Background scan worker — one per service in the documents pipeline.
 * Started as a side-effect of importing this module from
 * `documents/encore.service.ts`.
 *
 * Unlike the photo worker the documents pipeline is strictly serial
 * per document (text_extract → classify → embed), so `classify` and
 * `embed` always defer when the upstream hasn't finished yet. The
 * global `triggerWorkers()` call after each successful job wakes all
 * workers so the chain moves forward without waiting on the poll
 * timer.
 *
 * Concurrency per service:
 *   DOC_SCAN_TEXT_CONCURRENCY  (default 1 — Tesseract is CPU-bound)
 *   DOC_SCAN_CLASSIFY_CONCURRENCY (default 1 — llama.cpp is single-session)
 *   DOC_SCAN_EMBED_CONCURRENCY (default 1)
 */

import {
  DeferJobError,
  dequeueNextJob,
  deferJob,
  markJobDone,
  markJobFailed,
  MAX_JOB_DEFERS,
  resetStuckJobs,
  type DocumentScanService,
} from "./scan-queue";
import {
  runClassify,
  runEmbed,
  runPageWords,
  runReceiptOcr,
  runTextExtract,
  markDocumentFailed,
} from "./document-ops";
import {
  LlmServiceUnavailableError,
  isLlmServiceHealthy,
} from "./llm-client";
import { ReceiptOcrUnavailableError } from "./receipt-ocr-client";
import { AI_PRIORITY, withAiSlot, AiSlotTimeoutError, type AiModel } from "../ai-queue/slot-helper";
import { notifyDocScanQueueChanged } from "./scan-queue-events";
import { outbound } from "../lib/environment";
import { runTaxValues } from "./tax-values";
import { runTaxCheckVerdict } from "./tax-check/verdict";
import { runPropertyFacts } from "./property-facts-job";
import { runBusinessFacts } from "./business-facts-job";
import { linkPremiumBookingsQuietly, PREMIUM_KINDS } from "../finance/premium-links";
import { topUpPageWordsBackfill } from "./page-words-backfill";

console.log("[boot] documents/scan-worker.ts: all imports resolved");

const POLL_INTERVAL_MS = parseInt(process.env.DOC_SCAN_POLL_INTERVAL_MS ?? "30000", 10);

/**
 * Which workers take a slot in the AI queue around their *whole job*.
 *
 * `text_extract` is deliberately absent even though it reaches the shared
 * llama.cpp session once DOCUMENTS_OCR_VLM is on. There is exactly one active
 * slot per model (see ai-queue/api.ts), so a job-level slot here would hold
 * the model for the entire extraction — rasterizing, rotating, Tesseract,
 * PaddleOCR, minutes on a long PDF — with llama.cpp idle throughout, and would
 * collapse OCR to one concurrent document however high
 * DOC_SCAN_TEXT_CONCURRENCY is set. It would also deadlock against the
 * per-call slot the resolver takes: the job holds the only slot while its own
 * model call queues behind it.
 *
 * Text extraction therefore queues at the granularity that matches its use —
 * one slot per model call, in `withVlmSlot` (documents/ocr-resolver.ts).
 */
const AI_MODEL_MAP: Partial<Record<DocumentScanService, AiModel>> = {
  classify: "llm",
  embed: "embedding",
  tax_values: "llm",
  tax_check: "llm",
  property_facts: "llm",
  business_facts: "llm",
};

/**
 * Jobs whose failure leaves the document as it was: a missing embedding, a
 * backfill or the tax values are not worth hiding a finished document.
 */
const KEEPS_DOCUMENT_STATUS: ReadonlySet<DocumentScanService> = new Set(["embed", "page_words", "tax_values", "tax_check", "property_facts", "business_facts"]);

class DocumentScanWorker {
  private running = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly service: DocumentScanService,
    readonly concurrency: number,
  ) {}

  tick(): void {
    // The dev stack shares prod's llm-service: its jobs that need the model
    // wait in the queue unless DEV_OUTBOUND_LLM=on (lib/environment.ts).
    if (AI_MODEL_MAP[this.service] === "llm" && outbound("llm") === "off") return;
    while (this.running < this.concurrency) {
      this.running++;
      this.processNext()
        .then((hadWork) => {
          this.running--;
          if (hadWork && this.running < this.concurrency) {
            setImmediate(() => this.tick());
          }
        })
        .catch((err) => {
          this.running--;
          console.error(`[documents.scan-worker] ${this.service} tick error:`, err);
        });
    }
  }

  private async processNext(): Promise<boolean> {
    const hadWork = await this.processOne();
    // A finished word-position job queues the next batch of the backfill, so
    // the admin's one click carries it through to the last document.
    if (hadWork && this.service === "page_words") {
      const queued = await topUpPageWordsBackfill().catch((err) => {
        console.error("[documents.scan-worker] page_words top-up failed:", err);
        return 0;
      });
      if (queued) triggerWorkers();
    }
    return hadWork;
  }

  private async processOne(): Promise<boolean> {
    // classify/embed talk to the LLM service — back off if it's down
    // so we don't burn retries on a cold-start window.
    if (AI_MODEL_MAP[this.service]) {
      const healthy = await isLlmServiceHealthy().catch(() => false);
      if (!healthy) return false;
    }

    const job = await dequeueNextJob(this.service);
    if (!job) return false;

    try {
      const aiModel = AI_MODEL_MAP[this.service];
      if (aiModel) {
        // Never above the assistant's lane, however urgent the job.
        const aiPriority = Math.max(AI_PRIORITY.urgent, job.priority ?? AI_PRIORITY.background);
        const requester = job.priority === 0
          ? `documents:${this.service}:receipt`
          : `documents:${this.service}`;
        await withAiSlot(aiModel, aiPriority, requester, () => this.runJob(job));
      } else {
        await this.runJob(job);
      }
      await markJobDone(job.id);
      // Wake sibling workers so the pipeline advances without waiting
      // on the poll timer (text_extract → classify → embed).
      triggerWorkers();
    } catch (err: any) {
      if (err instanceof DeferJobError || err instanceof LlmServiceUnavailableError || err instanceof AiSlotTimeoutError || err instanceof ReceiptOcrUnavailableError) {
        const deferred = await deferJob(job.id, err.message).catch(() => null);
        if (deferred?.exhausted) {
          // The defer condition is not clearing. Keeping the job pending would
          // hide it in the queue forever (see MAX_JOB_DEFERS); a failure is
          // visible, retryable from the panel, and names the reason.
          const msg =
            `gave up after ${deferred.deferCount} deferrals — last reason: ${err.message}`;
          console.error(
            `[documents.scan-worker] ${this.service} job ${job.id} ` +
              `(document ${job.document_id}): ${msg}`,
          );
          await markJobFailed(job.id, msg).catch(() => {});
          triggerWorkers();
          if (!KEEPS_DOCUMENT_STATUS.has(this.service)) {
            await markDocumentFailed(job.document_id, msg).catch(() => {});
          }
          return true;
        }
        console.log(
          `[documents.scan-worker] deferring ${this.service} job ${job.id} ` +
            `(${deferred?.deferCount ?? "?"}/${MAX_JOB_DEFERS}): ${err.message}`,
        );
        return false;
      }
      const msg = err?.message ?? String(err);
      console.error(`[documents.scan-worker] ${this.service} job ${job.id} failed:`, msg);
      await markJobFailed(job.id, msg).catch(() => {});
      // A failed upstream unblocks the downstream stages too (they wait for
      // text_extract to have *no* outstanding job, not for it to succeed), so
      // wake the siblings here as well instead of losing a poll interval.
      triggerWorkers();
      // Only mark the document failed for the first-stage (text_extract)
      // and classify failures — a missing embedding is not worth
      // blocking the document from appearing in the UI.
      // A failed backfill leaves a finished document as it was.
      if (!KEEPS_DOCUMENT_STATUS.has(this.service)) {
        await markDocumentFailed(job.document_id, msg).catch(() => {});
      }
    }
    return true;
  }

  private async runJob(job: { document_id: number }): Promise<void> {
    switch (this.service) {
      case "text_extract":
        await runTextExtract(job.document_id);
        return;
      case "classify": {
        const res = await runClassify(job.document_id);
        if ("deferred" in res) {
          throw new DeferJobError("text_extract not finished");
        }
        return;
      }
      case "embed": {
        const res = await runEmbed(job.document_id);
        if ("deferred" in res) {
          throw new DeferJobError("text_extract not finished");
        }
        return;
      }
      case "receipt_ocr":
        await runReceiptOcr(job.document_id);
        return;
      case "page_words":
        await runPageWords(job.document_id);
        return;
      case "tax_values":
      {
        const read = await runTaxValues(job.document_id);
        // Not awaited: the job holds the model's slot, and the link may ask
        // the model — it queues for the slot once this job has let go.
        if (read?.kind && PREMIUM_KINDS.includes(read.kind)) void linkPremiumBookingsQuietly(job.document_id);
        return;
      }
      case "tax_check":
        await runTaxCheckVerdict(job.document_id);
        return;
      case "property_facts":
        await runPropertyFacts(job.document_id);
        return;
      case "business_facts":
        await runBusinessFacts(job.document_id);
        return;
    }
  }

  start(): void {
    this.pollTimer = setInterval(() => this.tick(), POLL_INTERVAL_MS);
    this.tick();
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

const textConcurrency = parseInt(process.env.DOC_SCAN_TEXT_CONCURRENCY ?? "1", 10);
const classifyConcurrency = parseInt(process.env.DOC_SCAN_CLASSIFY_CONCURRENCY ?? "1", 10);
const embedConcurrency = parseInt(process.env.DOC_SCAN_EMBED_CONCURRENCY ?? "1", 10);
const receiptOcrConcurrency = parseInt(process.env.DOC_SCAN_RECEIPT_OCR_CONCURRENCY ?? "1", 10);

const textExtractWorker = new DocumentScanWorker("text_extract", textConcurrency);
const classifyWorker = new DocumentScanWorker("classify", classifyConcurrency);
const embedWorker = new DocumentScanWorker("embed", embedConcurrency);
const receiptOcrWorker = new DocumentScanWorker("receipt_ocr", receiptOcrConcurrency);
// One at a time: it re-runs OCR for old scans and only ever fills a gap.
const pageWordsWorker = new DocumentScanWorker("page_words", 1);

// One at a time: it shares the LLM with classify.
const taxValuesWorker = new DocumentScanWorker("tax_values", 1);

// One at a time: the check after the guided tax return, also on the LLM.
const taxCheckWorker = new DocumentScanWorker("tax_check", 1);

// One at a time: details of rented properties, also on the LLM.
const propertyFactsWorker = new DocumentScanWorker("property_facts", 1);

// One at a time: a farm's assets and parcels, also on the LLM.
const businessFactsWorker = new DocumentScanWorker("business_facts", 1);

const ALL_WORKERS = [textExtractWorker, classifyWorker, embedWorker, receiptOcrWorker, pageWordsWorker, taxValuesWorker, taxCheckWorker, propertyFactsWorker, businessFactsWorker];

/** Wake every worker. Non-blocking; call after enqueueing new jobs. */
export function triggerWorkers(): void {
  for (const w of ALL_WORKERS) w.tick();
  notifyDocScanQueueChanged();
}

async function startWorkers(): Promise<void> {
  await resetStuckJobs();
  console.log(
    `[documents.scan-worker] starting — text_extract(c=${textConcurrency}), classify(c=${classifyConcurrency}), embed(c=${embedConcurrency}), receipt_ocr(c=${receiptOcrConcurrency})`,
  );
  for (const w of ALL_WORKERS) w.start();
}

// Kick off workers at module load (i.e. once the `documents` Encore
// service boots). `initializeDb` has already resolved at this point —
// otherwise the `drizzle` import in scan-queue.ts would have thrown.
startWorkers().catch((err) =>
  console.error("[documents.scan-worker] failed to start:", err),
);
