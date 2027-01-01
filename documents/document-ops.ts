/**
 * Core operations the worker and API endpoints share.
 *
 * Split out of `documents.ts` so the worker can run its pipeline
 * (text-extract → classify → embed) without importing the Encore API
 * layer.
 */

import fs from "node:fs/promises";
import crypto from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import db from "../db/database";
import { dbFirst } from "../db/adapter";
import {
  documentCategories,
  documentReceiptExtraction,
  documentSubjectPersons,
  documentTagLinks,
  documentTags,
  documentTaxSections,
  documents,
} from "../db/schema";
import { attachReceiptToExistingTransaction, createReceiptAutoTransaction } from "../finance/receipt-booking";
import { formatReceiptLineItemsNotice } from "../finance/receipt-line-items";
import { enqueueTagSuggestion } from "../finance/tag-queue";
import { triggerTagWorker } from "../finance/tag-worker";
import {
  extractReceipt,
  extractReceiptItems,
  isReceiptOcrHealthy,
  ReceiptOcrUnavailableError,
} from "./receipt-ocr-client";
import { extractPdfText, PdfPasswordRequiredError } from "./text-extract";
import { buildThumbnail, ensureThumbnail, removeThumbnail } from "./thumbnail";
import { ensureSearchablePdf, removeOcrPdf, writeOcrPdf } from "./ocr-pdf";
import { jpegToReceiptPdf } from "./receipt-pdf";
import {
  buildReceiptDocumentCompletion,
  isReliableReceiptAmount,
} from "./receipt-capture";
import { deleteJobsForDocument, hasAnyJob, hasUnfinishedJob, requeueDocument } from "./scan-queue";
import { hasPageWords, replacePageWords } from "./page-words-store";
import { checkReceiptEnrichment, createSuggestionsForDocument } from "../finance/document-match.service";
import { onDocumentClassified as linkForecastStatements } from "../finance/forecast-statements.service";
import { readDepotPaper } from "../finance/depot-statement-enrichment";
import { readInterestStatement } from "../finance/interest-reading";
import {
  assertPathUnderDocumentsRoot,
} from "./documents.service";
import { relocateDocument } from "./relocate";
import { withDocumentLock } from "./document-lock";
import {
  classifyDocument,
  embedTexts,
  type Classification,
  type DocumentTypeRequestEntry,
  type TaxAssignment,
  type TaxSectionRequestEntry,
  type TaxonomyEntry,
} from "./llm-client";
import { loadEffectiveTaxSections } from "./tax-hint-overrides";
import { isValidTaxSectionSlug, taxRelevantFromRole } from "./tax-sections";
import { DOCUMENT_TYPES } from "./document-types";
import {
  computeEffectiveRequiresTaxReview,
  getEffectiveAssessmentType,
  hasOwnTaxReturn,
  loadRemovedSubjectPersonIds,
  loadSubjectPersonsForMatch,
} from "./subject-persons";
import { flattenTaxonomy, taxonomyHints } from "./taxonomy";
import { matchContentRule, matchSenderRule } from "./sender-rules";
import { loadSenderRuleOverrides } from "./sender-rule-overrides";
import { buildClassifyExamples } from "./few-shot";
import {
  applyLearnedTaxRole,
  learnedRelationTags,
  loadLearnedMemory,
  mergeLearnedPersonIds,
  mergeLearnedTags,
  mergeLearnedTaxSections,
  resolveLearned,
  resolveLearnedTaxRole,
} from "./learned-rules";
import { recordUncategorizedDocument } from "./suggestion-writer";
import { rankReadings, type Reading } from "./letterhead";
import {
  applyAgricultureFiscalYearTaxRule,
  applyKirchensteuerBescheidYearTaxRule,
  applyIncomeTaxAssessmentTaxRule,
  applyIncomeTaxReturnTaxRule,
  applyHealthNoExpenseTaxRule,
  applyInsuranceAdminTaxRule,
  incomeTaxReturnYear,
  isIncomeTaxReturn,
  applyKindergeldTaxRule,
  applySecuritiesSettlementTaxRule,
} from "./tax-rules";
import { resolveTaxRole } from "./tax-role";
import {
  buildUmlautRestorationMap,
  detectSubjectPersonIds,
  detectSubjectPersonPersonalDeductionReview,
  extractDocumentDate,
  inferDateConvention,
  isMonthOnlyReading,
  normalizeDocumentDate,
  extractDocumentNumber,
  extractReferenceNumberTags,
  isSubjectPersonSender,
  extractSender,
  reconcileSubjectPersonTags,
  restoreUmlautSpellings,
} from "./metadata-extract";
import { realtime, push } from "~encore/clients";

import { checkForDuplicatesOf } from "./duplicates";
import { extractReferenceNumbers, mergeReferenceNumbers, userEntered } from "./reference-numbers";
import { applyDossierRulesQuietly } from "./dossiers";
import { queueTaxValuesIfEvidence } from "./tax-values";
import { queueBusinessFacts } from "./business-facts-job";
import { queuePropertyFacts } from "./property-facts-job";
console.log("[boot] documents/document-ops.ts: all imports resolved");

type DocumentStatus = "pending" | "extracting" | "classifying" | "ready" | "failed" | "encrypted";

function isWaitingForTextExtraction(status: DocumentStatus): boolean {
  return status === "pending" || status === "extracting";
}

/**
 * Fire-and-forget realtime notification for a document status change.
 * Errors are swallowed — the scan pipeline must not break when the
 * realtime service is unavailable.
 */
async function publishStatusChanged(
  documentId: number,
  ownerUserId: number,
  status: DocumentStatus,
  extra: Record<string, unknown> = {},
): Promise<void> {
  try {
    await realtime.publishEvent({
      userIds: [String(ownerUserId)],
      channel: "documents",
      type: "status.changed",
      resourceId: String(documentId),
      payload: { status, ...extra },
    });
  } catch (err) {
    console.warn(
      `[documents] realtime publish failed for doc=${documentId} status=${status}: ${(err as Error).message}`,
    );
  }
}

/** Maximum characters of extracted text we feed the classifier. */
const CLASSIFY_TEXT_LIMIT = parseInt(
  process.env.DOCUMENTS_CLASSIFY_CHAR_LIMIT ?? "6000",
  10,
);

/** Approx characters per embedding chunk. */
const EMBED_CHUNK_CHARS = parseInt(
  process.env.DOCUMENTS_EMBED_CHUNK_CHARS ?? "1500",
  10,
);

/**
 * Characters of overlap between consecutive chunks. The previous
 * implementation produced strictly disjoint chunks, which meant a
 * sentence split across the boundary lost half its context to either
 * chunk and degraded recall on phrases like "Vermieterbescheinigung
 * für 2024" if "Vermieterbescheinigung" ended one chunk and "2024"
 * started the next. ~150 chars (≈25–30 words) is the rule-of-thumb
 * sweet spot in retrieval literature: enough to bridge a sentence,
 * cheap in storage (≈10 % more chunks).
 *
 * Set to 0 to disable overlap entirely; the chunker falls back to
 * the historical disjoint behaviour.
 */
const EMBED_CHUNK_OVERLAP_CHARS = parseInt(
  process.env.DOCUMENTS_EMBED_CHUNK_OVERLAP_CHARS ?? "150",
  10,
);

/** Max chunks embedded per document — guardrail against huge PDFs. */
const EMBED_MAX_CHUNKS = parseInt(
  process.env.DOCUMENTS_EMBED_MAX_CHUNKS ?? "32",
  10,
);

/** Confidence below which a document is flagged as a taxonomy-suggestion candidate. */
const LOW_CONFIDENCE_THRESHOLD = 0.6;

type DocumentRow = typeof documents.$inferSelect;

/** Fetch the document row or throw. Used by every worker job. */
async function getDocumentOrThrow(id: number): Promise<DocumentRow> {
  const row = await dbFirst<DocumentRow>(
    db.select().from(documents).where(eq(documents.id, id)),
  );
  if (!row) throw new Error(`document ${id} not found`);
  return row;
}

/**
 * Re-read `disk_path` fresh from the DB right before opening the file.
 * Guards against TOCTOU races where a concurrent `relocateDocument`
 * moved the file between the initial row fetch and the actual read.
 */
async function freshDiskPath(id: number): Promise<string> {
  const row = await getDocumentOrThrow(id);
  assertPathUnderDocumentsRoot(row.disk_path);
  return row.disk_path;
}

/**
 * Job: `text_extract`.
 * Reads the PDF from disk, extracts text (with OCR fallback), and
 * stores it on the row. Moves the document into `classifying` state
 * so the UI shows accurate progress.
 */
