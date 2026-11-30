/**
 * The printable handbook of the house (documentation/plans/haus-anlagen.md,
 * stage 5): a collection of systems and spare parts as one PDF to keep next
 * to the boiler. Each system is a chapter with its data, its guides (images
 * and warnings included), its items in place, the parts that fit and its
 * newest notes; parts put into the collection on their own close the book as
 * a list with storage location and stock.
 *
 * Pure rendering: the exporter loads the systems and parts through the house
 * module's own read functions, so the handbook holds exactly what the reader
 * may see. Guides are Markdown; only what a handbook page needs is drawn
 * (headings, paragraphs, lists, quotes, `> [!WARNING]`/`> [!NOTE]` boxes and
 * images of the system as `![…](media:<id>)`), the rest goes out as text.
 */

import fs from "fs";
import PDFDocument from "pdfkit";
import { useFont } from "../lib/pdf-fonts";

export interface HandbookImage {
  id: number;
  /** The JPEG on disk, or null when the file is gone. */
  path: string | null;
  width: number;
  height: number;
  caption: string | null;
}

export interface HandbookSystem {
  name: string;
  category: string;
  facts: Array<[string, string]>;
  description: string | null;
  cover: HandbookImage | null;
  guides: Array<{ title: string; body: string }>;
  /** Images a guide may show, by media id: only the system's own. */
  images: Map<number, HandbookImage>;
  items: Array<{ label: string; location: string | null; details: string | null }>;
  parts: Array<{ name: string; partNumber: string | null; storageLocation: string | null; stock: number | null }>;
  /** Newest first, already cut to what the book shows. */
  notes: Array<{ notedOn: string; body: string; author: string | null }>;
  /** How many older notes were left out. */
  olderNotes: number;
}

export interface HandbookPart {
  name: string;
  manufacturer: string | null;
  partNumber: string | null;
  specification: string | null;
  storageLocation: string | null;
  stock: number | null;
  systems: string[];
}

export interface Handbook {
  title: string;
  generatedOn: string;
  systems: HandbookSystem[];
  parts: HandbookPart[];
}

const LEFT = 50;
const RIGHT = 545;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 780;
const MAX_IMAGE_HEIGHT = 300;

export function germanDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** Inline Markdown as plain text: emphasis and code marks go, a link keeps its target. */
export function plainInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => (/^https?:/i.test(href) ? `${label} (${href})` : label))
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1");
}

export type GuideBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "item"; marker: string; text: string }
  | { kind: "quote"; text: string }
  | { kind: "callout"; tone: "warning" | "note"; text: string }
  | { kind: "image"; mediaId: number; alt: string };

