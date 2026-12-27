import type { Area } from "./index";

export const TAX_AREA: Area = {
  id: "tax",
  description: "Steuer: the documents and bookings of a tax year, the bundle of everything for the tax return, the worksheet with the values by form line and Kennzahl, as PDF; Freistellungsaufträge.",
  tools: ["tax_documents", "tax_return_bundle", "tax_worksheet", "tax_worksheet_pdf", "exemption_orders", "capital_income_forecast", "payment_proofs"],
  borrows: ["list_transactions", "search_documents", "get_document_summary", "get_document_text"],
  rules: [
    'Tax: documents carry a tax-relevant flag, a tax year and Anlagen (tax sections); bookings carry a tax-relevant flag. "Steuer 2025" questions go to tax_documents(year) and list_transactions(tax_relevant = true, from/to = that year); "alle Unterlagen für die Steuer 2025 in eine Mappe" is tax_return_bundle(year = 2025); "hilf mir beim Ausfüllen" is tax_worksheet(year), as PDF tax_worksheet_pdf(year). Never judge tax relevance yourself, and never compute a tax figure: repeat the sums the worksheet printed (bookings, businesses, depot, and the values by form field with their Zeile and Kennzahl). A document\'s figure exists only as a value by form field: state it with its line and Kennzahl and say when it is still unconfirmed; for anything not listed there, point to the document.',
    'Freistellungsaufträge: "wie viel Freistellungsauftrag habe ich noch frei", "wie sollte ich die Freistellungsaufträge verteilen", "zahle ich bei einer Bank Kapitalertragsteuer" go to exemption_orders(year) — orders per bank, the household\'s Sparer-Pauschbetrag, the comparison with the expected income and the proposed distribution. "Wie viele Zinsen bekomme ich dieses Jahr", "reicht der Auftrag bei der Bank" go to capital_income_forecast(year). Repeat the amounts, the tax and the proposal the tool printed; never redistribute or compute a tax yourself, and say that a change is made at the bank.',
    'Zahlungsnachweis: "kann ich die Zahlungen belegen", "fehlt ein Zahlungsnachweis", "welche Belege haben keine Buchung" go to payment_proofs(year). Repeat its hints (payment to an account required for Handwerker, Dienstleistungen and Kinderbetreuung, other year, cash, unsplit transfer) and point to the "Umsatznachweis" PDF on the document page; never judge yourself what the Finanzamt accepts.',
  ],
  examples: [
    '"Welche Dokumente sind für meine Steuererklärung 2025 relevant?" → tax_documents(year = 2025) → name the documents by Anlage; "die steuerrelevanten Buchungen 2025" → list_transactions(tax_relevant = true, from = "2025-01-01", to = "2025-12-31").',
  ],
  keywords: "zahlungsnachweis|umsatznachweis|steuer|elster|finanzamt|ausfüll|kennzahl|anlage [a-z]\\b|einkommen|freistellung|pauschbetrag|kapitalertr|zinsen|tax|exemption",
};