export async function runTextExtract(documentId: number): Promise<void> {
  // text_extract is the pipeline's slowest job by a wide margin, and it runs
  // single-threaded (DOC_SCAN_TEXT_CONCURRENCY defaults to 1, tesseract being
  // CPU-bound), so one slow document holds up every document behind it. These
  // timings exist to answer "which part was slow" from the container log alone
  // — extractPdfText logs its own stages under the same document id.
  const jobStarted = Date.now();
  const row = await getDocumentOrThrow(documentId);
  assertPathUnderDocumentsRoot(row.disk_path);

  await db
    .update(documents)
    .set({ status: "extracting" })
    .where(eq(documents.id, documentId));
  await publishStatusChanged(documentId, row.user_id, "extracting");

  // Warm the preview-thumbnail cache while we already hold the PDF on
  // disk. Best-effort: a failed render must never block text extraction.
  const thumbStarted = Date.now();
  await buildThumbnail(documentId, row.disk_path).catch(() => null);
  const thumbMs = Date.now() - thumbStarted;

  let result;
  const extractStarted = Date.now();
  try {
    const currentPath = await freshDiskPath(documentId);
    result = await extractPdfText(currentPath, {
      forceOcr: row.force_ocr ?? false,
      docId: documentId,
    });
  } catch (err) {
    if (err instanceof PdfPasswordRequiredError) {
      // The file needs an open password we don't have. Park it in the
      // `encrypted` state so the UI can prompt for the password, and drop
      // the downstream classify/embed jobs so they don't spin deferring on
      // a document that will never have extracted text until it's unlocked.
      await db
        .update(documents)
        .set({ status: "encrypted", last_error: null })
        .where(eq(documents.id, documentId));
      await publishStatusChanged(documentId, row.user_id, "encrypted");
      await deleteJobsForDocument(documentId);
      return;
    }
    throw err;
  }
  const extractMs = Date.now() - extractStarted;
  // A text document written in the app has its words already: the Markdown
  // the PDF was rendered from reads better than the PDF's text layer, which
  // puts list bullets and table cells out of reading order.
  const text = row.markdown_source?.trim() ? row.markdown_source.trim() : result.text ?? "";

  // Persist (or clear) the searchable OCR sidecar so the viewer and the
  // download endpoint can serve a version with a selectable text layer.
  // A born-digital PDF returns no sidecar; remove any stale one left over
  // from a previous file (e.g. after replaceDocumentFile reuses the id).
  try {
    if (result.searchablePdf && result.searchablePdf.length > 0) {
      await writeOcrPdf(documentId, result.searchablePdf);
    } else {
      await removeOcrPdf(documentId);
    }
  } catch (err) {
    console.warn(
      `[documents] persisting OCR sidecar for doc=${documentId} failed: ${(err as Error).message}`,
    );
  }

  // Settle on the PDF this document will actually be served as: the sandwich
  // just written, or — for a born-digital PDF drawn sideways — a losslessly
  // rotated copy (see ocr-pdf.ts). Doing it here rather than on first view
  // keeps the wait out of the viewer, and lets the preview thumbnail be
  // rebuilt from the same file, so grid and viewer agree on which way is up.
  // The early warm-up above already rendered a thumbnail from the original;
  // this replaces it only when the served PDF turns out to differ.
  const previewStarted = Date.now();
  try {
    const servedPdf = await ensureSearchablePdf(documentId, await freshDiskPath(documentId));
    if (servedPdf) await buildThumbnail(documentId, servedPdf);
  } catch (err) {
    console.warn(
      `[documents] refreshing preview for doc=${documentId} failed: ${(err as Error).message}`,
    );
  }
  const previewMs = Date.now() - previewStarted;

  // Receipt captures (identified by a set receipt_ocr_state) run a trimmed
  // pipeline — only text_extract + receipt_ocr, no classify/embed — so
  // text_extract is their terminal step. Settle them on "ready" instead of
  // "classifying"; otherwise they'd hang in "KI-Analyse" forever, because no
  // classify job ever runs to move them on. (receipt_ocr tracks its own
  // progress separately via receipt_ocr_state.)
  const isReceiptCapture = row.receipt_ocr_state != null;
  const nextStatus: DocumentStatus = isReceiptCapture ? "ready" : "classifying";

  // The status only ever moves FORWARD from here. Belt-and-braces against a
  // classify that already settled this document on "ready" (see the
  // hasUnfinishedJob guard in runClassify): pushing it back to "classifying"
  // would strand it there, since no classify job is left to move it on.
  // Text and word positions in one transaction, so text search and box search
  // never see different words (#1531).
  const updated = await db.transaction(async (tx) => {
    await replacePageWords(tx, documentId, result.pageWords);
    return tx
      .update(documents)
      .set({
        extracted_text: text.length === 0 ? null : text,
        text_source: result.source,
        ocr_mean_confidence: result.ocrMeanConfidence,
        pages_total: result.ocrPagesTotal,
        pages_ocred: result.ocrPagesOcred,
        // Only written when a reading was actually taken. A run with the stage
        // off must not erase what an earlier run found — the same rule the
        // sender already follows, and for the same reason: a field that silently
        // empties also drops the learned rule that was filing the document.
        ...(result.letterhead ? { letterhead: result.letterhead } : {}),
        status: sql`CASE WHEN ${documents.status} IN ('pending', 'extracting')
                         THEN ${nextStatus} ELSE ${documents.status} END`,
      })
      .where(eq(documents.id, documentId))
      .returning({ status: documents.status });
  });
  const actualStatus = (updated[0]?.status as DocumentStatus) ?? nextStatus;
  await publishStatusChanged(documentId, row.user_id, actualStatus);

  // Now that the text is there, ask whether it reads like a document already
  // in the corpus (#1481). Records an open pair for review; never blocks.
  await checkForDuplicatesOf(documentId);

  console.log(
    `[documents] text_extract(${documentId}) done in ${Date.now() - jobStarted}ms — ` +
      `thumbnail ${thumbMs}ms, extract ${extractMs}ms, preview ${previewMs}ms, ` +
      `source=${result.source}, ${text.length} chars`,
  );
}

/**
 * Job: `page_words` — the backfill of word positions for a document
 * extracted before they were kept (#1531).
 *
 * Reads the document again the way text_extract would, and stores the words
 * with the text they belong to: for a born-digital PDF the text comes out the
 * same; a re-OCR'd scan may read a little differently, and then the new text
 * (and its sandwich PDF) replace the old so text search and box search keep
 * seeing the same words, and only the embedding is redone. Status,
 * classification and everything the user set stay as they are.
 */
export async function runPageWords(documentId: number): Promise<void> {
  const row = await getDocumentOrThrow(documentId);
  // A document still on its way through the pipeline gets its words from
  // text_extract; one that never got text has nothing to locate.
  if (row.status !== "ready" || !row.extracted_text) return;
  if (await hasUnfinishedJob(documentId, "text_extract")) return;
  if (await hasPageWords(documentId)) return;
  assertPathUnderDocumentsRoot(row.disk_path);

  let result;
  try {
    result = await extractPdfText(await freshDiskPath(documentId), {
      forceOcr: row.force_ocr ?? false,
      docId: documentId,
    });
  } catch (err) {
    if (err instanceof PdfPasswordRequiredError) return;
    throw err;
  }

  const text = (result.text ?? "").trim();
  const textChanged = text.length > 0 && text !== row.extracted_text.trim();
  if (textChanged && result.searchablePdf && result.searchablePdf.length > 0) {
    await writeOcrPdf(documentId, result.searchablePdf).catch((err) =>
      console.warn(`[documents] page_words(${documentId}): writing OCR sidecar failed: ${(err as Error).message}`));
  }
  await db.transaction(async (tx) => {
    await replacePageWords(tx, documentId, result.pageWords);
    if (textChanged) {
      await tx
        .update(documents)
        .set({
          extracted_text: text,
          text_source: result.source,
          ocr_mean_confidence: result.ocrMeanConfidence,
          pages_total: result.ocrPagesTotal,
          pages_ocred: result.ocrPagesOcred,
        })
        .where(eq(documents.id, documentId));
    }
  });
  if (textChanged) await requeueDocument(documentId, ["embed"], PAGE_WORDS_PRIORITY);
  console.log(
    `[documents] page_words(${documentId}) — ${result.pageWords.length} page(s), ` +
      `source=${result.source}${textChanged ? ", text re-read, embedding queued" : ""}`,
  );
}

/** Queue priority of the backfill: behind every upload and re-run. */
export const PAGE_WORDS_PRIORITY = 9;

/**
 * Job: `classify`.
 * Feeds the extracted text + taxonomy tree to the LLM, persists the
 * returned category/title/tags on the document row, and upserts the
 * tag join rows. Defers (throws caller's DeferJobError) when the text
 * hasn't been extracted yet.
 */