/** A guide body as the blocks the PDF draws, in order. */
export function guideBlocks(body: string): GuideBlock[] {
  const blocks: GuideBlock[] = [];
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: plainInline(paragraph.join(" ")).trim() });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    if (trimmed.startsWith(">")) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quote.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      i--;
      const marker = /^\[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]\s*$/i.exec(quote[0] ?? "");
      const text = plainInline((marker ? quote.slice(1) : quote).join(" ")).trim();
      if (marker) {
        const m = marker[1]!.toUpperCase();
        blocks.push({ kind: "callout", tone: m === "NOTE" || m === "TIP" ? "note" : "warning", text });
      } else if (text) {
        blocks.push({ kind: "quote", text });
      }
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, text: plainInline(heading[2]!).trim() });
      continue;
    }
    const image = /^!\[([^\]]*)\]\(media:(\d+)\)$/.exec(trimmed);
    if (image) {
      flush();
      blocks.push({ kind: "image", mediaId: Number(image[2]), alt: image[1]! });
      continue;
    }
    const item = /^([-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (item) {
      flush();
      const marker = /^\d/.test(item[1]!) ? item[1]!.replace(")", ".") : "•";
      blocks.push({ kind: "item", marker, text: plainInline(item[2]!).trim() });
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks.filter((b) => b.kind === "image" || b.text.length > 0);
}

/** The handbook as PDF bytes. */
export function renderHandbookPdf(book: Handbook): Promise<Buffer> {
  const pdf = new PDFDocument({ size: "A4", margin: LEFT, bufferPages: true, info: { Title: book.title } });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });

  const room = (needed: number) => {
    if (pdf.y + needed > BOTTOM) pdf.addPage();
  };
  const text = (value: string, size: number, opts: { bold?: boolean; color?: string; indent?: number; gap?: number } = {}) => {
    const indent = opts.indent ?? 0;
    const shown = useFont(pdf, value, opts.bold);
    pdf.fontSize(size).fillColor(opts.color ?? "#000");
    room(pdf.heightOfString(shown, { width: WIDTH - indent }) > 200 ? size * 2 : pdf.heightOfString(shown, { width: WIDTH - indent }));
    pdf.text(shown, LEFT + indent, pdf.y, { width: WIDTH - indent });
    pdf.moveDown(opts.gap ?? 0.3);
    pdf.fillColor("#000");
  };
  const rule = (color = "#bbb") => {
    pdf.strokeColor(color).lineWidth(0.5).moveTo(LEFT, pdf.y).lineTo(RIGHT, pdf.y).stroke();
    pdf.moveDown(0.4);
  };
  const section = (title: string) => {
    room(60);
    pdf.moveDown(0.6);
    text(title, 13, { bold: true, gap: 0.15 });
    rule();
  };
  const image = (img: HandbookImage | undefined, alt: string) => {
    if (!img?.path || !fs.existsSync(img.path)) {
      text(`[Foto${alt ? ` „${alt}“` : ""} nicht verfügbar]`, 9, { color: "#666" });
      return;
    }
    const scale = Math.min(WIDTH / img.width, MAX_IMAGE_HEIGHT / img.height, 1);
    const w = img.width * scale;
    const h = img.height * scale;
    room(h + 20);
    pdf.image(img.path, LEFT, pdf.y, { width: w, height: h });
    pdf.y += h + 4;
    const caption = img.caption || alt;
    if (caption) text(caption, 8.5, { color: "#555" });
    else pdf.moveDown(0.4);
  };
  const callout = (tone: "warning" | "note", value: string) => {
    const label = tone === "warning" ? "Achtung" : "Hinweis";
    const shown = useFont(pdf, value);
    pdf.fontSize(10);
    const h = pdf.heightOfString(shown, { width: WIDTH - 24 }) + 26;
    room(Math.min(h, 200));
    const top = pdf.y;
    const color = tone === "warning" ? "#b45309" : "#1d4ed8";
    pdf.rect(LEFT, top, 3, h - 6).fill(color);
    pdf.y = top + 2;
    text(label, 9.5, { bold: true, color, indent: 12, gap: 0.1 });
    text(value, 10, { indent: 12, gap: 0.6 });
  };
  const table = (head: string[], rows: string[][], weights: number[]) => {
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / total) * WIDTH);
    const line = (cells: string[], bold: boolean) => {
      pdf.fontSize(9);
      const shown = cells.map((c) => useFont(pdf, c || "–", bold));
      const h = Math.max(...shown.map((c, i) => pdf.heightOfString(c, { width: widths[i]! - 6 })));
      room(h + 6);
      const y = pdf.y;
      let x = LEFT;
      shown.forEach((c, i) => {
        useFont(pdf, c, bold);
        pdf.fontSize(9).fillColor(bold ? "#333" : "#000").text(c, x, y, { width: widths[i]! - 6 });
        x += widths[i]!;
      });
      pdf.y = y + h + 4;
    };
    line(head, true);
    for (const r of rows) line(r, false);
    pdf.x = LEFT;
    pdf.moveDown(0.3);
  };

  // Title page.
  pdf.y = 260;
  text(book.title, 24, { bold: true, gap: 0.4 });
  text(`Handbuch der Anlagen · erstellt am ${germanDay(book.generatedOn)}`, 11, { color: "#555", gap: 1.2 });
  if (book.systems.length) {
    text("Inhalt", 12, { bold: true, gap: 0.2 });
    book.systems.forEach((s, i) => text(`${i + 1}. ${s.name}`, 10.5, { gap: 0.1 }));
    if (book.parts.length) text(`${book.systems.length + 1}. Ersatzteile`, 10.5, { gap: 0.1 });
  }

  book.systems.forEach((s, index) => {
    pdf.addPage();
    text(`${index + 1}. ${s.name}`, 18, { bold: true, gap: 0.1 });
    text(s.category, 10, { color: "#555", gap: 0.5 });
    rule("#888");
    for (const [label, value] of s.facts) text(`${label}: ${value}`, 10, { gap: 0.1 });
    if (s.facts.length) pdf.moveDown(0.4);
    if (s.description) {
      for (const b of guideBlocks(s.description)) if (b.kind !== "image") text(b.text, 10);
    }
    if (s.cover) image(s.cover, "");

    for (const guide of s.guides) {
      section(guide.title);
      for (const b of guideBlocks(guide.body)) {
        switch (b.kind) {
          case "heading":
            room(40);
            text(b.text, b.level <= 2 ? 11.5 : 10.5, { bold: true, gap: 0.2 });
            break;
          case "paragraph":
            text(b.text, 10);
            break;
          case "item":
            text(`${b.marker} ${b.text}`, 10, { indent: 10, gap: 0.15 });
            break;
          case "quote":
            text(b.text, 10, { color: "#444", indent: 12 });
            break;
          case "callout":
            callout(b.tone, b.text);
            break;
          case "image":
            image(s.images.get(b.mediaId), b.alt);
            break;
        }
      }
    }

    if (s.items.length) {
      section("Einzelteile vor Ort");
      table(["Teil", "Ort", "Angaben"], s.items.map((i) => [i.label, i.location ?? "", i.details ?? ""]), [2, 2, 3]);
    }
    if (s.parts.length) {
      section("Passende Ersatzteile");
      table(
        ["Ersatzteil", "Teilenummer", "Lagerort", "Bestand"],
        s.parts.map((p) => [p.name, p.partNumber ?? "", p.storageLocation ?? "", p.stock === null ? "" : String(p.stock)]),
        [3, 2, 2.5, 1],
      );
    }
    if (s.notes.length) {
      section("Notizen");
      for (const n of s.notes) {
        text(`${germanDay(n.notedOn)}${n.author ? ` · ${n.author}` : ""}`, 9, { bold: true, color: "#333", gap: 0.05 });
        text(plainInline(n.body), 10, { gap: 0.4 });
      }
      if (s.olderNotes > 0) text(`… und ${s.olderNotes} ältere Notiz${s.olderNotes === 1 ? "" : "en"} in der App.`, 9, { color: "#666" });
    }
  });

  if (book.parts.length) {
    pdf.addPage();
    text(`${book.systems.length + 1}. Ersatzteile`, 18, { bold: true, gap: 0.3 });
    rule("#888");
    table(
      ["Ersatzteil", "Teilenummer", "Angaben", "Lagerort", "Bestand", "Passt zu"],
      book.parts.map((p) => [
        [p.name, p.manufacturer].filter(Boolean).join(" · "),
        p.partNumber ?? "",
        p.specification ?? "",
        p.storageLocation ?? "",
        p.stock === null ? "" : String(p.stock),
        p.systems.join(", "),
      ]),
      [2.6, 1.6, 2, 1.8, 0.9, 2],
    );
  }

  // Page numbers, after the content is laid out.
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    // Below the bottom margin pdfkit would start a new page for the footer.
    pdf.page.margins.bottom = 0;
    const label = useFont(pdf, `${book.title} · Seite ${i + 1} von ${range.count}`);
    pdf.fontSize(8).fillColor("#888").text(label, LEFT, 805, { width: WIDTH, align: "center", lineBreak: false });
  }
  pdf.end();
  return done;
}
