/**
 * Which debits pay an insurance premium Beleg — pure rules, no database.
 *
 * A Versicherungsschein or Beitragsrechnung whose year's value comes from
 * the bookings (`amountFrom: "bookings"` in documents/tax-evidence-kinds.ts)
 * is only worth something once its debits are linked. The server finds them
 * in three steps, surest first:
 *
 *  1. The document's own numbers (Versicherungs-, Vertrags-, Kundennummer)
 *     in the purpose or the mandate reference of a debit: a sure hit.
 *  2. Every other debit of the same SEPA mandate (creditor id plus mandate
 *     reference) belongs to it too — also after a premium change.
 *  3. Without a number, the local model picks the recurring debit that pays
 *     the document from a short list (`recurringGroups`). Its pick is linked
 *     only when a debit of that group equals a premium the document states;
 *     otherwise it stays a suggestion the user decides on.
 *
 * Plan: documentation/plans/zahlungsnachweis.md › "Linking the debits".
 */

export interface PremiumBooking {
  id: number;
  booking_date: string;
  /** Signed, as stored: a debit is negative. */
  amount: number;
  purpose: string | null;
  counterparty: string | null;
  counterparty_iban: string | null;
  mandate_ref: string | null;
  creditor_id: string | null;
  end_to_end_ref: string | null;
}

/** A document number shorter than this matches too much by chance. */
export const MIN_REFERENCE_LENGTH = 6;

/** The model sees at most this many recurring debits. */
export const MAX_GROUPS = 15;

export function normalizeText(value: string | null | undefined): string {
  return (value ?? "").replace(/[^\p{L}\p{N}]+/gu, "").toUpperCase();
}

/** The document's numbers worth searching for: long enough, with a digit. */
export function usableReferences(normalized: readonly string[]): string[] {
  return [...new Set(normalized.filter((r) => r.length >= MIN_REFERENCE_LENGTH && /\d/.test(r)))];
}

function mandateKey(b: PremiumBooking): string | null {
  const creditor = normalizeText(b.creditor_id);
  const mandate = normalizeText(b.mandate_ref);
  return creditor && mandate ? `${creditor}|${mandate}` : null;
}

/** Debits whose purpose, mandate or end-to-end reference names one of the numbers. */
export function referenceHits(references: readonly string[], bookings: readonly PremiumBooking[]): PremiumBooking[] {
  const refs = usableReferences(references);
  if (!refs.length) return [];
  return bookings.filter((b) => {
    if (b.amount >= 0) return false;
    const haystack = [b.purpose, b.mandate_ref, b.end_to_end_ref].map(normalizeText).join("|");
    return refs.some((r) => haystack.includes(r));
  });
}

/** The hits plus every debit of the same mandate. */
export function expandByMandate(hits: readonly PremiumBooking[], bookings: readonly PremiumBooking[]): PremiumBooking[] {
  const keys = new Set(hits.map(mandateKey).filter((k): k is string => k !== null));
  const ids = new Set(hits.map((h) => h.id));
  const out = [...hits];
  for (const b of bookings) {
    if (b.amount >= 0 || ids.has(b.id)) continue;
    const key = mandateKey(b);
    if (key && keys.has(key)) {
      out.push(b);
      ids.add(b.id);
    }
  }
  return out.sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id - b.id);
}

export interface RecurringGroup {
  key: string;
  counterparty: string;
  bookings: PremiumBooking[];
  /** Distinct amounts in cents, as positive numbers. */
  amounts: number[];
  first: string;
  last: string;
  /** One purpose line, shortened, for the model. */
  purpose: string;
}

const cents = (amount: number) => Math.round(Math.abs(amount) * 100);

/**
 * Debits that recur — same mandate, or else same payee and IBAN — at least
 * twice. Ordered so that groups paying a stated premium and groups whose
 * payee resembles the sender come first; capped at MAX_GROUPS.
 */
export function recurringGroups(
  bookings: readonly PremiumBooking[],
  doc: { sender: string | null; premiums: readonly number[] },
): RecurringGroup[] {
  const map = new Map<string, PremiumBooking[]>();
  for (const b of bookings) {
    if (b.amount >= 0) continue;
    const key = mandateKey(b) ?? (b.counterparty ? `${normalizeText(b.counterparty)}|${normalizeText(b.counterparty_iban)}` : null);
    if (!key) continue;
    const list = map.get(key) ?? [];
    list.push(b);
    map.set(key, list);
  }
  const senderWords = words(doc.sender);
  const groups: Array<RecurringGroup & { rank: number }> = [];
  for (const [key, list] of map) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id - b.id);
    const amounts = [...new Set(list.map((b) => cents(b.amount)))];
    const paysPremium = amounts.some((a) => doc.premiums.some((p) => Math.abs(a - p) <= 1));
    const payee = list[list.length - 1]!.counterparty ?? "";
    const sameName = [...words(payee)].some((w) => senderWords.has(w));
    groups.push({
      key,
      counterparty: payee,
      bookings: list,
      amounts,
      first: list[0]!.booking_date.slice(0, 10),
      last: list[list.length - 1]!.booking_date.slice(0, 10),
      purpose: (list[list.length - 1]!.purpose ?? "").replace(/\s+/g, " ").slice(0, 120),
      rank: (paysPremium ? 2 : 0) + (sameName ? 1 : 0),
    });
  }
  return groups
    .sort((a, b) => b.rank - a.rank || b.bookings.length - a.bookings.length || a.key.localeCompare(b.key))
    .slice(0, MAX_GROUPS)
    .map(({ rank: _rank, ...g }) => g);
}

