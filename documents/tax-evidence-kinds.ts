/**
 * Kinds of tax evidence and the values printed on each
 * (documentation/plans/steuer-ausfuellhilfe.md, stage 1).
 *
 * The reading step (stage 2) first asks the model which kind a document
 * is — among the kinds that fit its sections and document type — and then
 * asks for exactly that kind's fields. Each field names the form field it
 * feeds; the mapping in `tax-form-mapping.ts` sums and applies the law.
 *
 * A field's `label` is the wording on the document, so the model can find
 * it; `hint` says where it stands when the wording varies between issuers.
 * Plausibility rules reject values that cannot both be right.
 */

import type { DocumentTypeSlug } from "./document-types";
import type { TaxSectionSlug } from "./tax-sections";

export interface EvidenceField {
  /** Unique within the kind: "bruttoarbeitslohn". */
  key: string;
  /** As printed on the document. */
  label: string;
  hint?: string;
  /**
   * `month` is a month and year as printed ("03/2025", "März 2025"), kept
   * as `yyyymm` (documents/kindergeld.ts).
   */
  kind: "amount" | "flag" | "month";
  /** The form field (catalogue key) the value feeds; null for values that only steer a rule. */
  formKey: string | null;
  /**
   * For the user checking the value: what exactly is meant, where the
   * wording on the document can be taken for something else.
   */
  help?: string;
  /**
   * The value is contained in another one of the same document ("davon").
   * `ownLine`: the document prints it on a line of its own, so an amount
   * that is the whole's and stands in the text only once was read off the
   * wrong line. An invoice for labour alone has no such line.
   */
  partOf?: { field: string; ownLine: boolean };
}

export interface EvidenceKind {
  key: string;
  name: string;
  /** Sections this kind is evidence for. */
  sections: readonly TaxSectionSlug[];
  /** Document types it comes as (the classifier's Dokumentart). */
  documentTypes: readonly DocumentTypeSlug[];
  /** For the model: how to recognise it. */
  recognise: string;
  fields: readonly EvidenceField[];
  /**
   * Whether a booking should show the money flowed (documentation/plans/
   * zahlungsnachweis.md): `required` where the law makes payment to the
   * provider's account a condition (§ 35a Abs. 5, § 10 Abs. 1 Nr. 5 EStG),
   * `useful` where the Finanzamt may ask for it; absent for certificates the
   * issuer sends anyway (payslip, bank, insurer).
   */
  payment?: "required" | "useful";
  /**
   * Where the form value comes from when it is not printed on the Beleg:
   * `bookings` — the linked bookings of the tax year (§ 11 EStG), for
   * premiums paid in instalments that no annual certificate sums up. The
   * value read off the Beleg (one instalment) stays beside it; a value the
   * user corrected wins. Never extrapolated from the instalment.
   *
   * `months` — the months of the tax year the Beleg's period covers (its
   * `month` fields `ab_monat`, `bis_monat`, `aufgehoben_ab`) times the
   * year's rate: a Kindergeldbescheid from 2019 still sets the claim of
   * 2025 (documents/kindergeld.ts). Such a Beleg counts in every year its
   * period reaches, whatever its own tax year.
   */
  amountFrom?: "bookings" | "months";
  /** Pairs of values that cannot both be right; each returns a reason or null. */
  checks?: readonly ((v: Readonly<Record<string, number>>) => string | null)[];
}

/** A over B, in cents, with a cent of rounding either way. */
const atMost = (a: number | undefined, b: number | undefined, factor: number, what: string): string | null =>
  a !== undefined && b !== undefined && a > Math.round(b * factor) + 100 ? what : null;

/**
 * A at least B, in cents, with a euro of rounding; a missing A counts as 0.
 * For values the law ties to another without a threshold.
 */
const atLeast = (a: number | undefined, b: number | undefined, factor: number, what: string): string | null =>
  b !== undefined && b > 0 && (a ?? 0) < Math.round(b * factor) - 100 ? what : null;

