/**
 * The Umsatznachweis of tax evidence, computed without a database
 * (documentation/plans/zahlungsnachweis.md): the bookings that paid a Beleg
 * (or every Beleg behind one form field), by account, with the sum for the
 * tax year, and what the user should know before handing it in.
 *
 * Rules:
 * - Only bookings of the tax year count (§ 11 EStG, Abflussprinzip). The
 *   others are listed apart, never summed; around the turn of the year the
 *   ten-day rule for recurring payments is named, never applied.
 * - A booking linked to several Belege counts with the share stored on each
 *   link; without shares it counts whole and says so — a collective transfer
 *   would otherwise be counted once per invoice.
 * - A booking on a cash account is no proof of payment; where the law asks
 *   for payment to an account (§ 35a, Kinderbetreuung) that is a problem.
 * - The sum is the money that moved. What the form takes (labour costs only,
 *   refunds, the law in `tax-form-mapping.ts`) stands beside it, never
 *   instead of it.
 */

export type ProofSource = "bank" | "manual" | "cash";
export type ProofHolder = "self" | "spouse" | "joint";

/** One link of a booking to a Beleg, with everything the proof prints. */
export interface ProofBooking {
  transaction_id: number;
  document_id: number;
  account_id: number;
  account_label: string;
  account_iban: string | null;
  account_kind: string;
  bank_name: string | null;
  /** As the viewer reads it. */
  holder: ProofHolder | null;
  source: ProofSource;
  booking_date: string;
  value_date: string | null;
  counterparty: string | null;
  counterparty_iban: string | null;
  purpose: string | null;
  /** As booked, in cents, signed (out < 0). */
  amount_cents: number;
  currency: string;
  original_amount_cents: number | null;
  original_currency: string | null;
  /** The part of the booking that belongs to this Beleg, in cents, unsigned; null = all of it. */
  share_cents: number | null;
  /** How many Belege this booking is linked to, in all. */
  link_count: number;
  /** Shares stored on all links of the booking, in cents (unset ones count 0). */
  shares_total_cents: number;
}

/** A Beleg as the proof needs it. */
export interface ProofDocument {
  id: number;
  title: string;
  tax_year: number | null;
  evidence_kind: string | null;
  evidence_kind_name: string | null;
  payment: "required" | "useful" | null;
  /** What the Beleg says should have been paid (invoice total), in cents. */
  expected_cents: number | null;
  /** What it adds to the form, in cents; null when nothing was read. */
  form_cents: number | null;
  /** "Arbeitskosten", "Betrag der Zuwendung": the field the form takes. */
  form_label: string | null;
  /** Whose the Beleg is, from its Bezugspersonen. */
  persons: ("self" | "spouse")[];
  /**
   * A premium Beleg (Versicherungsschein, Beitragsrechnung) that serves every
   * year it is paid in: payments of other years are its other years, not a
   * misplaced payment.
   */
  recurring?: boolean;
}

export interface ProofRow {
  transaction_id: number;
  /** The Belege the row pays (more than one in a field proof). */
  document_ids: number[];
  /** "B1", "B2": the Beleg numbers of the proof, in the order of `documents`. */
  refs: string[];
  booking_date: string;
  value_date: string | null;
  counterparty: string | null;
  counterparty_iban: string | null;
  purpose: string | null;
  amount_cents: number;
  /** What the row adds to the sum: the share, signed like the booking. */
  counted_cents: number;
  currency: string;
  original_amount_cents: number | null;
  original_currency: string | null;
  source: ProofSource;
  /** Counted only partly: "Anteil 120,00 € von 480,00 €". */
  share_note: string | null;
}

export interface ProofAccount {
  account_id: number;
  label: string;
  iban: string | null;
  bank_name: string | null;
  kind: string;
  holder: ProofHolder | null;
  rows: ProofRow[];
  sum_cents: number;
}

export type ProofHintKind =
  | "no_payment"
  | "cash"
  | "cash_required"
  | "other_year"
  | "turn_of_year"
  | "shared_unsplit"
  | "shares_exceed"
  | "manual"
  | "paid_differs"
  | "form_differs"
  | "spouse_account"
  | "foreign_currency"
  | "card"
  | "amount_changed";

export interface ProofHint {
  kind: ProofHintKind;
  /** Blocks the proof for the form (payment the law requires is missing). */
  serious: boolean;
  text: string;
  document_id: number | null;
}

