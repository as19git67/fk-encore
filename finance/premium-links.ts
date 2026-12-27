/**
 * Links the debits that pay an insurance premium Beleg, without the user
 * (rules in premium-link-match.ts). Runs after the `tax_values` reading
 * found such a Beleg, for every new booking, after a suggestion of such a
 * Beleg was accepted, and on request for one Beleg or all of a user's.
 *
 * Only accounts the document's owner may read are searched. A pair the user
 * unlinked by hand is never linked again (`rejected` in
 * finance_document_match_suggestion).
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import {
  documentTaxReading,
  documentTaxValue,
  documents,
  financeDocumentMatchSuggestion,
  financeTransaction,
  financeTransactionDocument,
} from "../db/schema";
import { EVIDENCE_KINDS } from "../documents/tax-evidence-kinds";
import { getPermissionsForUser } from "../user/user.service";
import { hasFinanceAdmin } from "./account-acl";
import { jsonPrompt } from "./llm-client";
import {
  buildPickPrompt,
  expandByMandate,
  parsePick,
  paysStatedPremium,
  PICK_SYSTEM,
  recurringGroups,
  referenceHits,
  type PremiumBooking,
} from "./premium-link-match";

export const PREMIUM_KINDS = EVIDENCE_KINDS.filter((k) => k.amountFrom === "bookings").map((k) => k.key);

/** Kinds of document number that a premium debit carries in its purpose. */
const REFERENCE_KINDS = new Set(["insurance", "contract", "customer"]);

/** Debits from this long before the document count (a premium paid ahead of the paper). */
const LOOKBACK_DAYS = 62;

export interface PremiumPicker {
  pick(prompt: string, system: string): Promise<unknown>;
}

export const modelPicker: PremiumPicker = {
  pick: (prompt, system) => jsonPrompt(prompt, system, 200),
};

export interface PremiumLinkResult {
  /** "reference", "mandate" (from earlier links), "model", "suggested" or "none". */
  via: "reference" | "mandate" | "model" | "suggested" | "none";
  linked: number;
}

interface PremiumDocument {
  id: number;
  user_id: number;
  sender: string | null;
  doc_date: string | null;
  text: string;
  references: string[];
  premiums: number[];
}