export async function runClassify(documentId: number): Promise<{ classification: Classification; lowConfidence: boolean } | { deferred: true }> {
  const row = await getDocumentOrThrow(documentId);
  // Wait for text_extract even when the document still carries the text of a
  // PREVIOUS run. Without this, a re-queue (batch reclassify, "Fehlende
  // fortsetzen") lets classify overtake text_extract: it would classify the
  // stale text, set status "ready", and then text_extract — landing after it —
  // would push the status back to "classifying", where it stays forever
  // because the classify job is already done.
  if (await hasUnfinishedJob(documentId, "text_extract")) {
    return { deferred: true };
  }
  const text = (row.extracted_text ?? "").trim();
  if (text.length === 0) {
    // Only wait when text extraction is actually still coming, and let the
    // QUEUE decide that — not `documents.status`. The status is set to
    // `pending` up-front by a re-queue and stays there when a run is
    // interrupted, so trusting it alone means deferring forever. The window
    // this defer is for is narrow: a status already flipped to `pending`
    // while the matching text_extract row is not inserted yet. Once a
    // text_extract row exists it is either outstanding (handled above) or
    // finished — and a finished extraction that produced nothing is a
    // failure, not something to keep waiting for.
    if (isWaitingForTextExtraction(row.status) && !(await hasAnyJob(documentId, "text_extract"))) {
      return { deferred: true };
    }
    throw new Error("classify: no extracted text available after text extraction");
  }

  const taxonomy = await loadTaxonomyForClassifier();
  const clipped = text.slice(0, CLASSIFY_TEXT_LIMIT);
  // Warn on our own clip rather than on a guess at the service's token budget.
  // The first version of this compared against a separately configured
  // character threshold meant to approximate that budget — which went stale
  // within hours: raising n_ctx from 18500 to 30000 moved the budget from ~1466
  // to ~13000 tokens and left the warning firing on documents nothing truncated
  // any more. A threshold that has to be re-derived by hand every time the
  // context changes is a threshold that will eventually be wrong and unnoticed.
  //
  // `text.length > CLASSIFY_TEXT_LIMIT` needs no tuning and cannot go stale: it
  // says exactly that this document was longer than what we chose to send. The
  // service still logs its own truncation when the token budget is the tighter
  // of the two; between the two lines the binding limit is always identifiable.
  if (text.length > CLASSIFY_TEXT_LIMIT) {
    console.warn(
      `[documents] classify(${documentId}): text clipped to ${CLASSIFY_TEXT_LIMIT} ` +
        `of ${text.length} chars (DOCUMENTS_CLASSIFY_CHAR_LIMIT)`,
    );
  }
  const effectiveSections = await loadEffectiveTaxSections();
  const tax_sections: TaxSectionRequestEntry[] = effectiveSections.map((s) => ({
    slug: s.slug,
    name: s.name,
    group: s.group,
    hint: s.hint,
  }));
  // Document-type facet: the fixed vocabulary is sent as the label set so the
  // classifier picks the single best-matching type (see document-types.ts).
  const document_types: DocumentTypeRequestEntry[] = DOCUMENT_TYPES.map((t) => ({
    slug: t.slug,
    name: t.name,
    hint: t.hint,
  }));
  const subjectPersons = await loadSubjectPersonsForMatch(row.user_id);
  // Who this document names is a deterministic question: the name detector
  // (metadata-extract.ts) answers it from the same OCR text the classifier
  // sees, and more reliably than the small model does. So resolve it FIRST
  // and send only the persons actually named here. Handing the model the
  // whole household list makes it solve that lookup as a side task, and a
  // wrong pick means it applies the PERSONENBEZUG rule to the wrong person's
  // relation_kind / tax_cost_bearer — which is how a deductible bill of the
  // user's ends up suppressed.
  //
  // Persons the user explicitly removed from this document (migration 0138)
  // stay out here too. Learned persons cannot be included yet: the sender
  // memory keys on classification.sender, which only exists after this call.
  const detectedPersonIds = detectSubjectPersonIds(clipped, subjectPersons);
  const removedPersonIds = await loadRemovedSubjectPersonIds(documentId);
  const namedPersonIds = new Set(detectedPersonIds.filter((id) => !removedPersonIds.has(id)));
  const subject_persons = subjectPersons
    .filter((p) => namedPersonIds.has(p.id))
    .map(({ full_name, relation_tag, relation_kind, tax_cost_bearer, in_household }) => ({
      full_name,
      relation_tag,
      relation_kind,
      tax_cost_bearer,
      in_household,
    }));
  // Joint vs. separate assessment decides whether a spouse's deduction lands
  // on the user's return (see the PERSONENBEZUG block in CLASSIFY_TAX_PROMPT).
  // The document's own tax year is only known *after* classification, so we
  // send the currently effective setting; the per-year value is applied
  // afterwards where the review queue is derived (see below).
  const assessment_type = await getEffectiveAssessmentType(row.user_id);
  // Retrieval-augmented few-shot: anchor the LLM with the nearest already-
  // classified documents of this household. Best-effort — degrades to plain
  // zero-shot when the embedder is down or no prior corpus exists.
  const examples = await buildClassifyExamples({
    documentId,
    userId: row.user_id,
    text: clipped,
  });
  const classification = await classifyDocument({
    text: clipped,
    taxonomy,
    document_types,
    tax_sections,
    subject_persons,
    assessment_type,
    examples,
  });

  // Deterministic metadata cleanup (see metadata-extract.ts, #664):
  // 1. The document number comes only from an explicit "#1234" marker; the
  //    LLM's free-form guess (often a contract/insurance number) is dropped.
  classification.document_number = extractDocumentNumber(clipped);
  // 1b. The date: the small model frequently returns null even when the date is
  //     plainly labelled in the text ("Datum: 11.08.14", "Rechnungsdatum
  //     18.01.2021"). Fill it — but never OVERRIDE a date the LLM did produce,
  //     whose nuanced choice (salary month vs. delivery date, …) is better —
  //     from a deterministic label-anchored scan (see metadata-extract.ts).
  // Where each of the two came from is recorded and logged below. Without it
  // an empty field is indistinguishable from a field the model declined to
  // fill, and "the model is barely involved" and "the model answered null"
  // look identical from the outside.
  //
  // The letterhead reading (letterhead.ts) is the one reader that saw the page
  // rather than its text, so it is offered alongside the other two and the
  // ranking decides. It is not simply preferred: a model reading a whole page
  // has more room to go wrong than a label-anchored scan, and agreement
  // between any two of the three outranks all of them individually.
  const letterhead = row.letterhead ?? null;
  // Which way round this document's numeric dates read. Decided from the
  // document's own numbers first and only then from the language the vision
  // model reported — an Apple invoice is written in English and dated in
  // German, so language alone reads its dates a month wrong.
  const convention = inferDateConvention(clipped, letterhead?.language);
  const dateReadings: Reading<string>[] = [];
  if (classification.doc_date) {
    dateReadings.push({ value: classification.doc_date, source: "classify", bbox: null });
  }
  const visionDate = letterhead?.date
    ? normalizeDocumentDate(letterhead.date.value, convention)
    : null;
  const scannedDate = extractDocumentDate(clipped, convention);
  // A letterhead that prints only a month ("Im Oktober 2012") resolves to the
  // first of it by convention, not because the document said so — and 2012-10-01
  // cannot be told from a genuine first once it is an ISO string. So where the
  // scan found a full date in that same month, it is the more precise reading of
  // the same fact and the month-only one is dropped rather than allowed to
  // outrank it on source order. Different months are a real disagreement and
  // both still go to the ranking.
  const visionIsMonthOnly =
    letterhead?.date != null && isMonthOnlyReading(letterhead.date.value);
  const supersededByScan =
    visionIsMonthOnly &&
    visionDate != null &&
    scannedDate != null &&
    scannedDate.slice(0, 7) === visionDate.slice(0, 7);
  if (visionDate && !supersededByScan) {
    dateReadings.push({ value: visionDate, source: "vision", bbox: letterhead!.date!.bbox });
  }
  if (scannedDate) dateReadings.push({ value: scannedDate, source: "scan", bbox: null });

  let dateFrom: "llm" | "scan" | "vision" | "stored" | "none" = "none";
  const pickedDate = rankReadings(dateReadings);
  if (pickedDate) {
    classification.doc_date = pickedDate.value;
    dateFrom = pickedDate.source === "classify" ? "llm" : pickedDate.source;
  }
  //     And if neither the model nor the scan produced one, keep the date the
  //     document already carries rather than blanking it (see 2a below); the
  //     tax-year derivation further down reads it too.
  if (!classification.doc_date) {
    classification.doc_date = row.doc_date;
    if (classification.doc_date) dateFrom = "stored";
  }
  // 2. A recipient/Bezugsperson is never the sender — drop it if the
  //    classifier echoed a known subject person into the sender field.
  //    Checked against the FULL household list, not the persons named in this
  //    document: a sender the name detector didn't match (OCR noise, a lone
  //    surname) can still be a Bezugsperson, and must not survive as sender.
  // Tracked separately from "the model returned nothing": this is a deliberate
  // rejection and must clear the stored sender, whereas an absent answer must
  // leave the stored one alone (see the patch below).
  let senderRejected = false;
  let senderFrom: "llm" | "scan" | "vision" | "stored" | "rejected" | "none" =
    classification.sender ? "llm" : "none";
  // The letterhead reading gets the same treatment as the model's own answer:
  // offered first, then put through the Bezugsperson check below like any
  // other candidate. A sender that could not be located in the page's words is
  // still offered — `anchor` proves presence, and its absence is a weaker
  // claim, not a disqualification — but it ranks below one that was.
  if (!classification.sender && letterhead?.sender) {
    classification.sender = letterhead.sender.value;
    senderFrom = "vision";
  }
  if (isSubjectPersonSender(classification.sender, subjectPersons)) {
    classification.sender = null;
    senderRejected = true;
    senderFrom = "rejected";
  }
  // 2a. Absent is not the same as empty. Classification is sampled, not
  //     guaranteed to repeat — the first classify attempt now decodes greedily,
  //     but a model change, a prompt change or a re-extracted text all produce
  //     a different answer — so a re-classify in which the model simply stays
  //     quiet about the sender must not erase one an earlier run extracted. Carried forward HERE rather than at the patch
  //     because the rule layers below key on `classification.sender`: the
  //     sender rules and the learned category/tag/tax memory. A document that
  //     silently lost its sender for one run also lost the learned rule that
  //     had been filing it correctly, and fell back to whatever the model
  //     guessed unaided. The stored value has a second reader as well —
  //     `relocate.ts` derives the correspondent folder from `row.sender` — so
  //     blanking it also moved the file on the next relocate.
  //
  //     An explicit rejection above is the exception: that stored value is
  //     known-wrong, so reinstating it would undo the rejection.
  // 2b. Nothing from the model: read the sender off the letterhead ourselves
  //     (see extractSender). Vetted against the household list exactly as the
  //     model's answer was — a scan that grabbed the recipient block must not
  //     get through a door the model's answer would have been stopped at — but
  //     a rejection here is not recorded as one: it says the scan failed, not
  //     that the stored sender is wrong.
  if (!classification.sender) {
    const scanned = extractSender(clipped);
    if (scanned && !isSubjectPersonSender(scanned, subjectPersons)) {
      classification.sender = scanned;
      senderFrom = "scan";
    }
  }
  if (!classification.sender && !senderRejected) {
    classification.sender = row.sender;
    if (classification.sender) senderFrom = "stored";
  }
  // Names and dates are the document's own content, so only the *provenance*
  // is logged, never the value.
  console.log(
    `[documents] metadata(${documentId}): date=${dateFrom}` +
      `${classification.doc_date ? "" : " (empty)"}, sender=${senderFrom}` +
      `${classification.sender ? "" : " (empty)"}`,
  );
  // 2b. The small model regularly transliterates umlauts ("pruefung",
  //     "Gebuehrenbescheid") despite the prompt forbidding it. Restore the
  //     spellings that literally occur in the OCR text (dictionary-based, so
  //     "Michael"/"Masse" are never falsely umlautified — see
  //     metadata-extract.ts). Sender is deliberately left untouched: the
  //     learned-rules memory and the sender rules key on the sender string,
  //     and rewriting it would orphan the memory built from earlier documents.
  const umlautMap = buildUmlautRestorationMap(clipped);
  classification.title = restoreUmlautSpellings(classification.title, umlautMap) ?? "";
  classification.summary = restoreUmlautSpellings(classification.summary, umlautMap) ?? "";
  classification.tags = classification.tags.map(
    (t) => restoreUmlautSpellings(t, umlautMap) ?? t,
  );

  // Learned per-user memory from reviewed / user-curated documents, keyed by
  // the now-finalized sender. Drives the category / tax / tag / Bezugsperson
  // enrichment below (see learned-rules.ts). Best-effort — empty on any error.
  const learnedMemory = await loadLearnedMemory(row.user_id, documentId);
  const learned = resolveLearned(learnedMemory, classification.sender);

  // 3. Labelled contract/insurance/order numbers become searchable tags (the
  //    '#'-only document number no longer carries them).
  const referenceTags = extractReferenceNumberTags(clipped);
  if (referenceTags.length > 0) {
    classification.tags = [...classification.tags, ...referenceTags];
  }
  // 3a. The same numbers as a typed field (#1479): the label-anchored reading
  //     wins, the model adds what the labels miss, and what the user typed on
  //     this document survives every run.
  classification.reference_numbers = mergeReferenceNumbers(
    extractReferenceNumbers(clipped),
    classification.reference_numbers,
    userEntered(row.reference_numbers),
  );
  // 3b. Content tags the user consistently files for this sender (learned).
  classification.tags = mergeLearnedTags(classification.tags, learned);

  // 4. Deterministically link the Bezugspersonen mentioned in the text, then
  //    add the ones the user consistently links for this sender (learned) —
  //    catches OCR-garbled names the in-text detector misses. Persons the
  //    user explicitly REMOVED from this document (migration 0138) are
  //    filtered out of both sources: an explicit per-document removal beats
  //    name detection and sender memory alike.
  const subjectPersonIds = mergeLearnedPersonIds(detectedPersonIds, learned).filter(
    (id) => !removedPersonIds.has(id),
  );
  // A learned person is user-confirmed evidence, so surface their relation tag
  // even when the name is absent from the text; reconcile keeps it because the
  // id is in the confirmed set below.
  classification.tags = [
    ...classification.tags,
    ...learnedRelationTags(learned, subjectPersons),
  ];
  // 5. Person identity is deterministic, not the LLM's guess: strip any
  //    Bezugspersonen relation tag the classifier hallucinated (e.g. a
  //    sibling/parent not actually named in the document) and keep the
  //    detected + learned persons' relation tags.
  classification.tags = reconcileSubjectPersonTags(
    classification.tags,
    subjectPersons,
    subjectPersonIds,
  );

  // 6. Rescue tax-section slugs that the LLM put into tags instead of
  //    tax_sections (e.g. "anlage-n" as a tag on a payslip).
  const rescuedSections: TaxAssignment[] = [];
  classification.tags = classification.tags.filter((tag) => {
    const slug = tag.toLowerCase();
    if (isValidTaxSectionSlug(slug)) {
      if (!classification.tax_sections.some((s) => s.slug === slug)) {
        rescuedSections.push({ slug, confidence: 0.7 });
      }
      return false;
    }
    return true;
  });
  if (rescuedSections.length > 0) {
    classification.tax_sections = [...classification.tax_sections, ...rescuedSections];
    classification.tax_role = "beleg";
  }

  // 7. Tax sections the user consistently assigns for this sender (learned).
  //    Reflects the user's own repeated tax_reviewed decisions. The role is
  //    NOT touched here: a section says which matter the document concerns,
  //    whether it is the evidence is the learned role's call (step 7d).
  classification.tax_sections = mergeLearnedTaxSections(classification.tax_sections, learned);
  if (classification.tax_sections.length > 0 && classification.tax_role === "keine") {
    classification.tax_role = "bezug";
  }

  // 7a. Evidence matrix (tax-role.ts, documentation/plans/steuer-belegrolle.md):
  //     the model named a role; whether a `beleg` stands is decided from the
  //     document type and the section — a school report (urkunde) or an
  //     Erträgnisaufstellung (abrechnung) is about the matter, not the
  //     evidence. The matrix only downgrades; the text rules below may still
  //     force `beleg` on a high-precision marker.
  {
    const resolved = resolveTaxRole({
      role: classification.tax_role,
      taxSections: classification.tax_sections,
      documentType: classification.document_type,
    });
    if (resolved.downgraded) {
      console.log(
        `[documents] tax evidence matrix(${documentId}): beleg → bezug ` +
          `(${classification.document_type} is no evidence for ` +
          `${classification.tax_sections.map((s) => s.slug).join(",")})`,
      );
    }
    classification.tax_sections = resolved.taxSections;
    classification.tax_role = resolved.role;
  }

  // 7b. Deterministic tax post-rule (see tax-rules.ts): private pension/life/
  //     Riester insurance ADMIN mail (Erhöhungsnachtrag/Statusreport/Dynamik/
  //     Standmitteilung) without an actual §10a/§92 certificate is NOT a tax
  //     document — the small model marks it anyway. Checked against the OCR
  //     text (not the LLM title) so an unreliable "Beitragsbescheinigung" title
  //     can't rescue a Dynamik-Widerspruch.
  {
    const adjusted = applyInsuranceAdminTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
  }
  // 7c. Health insurer's reimbursement statement or a bare prescription: about
  //     außergewöhnliche Belastungen, but the paid invoice is the evidence.
  {
    const adjusted = applyHealthNoExpenseTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
  }
  {
    const adjusted = applyKindergeldTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
    if (adjusted.matched && classification.tax_year == null) {
      const year = /^(\d{4})-/.exec(classification.doc_date ?? "")?.[1];
      if (year) {
        classification.tax_year = Number(year);
        classification.tax_year_confidence = 0.9;
      }
    }
  }
  // 7b-2. Bank-/Broker-Post über Kapitalerträge: eine EINZELNE Depotabrechnung
  //       (Dividendengutschrift, „Steuerliche Behandlung: …", Wertpapier-
  //       abrechnung, Vorabpauschale) ist kein Steuerbeleg — die Bank fasst
  //       alles in der Jahressteuerbescheinigung zusammen. Nur diese Jahres-
  //       bescheinigung bleibt steuerrelevant, und zwar ausschließlich in den
  //       KAP-Sektionen (die ausgewiesene Kirchensteuer und die Kirchensteuer-
  //       Fußnote „… als Sonderausgabe …" verleiten das Modell sonst zu
  //       `sonderausgaben`/`vorsorgeaufwand`).
  {
    const adjusted = applySecuritiesSettlementTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    if (adjusted.matched) {
      console.log(
        `[documents] securities settlement tax rule(${documentId}): ` +
          `${classification.tax_role} ${classification.tax_sections.map((s) => s.slug).join(",") || "-"} → ` +
          `${adjusted.taxRole} ${adjusted.taxSections.map((s) => s.slug).join(",")}`,
      );
    }
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
  }
  // 7b-3. The user's own Einkommensteuererklärung is what was filed, not a
  //       Bescheid and not evidence for any Anlage it fills (tax-rules.ts).
  //       Category and title follow further down.
  const incomeTaxReturn = isIncomeTaxReturn(clipped);
  {
    const adjusted = applyIncomeTaxReturnTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    if (adjusted.matched) {
      console.log(
        `[documents] income tax return rule(${documentId}): ` +
          `${classification.tax_role} ${classification.tax_sections.map((s) => s.slug).join(",") || "-"} ` +
          `${classification.document_type ?? "-"} → bezug mantelbogen erklaerung`,
      );
      classification.document_type = "erklaerung";
      classification.document_type_confidence = Math.max(classification.document_type_confidence, 0.95);
      const year = incomeTaxReturnYear(clipped);
      if (year) {
        classification.tax_year = year;
        classification.tax_year_confidence = Math.max(classification.tax_year_confidence, 0.95);
      }
      if (/bescheid/i.test(classification.title ?? "")) {
        classification.title = year ? `Einkommensteuererklärung ${year}` : "Einkommensteuererklärung";
      }
    }
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
  }
  // 7b-4. An Einkommensteuerbescheid is the result of a return, not evidence
  //       for the Anlagen it lists; only the Kirchensteuer it settles is a
  //       Sonderausgabe (tax-rules.ts).
  {
    const adjusted = applyIncomeTaxAssessmentTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxRole: classification.tax_role,
    });
    if (adjusted.matched) {
      console.log(
        `[documents] income tax assessment rule(${documentId}): ` +
          `${classification.tax_role} ${classification.tax_sections.map((s) => s.slug).join(",") || "-"} → ` +
          `${adjusted.taxRole} ${adjusted.taxSections.map((s) => s.slug).join(",")}`,
      );
    }
    classification.tax_sections = adjusted.taxSections;
    classification.tax_role = adjusted.taxRole;
  }
  // 7d. The user's own decision, last: the role they pinned on reviewed
  //     documents of the same sender AND document type (learned-rules.ts).
  //     Runs after the matrix and the text rules so a repeated manual
  //     "Bezug" on the bank's Erträgnisaufstellung — or a repeated "Beleg"
  //     the matrix would downgrade — wins over everything above.
  {
    const applied = applyLearnedTaxRole(
      { taxRole: classification.tax_role, taxSections: classification.tax_sections },
      resolveLearnedTaxRole(learned, classification.document_type),
    );
    if (applied.matched) {
      console.log(
        `[documents] learned tax role(${documentId}): ${classification.tax_role} → ${applied.taxRole} ` +
          `(sender ${classification.sender ?? "-"}, type ${classification.document_type ?? "-"})`,
      );
    }
    classification.tax_role = applied.taxRole;
    classification.tax_sections = applied.taxSections;
  }
  // The role is settled: the boolean every consumer reads is derived from it.
  classification.tax_relevant = taxRelevantFromRole(classification.tax_role);
  {
    const adjusted = applyAgricultureFiscalYearTaxRule({
      text: clipped,
      taxSections: classification.tax_sections,
      taxYear: classification.tax_year,
      taxYearConfidence: classification.tax_year_confidence,
    });
    classification.tax_year = adjusted.taxYear;
    classification.tax_year_confidence = adjusted.taxYearConfidence;
  }
  // 7c. Kirchensteuerbescheid: the heading names the Veranlagungsjahr, but the
  //     Sonderausgabe counts in the year of the Nachzahlung/Erstattung
  //     (§ 11 EStG). "Kirchensteuerbescheid 2019" issued 19.04.2021 → 2021.
  {
    const adjusted = applyKirchensteuerBescheidYearTaxRule({
      text: clipped,
      docDate: classification.doc_date ?? null,
      taxYear: classification.tax_year,
      taxYearConfidence: classification.tax_year_confidence,
    });
    if (adjusted.matched && adjusted.taxYear !== classification.tax_year) {
      console.log(
        `[documents] Kirchensteuerbescheid year rule(${documentId}): ` +
          `${classification.tax_year} → ${adjusted.taxYear}`,
      );
    }
    classification.tax_year = adjusted.taxYear;
    classification.tax_year_confidence = adjusted.taxYearConfidence;
  }

  // Personal deductions (Sonderausgaben, §35a haushaltsnahe, private
  // health/care costs, ...) usually require the user's own economic burden.
  // A document that concerns a Bezugsperson (e.g. "mutter") can still be a
  // valid tax document when the user paid it, so do not clear the tax
  // sections. Instead, remember the soft signal and apply the confidence
  // lowering after all later confidence bumps (e.g. learned category) ran.
  //
  // The review need is evaluated against the DOCUMENT's tax year (migration
  // 0146): the child-age heuristic (§ 32 Abs. 4 EStG) and the "files their
  // own tax return since year X" cutoff both depend on the year the document
  // belongs to, not on today. Documents without a detected tax year fall back
  // to the current year.
  const docTaxYear = classification.tax_year;
  const reviewReferenceYear = docTaxYear ?? new Date().getFullYear();
  const docAssessmentType = await getEffectiveAssessmentType(row.user_id, docTaxYear);
  const matchedPersonSet = new Set(subjectPersonIds);
  const matchedPersons = subjectPersons.filter((p) => matchedPersonSet.has(p.id));

  // Steuerakte routing: when the document is tax-relevant, carries a tax
  // year, and exactly ONE matched Bezugsperson files their own return for
  // that year, the document belongs to that person's own tax file. With
  // several own-return candidates the assignment is ambiguous — leave it
  // unassigned rather than guessing.
  const ownReturnCandidates =
    classification.tax_relevant && docTaxYear != null
      ? matchedPersons.filter((p) => hasOwnTaxReturn(p, docTaxYear))
      : [];
  const taxReturnPersonId = ownReturnCandidates.length === 1 ? ownReturnCandidates[0].id : null;
  if (taxReturnPersonId != null) {
    console.log(
      `[documents] own-return routing(${documentId}): tax_year=${docTaxYear} → ` +
        `subject person ${taxReturnPersonId} (${ownReturnCandidates[0].full_name})`,
    );
  }

  // A person whose own return covers the document's year never triggers the
  // USER's review queue — their documents live in their own Steuerakte.
  const reviewOptedInPersonIds = new Set(
    matchedPersons
      .filter((p) =>
        computeEffectiveRequiresTaxReview(p, { assessment_type: docAssessmentType }, reviewReferenceYear),
      )
      .map((p) => p.id),
  );
  const subjectPersonDeductionReview = detectSubjectPersonPersonalDeductionReview({
    detectedSubjectPersonIds: subjectPersonIds.filter((id) => reviewOptedInPersonIds.has(id)),
    taxSections: classification.tax_sections,
  });
  const forceTaxReviewConfidence =
    !row.tax_reviewed && subjectPersonDeductionReview.shouldReview;

  // Deterministic sender → category routing (see sender-rules.ts). A known
  // recurring institution overrides the LLM's category guess, which otherwise
  // funnels most documents into the generic "finanzen-rechnungen" bucket.
  // Deterministic CONTENT routing (see content-rules in sender-rules.ts): a
  // document-type keyword (Riester/§92, Kfz-Kasko, Wohngebäude) the small model
  // and the sender-keyed rules can't disambiguate. Highest precedence because
  // it resolves same-sender ambiguity — e.g. a life insurer issues both a
  // Kapital-Lebensversicherung AND a Riester Rentenversicherung, and the sender
  // rule would force the former.
  // The own Einkommensteuererklärung names Riester and Basisrente in its
  // Anlagen; the content rule would file it as a pension contract.
  const contentSlug = incomeTaxReturn
    ? "finanzen-steuern"
    : matchContentRule({
        title: classification.title,
        text: clipped,
      });
  const senderRuleOverrides = await loadSenderRuleOverrides();
  const ruleSlug = matchSenderRule(
    {
      sender: classification.sender,
      title: classification.title,
      text: clipped,
    },
    senderRuleOverrides,
  );
  // Learned per-user category fills the long tail the hand-authored rules don't
  // cover: only applied when neither a content nor a sender rule matched, so
  // the rules keep their context-aware precision. See learned-rules.ts.
  const learnedCatSlug =
    !contentSlug && !ruleSlug && learned?.category ? learned.category.slug : null;
  if (contentSlug && contentSlug !== classification.category_slug) {
    console.log(
      `[documents] content rule override(${documentId}): ` +
        `${classification.category_slug} → ${contentSlug}`,
    );
  } else if (!contentSlug && ruleSlug && ruleSlug !== classification.category_slug) {
    console.log(
      `[documents] sender rule override(${documentId}): ` +
        `"${classification.sender}" ${classification.category_slug} → ${ruleSlug}`,
    );
  } else if (
    !contentSlug &&
    !ruleSlug &&
    learnedCatSlug &&
    learnedCatSlug !== classification.category_slug
  ) {
    console.log(
      `[documents] learned category override(${documentId}): ` +
        `"${classification.sender}" ${classification.category_slug} → ${learnedCatSlug} ` +
        `(support=${learned!.category!.support}, share=${learned!.category!.share.toFixed(2)})`,
    );
  }
  const catSlug = contentSlug ?? ruleSlug ?? learnedCatSlug ?? classification.category_slug;
  // A repeated manual filing decision for this sender is the strongest possible
  // signal — treat the result as confident so it neither gets flagged for
  // low-confidence review nor lands in the work-item basket.
  const learnedCategoryApplied = learnedCatSlug != null && catSlug === learnedCatSlug;
  if (learnedCategoryApplied) {
    classification.confidence = Math.max(classification.confidence, 0.9);
  }
  if (forceTaxReviewConfidence) {
    // Do NOT lower classification_confidence here: the category was classified
    // confidently and must not be dragged into the low-confidence work-item
    // basket. The soft "did you actually pay this deductible expense?" signal is
    // carried by the dedicated `tax_review_needed` column (set in the patch
    // below) and surfaced separately in the tax area.
    console.log(
      `[documents] subject-person tax review(${documentId}): ` +
        `${subjectPersonDeductionReview.reviewSlugs.join(", ")}`,
    );
  }
  const cat = await dbFirst<{ id: number }>(
    db.select({ id: documentCategories.id }).from(documentCategories).where(eq(documentCategories.slug, catSlug)),
  );

  // Nothing validates the slug the model returns (llm-client only checks that
  // it is a non-empty string), so an invented one resolves to no row here.
  // Writing `cat?.id ?? null` then did not merely fail to apply the label — it
  // wiped whatever category the document already had, leaving it out of every
  // category-joined query. That is how six documents vanished from the
  // 2026-08-23 Gemma scoreboard as "not found in the DB".
  //
  // Keep the previous category instead, and only fall back to sonstiges when
  // there is none. Never NULL: a categoryless document is invisible in places
  // that join the category, and re-classifying is what is supposed to fix a bad
  // label, not what destroys a good one.
  let resolvedCategoryId = cat?.id ?? null;
  if (cat == null) {
    const fallback = await dbFirst<{ id: number }>(
      db.select({ id: documentCategories.id })
        .from(documentCategories)
        .where(eq(documentCategories.slug, "sonstiges")),
    );
    resolvedCategoryId = row.category_id ?? fallback?.id ?? null;
    console.warn(
      `[documents] classify(${documentId}): unknown category slug "${catSlug}" — ` +
        `keeping ${row.category_id != null ? "the previous category" : "sonstiges"}`,
    );
  }

  const patch: Partial<typeof documents.$inferInsert> = {
    status: "ready",
  };
  // Provenance of the category decision (migration 0153). Written on every
  // classify, including the protected case, because the question it answers —
  // did the model or one of the three rule layers produce this label? — was
  // previously recoverable only from a console.log line and therefore lost on
  // the next container restart. The 2026-08-24 audit found nine slugs that were
  // never once stored across 380 documents and could not tell a model that
  // never picks them from a rule that overrides them.
  patch.classifier_raw_category_slug = classification.category_slug || null;
  // Only overwrite the human-editable attributes when neither a human nor the
  // Cloud Teacher has asserted them. `attributes_reviewed=true` means a human
  // pinned them; `category_source IN ('cloud','user')` means a trusted source
  // labelled the category and the local classifier must not undo it.
  //
  // 'system' is the receipt-capture case: the upload route picked the category
  // from how the document arrived, which the classifier cannot see in the text
  // and must not second-guess. `receipt_ocr_state` covers the receipts stored
  // before that value existed — migration 0151 could not backfill them, because
  // Postgres refuses to use an enum value added in the same transaction.
  const categoryProtected =
    row.attributes_reviewed ||
    row.category_source === "cloud" ||
    row.category_source === "user" ||
    row.category_source === "system" ||
    row.receipt_ocr_state != null;
  // Mirrors the precedence on the `catSlug` line above. 'unresolved_slug' takes
  // priority over naming a layer: when the chosen slug matched no category row
  // the document kept its previous label, so no layer's answer was actually
  // applied and naming one would misreport what happened.
  patch.category_decided_by = categoryProtected
    ? "pinned"
    : cat == null
      ? "unresolved_slug"
      : contentSlug
        ? "content_rule"
        : ruleSlug
          ? "sender_rule"
          : learnedCatSlug
            ? "learned"
            : "model";
  if (!categoryProtected) {
    patch.category_id = resolvedCategoryId;
    // A text document written in the app keeps the title its author gave it;
    // category, type and summary come from the model like for any upload.
    patch.title = row.markdown_source != null && row.title
      ? row.title
      : classification.title || row.title || row.original_filename;
    // Already carried forward from the stored row when this run produced
    // nothing (steps 1b/2a above), so these write the effective value, not a
    // stray null.
    // A text document is dated the day it was written and sent by its
    // author; a date or name the model reads out of the text is not that.
    const ownText = row.markdown_source != null;
    patch.doc_date = ownText && row.doc_date ? row.doc_date : classification.doc_date;
    patch.sender = ownText && row.sender ? row.sender : classification.sender;
    patch.document_number = classification.document_number;
    patch.summary = classification.summary;
    patch.classification_confidence = classification.confidence;
    // Document-type facet follows the same human/cloud-override protection as
    // the other editable attributes. Keep NULL when the classifier returned no
    // valid type rather than forcing a fallback.
    patch.document_type = classification.document_type;
    patch.document_type_confidence = classification.document_type_confidence;
    patch.reference_numbers = classification.reference_numbers;
  }
  // Only overwrite tax fields when neither a human nor the Cloud Teacher has
  // pinned them. `tax_reviewed=true` = human asserted; `category_source` in
  // ('cloud','user') = trusted source also wrote the tax metadata.
  const taxProtected = row.tax_reviewed || row.category_source === "cloud" || row.category_source === "user";
  if (!taxProtected) {
    patch.tax_relevant = taxRelevantFromRole(classification.tax_role);
    patch.tax_role = classification.tax_role;
    patch.tax_year = classification.tax_year;
    patch.tax_year_confidence = classification.tax_year_confidence;
    // Carry the subject-person deduction review as its own flag (see above).
    // Follows the same protection rule as the other tax fields so a re-classify
    // clears a stale flag but a trusted source's tax data is never second-guessed.
    patch.tax_review_needed = forceTaxReviewConfidence;
    // Steuerakte assignment (see own-return routing above). Written under the
    // same protection so a re-classify also clears a stale assignment.
    patch.tax_return_person_id = taxReturnPersonId;
  }

  await db.update(documents).set(patch).where(eq(documents.id, documentId));
  // A document that even after learned + hand rules lands in the catch-all
  // "sonstiges" is evidence the taxonomy may be missing a category for its
  // sender — feed the admin's category-suggestions queue. Best-effort.
  if (!categoryProtected && catSlug === "sonstiges") {
    void recordUncategorizedDocument({ documentId, sender: classification.sender }).catch(
      (err) =>
        console.error(`[documents] category suggestion for document=${documentId} failed:`, err),
    );
  }
  // A dossier whose rule the document now satisfies takes it in (#1480).
  void applyDossierRulesQuietly(documentId);
  // Advisory only: a document becoming OCR-ready must not delay the pipeline.
  void createSuggestionsForDocument(documentId).catch(err => console.error(`[documents] finance matching failed for document=${documentId}:`, err));
  void checkReceiptEnrichment(documentId).catch(err => console.error(`[documents] receipt enrichment check failed for document=${documentId}:`, err));
  // A statement for a contract in the retirement forecast (#1343): link and read it.
  void linkForecastStatements(documentId).catch(err => console.error(`[documents] forecast statement linking failed for document=${documentId}:`, err));
  // A securities paper (#1336): a settlement creates or enriches a depot
  // transaction, a depot statement becomes a holdings snapshot; the model is
  // asked about papers whose wording the rules do not recognise.
  void readDepotPaper(documentId).catch(err => console.error(`[documents] depot paper reading failed for document=${documentId}:`, err));
  // A bank statement that credits interest (#1549): the reading feeds the
  // exemption orders' income forecast.
  void readInterestStatement(documentId).catch(err => console.error(`[documents] interest statement reading failed for document=${documentId}:`, err));

  // Report the category the document actually carries now: the fresh guess
  // when applied, or the pinned existing one when the category is protected.
  let effectiveCatSlug: string | null = catSlug;
  if (categoryProtected) {
    effectiveCatSlug =
      row.category_id == null
        ? null
        : (
            await dbFirst<{ slug: string }>(
              db
                .select({ slug: documentCategories.slug })
                .from(documentCategories)
                .where(eq(documentCategories.id, row.category_id)),
            )
          )?.slug ?? null;
  }
  await publishStatusChanged(documentId, row.user_id, "ready", {
    category_slug: effectiveCatSlug,
    confidence: classification.confidence,
  });

  await replaceTagLinks(documentId, classification.tags);
  await replaceAiSubjectPersons(documentId, subjectPersonIds);

  if (!taxProtected) {
    await replaceAiTaxSections(documentId, classification.tax_sections);
  }
  // Evidence gets its values read per form field (steuer-ausfuellhilfe,
  // stage 2); the job waits until this classify is done.
  await queueTaxValuesIfEvidence(documentId).catch((err) =>
    console.error(`[documents] queueing tax_values for document=${documentId} failed:`, err));
  // A tax return or contract about a rented property proposes its details.
  await queuePropertyFacts(documentId).catch((err) =>
    console.error(`[documents] queueing property_facts for document=${documentId} failed:`, err));
  // A register, lease or land register extract proposes a farm's assets and parcels.
  await queueBusinessFacts(documentId).catch((err) =>
    console.error(`[documents] queueing business_facts for document=${documentId} failed:`, err));

  // The classifier filled in category / doc_date / sender / title / tax
  // metadata — everything the speaking path depends on. Move the file
  // to its canonical location now (and rebuild the `_steuer/` view).
  try {
    await relocateDocument(documentId);
  } catch (err) {
    console.warn(
      `[documents] relocate after classify(${documentId}) failed: ${(err as Error).message}`,
    );
  }

  // A protected document's attributes weren't touched, so there is nothing to
  // flag for review even if the (ignored) guess was low-confidence.
  const lowConfidence =
    !categoryProtected && classification.confidence < LOW_CONFIDENCE_THRESHOLD;
  if (lowConfidence) {
    // Best-effort — push must never block the pipeline.
    push
      .notifyDocumentReview({
        userId: row.user_id,
        kind: "low_confidence",
        documentId,
        documentTitle: classification.title || row.title || row.original_filename,
        reason: null,
      })
      .catch((err: unknown) =>
        console.warn(
          `[documents] notifyDocumentReview(low_confidence,${documentId}) failed: ${(err as Error).message}`,
        ),
      );
  }
  return { classification, lowConfidence };
}