export interface ProofDocumentLine {
  ref: string;
  id: number;
  title: string;
  evidence_kind_name: string | null;
  /** Counted in the tax year for this Beleg (share applied), signed. */
  paid_cents: number;
  expected_cents: number | null;
  form_cents: number | null;
  form_label: string | null;
}

export interface PaymentProof {
  year: number;
  title: string;
  /** Subtitle: "Anlage Haushaltsnahe Aufwendungen · Zeile 4 · Kz 214". */
  subject: string | null;
  documents: ProofDocumentLine[];
  accounts: ProofAccount[];
  /** Sum of the year's rows, signed (payments < 0). */
  sum_cents: number;
  /**
   * Payments of the neighbouring years within ten days of the turn of the
   * year, not in the sum: a recurring one may still belong to this year.
   * Other payments of other years are left out.
   */
  turn_of_year: ProofRow[];
  /** The form value, when the proof is for a form field or the Belege were read. */
  form_cents: number | null;
  form_label: string | null;
  hints: ProofHint[];
}

const euro = (cents: number) =>
  new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(cents / 100);
const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
/** A euro of rounding, Skonto apart, is no difference worth a hint. */
const TOLERANCE_CENTS = 100;
/** Days around the turn of the year in which § 11 Abs. 1 Satz 2 EStG may move a recurring payment. */
const TURN_DAYS = 10;

/** What a link adds: its share, signed like the booking; the whole booking without one. */
export function countedCents(b: Pick<ProofBooking, "amount_cents" | "share_cents">): number {
  if (b.share_cents === null) return b.amount_cents;
  const share = Math.min(Math.abs(b.share_cents), Math.abs(b.amount_cents));
  return b.amount_cents < 0 ? -share : share;
}

/** Within ten days of 1 January around `year` (late December before, early January after). */
export function nearTurnOfYear(date: string, year: number): boolean {
  const d = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  const turns = [Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)];
  return turns.some((t) => Math.abs(d - t) <= TURN_DAYS * 86_400_000 + 86_400_000 / 2);
}

function hint(kind: ProofHintKind, text: string, document_id: number | null = null, serious = false): ProofHint {
  return { kind, serious, text, document_id };
}

/** Where a recurring payment changed its amount within the year. */
export interface AmountChange {
  /** The first booking with the new amount. */
  date: string;
  before_cents: number;
  after_cents: number;
}

/** Fewer payments than this are no series whose amount could change. */
const MIN_SERIES = 3;
/** More runs than this are irregular payments, not a premium that changed. */
const MAX_RUNS = 4;

/**
 * The changes of a series of payments, oldest first: a premium raised in
 * July is one change. Irregular payments (fewer than three, or more than
 * four different runs) give none — there is no premium to speak of.
 */
export function amountChanges(payments: readonly { date: string; cents: number }[]): AmountChange[] {
  const sorted = [...payments].filter((p) => p.cents > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length < MIN_SERIES) return [];
  const changes: AmountChange[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1]!.cents;
    const after = sorted[i]!.cents;
    if (Math.abs(after - before) > 1) changes.push({ date: sorted[i]!.date, before_cents: before, after_cents: after });
  }
  return changes.length + 1 > MAX_RUNS ? [] : changes;
}

export function describeChange(c: AmountChange): string {
  return `ab ${day(c.date)} ${euro(c.after_cents)} statt ${euro(c.before_cents)}`;
}

/**
 * What the bookings of `year` paid for one Beleg: the money that left
 * (refunds deducted, share applied as in the proof), how many bookings, and
 * where the amount changed.
 */
export function paidInYear(year: number, documentId: number, bookings: readonly ProofBooking[]): { cents: number; count: number; changes: AmountChange[] } {
  const mine = bookings.filter((b) => b.document_id === documentId && b.booking_date.startsWith(`${year}-`));
  const counted = mine.map((b) => ({ date: b.booking_date.slice(0, 10), cents: -(b.share_cents === null ? b.amount_cents : countedCents(b)) }));
  return {
    cents: counted.reduce((s, c) => s + c.cents, 0),
    count: counted.length,
    changes: amountChanges(counted),
  };
}

