/**
 * A real, multi-page PDF for the Storybook mocks.
 *
 * The previous stand-in was a valid file with `/Count 0` and no pages, which
 * kept the network happy and rendered nothing — so every story that shows the
 * viewer showed an empty box, and a layout bug in the viewer's own scroll
 * container could not appear in a screenshot at all. Pages tall enough to
 * overflow any pane are exactly what makes such a bug visible.
 *
 * Hand-assembled rather than generated: a dependency-free string keeps the
 * mock readable, and the only tricky part — byte offsets in the xref table —
 * is computed here rather than typed.
 */

/** Build a valid PDF of `pageCount` A4 pages, each labelled with its number. */
export function makeMultiPagePdf(pageCount = 6): Uint8Array {
  const pageWidth = 595
  const pageHeight = 842

  // Object 1 is the catalog, 2 the page tree, then two objects per page
  // (the page and its content stream).
  const pageIds = Array.from({ length: pageCount }, (_, i) => 3 + i * 2)
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  ]

  for (let page = 1; page <= pageCount; page++) {
    const contentId = 3 + (page - 1) * 2 + 1
    const content =
      `BT /F1 36 Tf 72 ${pageHeight - 120} Td (Seite ${page} von ${pageCount}) Tj ET\n` +
      `1 0 0 RG 4 w 40 40 ${pageWidth - 80} ${pageHeight - 80} re S\n`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
        `/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> ` +
        `/Contents ${contentId} 0 R >>`,
    )
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`)
  }

  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((obj, index) => {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${obj}\nendobj\n`
  })

  const xrefOffset = body.length
  const xref = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF',
    '',
  ].join('\n')

  return new TextEncoder().encode(body + xref)
}

/**
 * A one-page invoice of an invented craftsman, for the Ausfüllhilfe's check
 * dialog: the labour costs stand at a known place, which `INVOICE_AMOUNT_BOX`
 * names in the 0..1 coordinates the text-box search answers.
 */
export function makeInvoicePdf(): Uint8Array {
  return makeLinesPdf([
    // [x, y from top, size, text]
    [72, 90, 18, 'Beispiel Handwerk GmbH'],
    [72, 112, 10, 'Beispielstrasse 1, 12345 Musterstadt'],
    [72, 180, 14, 'Rechnung Nr. 0000-0000'],
    [72, 240, 11, 'Material'],
    [400, 240, 11, '312,80 EUR'],
    [72, 262, 11, 'Arbeitskosten (Lohn, Anfahrt)'],
    [400, 262, 11, '1.234,50 EUR'],
    [72, 284, 11, 'Umsatzsteuer 19 %'],
    [400, 284, 11, '293,99 EUR'],
    [72, 318, 12, 'Gesamtbetrag'],
    [400, 318, 12, '1.841,29 EUR'],
  ])
}

/** An invented bank certificate: the total, and the share gains contained in it on a line of their own. */
export function makeBankCertificatePdf(): Uint8Array {
  return makeLinesPdf([
    [72, 90, 18, 'Beispielbank AG'],
    [72, 130, 14, 'Jahressteuerbescheinigung'],
    [72, 200, 10, 'H\\366he der Kapitalertr\\344ge'],
    [72, 213, 8, 'Zeile 7 Anlage KAP'],
    [440, 200, 10, '1.500,00 EUR'],
    [72, 240, 10, 'davon: Gewinne aus der Ver\\344u\\337erung von Aktien'],
    [72, 253, 10, 'im Sinne des \\247 20 Abs. 2 Satz 1 Nr. 1 EStG'],
    [72, 266, 8, 'Zeile 8 Anlage KAP'],
    [440, 240, 10, '300,00 EUR'],
  ])
}

/** Where "300,00 EUR" stands on `makeBankCertificatePdf`'s page. */
export const BANK_GAINS_BOX = { page: 1, x: 438 / 595, y: 230 / 842, w: 62 / 595, h: 13 / 842 }

/** One A4 page of text: [x, y from top, size, text], text in PDF string syntax. */
function makeLinesPdf(lines: ReadonlyArray<readonly [number, number, number, string]>): Uint8Array {
  const text = lines
    .map(([x, y, size, t]) => `BT /F1 ${size} Tf ${x} ${842 - y} Td (${t}) Tj ET`)
    .join('\n') + '\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
      '/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> >> >> /Contents 4 0 R >>',
    `<< /Length ${text.length} >>\nstream\n${text}endstream`,
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((obj, index) => {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${obj}\nendobj\n`
  })
  const xrefOffset = body.length
  const xref = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF',
    '',
  ].join('\n')
  return new TextEncoder().encode(body + xref)
}

/** Where "1.234,50 EUR" stands on `makeInvoicePdf`'s page. */
export const INVOICE_AMOUNT_BOX = { page: 1, x: 400 / 595, y: 251 / 842, w: 70 / 595, h: 14 / 842 }