/**
 * Replace the AI-source tax-section rows for a document.
 *
 * User-source rows (`source='user'`) are left untouched so a re-classify
 * does not wipe out a manual override. The composite primary key
 * `(document_id, tax_section)` means a slug that exists with source='user'
 * will block an AI insert via `onConflictDoNothing`, which is the
 * behaviour we want.
 */
async function replaceAiTaxSections(
  documentId: number,
  assignments: readonly TaxAssignment[],
): Promise<void> {
  await db
    .delete(documentTaxSections)
    .where(
      and(
        eq(documentTaxSections.document_id, documentId),
        eq(documentTaxSections.source, "ai"),
      ),
    );

  for (const a of assignments) {
    await db
      .insert(documentTaxSections)
      .values({
        document_id: documentId,
        tax_section: a.slug,
        confidence: a.confidence,
        source: "ai",
      })
      .onConflictDoNothing();
  }
}

/**
 * Replace the AI-source Bezugsperson links for a document. Like the tax
 * sections, user-source rows (`source='user'`) are left untouched so a manual
 * assignment survives a re-classify; the composite primary key blocks an AI
 * insert over an existing user row via `onConflictDoNothing`.
 */
async function replaceAiSubjectPersons(
  documentId: number,
  subjectPersonIds: readonly number[],
): Promise<void> {
  await db
    .delete(documentSubjectPersons)
    .where(
      and(
        eq(documentSubjectPersons.document_id, documentId),
        eq(documentSubjectPersons.source, "ai"),
      ),
    );

  for (const id of subjectPersonIds) {
    await db
      .insert(documentSubjectPersons)
      .values({ document_id: documentId, subject_person_id: id, source: "ai" })
      .onConflictDoNothing();
  }
}