export const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  {
    key: "lohnsteuerbescheinigung",
    name: "Lohnsteuerbescheinigung",
    sections: ["anlage-n", "vorsorgeaufwand"],
    documentTypes: ["bescheinigung"],
    recognise: "Ausdruck der elektronischen Lohnsteuerbescheinigung des Arbeitgebers, nummerierte Zeilen 1 bis 33.",
    fields: [
      { key: "bruttoarbeitslohn", label: "Bruttoarbeitslohn", hint: "Zeile 3", kind: "amount", formKey: "n.bruttoarbeitslohn" },
      { key: "lohnsteuer", label: "Einbehaltene Lohnsteuer", hint: "Zeile 4", kind: "amount", formKey: "n.lohnsteuer" },
      { key: "solidaritaetszuschlag", label: "Einbehaltener Solidaritätszuschlag", hint: "Zeile 5", kind: "amount", formKey: "n.solidaritaetszuschlag" },
      { key: "kirchensteuer", label: "Einbehaltene Kirchensteuer des Arbeitnehmers", hint: "Zeile 6", kind: "amount", formKey: "n.kirchensteuer" },
      { key: "rv_arbeitgeber", label: "Arbeitgeberanteil zur gesetzlichen Rentenversicherung", hint: "Zeile 22a", kind: "amount", formKey: "vorsorge.rv_arbeitgeber" },
      { key: "rv_arbeitnehmer", label: "Arbeitnehmeranteil zur gesetzlichen Rentenversicherung", hint: "Zeile 23a", kind: "amount", formKey: "vorsorge.rv_arbeitnehmer" },
      { key: "kv_arbeitnehmer", label: "Arbeitnehmerbeiträge zur gesetzlichen Krankenversicherung", hint: "Zeile 25", kind: "amount", formKey: "vorsorge.kv_arbeitnehmer" },
      { key: "pv_arbeitnehmer", label: "Arbeitnehmerbeiträge zur sozialen Pflegeversicherung", hint: "Zeile 26", kind: "amount", formKey: "vorsorge.pv_arbeitnehmer" },
      { key: "av_arbeitnehmer", label: "Arbeitnehmerbeiträge zur Arbeitslosenversicherung", hint: "Zeile 27", kind: "amount", formKey: "vorsorge.av_arbeitnehmer" },
    ],
    checks: [
      (v) => atMost(v.lohnsteuer, v.bruttoarbeitslohn, 0.5, "Lohnsteuer über der Hälfte des Bruttoarbeitslohns"),
      (v) => atMost(v.solidaritaetszuschlag, v.lohnsteuer, 0.055, "Solidaritätszuschlag über 5,5 % der Lohnsteuer"),
      (v) => atMost(v.kirchensteuer, v.lohnsteuer, 0.09, "Kirchensteuer über 9 % der Lohnsteuer"),
      (v) => atMost(v.rv_arbeitnehmer, v.bruttoarbeitslohn, 0.2, "Rentenversicherung über 20 % des Bruttoarbeitslohns"),
    ],
  },
  {
    key: "jahressteuerbescheinigung",
    name: "Jahressteuerbescheinigung der Bank",
    sections: ["anlage-kap"],
    documentTypes: ["bescheinigung"],
    recognise: "Steuerbescheinigung eines Kreditinstituts über Kapitalerträge des Jahres (nach amtlichem Muster), oft mit Verlustbescheinigung. Nicht die Erträgnisaufstellung.",
    fields: [
      {
        key: "ertraege", label: "Höhe der Kapitalerträge", kind: "amount", formKey: "kap.ertraege",
        help: "Der Gesamtbetrag aller Kapitalerträge: Zinsen, Dividenden und Veräußerungsgewinne zusammen. Gewinne aus Aktienverkäufen sind darin schon enthalten.",
      },
      {
        // The official Muster I prints it below the total as "davon: Gewinne
        // aus der Veräußerung von Aktien im Sinne des § 20 Abs. 2 Satz 1 Nr. 1
        // EStG"; the paragraph alone does not tell a reader it is shares only.
        key: "gewinne_aktien", label: "Davon: Gewinn aus Aktienveräußerungen",
        hint: "eigene Zeile „davon: Gewinn(e) aus Aktienveräußerungen“ oder „… im Sinne des § 20 Abs. 2 Satz 1 Nr. 1 EStG“ unter der Höhe der Kapitalerträge; nie die Höhe der Kapitalerträge selbst; fehlt die Zeile oder ist sie leer, weglassen",
        kind: "amount", formKey: "kap.gewinne_aktien",
        partOf: { field: "ertraege", ownLine: true },
        help: "Gemeint ist nur der Gewinn aus dem Verkauf von Aktien, nicht die gesamte Höhe der Kapitalerträge. Er steht in einer eigenen Zeile darunter („davon: Gewinne aus der Veräußerung von Aktien im Sinne des § 20 Abs. 2 Satz 1 Nr. 1 EStG“). Fehlt die Zeile oder ist sie leer, trage 0 ein.",
      },
      { key: "verluste_aktien", label: "Verlust aus der Veräußerung von Aktien, nicht ausgeglichen", hint: "Verlustbescheinigung", kind: "amount", formKey: "kap.verluste_aktien", help: "Nur Verluste aus dem Verkauf von Aktien, die die Bank nicht mehr verrechnen konnte." },
      { key: "verluste_sonstige", label: "Verlust ohne Verlust aus der Veräußerung von Aktien, nicht ausgeglichen", hint: "Verlustbescheinigung", kind: "amount", formKey: "kap.verluste_sonstige", help: "Alle übrigen Verluste, die die Bank nicht mehr verrechnen konnte, zum Beispiel aus Fonds. Verluste aus Aktienverkäufen stehen in einer eigenen Zeile." },
      { key: "sparer_pauschbetrag", label: "In Anspruch genommener Sparer-Pauschbetrag", kind: "amount", formKey: "kap.sparer_pauschbetrag" },
      { key: "kapitalertragsteuer", label: "Kapitalertragsteuer", kind: "amount", formKey: "kap.kapitalertragsteuer" },
      { key: "solidaritaetszuschlag", label: "Solidaritätszuschlag", kind: "amount", formKey: "kap.solidaritaetszuschlag" },
      { key: "kirchensteuer", label: "Kirchensteuer zur Kapitalertragsteuer", kind: "amount", formKey: "kap.kirchensteuer" },
      {
        key: "angerechnete_auslaendische_steuer", label: "Summe der angerechneten ausländischen Steuer",
        hint: "Zeile „Summe der angerechneten ausländischen Steuer“; nie die Zeile „… anrechenbaren noch nicht angerechneten …“",
        kind: "amount", formKey: "kap.angerechnete_auslaendische_steuer",
        help: "Ausländische Quellensteuer, die die Bank schon auf die Kapitalertragsteuer angerechnet hat. Sie steht auf der Bescheinigung in einer eigenen Zeile vor der noch nicht angerechneten.",
      },
      {
        key: "auslaendische_steuer", label: "Summe der anrechenbaren noch nicht angerechneten ausländischen Steuer",
        hint: "Zeile „Summe der anrechenbaren noch nicht angerechneten ausländischen Steuer“; nie die schon angerechnete",
        kind: "amount", formKey: "kap.auslaendische_steuer",
        help: "Ausländische Quellensteuer, die die Bank noch nicht anrechnen konnte, etwa weil keine Kapitalertragsteuer mehr anfiel. Das Finanzamt rechnet sie an.",
      },
    ],
    checks: [
      (v) => atMost(v.gewinne_aktien, v.ertraege, 1, "Gewinn aus Aktienveräußerungen über der Höhe der Kapitalerträge"),
      (v) => atMost(v.kapitalertragsteuer, v.ertraege, 0.25, "Kapitalertragsteuer über 25 % der Kapitalerträge"),
      (v) => atMost(v.solidaritaetszuschlag, v.kapitalertragsteuer, 0.055, "Solidaritätszuschlag über 5,5 % der Kapitalertragsteuer"),
      // The Freigrenze of § 3 SolZG 1995 applies to the assessed income tax
      // and the Lohnsteuer, never to the Kapitalertragsteuer: whoever paid
      // that paid 5,5 % Soli on it (§ 3 Abs. 1 Nr. 5 SolZG 1995).
      (v) => atLeast(v.solidaritaetszuschlag, v.kapitalertragsteuer, 0.055, "Solidaritätszuschlag unter 5,5 % der Kapitalertragsteuer; auf Kapitalerträge gilt keine Freigrenze"),
      (v) => atMost(v.sparer_pauschbetrag, 200000, 1, "Sparer-Pauschbetrag über 2.000 €"),
    ],
  },
  {
    key: "beitragsbescheinigung_kv",
    name: "Beitragsbescheinigung Kranken- und Pflegeversicherung",
    sections: ["vorsorgeaufwand"],
    documentTypes: ["bescheinigung"],
    recognise: "Jahresbescheinigung einer Kranken- oder Pflegeversicherung über gezahlte Beiträge für die Steuererklärung.",
    fields: [
      { key: "kv_basis", label: "Beiträge zur Basis-Krankenversicherung", kind: "amount", formKey: "vorsorge.kv_basis_privat" },
      { key: "pv", label: "Beiträge zur Pflege-Pflichtversicherung", kind: "amount", formKey: "vorsorge.pv_privat" },
      { key: "wahlleistungen", label: "Beiträge für Wahlleistungen / Zusatzversicherungen", kind: "amount", formKey: "vorsorge.kv_wahlleistungen" },
      { key: "erstattungen", label: "Beitragserstattungen", kind: "amount", formKey: "vorsorge.kv_erstattungen" },
    ],
  },
  {
    key: "versicherungsbeitrag",
    payment: "useful",
    amountFrom: "bookings",
    name: "Beitragsrechnung Versicherung",
    sections: ["vorsorgeaufwand"],
    // A Versicherungsschein (vertrag) states the premium for years; the
    // bookings of each year say what was paid in it.
    documentTypes: ["rechnung", "mitteilung", "beleg", "vertrag"],
    recognise: "Versicherungsschein, Beitragsrechnung oder Beitragsmitteilung einer Personenversicherung (Haftpflicht, Unfall, Risikoleben, Berufsunfähigkeit, Kranken- oder Pflege-Zusatzversicherung) mit dem Beitrag je Fälligkeit; keine Jahresbescheinigung über die im Jahr gezahlten Beiträge.",
    fields: [
      { key: "beitrag", label: "Beitrag je Fälligkeit", hint: "der Beitrag einer Zahlung (monatlich, vierteljährlich oder jährlich), wie gedruckt; nie selbst auf das Jahr hochrechnen", kind: "amount", formKey: "vorsorge.unfall_haftpflicht_risiko" },
      { key: "berufsunfaehigkeit", label: "Erwerbs- oder Berufsunfähigkeitsversicherung", hint: "1, wenn der Vertrag eine eigenständige Erwerbs- oder Berufsunfähigkeitsversicherung ist, sonst 0", kind: "flag", formKey: null },
      { key: "kv_zusatz", label: "Kranken- oder Pflege-Zusatzversicherung", hint: "1 bei einem Zusatztarif (Zahn, Brille, Krankenhaus, Heilpraktiker, Krankentagegeld, Pflegezusatz), sonst 0", kind: "flag", formKey: null },
      { key: "kv_basis", label: "Krankenvollversicherung mit Basisabsicherung", hint: "1, wenn es die private Kranken- oder Pflege-Pflichtversicherung selbst ist (Vollversicherung), sonst 0", kind: "flag", formKey: null },
    ],
  },
  {
    key: "basisrente_bescheinigung",
    name: "Bescheinigung Basisrente (Rürup)",
    sections: ["vorsorgeaufwand"],
    documentTypes: ["bescheinigung"],
    recognise: "Bescheinigung nach § 10 Abs. 2a EStG über Beiträge zu einem Basisrentenvertrag.",
    fields: [{ key: "beitraege", label: "Beiträge zum Basisrentenvertrag", kind: "amount", formKey: "vorsorge.basisrente" }],
  },
  {
    key: "riester_bescheinigung",
    name: "Bescheinigung Altersvorsorgebeiträge (Riester)",
    sections: ["anlage-av"],
    documentTypes: ["bescheinigung"],
    recognise: "Bescheinigung nach § 92 EStG über Altersvorsorgebeiträge.",
    fields: [{ key: "beitraege", label: "Altersvorsorgebeiträge", kind: "amount", formKey: "av.altersvorsorgebeitraege" }],
  },
  {
    key: "rentenbezugsmitteilung",
    name: "Renteninformation / Rentenbezugsmitteilung",
    sections: ["anlage-r"],
    documentTypes: ["bescheinigung", "mitteilung", "bescheid"],
    recognise: "Mitteilung des Rententrägers über die im Jahr gezahlte Rente (Jahresbetrag).",
    fields: [{ key: "jahresbetrag", label: "Rentenbetrag des Jahres", kind: "amount", formKey: "r.rente_jahresbetrag" }],
  },
  {
    key: "handwerkerrechnung",
    payment: "required",
    name: "Handwerkerrechnung",
    sections: ["haushaltsnahe"],
    documentTypes: ["rechnung", "beleg"],
    recognise: "Rechnung eines Handwerksbetriebs für Arbeiten im Haushalt (Reparatur, Wartung, Modernisierung, Schornsteinfeger).",
    fields: [
      { key: "arbeitskosten", label: "Arbeits-, Fahrt- und Maschinenkosten (Lohnanteil)", hint: "oft „davon Lohnkosten“ oder getrennt ausgewiesen", kind: "amount", formKey: "haushaltsnahe.handwerker", partOf: { field: "rechnungsbetrag", ownLine: false }, help: "Nur Arbeits-, Fahrt- und Maschinenkosten mit Umsatzsteuer. Material zählt nicht." },
      { key: "material", label: "Materialkosten", kind: "amount", formKey: null },
      { key: "rechnungsbetrag", label: "Rechnungsbetrag brutto", kind: "amount", formKey: null },
      { key: "bargeld", label: "Barzahlung", hint: "1 nur, wenn der Beleg sagt, dass bar bezahlt wurde (z. B. „Betrag bar erhalten“); 0 bei Überweisung oder Lastschrift. Zahlungsbedingungen, Skonto bei Barzahlung, eine Bankverbindung oder der Hinweis, dass Barzahlungen nicht begünstigt sind, sagen nicht, dass bar bezahlt wurde", kind: "flag", formKey: null },
    ],
    checks: [(v) => atMost(v.arbeitskosten, v.rechnungsbetrag, 1, "Arbeitskosten über dem Rechnungsbetrag")],
  },
  {
    key: "dienstleistungsrechnung",
    payment: "required",
    name: "Rechnung haushaltsnahe Dienstleistung",
    sections: ["haushaltsnahe"],
    documentTypes: ["rechnung", "beleg"],
    recognise: "Rechnung für eine Dienstleistung im Haushalt: Gartenpflege, Reinigung, Winterdienst, Pflege- oder Betreuungsleistung.",
    fields: [
      { key: "arbeitskosten", label: "Kosten der Dienstleistung ohne Material", kind: "amount", formKey: "haushaltsnahe.dienstleistungen", partOf: { field: "rechnungsbetrag", ownLine: false }, help: "Nur die Kosten der Dienstleistung mit Umsatzsteuer. Material zählt nicht." },
      { key: "rechnungsbetrag", label: "Rechnungsbetrag brutto", kind: "amount", formKey: null },
      { key: "bargeld", label: "Barzahlung", hint: "1 nur, wenn der Beleg sagt, dass bar bezahlt wurde (z. B. „Betrag bar erhalten“); 0 bei Überweisung oder Lastschrift. Zahlungsbedingungen, Skonto bei Barzahlung, eine Bankverbindung oder der Hinweis, dass Barzahlungen nicht begünstigt sind, sagen nicht, dass bar bezahlt wurde", kind: "flag", formKey: null },
    ],
    checks: [(v) => atMost(v.arbeitskosten, v.rechnungsbetrag, 1, "Dienstleistungskosten über dem Rechnungsbetrag")],
  },
  {
    key: "nebenkostenabrechnung",
    name: "Nebenkostenabrechnung mit § 35a-Ausweis",
    sections: ["haushaltsnahe"],
    documentTypes: ["abrechnung"],
    recognise: "Betriebs- oder Nebenkostenabrechnung, Hausgeldabrechnung, mit ausgewiesenen Anteilen nach § 35a EStG.",
    fields: [
      { key: "dienstleistungen", label: "Anteil haushaltsnahe Dienstleistungen nach § 35a Abs. 2 EStG", kind: "amount", formKey: "haushaltsnahe.dienstleistungen" },
      { key: "handwerker", label: "Anteil Handwerkerleistungen nach § 35a Abs. 3 EStG", kind: "amount", formKey: "haushaltsnahe.handwerker" },
    ],
  },
  {
    key: "zuwendungsbestaetigung",
    payment: "useful",
    name: "Zuwendungsbestätigung (Spendenquittung)",
    sections: ["sonderausgaben"],
    documentTypes: ["bescheinigung", "beleg"],
    recognise: "Bestätigung über Zuwendungen nach amtlichem Muster (Geld- oder Sachspende, Mitgliedsbeitrag) oder Sammelbestätigung.",
    fields: [
      { key: "betrag", label: "Betrag der Zuwendung", kind: "amount", formKey: "sonder.spenden" },
      { key: "partei", label: "Empfänger ist eine politische Partei", hint: "1 bei Partei, sonst 0", kind: "flag", formKey: null },
    ],
  },
  {
    key: "kirchensteuerbescheid",
    payment: "useful",
    name: "Kirchensteuerbescheid",
    sections: ["sonderausgaben"],
    documentTypes: ["bescheid"],
    recognise: "Bescheid über Kirchensteuer oder Kirchgeld mit Nachzahlung oder Erstattung, auch die Kirchensteuer-Abrechnung im Einkommensteuerbescheid.",
    fields: [
      { key: "nachzahlung", label: "Nachzahlung", hint: "nur Kirchensteuer; im Einkommensteuerbescheid die Zeile Kirchensteuer, nie die Summe mit Einkommensteuer und Solidaritätszuschlag", kind: "amount", formKey: "sonder.kirchensteuer_gezahlt" },
      { key: "erstattung", label: "Erstattung", hint: "nur Kirchensteuer; im Einkommensteuerbescheid die Zeile Kirchensteuer, nie die Summe mit Einkommensteuer und Solidaritätszuschlag", kind: "amount", formKey: "sonder.kirchensteuer_erstattet" },
    ],
  },
  {
    key: "krankheitskosten",
    payment: "useful",
    name: "Rechnung Krankheitskosten",
    sections: ["aussergewoehnliche"],
    documentTypes: ["rechnung", "beleg", "rezept"],
    recognise: "Arzt-, Zahnarzt-, Apotheken- oder Heilmittelrechnung, die selbst getragen wurde.",
    fields: [{ key: "betrag", label: "Rechnungsbetrag", kind: "amount", formKey: "agb.krankheitskosten" }],
  },
  {
    key: "krankheitskosten_erstattung",
    payment: "useful",
    name: "Erstattung Krankheitskosten",
    sections: ["aussergewoehnliche"],
    documentTypes: ["abrechnung", "bescheid", "mitteilung"],
    recognise: "Leistungsabrechnung oder Erstattungsmitteilung einer Kranken- oder Beihilfekasse zu eingereichten Rechnungen.",
    fields: [{ key: "erstattung", label: "Erstatteter Betrag", kind: "amount", formKey: "agb.krankheitskosten_erstattung" }],
  },
  {
    key: "kinderbetreuung",
    payment: "required",
    name: "Rechnung Kinderbetreuung",
    sections: ["anlage-kind"],
    documentTypes: ["rechnung", "bescheinigung", "bescheid", "abrechnung"],
    recognise: "Rechnung oder Jahresbescheinigung von Kita, Hort, Tagesmutter oder Betreuungseinrichtung.",
    fields: [
      { key: "betreuung", label: "Betreuungskosten ohne Verpflegung", kind: "amount", formKey: "kind.betreuungskosten" },
      { key: "verpflegung", label: "Verpflegungskosten", hint: "zählen nicht, nur getrennt erkennen", kind: "amount", formKey: null },
    ],
  },
  {
    // Zeile 6 asks for the claim of the year, not the payout: the amount on
    // the Bescheid only steers the years before 2023, when the rate still
    // depended on the child's position among its siblings.
    key: "kindergeldbescheid",
    name: "Kindergeldbescheid",
    sections: ["anlage-kind"],
    documentTypes: ["bescheid"],
    amountFrom: "months",
    recognise: "Bescheid der Familienkasse über die Festsetzung, Änderung oder Aufhebung von Kindergeld für ein Kind, mit Kindergeldnummer und Zeitraum.",
    fields: [
      { key: "monatsbetrag", label: "Festgesetztes Kindergeld je Monat", hint: "der Betrag für einen Monat, keine Nachzahlung und keine Summe", kind: "amount", formKey: "kind.kindergeld_anspruch" },
      { key: "ab_monat", label: "Kindergeld festgesetzt ab (Monat und Jahr)", kind: "month", formKey: null },
      { key: "bis_monat", label: "Kindergeld festgesetzt bis (Monat und Jahr)", hint: "nur wenn der Bescheid ein Ende nennt", kind: "month", formKey: null },
      { key: "aufgehoben_ab", label: "Festsetzung aufgehoben ab (Monat und Jahr)", hint: "nur bei einem Aufhebungsbescheid: der erste Monat ohne Kindergeld", kind: "month", formKey: null },
    ],
    checks: [
      (v) => v.monatsbetrag !== undefined && (v.monatsbetrag < 10000 || v.monatsbetrag > 40000) ? "Kindergeld je Monat nicht zwischen 100 und 400 €" : null,
      (v) => v.ab_monat !== undefined && v.bis_monat !== undefined && v.bis_monat < v.ab_monat ? "Ende des Zeitraums vor seinem Beginn" : null,
    ],
  },
  {
    key: "schulgeld",
    payment: "useful",
    name: "Schulgeldbescheinigung",
    sections: ["anlage-kind"],
    documentTypes: ["rechnung", "bescheinigung"],
    recognise: "Bescheinigung oder Rechnung einer Privatschule über Schulgeld.",
    fields: [{ key: "schulgeld", label: "Schulgeld ohne Beherbergung, Betreuung und Verpflegung", kind: "amount", formKey: "kind.schulgeld" }],
  },

  // ── Vermietung (Anlage V) ───────────────────────────────────────────
  // documentation/plans/steuer-vermietung.md. The values go to the rented
  // property the Beleg is assigned to (`document_tax_property`). A
  // Wirtschaftsplan is a forecast, never a Beleg: the classifier makes it a
  // Bezug, and the WEG kind says so.
  {
    key: "weg_jahresabrechnung",
    name: "WEG-Jahresabrechnung (Hausgeld)",
    sections: ["werbungskosten-v", "anlage-v"],
    documentTypes: ["abrechnung"],
    recognise: "Jahres- oder Einzelabrechnung der Wohnungseigentümergemeinschaft (Hausgeldabrechnung) für eine vermietete Eigentumswohnung. Nicht der Wirtschaftsplan: der ist eine Vorschau auf das kommende Jahr und kein Beleg.",
    fields: [
      { key: "gesamtkosten", label: "Gesamtkosten der Einheit laut Einzelabrechnung", hint: "Summe der Kosten, die auf die Wohnung entfallen, nicht die Kosten der ganzen Anlage", kind: "amount", formKey: null },
      {
        key: "umlagefaehig", label: "Umlagefähige Kosten der Einheit", hint: "auf den Mieter umlegbare Betriebskosten (Heizung, Wasser, Müll, Hausmeister, Versicherung …)", kind: "amount",
        formKey: "werbungskosten_v.umgelegte_kosten", partOf: { field: "gesamtkosten", ownLine: true },
        help: "Die Betriebskosten, die du auf den Mieter umlegen kannst. Die Vorauszahlungen des Mieters darauf sind Einnahmen (Umlagen).",
      },
      {
        key: "nicht_umlagefaehig", label: "Nicht umlagefähige Kosten der Einheit", hint: "Verwaltervergütung, Instandhaltung, Bankgebühren; ohne Zuführung zur Erhaltungsrücklage", kind: "amount",
        formKey: "werbungskosten_v.verwaltung", partOf: { field: "gesamtkosten", ownLine: true },
        help: "Kosten, die du selbst trägst: Verwaltervergütung, Kontoführung der Gemeinschaft, kleine Reparaturen. Die Zuführung zur Erhaltungsrücklage gehört nicht dazu.",
      },
      {
        key: "zufuehrung_ruecklage", label: "Zuführung zur Erhaltungsrücklage (Instandhaltungsrücklage)", kind: "amount", formKey: null,
        help: "Zählt nicht als Werbungskosten, solange das Geld in der Rücklage liegt. Abziehbar wird es erst, wenn die Gemeinschaft es für eine Erhaltung ausgibt.",
      },
      {
        key: "entnahme_erhaltung", label: "Entnahme aus der Erhaltungsrücklage für Erhaltungsmaßnahmen (Anteil der Einheit)", hint: "nur Ausgaben des Jahres für Reparaturen und Instandhaltung, die aus der Rücklage bezahlt wurden", kind: "amount",
        formKey: "werbungskosten_v.erhaltung",
        help: "Was die Gemeinschaft im Jahr aus der Rücklage für Reparaturen ausgegeben hat, dein Anteil. Das ist abziehbar, die Zuführung nicht.",
      },
    ],
    checks: [
      (v) => atMost((v.umlagefaehig ?? 0) + (v.nicht_umlagefaehig ?? 0), v.gesamtkosten, 1, "Umlagefähige und nicht umlagefähige Kosten zusammen über den Gesamtkosten"),
    ],
  },
  {
    key: "mietabrechnung",
    name: "Abrechnung der Mietverwaltung",
    sections: ["anlage-v", "werbungskosten-v"],
    documentTypes: ["abrechnung", "bescheinigung"],
    recognise: "Jahresabrechnung der Mietverwaltung bzw. Sondereigentumsverwaltung (SEV) an den Eigentümer: Mieteingänge, Nebenkostenvorauszahlungen des Mieters, Verwaltervergütung, weitergeleitetes Hausgeld.",
    fields: [
      { key: "kaltmiete", label: "Mieteinnahmen ohne Nebenkosten (Kaltmiete) des Jahres", kind: "amount", formKey: "v.mieteinnahmen", help: "Die im Jahr eingegangene Kaltmiete. Nebenkostenvorauszahlungen stehen darunter getrennt." },
      { key: "umlagen", label: "Vom Mieter gezahlte Nebenkostenvorauszahlungen", hint: "Betriebskosten- oder Nebenkostenvorauszahlung, Heizkostenvorauszahlung", kind: "amount", formKey: "v.umlagen" },
      { key: "verwaltergebuehr", label: "Vergütung der Miet- oder Sondereigentumsverwaltung", kind: "amount", formKey: "werbungskosten_v.verwaltung" },
      {
        key: "hausgeld", label: "An die Eigentümergemeinschaft weitergeleitetes Hausgeld", kind: "amount", formKey: null,
        help: "Steht in der WEG-Jahresabrechnung aufgeteilt. Hier nicht noch einmal zählen.",
      },
    ],
  },
  {
    key: "grundsteuerbescheid",
    name: "Grundsteuerbescheid",
    sections: ["werbungskosten-v"],
    documentTypes: ["bescheid"],
    recognise: "Grundsteuer- oder Grundbesitzabgabenbescheid der Gemeinde für das vermietete Objekt.",
    fields: [
      { key: "grundsteuer", label: "Grundsteuer für das Jahr", hint: "der Jahresbetrag, nicht die einzelne Fälligkeit", kind: "amount", formKey: "werbungskosten_v.grundsteuer" },
      { key: "abgaben", label: "Weitere Grundbesitzabgaben (Müllabfuhr, Abwasser, Straßenreinigung)", kind: "amount", formKey: "werbungskosten_v.umgelegte_kosten" },
    ],
  },
  {
    key: "darlehen_zinsbescheinigung",
    name: "Zinsbescheinigung Darlehen",
    sections: ["werbungskosten-v"],
    documentTypes: ["bescheinigung", "abrechnung"],
    recognise: "Jahreskontoauszug oder Zinsbescheinigung der Bank zu einem Darlehen, mit dem das vermietete Objekt finanziert ist.",
    fields: [
      { key: "zinsen", label: "Gezahlte Zinsen des Jahres", kind: "amount", formKey: "werbungskosten_v.schuldzinsen" },
      { key: "tilgung", label: "Tilgung des Jahres", kind: "amount", formKey: null, help: "Die Tilgung zahlt das Darlehen zurück und zählt nicht als Werbungskosten." },
    ],
  },
  {
    key: "erhaltungsrechnung",
    payment: "useful",
    name: "Rechnung Erhaltung am Mietobjekt",
    sections: ["werbungskosten-v"],
    documentTypes: ["rechnung", "beleg"],
    recognise: "Rechnung eines Handwerkers oder Lieferanten für eine Reparatur oder Instandhaltung am vermieteten Objekt. Nicht für die selbst bewohnte Wohnung.",
    fields: [
      {
        key: "rechnungsbetrag", label: "Rechnungsbetrag brutto", kind: "amount", formKey: "werbungskosten_v.erhaltung",
        help: "Der ganze Betrag mit Material und Umsatzsteuer. Innerhalb von drei Jahren nach dem Kauf zählen Arbeiten über 15 % des Gebäudewerts als Herstellungskosten (AfA).",
      },
    ],
  },
  {
    key: "gebaeudeversicherung",
    name: "Gebäudeversicherung des Mietobjekts",
    sections: ["werbungskosten-v"],
    documentTypes: ["rechnung", "vertrag", "bescheinigung"],
    recognise: "Beitragsrechnung einer Wohngebäude- oder Haus- und Grundbesitzerhaftpflichtversicherung für das vermietete Objekt. Nicht, wenn die Eigentümergemeinschaft das Gebäude versichert: dann steht der Beitrag in der WEG-Abrechnung.",
    fields: [{ key: "jahresbeitrag", label: "Jahresbeitrag", hint: "der Beitrag für ein Jahr, mit Versicherungsteuer", kind: "amount", formKey: "werbungskosten_v.versicherungen" }],
  },
  // ── Land- und Forstwirtschaft ─────────────────────────────────────────
  // The profit comes from the bookings (finance/euer.ts): no field here feeds
  // the form, or every payment would count twice. Each kind's first field is
  // the amount a booking should show (finance/business-belege.ts).
  {
    key: "pachtvertrag_flaechen",
    name: "Pachtvertrag über land- oder forstwirtschaftliche Flächen",
    sections: ["anlage-l"],
    documentTypes: ["vertrag"],
    recognise: "Landpachtvertrag oder Jagdpachtvertrag, in dem der Haushalt Flächen oder den Betrieb verpachtet, mit dem Pachtpreis.",
    fields: [
      { key: "jahrespacht", label: "Pachtzins für ein Jahr", hint: "der Betrag für die ganze Fläche im Jahr, nicht der Preis je Hektar", kind: "amount", formKey: null, help: "Nur zum Abgleich: in die EÜR zählt die Pacht, die auf dem Konto eingegangen ist." },
    ],
  },
  {
    key: "pachtabrechnung",
    name: "Pachtabrechnung oder Jagdpacht-Auszahlung",
    sections: ["anlage-l"],
    documentTypes: ["abrechnung", "gutschrift", "rechnung"],
    recognise: "Abrechnung oder Gutschrift eines Pächters oder einer Jagdgenossenschaft über die ausgezahlte Pacht eines Jahres.",
    fields: [
      { key: "pachtbetrag", label: "Ausgezahlte Pacht", kind: "amount", formKey: null, help: "Nur zum Abgleich: in die EÜR zählt der Eingang auf dem Konto." },
    ],
  },
  {
    key: "grundsteuerbescheid_l",
    name: "Grundsteuerbescheid Land- und Forstwirtschaft",
    sections: ["betriebsausgaben-l"],
    documentTypes: ["bescheid"],
    recognise: "Grundsteuer- oder Grundbesitzabgabenbescheid der Gemeinde für land- und forstwirtschaftliche Flächen (Grundsteuer A).",
    fields: [
      { key: "grundsteuer", label: "Grundsteuer für das Jahr", hint: "Grundsteuer A, der Jahresbetrag, nicht die einzelne Fälligkeit", kind: "amount", formKey: null, help: "Nur zum Abgleich: in die EÜR zählen die Zahlungen des Wirtschaftsjahres." },
    ],
  },
  {
    key: "berufsgenossenschaft_l",
    name: "Beitragsbescheid der landwirtschaftlichen Sozialversicherung (SVLFG)",
    sections: ["betriebsausgaben-l"],
    documentTypes: ["bescheid", "rechnung", "abrechnung"],
    recognise: "Beitragsbescheid der Sozialversicherung für Landwirtschaft, Forsten und Gartenbau (SVLFG).",
    fields: [
      { key: "berufsgenossenschaft", label: "Beitrag zur landwirtschaftlichen Berufsgenossenschaft", hint: "nur der Beitrag der Unfallversicherung", kind: "amount", formKey: null, help: "Betriebsausgabe ist nur die Berufsgenossenschaft. Nur zum Abgleich: in die EÜR zählen die Zahlungen." },
      { key: "alterskasse", label: "Beitrag zur landwirtschaftlichen Alterskasse", kind: "amount", formKey: null, help: "Keine Betriebsausgabe, sondern Vorsorgeaufwand." },
      { key: "krankenkasse", label: "Beitrag zur landwirtschaftlichen Kranken- und Pflegekasse", kind: "amount", formKey: null, help: "Keine Betriebsausgabe, sondern Vorsorgeaufwand." },
    ],
  },
  {
    key: "betriebsversicherung_l",
    name: "Versicherung des land- oder forstwirtschaftlichen Betriebs",
    sections: ["betriebsausgaben-l"],
    documentTypes: ["rechnung", "vertrag", "abrechnung"],
    recognise: "Beitragsrechnung oder Versicherungsschein für den Betrieb: Betriebshaftpflicht, Gebäude wie Stall und Scheune, Maschinen, Wald oder Ernte. Nicht die private Haftpflicht oder das Wohnhaus.",
    fields: [
      { key: "jahresbeitrag", label: "Jahresbeitrag", hint: "der Beitrag für ein Jahr, mit Versicherungsteuer", kind: "amount", formKey: null, help: "Nur zum Abgleich: in die EÜR zählen die Abbuchungen." },
    ],
  },
  {
    key: "betriebsrechnung_l",
    name: "Rechnung für den land- oder forstwirtschaftlichen Betrieb",
    sections: ["betriebsausgaben-l"],
    documentTypes: ["rechnung", "beleg"],
    recognise: "Rechnung oder Quittung für den Betrieb: Reparatur an Gebäuden oder Maschinen, Material, Betriebsmittel, Steuerberatung für die Gewinnermittlung.",
    fields: [
      { key: "rechnungsbetrag", label: "Rechnungsbetrag brutto", kind: "amount", formKey: null, help: "Nur zum Abgleich: in die EÜR zählt die Zahlung. Eine Anschaffung gehört stattdessen ins Anlagenverzeichnis." },
    ],
  },
];

/** The kinds a document may be, given its sections and its document type. */
export function evidenceKindsFor(sections: readonly string[], documentType: string | null): EvidenceKind[] {
  return EVIDENCE_KINDS.filter((k) =>
    k.sections.some((s) => sections.includes(s))
    && (documentType === null || (k.documentTypes as readonly string[]).includes(documentType)));
}

export function findEvidenceKind(key: string): EvidenceKind | undefined {
  return EVIDENCE_KINDS.find((k) => k.key === key);
}

/** The reasons a kind's values cannot all be right; empty when they can. */
export function checkEvidenceValues(kind: EvidenceKind, values: Readonly<Record<string, number>>): string[] {
  return (kind.checks ?? []).map((check) => check(values)).filter((reason): reason is string => reason !== null);
}
