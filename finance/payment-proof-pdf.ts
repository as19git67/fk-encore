/**
 * The Umsatznachweis as a PDF (documentation/plans/zahlungsnachweis.md):
 * laid out like an extract of the account — account, holder, the bookings
 * with date, value date, counterparty, purpose and amount, the sum — but
 * marked on every page as made from the account's bookings, not by the
 * bank. No balance and no other bookings of the account. Every number comes
 * from `buildPaymentProof`.
 */

import PDFDocument from "pdfkit";
import { useFont } from "../lib/pdf-fonts";
import type { ProofAccount, ProofRow } from "./payment-proof-calc";
import type { ProofHolders, ProofWithHolders } from "./payment-proof";

const LEFT = 42;
const RIGHT = 553;
const BOTTOM = 770;
const FOOTER = "Aus den Kontoumsätzen erstellt mit F4mil – kein Dokument der Bank.";

const money = (c: number, currency = "EUR") =>
  new Intl.NumberFormat("de-DE", { style: "currency", currency }).format(c / 100);
const day = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "");
const iban = (s: string | null) => (s ? s.replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim() : null);

const KIND_LABELS: Record<string, string> = {
  giro: "Girokonto",
  tagesgeld: "Tagesgeld",
  festgeld: "Festgeld",
  kredit: "Kredit",
  depot: "Depot",
  bausparen: "Bausparen",
  kreditkarte: "Kreditkarte",
  bargeld: "Bargeld",
  sonstige: "Konto",
};

function holderName(holder: ProofAccount["holder"], names: ProofHolders): string | null {
  if (holder === "self") return names.self;
  if (holder === "spouse") return names.spouse;
  if (holder === "joint") return [names.self, names.spouse].filter(Boolean).join(" und ") || null;
  return null;
}

/** Column x positions and widths of the booking table. */
const COLS = { date: LEFT, value: LEFT + 58, text: LEFT + 116, ref: RIGHT - 128, amount: RIGHT - 90 };
const TEXT_WIDTH_WITH_REF = COLS.ref - COLS.text - 6;
const TEXT_WIDTH = COLS.amount - COLS.text - 6;