const STOP_WORDS = new Set(["AG", "GMBH", "VVAG", "SE", "KG", "UND", "DER", "DIE", "DAS", "VERSICHERUNG", "VERSICHERUNGEN", "LEBENSVERSICHERUNG", "KRANKENVERSICHERUNG"]);

function words(value: string | null | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .toUpperCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
  );
}

/** Whether a debit of the group equals a premium the document states (to the cent). */
export function paysStatedPremium(group: RecurringGroup, premiums: readonly number[]): boolean {
  return group.amounts.some((a) => premiums.some((p) => Math.abs(a - p) <= 1));
}

/** The prompt: the document in short, the groups numbered from 1. */
export function buildPickPrompt(
  doc: { sender: string | null; text: string; premiums: readonly number[] },
  groups: readonly RecurringGroup[],
): string {
  const euro = (c: number) => (c / 100).toFixed(2);
  const lines = groups.map((g, i) =>
    `${i + 1}. Empfänger: ${g.counterparty || "?"}; Beträge: ${g.amounts.map(euro).join(", ")} €; ` +
    `${g.bookings.length} Abbuchungen ${g.first} bis ${g.last}; Verwendungszweck: ${g.purpose || "-"}`,
  );
  return (
    `Ein Versicherungsdokument von „${doc.sender ?? "unbekannt"}“` +
    (doc.premiums.length ? ` nennt als Beitrag ${doc.premiums.map(euro).join(" / ")} €` : "") +
    `.\n\nWelche der folgenden regelmäßigen Abbuchungen zahlt den Beitrag genau dieses Vertrags? ` +
    `Antworte mit {"group": <Nummer oder null>, "reason": "<ein Satz>"}. ` +
    `Wähle null, wenn keine eindeutig passt.\n\n${lines.join("\n")}\n\n` +
    `Text des Dokuments (Anfang):\n"""\n${doc.text.slice(0, 3000)}\n"""`
  );
}

export const PICK_SYSTEM =
  "Du ordnest Versicherungsdokumenten die Lastschriften zu, mit denen ihr Beitrag bezahlt wird. " +
  "Antworte ausschließlich mit einem JSON-Objekt. Erfinde nichts; im Zweifel null.";

/** The model's pick as a group, or null for anything unusable. */
export function parsePick(answer: unknown, groups: readonly RecurringGroup[]): RecurringGroup | null {
  if (!answer || typeof answer !== "object") return null;
  const raw = (answer as Record<string, unknown>).group;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > groups.length) return null;
  return groups[n - 1]!;
}

/**
 * A premium Beleg that may claim a debit. Belege of the same contract
 * (`sameContract`) replace each other: a Beitragsanpassung brings a new
 * Beitragsrechnung, and from its date on the debits are its own.
 */
export interface PremiumClaim {
  documentId: number;
  docDate: string | null;
  sender: string | null;
  /** Normalised document numbers (`usableReferences` applies). */
  references: readonly string[];
}

/** Two Belege of one contract: a shared number, or neither has one and the sender is the same. */
export function sameContract(a: PremiumClaim, b: PremiumClaim): boolean {
  const ra = usableReferences(a.references);
  const rb = new Set(usableReferences(b.references));
  if (ra.length || rb.size) return ra.some((r) => rb.has(r));
  const sa = normalizeText(a.sender);
  return sa !== "" && sa === normalizeText(b.sender);
}

/**
 * Which of one contract's Belege a debit belongs to: the newest dated no
 * later than the debit plus `leadDays` (a paper often comes shortly after
 * the first new debit); before all of them, the oldest. Undated Belege count
 * as the oldest; on the same date the later document wins.
 */
export function owningClaim(bookingDate: string, claims: readonly PremiumClaim[], leadDays: number): number {
  const sorted = [...claims].sort((a, b) =>
    (a.docDate ?? "").localeCompare(b.docDate ?? "") || a.documentId - b.documentId);
  const day = bookingDate.slice(0, 10);
  const limit = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + leadDays)).toISOString().slice(0, 10);
  let owner = sorted[0]!.documentId;
  for (const c of sorted) if ((c.docDate ?? "") <= limit) owner = c.documentId;
  return owner;
}