/**
 * Job: `embed`.
 * Slices the extracted text into ~1500-char chunks, embeds each via
 * the LLM service, and upserts into `document_embeddings`. Skips
 * documents with no text (embeddings on an empty string are useless).
 *
 * The first chunk is prefixed with a `Tags: …` line whenever the
 * document has any tags. This gives semantic search a hit on
 * subject-person tags like `mutter` even though those words do not
 * appear in the OCR text. Tag changes after the initial embed do not
 * automatically re-embed — re-classify the document if a tag-based
 * search query should pick it up.
 */
export async function runEmbed(documentId: number): Promise<{ chunks: number } | { deferred: true }> {
  const row = await getDocumentOrThrow(documentId);
  // Same re-queue race as in runClassify: embedding the previous run's text
  // would silently index content the document no longer has.
  if (await hasUnfinishedJob(documentId, "text_extract")) {
    return { deferred: true };
  }
  const text = (row.extracted_text ?? "").trim();
  if (text.length === 0) {
    // Same reasoning as in runClassify: the queue, not the document status,
    // decides whether text extraction is still on its way. A stale
    // `pending`/`extracting` status used to keep this job deferring forever —
    // and since `embed` never touches the document status, the document was
    // impossible to find from the list while its job sat in "wartend".
    if (isWaitingForTextExtraction(row.status) && !(await hasAnyJob(documentId, "text_extract"))) {
      return { deferred: true };
    }
    return { chunks: 0 };
  }

  const chunks = chunkText(text, EMBED_CHUNK_CHARS, EMBED_CHUNK_OVERLAP_CHARS)
    .slice(0, EMBED_MAX_CHUNKS);
  if (chunks.length === 0) return { chunks: 0 };

  const tagNames = await loadDocumentTagNames(documentId);
  if (tagNames.length > 0) {
    chunks[0] = `Tags: ${tagNames.join(", ")}\n\n${chunks[0]}`;
  }

  // `kind: "passage"` is the default but spelt out so the asymmetric
  // contract with the search-side `embedTexts(_, "query")` call is
  // visible at this site.
  const embeddings = await embedTexts(chunks, "passage");
  if (embeddings.length !== chunks.length) {
    throw new Error(
      `embed: LLM returned ${embeddings.length} vectors for ${chunks.length} chunks`,
    );
  }

  // Replace any existing chunks for this document so re-classification
  // produces a consistent view.
  await db.execute(sql`DELETE FROM document_embeddings WHERE document_id = ${documentId}`);

  for (let i = 0; i < chunks.length; i++) {
    const vec = embeddings[i];
    const literal = `[${vec.join(",")}]`;
    // The literal is parsed as `vector` regardless of whether the column
    // is `vector(768)` (pgvector < 0.7) or `halfvec(768)` (after migration
    // 0054 on pgvector >= 0.7). pgvector defines an implicit assignment
    // cast vector → halfvec, so the INSERT works against both column
    // types without runtime introspection.
    await db.execute(sql`
      INSERT INTO document_embeddings (document_id, chunk_idx, chunk_text, embedding)
      VALUES (${documentId}, ${i}, ${chunks[i]}, ${literal}::vector)
    `);
  }

  return { chunks: chunks.length };
}