async function loadPremiumDocument(documentId: number): Promise<PremiumDocument | null> {
  const [reading] = await db
    .select({ kind: documentTaxReading.evidence_kind })
    .from(documentTaxReading)
    .where(eq(documentTaxReading.document_id, documentId));
  if (!reading?.kind || !PREMIUM_KINDS.includes(reading.kind)) return null;
  const [doc] = await db
    .select({
      id: documents.id,
      user_id: documents.user_id,
      sender: documents.sender,
      doc_date: documents.doc_date,
      text: documents.extracted_text,
      refs: documents.reference_numbers,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!doc) return null;
  const values = await db
    .select({ value: documentTaxValue.value })
    .from(documentTaxValue)
    .where(and(
      eq(documentTaxValue.document_id, documentId),
      eq(documentTaxValue.field_key, "beitrag"),
      inArray(documentTaxValue.status, ["read", "confirmed", "corrected"]),
    ));
  return {
    id: doc.id,
    user_id: doc.user_id,
    sender: doc.sender,
    doc_date: doc.doc_date,
    text: doc.text ?? "",
    references: (doc.refs ?? []).filter((r) => REFERENCE_KINDS.has(r.kind)).map((r) => r.normalized),
    premiums: [...new Set(values.map((v) => Math.abs(Number(v.value))))].filter((v) => v > 0),
  };
}

/** Debits on accounts the owner may read, from shortly before the document on. */
async function ownersDebits(doc: PremiumDocument): Promise<PremiumBooking[]> {
  const admin = hasFinanceAdmin({ permissions: await getPermissionsForUser(doc.user_id) });
  const access = admin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${doc.user_id})`;
  const from = doc.doc_date
    ? sql`t.booking_date >= (${doc.doc_date}::date - ${LOOKBACK_DAYS}::int)`
    : sql`TRUE`;
  const res = await db.execute<{
    id: string; booking_date: string; amount: string; purpose: string | null; counterparty: string | null;
    counterparty_iban: string | null; mandate_ref: string | null; creditor_id: string | null; end_to_end_ref: string | null;
  }>(sql`
    SELECT t.id, t.booking_date::text AS booking_date, t.amount, t.purpose, t.counterparty, t.counterparty_iban,
           t.mandate_ref, t.creditor_id, t.end_to_end_ref
      FROM finance_transaction t
     WHERE t.amount < 0 AND ${access} AND ${from}
     ORDER BY t.booking_date, t.id
     LIMIT 20000`);
  return res.rows.map((r) => ({ ...r, id: Number(r.id), amount: Number(r.amount) }));
}

async function rejectedIds(documentId: number): Promise<Set<number>> {
  const rows = await db
    .select({ id: financeDocumentMatchSuggestion.transaction_id })
    .from(financeDocumentMatchSuggestion)
    .where(and(eq(financeDocumentMatchSuggestion.document_id, documentId), eq(financeDocumentMatchSuggestion.outcome, "rejected")));
  return new Set(rows.map((r) => Number(r.id)));
}

async function linkedIds(documentId: number): Promise<Set<number>> {
  const rows = await db
    .select({ id: financeTransactionDocument.transaction_id })
    .from(financeTransactionDocument)
    .where(eq(financeTransactionDocument.document_id, documentId));
  return new Set(rows.map((r) => Number(r.id)));
}

async function link(documentId: number, bookings: readonly PremiumBooking[], skip: Set<number>): Promise<number> {
  const fresh = bookings.filter((b) => !skip.has(b.id));
  if (!fresh.length) return 0;
  await db
    .insert(financeTransactionDocument)
    .values(fresh.map((b) => ({ transaction_id: b.id, document_id: documentId })))
    .onConflictDoNothing();
  return fresh.length;
}

/**
 * Finds and links the debits of one premium Beleg. Not a premium Beleg (or
 * no longer one): does nothing. The model is asked only when neither a
 * document number nor an earlier link names the debits.
 */
export async function linkPremiumBookings(documentId: number, picker: PremiumPicker = modelPicker): Promise<PremiumLinkResult> {
  const doc = await loadPremiumDocument(documentId);
  if (!doc) return { via: "none", linked: 0 };
  const debits = await ownersDebits(doc);
  const rejected = await rejectedIds(documentId);
  const already = await linkedIds(documentId);
  const skip = new Set([...rejected, ...already]);
  const usable = debits.filter((b) => !rejected.has(b.id));

  const hits = referenceHits(doc.references, usable);
  if (hits.length) {
    return { via: "reference", linked: await link(documentId, expandByMandate(hits, usable), skip) };
  }
  const earlier = usable.filter((b) => already.has(b.id));
  if (earlier.length) {
    return { via: "mandate", linked: await link(documentId, expandByMandate(earlier, usable), skip) };
  }

  const groups = recurringGroups(usable, doc);
  if (!groups.length) return { via: "none", linked: 0 };
  const group = parsePick(await picker.pick(buildPickPrompt(doc, groups), PICK_SYSTEM), groups);
  if (!group) return { via: "none", linked: 0 };
  if (paysStatedPremium(group, doc.premiums)) {
    return { via: "model", linked: await link(documentId, group.bookings, skip) };
  }
  // The model's pick without a matching amount: the newest debit as a
  // suggestion; accepting it links the rest of the mandate.
  const newest = group.bookings[group.bookings.length - 1]!;
  await db
    .insert(financeDocumentMatchSuggestion)
    .values({ transaction_id: newest.id, document_id: documentId, score: 0.6, text_score: 0.6 })
    .onConflictDoNothing();
  return { via: "suggested", linked: 0 };
}

/** The same, never failing: for background callers. */
export async function linkPremiumBookingsQuietly(documentId: number): Promise<void> {
  try {
    const result = await linkPremiumBookings(documentId);
    if (result.via !== "none") console.log(`[finance] premium links(${documentId}) — ${result.via}, ${result.linked} linked`);
  } catch (err) {
    console.warn(`[finance] premium links(${documentId}) failed: ${(err as Error).message}`);
  }
}

/**
 * A new debit: linked to every premium Beleg whose mandate it continues or
 * whose number it names, on Belege whose owner may read its account. No model.
 */
export async function linkNewBookingToPremiums(transactionId: number): Promise<number> {
  const [tx] = await db.select().from(financeTransaction).where(eq(financeTransaction.id, transactionId));
  if (!tx || Number(tx.amount) >= 0) return 0;
  const booking: PremiumBooking = {
    id: tx.id, booking_date: tx.booking_date, amount: Number(tx.amount), purpose: tx.purpose,
    counterparty: tx.counterparty, counterparty_iban: tx.counterparty_iban, mandate_ref: tx.mandate_ref,
    creditor_id: tx.creditor_id, end_to_end_ref: tx.end_to_end_ref,
  };
  const docIds = new Set<number>();
  // Same mandate as a debit already linked to a premium Beleg.
  if (tx.mandate_ref && tx.creditor_id) {
    const res = await db.execute<{ document_id: number }>(sql`
      SELECT DISTINCT l.document_id
        FROM finance_transaction_document l
        JOIN finance_transaction t ON t.id = l.transaction_id
        JOIN document_tax_reading r ON r.document_id = l.document_id
       WHERE t.creditor_id = ${tx.creditor_id} AND t.mandate_ref = ${tx.mandate_ref} AND t.id <> ${tx.id}
         AND r.evidence_kind IN (${sql.join(PREMIUM_KINDS.map((k) => sql`${k}`), sql`, `)})`);
    for (const r of res.rows) docIds.add(Number(r.document_id));
  }
  // Or a premium Beleg whose number the debit names.
  const res = await db.execute<{ document_id: number; refs: Array<{ kind: string; normalized: string }> }>(sql`
    SELECT d.id AS document_id, d.reference_numbers AS refs
      FROM documents d JOIN document_tax_reading r ON r.document_id = d.id
     WHERE r.evidence_kind IN (${sql.join(PREMIUM_KINDS.map((k) => sql`${k}`), sql`, `)})
       AND jsonb_array_length(d.reference_numbers) > 0`);
  for (const r of res.rows) {
    const refs = (r.refs ?? []).filter((x) => REFERENCE_KINDS.has(x.kind)).map((x) => x.normalized);
    if (referenceHits(refs, [booking]).length) docIds.add(Number(r.document_id));
  }
  let linked = 0;
  for (const documentId of docIds) {
    const [owner] = await db.select({ user_id: documents.user_id }).from(documents).where(eq(documents.id, documentId));
    if (!owner || !(await mayRead(owner.user_id, tx.account_id))) continue;
    if ((await rejectedIds(documentId)).has(tx.id)) continue;
    linked += await link(documentId, [booking], await linkedIds(documentId));
  }
  return linked;
}

async function mayRead(userId: number, accountId: number): Promise<boolean> {
  if (hasFinanceAdmin({ permissions: await getPermissionsForUser(userId) })) return true;
  const res = await db.execute(sql`SELECT 1 FROM finance_account_access WHERE account_id = ${accountId} AND user_id = ${userId}`);
  return res.rows.length > 0;
}

/** Every premium Beleg of a user, one after the other. */
export async function linkAllPremiumBookings(userId: number, picker: PremiumPicker = modelPicker): Promise<{ documents: number; linked: number }> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(documentTaxReading, eq(documentTaxReading.document_id, documents.id))
    .where(and(eq(documents.user_id, userId), inArray(documentTaxReading.evidence_kind, PREMIUM_KINDS)));
  let linked = 0;
  for (const r of rows) linked += (await linkPremiumBookings(r.id, picker)).linked;
  return { documents: rows.length, linked };
}

/** A pair the user unlinked by hand stays apart (only for premium Belege). */
export async function rememberUnlinked(transactionId: number, documentId: number): Promise<void> {
  const [reading] = await db
    .select({ kind: documentTaxReading.evidence_kind })
    .from(documentTaxReading)
    .where(eq(documentTaxReading.document_id, documentId));
  if (!reading?.kind || !PREMIUM_KINDS.includes(reading.kind)) return;
  await db
    .insert(financeDocumentMatchSuggestion)
    .values({ transaction_id: transactionId, document_id: documentId, score: 0, outcome: "rejected", decided_at: new Date().toISOString() })
    .onConflictDoUpdate({
      target: [financeDocumentMatchSuggestion.transaction_id, financeDocumentMatchSuggestion.document_id],
      set: { outcome: "rejected", decided_at: new Date().toISOString() },
    });
}