export function createPaymentProofPdf(p: ProofWithHolders, generatedOn: string): PDFKit.PDFDocument {
  const pdf = new PDFDocument({ size: "A4", margin: 42, bufferPages: true, info: { Title: p.title, Creator: "F4mil" } });
  const showRefs = p.documents.length > 1;
  const textWidth = showRefs ? TEXT_WIDTH_WITH_REF : TEXT_WIDTH;

  const text = (s: string, x: number, y: number, opts: PDFKit.Mixins.TextOptions & { bold?: boolean; size?: number; color?: string } = {}) => {
    pdf.fontSize(opts.size ?? 9).fillColor(opts.color ?? "#000");
    pdf.text(useFont(pdf, s, opts.bold), x, y, opts);
  };
  const height = (s: string, width: number, size = 9, bold = false) => {
    pdf.fontSize(size);
    return pdf.heightOfString(useFont(pdf, s, bold), { width });
  };
  const rule = (y: number, color = "#bbb", width = 0.5) =>
    pdf.strokeColor(color).lineWidth(width).moveTo(LEFT, y).lineTo(RIGHT, y).stroke();
  const ensure = (needed: number, onNewPage?: () => void) => {
    if (pdf.y + needed <= BOTTOM) return;
    pdf.addPage();
    pdf.y = 42;
    onNewPage?.();
  };

  // ── Head ──
  text("Umsatznachweis", LEFT, 42, { size: 18, bold: true });
  pdf.moveDown(0.2);
  text(p.title.replace(/^Umsatznachweis(: | zu )/, ""), LEFT, pdf.y, { size: 11, width: RIGHT - LEFT });
  if (p.subject) {
    pdf.moveDown(0.1);
    text(p.subject, LEFT, pdf.y, { size: 9, color: "#555", width: RIGHT - LEFT });
  }
  pdf.moveDown(0.3);
  text(`Steuerjahr ${p.year} · erstellt am ${day(generatedOn)}`, LEFT, pdf.y, { size: 9, color: "#555" });
  pdf.moveDown(0.8);

  const tableHead = () => {
    const y = pdf.y;
    text("Buchung", COLS.date, y, { size: 8, bold: true, color: "#444" });
    text("Valuta", COLS.value, y, { size: 8, bold: true, color: "#444" });
    text("Empfänger / Auftraggeber · Verwendungszweck", COLS.text, y, { size: 8, bold: true, color: "#444", width: textWidth });
    if (showRefs) text("Beleg", COLS.ref, y, { size: 8, bold: true, color: "#444", width: 34 });
    text("Betrag", COLS.amount, y, { size: 8, bold: true, color: "#444", width: RIGHT - COLS.amount, align: "right" });
    pdf.y = y + 12;
    rule(pdf.y - 2);
  };

  const rowText = (r: ProofRow) => {
    const lines = [r.counterparty ?? "(ohne Gegenseite)"];
    if (r.counterparty_iban) lines.push(`IBAN ${iban(r.counterparty_iban)}`);
    if (r.purpose) lines.push(r.purpose.replace(/\s+/g, " ").trim());
    if (r.original_amount_cents !== null && r.original_currency) lines.push(`Ursprünglich ${money(r.original_amount_cents, r.original_currency)}`);
    if (r.share_note) lines.push(r.share_note);
    if (r.source === "manual") lines.push("von Hand erfasst");
    if (r.source === "cash") lines.push("Barzahlung (Kassenbuch)");
    return lines;
  };

  const drawRow = (r: ProofRow) => {
    const lines = rowText(r);
    const h = lines.reduce((s, l, i) => s + height(l, textWidth, i === 0 ? 9 : 8), 0) + 4;
    ensure(h, tableHead);
    const y = pdf.y;
    text(day(r.booking_date), COLS.date, y);
    text(day(r.value_date), COLS.value, y, { color: "#555" });
    let ty = y;
    lines.forEach((l, i) => {
      text(l, COLS.text, ty, { size: i === 0 ? 9 : 8, color: i === 0 ? "#000" : "#555", width: textWidth });
      ty += height(l, textWidth, i === 0 ? 9 : 8);
    });
    if (showRefs) text(r.refs.join(", "), COLS.ref, y, { size: 8, width: 34 });
    const shown = r.counted_cents !== r.amount_cents ? r.counted_cents : r.amount_cents;
    text(money(shown, r.currency), COLS.amount, y, { width: RIGHT - COLS.amount, align: "right" });
    pdf.y = Math.max(ty, y + 11) + 4;
    rule(pdf.y - 2, "#e2e2e2");
  };

  // ── Accounts ──
  if (!p.accounts.length) {
    text(`Keine Zahlung im Jahr ${p.year} gefunden.`, LEFT, pdf.y, { size: 10 });
    pdf.moveDown(1);
  }
  for (const acc of p.accounts) {
    ensure(70);
    const kind = KIND_LABELS[acc.kind] ?? null;
    const head = kind && !acc.label.toLowerCase().includes(kind.toLowerCase()) ? `${acc.label} · ${kind}` : acc.label;
    text(head, LEFT, pdf.y, { size: 11, bold: true });
    pdf.moveDown(0.1);
    const details = [
      acc.bank_name,
      acc.iban ? `IBAN ${iban(acc.iban)}` : null,
      holderName(acc.holder, p.holders) ? `Kontoinhaber: ${holderName(acc.holder, p.holders)}` : null,
    ].filter(Boolean).join(" · ");
    if (details) text(details, LEFT, pdf.y, { size: 9, color: "#444", width: RIGHT - LEFT });
    pdf.moveDown(0.5);
    tableHead();
    for (const r of acc.rows) drawRow(r);
    if (p.accounts.length > 1) {
      ensure(16);
      const y = pdf.y;
      text(`Summe ${acc.label}`, COLS.text, y, { bold: true });
      text(money(acc.sum_cents), COLS.amount, y, { bold: true, width: RIGHT - COLS.amount, align: "right" });
      pdf.y = y + 14;
    }
    pdf.moveDown(0.8);
  }

  // ── Sum ──
  ensure(50);
  rule(pdf.y, "#000", 1);
  pdf.y += 5;
  let y = pdf.y;
  text(`Summe der Zahlungen ${p.year}`, LEFT, y, { size: 11, bold: true });
  text(money(p.sum_cents), RIGHT - 160, y, { size: 11, bold: true, width: 160, align: "right" });
  pdf.y = y + 16;
  if (p.form_cents !== null) {
    y = pdf.y;
    text(`Betrag fürs Formular${p.form_label ? ` (${p.form_label})` : ""}`, LEFT, y, { size: 10, width: RIGHT - LEFT - 170 });
    text(money(p.form_cents), RIGHT - 160, y, { size: 10, width: 160, align: "right" });
    pdf.y = Math.max(pdf.y, y + 14);
  }
  pdf.moveDown(0.8);

  // ── Belege ──
  if (p.documents.length) {
    ensure(40);
    text(showRefs ? "Belege" : "Beleg", LEFT, pdf.y, { size: 11, bold: true });
    pdf.moveDown(0.3);
    for (const d of p.documents) {
      const label = `${showRefs ? `${d.ref}  ` : ""}${d.title}${d.evidence_kind_name ? ` (${d.evidence_kind_name})` : ""}`;
      const figures = [
        `gezahlt ${money(Math.abs(d.paid_cents))}`,
        d.expected_cents !== null ? `laut Beleg ${money(d.expected_cents)}` : null,
        d.form_cents !== null && showRefs ? `fürs Formular ${money(d.form_cents)}` : null,
      ].filter(Boolean).join(" · ");
      const h = height(label, RIGHT - LEFT) + height(figures, RIGHT - LEFT - 12, 8) + 4;
      ensure(h);
      text(label, LEFT, pdf.y, { width: RIGHT - LEFT });
      text(figures, LEFT + 12, pdf.y, { size: 8, color: "#555", width: RIGHT - LEFT - 12 });
      pdf.moveDown(0.3);
    }
    pdf.moveDown(0.6);
  }

  // ── Turn of the year ──
  if (p.turn_of_year.length) {
    ensure(40);
    text("Zahlungen um den Jahreswechsel (nicht in der Summe)", LEFT, pdf.y, { size: 11, bold: true });
    pdf.moveDown(0.4);
    tableHead();
    for (const r of p.turn_of_year) drawRow(r);
    pdf.moveDown(0.6);
  }

  // ── Hints ──
  // Payments of other years are not in the file, so neither is the note on them.
  const hints = p.hints.filter((h) => h.kind !== "other_year");
  if (hints.length) {
    ensure(40);
    text("Hinweise", LEFT, pdf.y, { size: 11, bold: true });
    pdf.moveDown(0.3);
    for (const h of hints) {
      const line = `• ${h.text}`;
      ensure(height(line, RIGHT - LEFT, 9) + 3);
      text(line, LEFT, pdf.y, { size: 9, width: RIGHT - LEFT, color: h.serious ? "#a00" : "#000" });
      pdf.moveDown(0.2);
    }
  }

  // ── Footer on every page ──
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const bottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    text(FOOTER, LEFT, 805, { size: 7.5, color: "#666", width: RIGHT - LEFT - 80, lineBreak: false });
    text(`Seite ${i - range.start + 1} von ${range.count}`, RIGHT - 80, 805, { size: 7.5, color: "#666", width: 80, align: "right", lineBreak: false });
    pdf.page.margins.bottom = bottom;
  }
  return pdf;
}

/** The PDF as bytes (for exports and stored files). */
export function paymentProofPdfBytes(p: ProofWithHolders, generatedOn: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = createPaymentProofPdf(p, generatedOn);
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    pdf.end();
  });
}

/** A file name a Finanzamt upload takes: year, subject, no odd characters. */
export function paymentProofFileName(year: number, what: string): string {
  const slug = what
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^\w\s-]/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "Beleg";
  return `${year}_${slug}_Umsatznachweis.pdf`;
}