/**
 * Mark a document as failed. Called by the worker after a job has
 * exhausted retries so the UI can surface the error.
 */
export async function markDocumentFailed(documentId: number, reason: string): Promise<void> {
  const row = await dbFirst<{ user_id: number; title: string | null; original_filename: string }>(
    db
      .select({
        user_id: documents.user_id,
        title: documents.title,
        original_filename: documents.original_filename,
      })
      .from(documents)
      .where(eq(documents.id, documentId)),
  );
  await db
    .update(documents)
    .set({ status: "failed", last_error: reason })
    .where(eq(documents.id, documentId));
  if (row) {
    await publishStatusChanged(documentId, row.user_id, "failed", { reason });
    push
      .notifyDocumentReview({
        userId: row.user_id,
        kind: "failed",
        documentId,
        documentTitle: row.title ?? row.original_filename,
        reason,
      })
      .catch((err: unknown) =>
        console.warn(
          `[documents] notifyDocumentReview(failed,${documentId}) failed: ${(err as Error).message}`,
        ),
      );
  }
}

/**
 * Categories the classifier is allowed to choose from.
 *
 * 'belege' is withheld: it means "receipt attached to a cash booking", which is
 * a property of how the document arrived, not of its text. The receipt-capture
 * route assigns it directly, so offering it to the model only invited wrong
 * guesses — a hotel invoice and a supermarket till slip read alike, and in the
 * 2026-08-23 scoreboard both local models missed 4 of 5 'belege' documents.
 */