export interface ProofInput {
  year: number;
  title: string;
  subject?: string | null;
  documents: readonly ProofDocument[];
  bookings: readonly ProofBooking[];
  /** The form value of a field proof; for a Beleg the sum of its read values. */
  form?: { cents: number; label: string } | null;
  /** Joint assessment: whose account paid does not matter. */
  joint: boolean;
}

export function buildPaymentProof(input: ProofInput): PaymentProof {
  const { year } = input;
  const docs = [...input.documents].sort((a, b) => a.id - b.id);
  const refOf = new Map(docs.map((d, i) => [d.id, `B${i + 1}`]));
  const single = docs.length === 1;
  const hints: ProofHint[] = [];
  const name = (id: number) => (single ? "Der Beleg" : `${refOf.get(id)} (${docs.find((d) => d.id === id)?.title ?? id})`);

  // One row per booking; a booking paying several Belege of this proof
  // counts the sum of their shares, or once whole when none was stored.
  const byTx = new Map<number, ProofBooking[]>();
  for (const b of input.bookings) {
    if (!refOf.has(b.document_id)) continue;
    byTx.set(b.transaction_id, [...(byTx.get(b.transaction_id) ?? []), b]);
  }

  const rows: { row: ProofRow; booking: ProofBooking }[] = [];
  for (const links of byTx.values()) {
    const b = links[0]!;
    const shared = links.every((l) => l.share_cents !== null);
    const counted = shared ? links.reduce((s, l) => s + countedCents(l), 0) : b.amount_cents;
    const bounded = Math.sign(counted) * Math.min(Math.abs(counted), Math.abs(b.amount_cents));
    const ids = links.map((l) => l.document_id).sort((x, y) => x - y);
    rows.push({
      booking: b,
      row: {
        transaction_id: b.transaction_id,
        document_ids: ids,
        refs: ids.map((id) => refOf.get(id)!),
        booking_date: b.booking_date.slice(0, 10),
        value_date: b.value_date?.slice(0, 10) ?? null,
        counterparty: b.counterparty,
        counterparty_iban: b.counterparty_iban,
        purpose: b.purpose,
        amount_cents: b.amount_cents,
        counted_cents: bounded,
        currency: b.currency,
        original_amount_cents: b.original_amount_cents,
        original_currency: b.original_currency,
        source: b.source,
        share_note: bounded !== b.amount_cents ? `Anteil ${euro(Math.abs(bounded))} von ${euro(Math.abs(b.amount_cents))}` : null,
      },
    });
    if (b.link_count > links.length && !shared) {
      hints.push(hint("shared_unsplit", `Die Buchung vom ${day(b.booking_date)} über ${euro(Math.abs(b.amount_cents))} ist mit ${b.link_count} Belegen verknüpft und zählt hier ganz. Trage an der Verknüpfung den Anteil ein, der zu diesem Beleg gehört.`, ids[0]!, false));
    } else if (b.link_count > 1 && !shared) {
      hints.push(hint("shared_unsplit", `Die Buchung vom ${day(b.booking_date)} bezahlt ${b.link_count} Belege ohne eingetragene Anteile; sie zählt einmal ganz.`, ids[0]!, false));
    }
    if (b.shares_total_cents > Math.abs(b.amount_cents) + 1) {
      hints.push(hint("shares_exceed", `Die Anteile an der Buchung vom ${day(b.booking_date)} ergeben ${euro(b.shares_total_cents)}, mehr als der Betrag von ${euro(Math.abs(b.amount_cents))}.`, ids[0]!, true));
    }
  }
  rows.sort((a, b) => a.row.booking_date.localeCompare(b.row.booking_date) || a.row.transaction_id - b.row.transaction_id);

  const inYear = rows.filter((r) => r.row.booking_date.startsWith(`${year}-`));
  // Payments of other years are no proof for this one; only those within
  // ten days of the turn of the year may still belong here (§ 11 Abs. 2
  // Satz 2 EStG), so only they are listed, apart from the sum.
  const turnOfYear = rows.filter((r) => !r.row.booking_date.startsWith(`${year}-`) && nearTurnOfYear(r.row.booking_date, year));

  // Accounts in the order of their first booking.
  const accounts = new Map<number, ProofAccount>();
  for (const { row, booking } of inYear) {
    const acc = accounts.get(booking.account_id) ?? {
      account_id: booking.account_id,
      label: booking.account_label,
      iban: booking.account_iban,
      bank_name: booking.bank_name,
      kind: booking.account_kind,
      holder: booking.holder,
      rows: [],
      sum_cents: 0,
    };
    acc.rows.push(row);
    acc.sum_cents += row.counted_cents;
    accounts.set(booking.account_id, acc);
  }
  const sum = [...accounts.values()].reduce((s, a) => s + a.sum_cents, 0);

  // Per Beleg: what was paid in the year, and what it should have been.
  const paidOf = new Map<number, number>();
  for (const { booking } of inYear) {
    const links = byTx.get(booking.transaction_id)!;
    const shared = links.every((l) => l.share_cents !== null);
    for (const l of links) paidOf.set(l.document_id, (paidOf.get(l.document_id) ?? 0) + (shared ? countedCents(l) : l.amount_cents));
  }
  const lines: ProofDocumentLine[] = docs.map((d) => ({
    ref: refOf.get(d.id)!,
    id: d.id,
    title: d.title,
    evidence_kind_name: d.evidence_kind_name,
    paid_cents: paidOf.get(d.id) ?? 0,
    expected_cents: d.expected_cents,
    form_cents: d.form_cents,
    form_label: d.form_label,
  }));

  for (const d of docs) {
    const mine = rows.filter((r) => r.row.document_ids.includes(d.id));
    const mineInYear = mine.filter((r) => r.row.booking_date.startsWith(`${year}-`));
    if (!mine.length) {
      hints.push(hint("no_payment", d.payment === "required"
        ? `${name(d.id)} hat keine verknüpfte Zahlung. ${d.evidence_kind_name ?? "Diese Ausgabe"} wird nur anerkannt, wenn auf das Konto des Leistenden gezahlt wurde: verknüpfe die Überweisung.`
        : `${name(d.id)} hat keine verknüpfte Zahlung.`, d.id, d.payment === "required"));
      continue;
    }
    const banked = mine.filter((r) => r.booking.source !== "cash");
    if (!banked.length) {
      hints.push(d.payment === "required"
        ? hint("cash_required", `${name(d.id)} wurde bar bezahlt. Bei ${d.evidence_kind_name ?? "dieser Ausgabe"} ist eine Barzahlung nicht begünstigt.`, d.id, true)
        : hint("cash", `${name(d.id)} wurde bar bezahlt: das Kassenbuch der App ist kein Nachweis gegenüber dem Finanzamt, nur die Quittung.`, d.id));
    } else if (banked.length < mine.length) {
      hints.push(hint("cash", `${name(d.id)} wurde zum Teil bar bezahlt; der bar bezahlte Teil hat keinen Bankbeleg.`, d.id, d.payment === "required"));
    }
    if (mine.some((r) => r.booking.account_kind === "kreditkarte")) {
      hints.push(hint("card", `${name(d.id)} wurde mit Kreditkarte bezahlt: auf dem Girokonto steht nur die Sammelabrechnung. Lege bei Nachfrage die Kreditkartenabrechnung bei.`, d.id));
    }
    for (const r of mine.filter((x) => !x.row.booking_date.startsWith(`${year}-`))) {
      const paidYear = Number(r.row.booking_date.slice(0, 4));
      if (d.recurring) {
        // Only the turn of the year can move one of its payments into this year.
        if (nearTurnOfYear(r.row.booking_date, year)) {
          hints.push(hint("turn_of_year", `Die Zahlung vom ${day(r.row.booking_date)} liegt innerhalb von zehn Tagen um den Jahreswechsel: ist sie für ${year} fällig, gehört sie nach § 11 Abs. 2 Satz 2 EStG ins Jahr ${year}, sonst ins Jahr ${paidYear}.`, d.id));
        }
        continue;
      }
      hints.push(hint("other_year", `${name(d.id)}: die Zahlung vom ${day(r.row.booking_date)} fällt ins Jahr ${paidYear} und zählt nach dem Abflussprinzip (§ 11 EStG) dort, nicht ${year}.`, d.id));
      if (nearTurnOfYear(r.row.booking_date, year)) {
        hints.push(hint("turn_of_year", `Die Zahlung vom ${day(r.row.booking_date)} liegt innerhalb von zehn Tagen um den Jahreswechsel: ist sie regelmäßig wiederkehrend (z. B. ein Beitrag) und für ${year} fällig, gehört sie nach § 11 Abs. 2 Satz 2 EStG doch ins Jahr ${year}.`, d.id));
      }
    }
    if (d.expected_cents !== null && d.expected_cents > 0 && mineInYear.length) {
      const paid = Math.abs(paidOf.get(d.id) ?? 0);
      if (Math.abs(paid - d.expected_cents) > TOLERANCE_CENTS) {
        hints.push(hint("paid_differs", paid < d.expected_cents
          ? `${name(d.id)}: gezahlt ${euro(paid)} im Jahr ${year}, der Beleg nennt ${euro(d.expected_cents)}. Teilzahlung, Skonto, Erstattung oder eine Zahlung fehlt.`
          : `${name(d.id)}: gezahlt ${euro(paid)}, der Beleg nennt nur ${euro(d.expected_cents)}. Ist eine fremde Buchung verknüpft oder fehlt ein Anteil?`, d.id));
      }
    }
    const changes = amountChanges(mineInYear.map((r) => ({ date: r.row.booking_date, cents: -r.row.counted_cents })));
    if (changes.length) {
      hints.push(hint("amount_changed", `${name(d.id)}: der Betrag hat sich im Jahr geändert, ${changes.map(describeChange).join(", ")}. Die Summe zählt jede Zahlung, wie sie gebucht wurde.`, d.id));
    }
    if (mine.some((r) => r.booking.source === "manual")) {
      hints.push(hint("manual", `${name(d.id)}: mindestens eine Buchung wurde von Hand erfasst und stammt nicht von der Bank. Lege bei Nachfrage den Kontoauszug der Bank bei.`, d.id));
    }
    if (!input.joint && d.persons.length === 1) {
      const owner = d.persons[0]!;
      const other = owner === "self" ? "spouse" : "self";
      if (mine.some((r) => r.booking.holder === other)) {
        hints.push(hint("spouse_account", `${name(d.id)} gehört ${owner === "self" ? "dir" : "deinem Ehegatten"}, bezahlt wurde aber vom Konto ${owner === "self" ? "deines Ehegatten" : "von dir"}. Ohne Zusammenveranlagung zählt, wer die Kosten getragen hat.`, d.id));
      }
    }
  }
  if (rows.some((r) => r.row.currency !== "EUR" || r.row.original_currency)) {
    hints.push(hint("foreign_currency", "Mindestens eine Buchung lief in fremder Währung; gezählt wird der Betrag in Euro, wie er auf dem Konto gebucht wurde."));
  }

  const formCents = input.form?.cents ?? (docs.some((d) => d.form_cents !== null) ? docs.reduce((s, d) => s + (d.form_cents ?? 0), 0) : null);
  const formLabel = input.form?.label ?? (single ? docs[0]!.form_label : null);
  if (formCents !== null && inYear.length && Math.abs(Math.abs(sum) - Math.abs(formCents)) > TOLERANCE_CENTS) {
    const labour = docs.some((d) => d.expected_cents !== null && d.form_cents !== null && d.form_cents < d.expected_cents - TOLERANCE_CENTS);
    hints.push(hint("form_differs", labour
      ? `Gezahlt wurden ${euro(Math.abs(sum))}, ins Formular gehören ${euro(Math.abs(formCents))}: begünstigt ist nur der auf dem Beleg ausgewiesene Anteil (bei Handwerkern und Dienstleistern die Arbeitskosten ohne Material).`
      : `Gezahlt wurden ${euro(Math.abs(sum))}, ins Formular gehören ${euro(Math.abs(formCents))}. Prüfe Erstattungen, Zahlungen in anderen Jahren und fehlende Verknüpfungen.`));
  }

  return {
    year,
    title: input.title,
    subject: input.subject ?? null,
    documents: lines,
    accounts: [...accounts.values()],
    sum_cents: sum,
    turn_of_year: turnOfYear.map((r) => r.row),
    form_cents: formCents,
    form_label: formLabel,
    hints,
  };
}

/** The Beleg's expected payment: the invoice total, else the amounts it states. */
export function expectedOf(values: readonly { field: string; cents: number; isAmount: boolean }[]): number | null {
  const total = values.find((v) => v.field === "rechnungsbetrag");
  if (total) return total.cents;
  const amounts = values.filter((v) => v.isAmount);
  return amounts.length ? amounts.reduce((s, v) => s + v.cents, 0) : null;
}
