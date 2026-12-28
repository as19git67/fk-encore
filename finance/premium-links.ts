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
  owningClaim,
  sameContract,
  type PremiumBooking,
  type PremiumClaim,
} from "./premium-link-match";

export const PREMIUM_KINDS = EVIDENCE_KINDS.filter((k) => k.amountFrom === "bookings").map((k) => k.key);

/** Kinds of document number that a premium debit carries in its purpose. */
const REFERENCE_KINDS = new Set(["insurance", "contract", "customer"]);

/** A newer Beleg of the same contract takes the debits from this long before its date on. */
const LEAD_DAYS = 31;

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

/**
 * Debits on accounts the owner may read, of any date: which Beleg of a
 * contract a debit belongs to is decided per debit (`owningClaim`), so a
 * newer Beitragsrechnung finds its contract by a number printed on debits
 * from before its date.
 */
async function ownersDebits(doc: PremiumDocument): Promise<PremiumBooking[]> {
  const admin = hasFinanceAdmin({ permissions: await getPermissionsForUser(doc.user_id) });
  const access = admin
    ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM finance_account_access aa WHERE aa.account_id = t.account_id AND aa.user_id = ${doc.user_id})`;
  const res = await db.execute<{
    id: string; booking_date: string; amount: string; purpose: string | null; counterparty: string | null;
    counterparty_iban: string | null; mandate_ref: string | null; creditor_id: string | null; end_to_end_ref: string | null;
  }>(sql`
    SELECT t.id, t.booking_date::text AS booking_date, t.amount, t.purpose, t.counterparty, t.counterparty_iban,
           t.mandate_ref, t.creditor_id, t.end_to_end_ref
      FROM finance_transaction t
     WHERE t.amount < 0 AND ${access}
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

/** The contract's Belege that already hold links on these debits, with who made each link. */
async function rivalClaims(documentId: number, bookingIds: readonly number[]): Promise<{
  claims: PremiumClaim[];
  links: Map<number, Array<{ documentId: number; auto: boolean }>>;
}> {
  const links = new Map<number, Array<{ documentId: number; auto: boolean }>>();
  if (!bookingIds.length) return { claims: [], links };
  const res = await db.execute<{
    transaction_id: string; document_id: number; linked_by: string | null;
    doc_date: string | null; sender: string | null; refs: Array<{ kind: string; normalized: string }> | null;
  }>(sql`
    SELECT l.transaction_id, l.document_id, l.linked_by, d.doc_date::text AS doc_date, d.sender, d.reference_numbers AS refs
      FROM finance_transaction_document l
      JOIN documents d ON d.id = l.document_id
      JOIN document_tax_reading r ON r.document_id = l.document_id
     WHERE l.transaction_id IN (${sql.join(bookingIds.map((id) => sql`${id}`), sql`, `)})
       AND l.document_id <> ${documentId}
       AND r.evidence_kind IN (${sql.join(PREMIUM_KINDS.map((k) => sql`${k}`), sql`, `)})`);
  const claims = new Map<number, PremiumClaim>();
  for (const r of res.rows) {
    const id = Number(r.document_id);
    claims.set(id, {
      documentId: id,
      docDate: r.doc_date,
      sender: r.sender,
      references: (r.refs ?? []).filter((x) => REFERENCE_KINDS.has(x.kind)).map((x) => x.normalized),
    });
    const list = links.get(Number(r.transaction_id)) ?? [];
    list.push({ documentId: id, auto: r.linked_by === "auto" });
    links.set(Number(r.transaction_id), list);
  }
  return { claims: [...claims.values()], links };
}

/**
 * Links the debits to the Beleg — each debit only to the one Beleg of its
 * contract it belongs to (`owningClaim`): a newer Beitragsrechnung takes the
 * debits from its date on, and the older Beleg's links on them go, if the
 * server made them. A link set by hand on another Beleg keeps the debit there.
 */
async function link(doc: PremiumDocument, bookings: readonly PremiumBooking[], skip: Set<number>): Promise<number> {
  const fresh = bookings.filter((b) => !skip.has(b.id));
  if (!fresh.length) return 0;
  const self: PremiumClaim = { documentId: doc.id, docDate: doc.doc_date, sender: doc.sender, references: doc.references };
  const rivals = await rivalClaims(doc.id, fresh.map((b) => b.id));
  const contract = rivals.claims.filter((c) => sameContract(self, c));
  const mine: PremiumBooking[] = [];
  const takeFrom: Array<{ transactionId: number; documentId: number }> = [];
  for (const b of fresh) {
    const held = (rivals.links.get(b.id) ?? []).filter((l) => contract.some((c) => c.documentId === l.documentId));
    if (held.some((l) => !l.auto)) continue;
    if (owningClaim(b.booking_date, [self, ...contract], LEAD_DAYS) !== doc.id) continue;
    mine.push(b);
    for (const l of held) takeFrom.push({ transactionId: b.id, documentId: l.documentId });
  }
  if (!mine.length) return 0;
  await db.transaction(async (tx) => {
    for (const t of takeFrom) {
      await tx.delete(financeTransactionDocument).where(and(
        eq(financeTransactionDocument.transaction_id, t.transactionId),
        eq(financeTransactionDocument.document_id, t.documentId),
        eq(financeTransactionDocument.linked_by, "auto"),
      ));
    }
    await tx
      .insert(financeTransactionDocument)
      .values(mine.map((b) => ({ transaction_id: b.id, document_id: doc.id, linked_by: "auto" as const })))
      .onConflictDoNothing();
  });
  return mine.length;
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
    return { via: "reference", linked: await link(doc, expandByMandate(hits, usable), skip) };
  }
  const earlier = usable.filter((b) => already.has(b.id));
  if (earlier.length) {
    return { via: "mandate", linked: await link(doc, expandByMandate(earlier, usable), skip) };
  }

  const groups = recurringGroups(usable, doc);
  if (!groups.length) return { via: "none", linked: 0 };
  const group = parsePick(await picker.pick(buildPickPrompt(doc, groups), PICK_SYSTEM), groups);
  if (!group) return { via: "none", linked: 0 };
  if (paysStatedPremium(group, doc.premiums)) {
    return { via: "model", linked: await link(doc, group.bookings, skip) };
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
  // Oldest Beleg first: a newer one of the same contract then takes the
  // debit over from its date on (`link`).
  const docs = (await Promise.all([...docIds].map(loadPremiumDocument)))
    .filter((d): d is PremiumDocument => d !== null)
    .sort((a, b) => (a.doc_date ?? "").localeCompare(b.doc_date ?? "") || a.id - b.id);
  for (const doc of docs) {
    if (!(await mayRead(doc.user_id, tx.account_id))) continue;
    if ((await rejectedIds(doc.id)).has(tx.id)) continue;
    await link(doc, [booking], await linkedIds(doc.id));
  }
  const res2 = await db.execute(sql`SELECT 1 FROM finance_transaction_document WHERE transaction_id = ${tx.id} AND linked_by = 'auto'`);
  return res2.rows.length;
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