const CLASSIFIER_EXCLUDED_SLUGS = new Set(["belege"]);

async function loadTaxonomyForClassifier(): Promise<TaxonomyEntry[]> {
  const allRows = await db
    .select({
      slug: documentCategories.slug,
      name: documentCategories.name,
      parent_id: documentCategories.parent_id,
      id: documentCategories.id,
    })
    .from(documentCategories);

  // Parent lookup is built from every row, so a child of an excluded category
  // would still resolve its parent name correctly.
  const byId = new Map<number, { slug: string; name: string }>();
  for (const r of allRows) byId.set(r.id, { slug: r.slug, name: r.name });

  const rows = allRows.filter((r) => !CLASSIFIER_EXCLUDED_SLUGS.has(r.slug));

  // Hints live in the seed taxonomy (prompt-only, no DB column) and are
  // merged in by slug so borderline documents land in the right bucket.
  const hints = taxonomyHints();

  return rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    parent_slug: r.parent_id != null ? byId.get(r.parent_id)?.slug ?? null : null,
    hint: hints.get(r.slug),
  }));
}

async function loadDocumentTagNames(documentId: number): Promise<string[]> {
  const rows = await db
    .select({ name: documentTags.name })
    .from(documentTagLinks)
    .innerJoin(documentTags, eq(documentTags.id, documentTagLinks.tag_id))
    .where(eq(documentTagLinks.document_id, documentId))
    .orderBy(documentTags.name);
  return rows.map((r) => r.name);
}

/**
 * Replace the AI-suggested tag links of a document.
 *
 * Only `source='ai'` rows are touched: human-curated (`source='user'`) tags
 * survive a re-classify. The `onConflictDoNothing` on the (document_id,
 * tag_id) primary key means an AI tag that the user has already pinned stays
 * a user row rather than being demoted to 'ai'. Exported for tests.
 */
export async function replaceTagLinks(documentId: number, tagNames: readonly string[]): Promise<void> {
  await db
    .delete(documentTagLinks)
    .where(
      and(
        eq(documentTagLinks.document_id, documentId),
        eq(documentTagLinks.source, "ai"),
      ),
    );

  const seen = new Set<string>();
  for (const raw of tagNames) {
    const name = raw.trim().toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const inserted = await db
      .insert(documentTags)
      .values({ name })
      .onConflictDoNothing()
      .returning({ id: documentTags.id });
    let tagId: number | undefined = inserted[0]?.id;
    if (tagId === undefined) {
      const found = await dbFirst<{ id: number }>(
        db.select({ id: documentTags.id }).from(documentTags).where(eq(documentTags.name, name)),
      );
      tagId = found?.id;
    }
    if (tagId === undefined) continue;

    await db
      .insert(documentTagLinks)
      .values({ document_id: documentId, tag_id: tagId, source: "ai" })
      .onConflictDoNothing();
  }
}

/**
 * Split `text` into chunks of roughly `maxChars` characters, preferring
 * paragraph boundaries so a chunk rarely ends mid-sentence. When
 * `overlapChars > 0`, each non-leading chunk starts with the trailing
 * `overlapChars`-window of its predecessor (snapped to a whitespace
 * boundary so words aren't sliced) — this keeps phrases that straddle
 * a chunk boundary recoverable from at least one of the two chunks.
 *
 * Exported for unit tests.
 */
export function chunkText(text: string, maxChars: number, overlapChars: number = 0): string[] {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 0);
  const chunks: string[] = [];
  let current = "";

  // Tail of `s` of about `overlapChars` characters, snapped forward to
  // the next whitespace so we don't slice mid-word. Returns the empty
  // string when overlap is disabled or the source is shorter than the
  // overlap window (in which case carrying the whole string would just
  // duplicate the previous chunk wholesale).
  const tail = (s: string): string => {
    if (overlapChars <= 0 || s.length <= overlapChars) return "";
    const start = s.length - overlapChars;
    const ws = s.indexOf(" ", start);
    if (ws !== -1 && ws < s.length - 1) return s.slice(ws + 1);
    return s.slice(start);
  };

  for (const p of paragraphs) {
    if (current.length === 0) {
      current = p;
    } else if (current.length + p.length + 2 <= maxChars) {
      current = `${current}\n\n${p}`;
    } else {
      chunks.push(current);
      const carry = tail(current);
      current = carry.length > 0 ? `${carry}\n\n${p}` : p;
    }
    while (current.length > maxChars) {
      // Hard split inside an over-long single paragraph.
      const cut = current.slice(0, maxChars);
      chunks.push(cut);
      const carry = tail(cut);
      current = carry + current.slice(maxChars);
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Replace every tax-section assignment for a document with a user-supplied
 * set. Used by `POST /documents/:id/tax` when the caller overrides the
 * classifier. All previous rows (AI and user) are removed so the override
 * is authoritative.
 */
export async function replaceUserTaxSections(
  documentId: number,
  slugs: readonly string[],
): Promise<void> {
  await db
    .delete(documentTaxSections)
    .where(eq(documentTaxSections.document_id, documentId));

  const seen = new Set<string>();
  for (const slug of slugs) {
    const s = slug.trim().toLowerCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    await db
      .insert(documentTaxSections)
      .values({
        document_id: documentId,
        tax_section: s,
        confidence: 1,
        source: "user",
      })
      .onConflictDoNothing();
  }
}

/** Exported for tests / seed completeness checks. */
export { flattenTaxonomy };

// ─── Receipt-OCR background job ───────────────────────────────────────────────

/**
 * Return today's date as YYYY-MM-DD in local server time.
 * Used to cap the booking date so a receipt can never be booked in the future.
 */
function localTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Job: `receipt_ocr`.
 *
 * Runs only for documents captured via the `receipt-capture` endpoint
 * with an `X-Account-Id` header (i.e. `receipt_ocr_state = 'pending'`).
 *
 * Pipeline:
 * 1. Call receipt-ocr-service to extract amount / date / store / items.
 * 2. Persist the raw extraction in `document_receipt_extraction`.
 * 3. For existing-transaction captures: link/enrich the transaction and stop.
 * 4. If the amount is reliable (>0 and <=999): auto-create a cash transaction.
 * 5. If not reliable: mark the document as `incomplete`.
 *
 * Throws `ReceiptOcrUnavailableError` when the service is down so the
 * worker defers the job (retry with exponential back-off, no permanent failure).
 */
export async function runReceiptOcr(documentId: number): Promise<void> {
  const row = await getDocumentOrThrow(documentId);

  // Guard: only process documents that are waiting for receipt OCR.
  if (row.receipt_ocr_state !== "pending") return;
  const existingTransactionId = row.receipt_transaction_id ?? null;
  if (!row.receipt_account_id && !existingTransactionId) {
    // No account chosen — mark incomplete so UI can notify the user.
    await db.update(documents)
      .set({ receipt_ocr_state: "incomplete" })
      .where(eq(documents.id, documentId));
    return;
  }

  // Thumbnail generation is independent from OCR. Receipt captures do not
  // enter text_extract (and therefore never invoke Tesseract), so warm the
  // page preview here before contacting the potentially cold Paddle service.
  await ensureThumbnail(documentId, row.disk_path).catch(() => null);

  // Health check — defer the job if the service is cold/restarting.
  const healthy = await isReceiptOcrHealthy().catch(() => false);
  if (!healthy) {
    throw new ReceiptOcrUnavailableError("receipt-ocr-service health check failed");
  }

  // Re-read disk_path to guard against concurrent relocateDocument.
  const currentPath = await freshDiskPath(documentId);
  const buffer = await fs.readFile(currentPath);

  // Receipt captures are stored as PDF (image wrapped in PDF by uploadReceiptCapture),
  // but the receipt-ocr service expects an image. Extract the embedded JPEG so the
  // service receives the same data the old synchronous path used to send.
  let ocrBuffer: Buffer = buffer;
  let ocrMimeType = row.mime_type;
  let ocrFilename = row.original_filename;
  if (row.mime_type === "application/pdf") {
    const jpeg = extractJpegFromPdf(buffer);
    if (jpeg) {
      ocrBuffer = jpeg;
      ocrMimeType = "image/jpeg";
      ocrFilename = row.original_filename.replace(/\.pdf$/i, ".jpg");
    }
    // If no JPEG found (genuine PDF receipt), fall through — the service may handle PDFs.
  }

  // Stage 1: core extraction (amount / date / store).
  const core = await extractReceipt(
    ocrBuffer,
    ocrFilename,
    ocrMimeType,
    row.uploaded_at,
  );

  // Replace the stored PDF with the service's display preparation: crop,
  // perspective correction, orientation and fine deskew. OCR-only denoising
  // and contrast enhancement stay in Paddle's private working copy.
  // Best-effort: failures here must never block booking.
  if (core.corrected_image && row.mime_type === "application/pdf") {
    try {
      await replaceStoredReceiptImage(row, core.corrected_image);
    } catch (err) {
      console.warn(
        `[documents] replacing corrected receipt image failed for doc=${documentId}: ${(err as Error).message}`,
      );
    }
  }

  // Stage 2: line-item extraction — best-effort, failures don't block booking.
  let items: Array<{ name: string; amount: number }> = [];
  if (core.raw_text) {
    try {
      const itemsResult = await extractReceiptItems(core.raw_text, core.layout_rows);
      items = itemsResult.items;
    } catch (err) {
      console.warn(
        `[documents] receipt items extraction failed for doc=${documentId}: ${(err as Error).message}`,
      );
    }
  }

  // Persist extraction result.
  await db
    .insert(documentReceiptExtraction)
    .values({
      document_id: documentId,
      amount: core.amount != null ? String(core.amount) : null,
      items,
      ocr_confidence: core.ocr_confidence,
      amount_confidence: core.amount_confidence,
      amount_source: core.amount_source,
    })
    .onConflictDoUpdate({
      target: documentReceiptExtraction.document_id,
      set: {
        amount: core.amount != null ? String(core.amount) : null,
        items,
        ocr_confidence: core.ocr_confidence,
        amount_confidence: core.amount_confidence,
        amount_source: core.amount_source,
      },
  });

  if (existingTransactionId != null) {
    await finalizeReceiptDocument(
      documentId,
      row.user_id,
      core.raw_text,
      { store: core.store, receiptDate: core.date },
    );
    await attachReceiptToExistingTransaction({
      documentId,
      transactionId: existingTransactionId,
      notice: formatReceiptLineItemsNotice(items, core.currency ?? "EUR"),
    });
    try {
      await enqueueTagSuggestion(existingTransactionId, row.user_id, 1);
      triggerTagWorker();
    } catch (err) {
      console.warn(
        `[documents] enqueue tag suggestion for receipt tx=${existingTransactionId} failed: ${(err as Error).message}`,
      );
    }
    console.log(
      `[documents] receipt OCR doc=${documentId}: linked existing tx=${existingTransactionId}`,
    );
    void realtime.publishEvent({
      userIds: [String(row.user_id)],
      channel: "finance",
      type: "receipt.linked",
      resourceId: String(existingTransactionId),
      payload: { transaction_id: existingTransactionId, document_id: documentId },
    }).catch((err: unknown) => console.warn(`[documents] receipt.linked realtime failed doc=${documentId}: ${(err as Error).message}`));
    return;
  }

  const receiptAccountId = row.receipt_account_id;
  if (receiptAccountId == null) {
    await db.update(documents)
      .set({ receipt_ocr_state: "incomplete" })
      .where(eq(documents.id, documentId));
    return;
  }

  // Determine if the amount is reliable enough for auto-booking.
  const reliable = isReliableReceiptAmount(core.amount, core.amount_confidence);

  if (!reliable) {
    await finalizeReceiptDocument(
      documentId,
      row.user_id,
      core.raw_text,
      { store: core.store, receiptDate: core.date },
      "incomplete",
    );
    console.log(
      `[documents] receipt OCR doc=${documentId}: amount=${core.amount} outside reliable range — marked incomplete`,
    );
    // Notify user that receipt was recognised but amount needs manual entry.
    void realtime.publishEvent({
      userIds: [String(row.user_id)],
      channel: "finance",
      type: "receipt.incomplete",
      resourceId: String(documentId),
      payload: { document_id: documentId },
    }).catch((err: unknown) => console.warn(`[documents] receipt.incomplete realtime failed doc=${documentId}: ${(err as Error).message}`));
    void push.notifyReceiptIncomplete({ userId: row.user_id, documentId })
      .catch((err: unknown) => console.warn(`[documents] notifyReceiptIncomplete failed doc=${documentId}: ${(err as Error).message}`));
    return;
  }

  // Clamp booking date: use receipt date, fall back to today, never in the future.
  const today = localTodayIso();
  let bookingDate = core.date ?? today;
  if (bookingDate > today) bookingDate = today;

  // Build a purpose string from items (e.g. "Milch, Joghurt, Brot").
  const purpose =
    items.length > 0
      ? items.map((i) => i.name).join(", ").slice(0, 255)
      : null;

  const txId = await createReceiptAutoTransaction({
    documentId,
    accountId: receiptAccountId,
    amount: -(core.amount!), // expenses are negative
    bookingDate,
    counterparty: core.store,
    purpose,
    notice: formatReceiptLineItemsNotice(items, core.currency ?? "EUR"),
    currencyCode: core.currency ?? "EUR",
  });

  // createReceiptAutoTransaction sets `booked` when it creates a row. A null
  // result means an idempotent/deduplicated booking; keep the document
  // reviewable instead of leaving receipt_ocr_state stuck on `pending`.
  await finalizeReceiptDocument(
    documentId,
    row.user_id,
    core.raw_text,
    { store: core.store, receiptDate: core.date },
    txId === null ? "incomplete" : undefined,
  );

  if (txId !== null) {
    console.log(
      `[documents] receipt OCR doc=${documentId}: auto-booked tx=${txId} amount=${core.amount} on account=${row.receipt_account_id}`,
    );
    // Notify user that a new transaction was automatically created.
    void realtime.publishEvent({
      userIds: [String(row.user_id)],
      channel: "finance",
      type: "receipt.booked",
      resourceId: String(txId),
      payload: { transaction_id: txId, document_id: documentId, amount: core.amount, store: core.store },
    }).catch((err: unknown) => console.warn(`[documents] receipt.booked realtime failed doc=${documentId}: ${(err as Error).message}`));
    void push.notifyReceiptBooked({
      userId: row.user_id,
      transactionId: txId,
      documentId,
      amount: core.amount!,
      store: core.store,
    }).catch((err: unknown) => console.warn(`[documents] notifyReceiptBooked failed doc=${documentId}: ${(err as Error).message}`));
  }
}

/**
 * Complete the document-facing side of receipt processing using PaddleOCR's
 * text. This replaces the old text_extract/Tesseract job and only relocates
 * after all upload-time metadata and OCR output have been persisted.
 */
async function finalizeReceiptDocument(
  documentId: number,
  ownerUserId: number,
  rawText: string,
  metadata: { store: string | null; receiptDate: string | null },
  receiptState?: "incomplete",
): Promise<void> {
  const current = await getDocumentOrThrow(documentId);
  await db.update(documents)
    .set(buildReceiptDocumentCompletion(
      rawText,
      receiptState,
      current.attributes_reviewed ? undefined : metadata,
    ))
    .where(eq(documents.id, documentId));
  await publishStatusChanged(documentId, ownerUserId, "ready");

  // status=ready + the server-assigned `belege` category now produce the
  // final canonical path. No worker retains the upload path at this point.
  try {
    await relocateDocument(documentId);
  } catch (err) {
    console.warn(
      `[documents] relocate after receipt OCR(${documentId}) failed: ${(err as Error).message}`,
    );
  }
}

/**
 * Replace a receipt document's stored PDF with the service-corrected image.
 *
 * The receipt-ocr service returns a cropped, perspective-corrected, upright
 * and deskewed JPEG (base64) retaining the source colour pixels. We wrap it
 * back into the same single-page PDF the upload path produces, overwrite the
 * file in place, and refresh derived artifacts so the viewer shows the sharp
 * prepared scan rather than Paddle's denoised OCR working copy.
 *
 * No-ops silently when the corrected image collides with another document's
 * content (the unique sha256 constraint) — the original file is kept.
 */
async function replaceStoredReceiptImage(
  row: typeof documents.$inferSelect,
  correctedImageB64: string,
): Promise<void> {
  const jpeg = Buffer.from(correctedImageB64, "base64");
  if (jpeg.length === 0) return;

  const pdf = await jpegToReceiptPdf(jpeg);
  const digest = crypto.createHash("sha256").update(pdf).digest("hex");

  // Keep the original if the corrected content already exists as another doc —
  // the unique sha256 constraint would otherwise reject the update.
  const duplicate = await dbFirst<{ id: number }>(
    db.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.sha256, digest), ne(documents.id, row.id))),
  );
  if (duplicate) return;

  // Serialize against any concurrent relocate/replace and re-read the
  // path fresh inside the lock: the `row` snapshot may be stale if a
  // relocate moved the file since this job started.
  const writtenPath = await withDocumentLock(row.id, async () => {
    const diskPath = await freshDiskPath(row.id);
    await fs.writeFile(diskPath, pdf);
    await db.update(documents)
      .set({ sha256: digest, size_bytes: pdf.length })
      .where(eq(documents.id, row.id));
    return diskPath;
  });

  await removeOcrPdf(row.id);
  await removeThumbnail(row.id);

  // Rebuild the thumbnail eagerly from the new file (best-effort).
  await buildThumbnail(row.id, writtenPath).catch(() => {});
}

/**
 * Extract the embedded JPEG from a hand-crafted receipt PDF (as built by
 * `singleJpegPagePdf` in receipt-pdf.ts). The receipt-ocr service expects an
 * image, not a PDF wrapper, so we recover the raw JPEG bytes by locating the
 * SOI (FF D8) / EOI (FF D9) markers inside the PDF binary.
 *
 * Returns null for genuine PDFs that don't contain a raw JPEG stream.
 */
function extractJpegFromPdf(pdfBuf: Buffer): Buffer | null {
  let start = -1;
  for (let i = 0; i < pdfBuf.length - 1; i++) {
    if (pdfBuf[i] === 0xff && pdfBuf[i + 1] === 0xd8) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;

  let end = -1;
  for (let i = pdfBuf.length - 2; i >= start; i--) {
    if (pdfBuf[i] === 0xff && pdfBuf[i + 1] === 0xd9) {
      end = i + 2;
      break;
    }
  }
  if (end === -1) return null;

  return Buffer.from(pdfBuf.subarray(start, end));
}
