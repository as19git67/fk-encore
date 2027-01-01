/**
 * Form fields for the tax year 2025.
 *
 * Lines and Kennzahlen are copied from the official 2025 Vordrucke of the
 * Bundesfinanzverwaltung (Formular-Management-System, formulare-bfinv.de,
 * edition 2025/4.1.1.0), read on 19.10.2026: each field's Kennzahl is the
 * number printed beside its input box. `source` names the Vordruck an entry
 * was checked against; an entry without one is unchecked and the worksheet
 * prints "Kennzahl prüfen".
 *
 * Left open on purpose:
 * - Anlage V prints no Kennzahlen in 2025; its entries carry the line only,
 *   and Grundsteuer and Versicherungen none at all — they go into the
 *   umgelegte (Zeile 73) or nicht umgelegte Kosten (Zeile 76) depending on
 *   the lease, which the evidence does not say.
 * - Wahlleistungen and Beitragserstattungen of a health insurer go into
 *   different lines for statutory and private insurance; the note says which.
 * - Anlage AV has no field for the contributions: the provider transmits them.
 * - Zeile 7 of the Anlage Kind (the Familienkasse) is a name, no amount: the
 *   worksheet states it beside the Kindergeld of Zeile 6.
 * - Anlage V per property: values gather under the rented property their
 *   Beleg is assigned to (`document_tax_property`); the guided walk feeds
 *   none of its lines.
 */

import type { FormField } from "./catalogue";

type Entry = Omit<FormField, "line" | "kennzahl" | "kennzahlSpouse" | "formNote" | "source">;
interface Place {
  line: number | null;
  kennzahl?: string | null;
  kennzahlSpouse?: string | null;
  formNote?: string | null;
  source: string;
}

const edition = (anlage: string, id: string) =>
  `${anlage} 2025, Vordruck ${id}, FMS-Ausgabe 2025/4.1.1.0 (formulare-bfinv.de), geprüft am 19.10.2026`;

const N = edition("Anlage N", "034027_25");
const VORSORGE = edition("Anlage Vorsorgeaufwand", "034098_25");
// Lines 44–48 were added later, read from the print of the same edition
// (2025AnlVor242NET, Oktober 2025) on 27.12.2026.
const VORSORGE_WEITERE = "Anlage Vorsorgeaufwand 2025, Vordruck 034098_25, FMS-Ausgabe 2025/4.1.1.0 (Druck 2025AnlVor242NET), Zeilen 44–48 geprüft am 27.12.2026";
const KAP = edition("Anlage KAP", "034024_25");
// Line 40 was added later, read from a collection of the 2025 Vordrucke
// (Zeilen 37–42 with Kz 480–485) on 28.12.2026; the FMS site was not reachable.
const KAP_ANGERECHNET = "Anlage KAP 2025, Vordruck 034024_25, FMS-Ausgabe 2025/4.1.1.0 (Formularsammlung), Zeile 40 geprüft am 28.12.2026";
const R = edition("Anlage R", "034028_25");
const AV = edition("Anlage AV", "034011_25");
const SA = edition("Anlage Sonderausgaben", "035006_25");
const HA = edition("Anlage Haushaltsnahe Aufwendungen", "035009_25");
const AGB = edition("Anlage Außergewöhnliche Belastungen", "035007_25");
const KIND = edition("Anlage Kind", "034025_25");
const V = edition("Anlage V", "034032_25");
// Read from a copy of the print on 1.1.2027; the FMS site was not reachable.
// The copy names the two columns A and B without the Kennzahl beside each:
// the lower number is taken for Person A, as the 2026 print shows it.
const L = "Anlage L 2025, Druck 2025AnlL071NET (Kopie der Formularsammlung), Zeilen 7–8 geprüft am 01.01.2027";
const L32C = "Anlage 32c 2025, Zeilen 4–12 nach der Beschreibung bei Haufe (HI16958801) am 01.01.2027; Kennzahlen nicht geprüft";
// Lines 6 and 7 were added later, read from the print 2025AnlKind021NET
// (September 2025) on 28.12.2026; the FMS site itself was not reachable.
const KIND_KINDERGELD = "Anlage Kind 2025, Vordruck 034025_25, Druck 2025AnlKind021NET (September 2025), Zeilen 6–7 geprüft am 28.12.2026";
// Stage 3 of documentation/plans/steuer-durchgang.md: the fields the guided
// walk fills without a Beleg, read from the prints of the 2025 editions on
// 29.12.2026 (the FMS site itself was not reachable). A paper Kennzahl is
// unique per page, not per Anlage: Kz 110 of Zeile 29 (page 2) is not the
// Kz 110 of Zeile 5 (page 1).
const N_WEGE = "Anlage N 2025, Vordruck 034027_25, Druck 2025AnlN032NET und 2025AnlN033NET (Oktober 2025), Zeilen 29, 30 und 58 geprüft am 29.12.2026";
const AGB_GDB = "Anlage Außergewöhnliche Belastungen 2025, Vordruck 035007_25, Druck 2025Anl-agB391NET (September 2025), Zeilen 4 und 7 geprüft am 29.12.2026";
// The print names no Vordruck number for the Anlage SO.
const SO = "Anlage SO 2025, Druck 2025AnlSO131NET und 2025AnlSO133NET (September 2025), Zeilen 5, 43 und 58 geprüft am 29.12.2026";

const at = (line: number | null, kennzahl: string | null, source: string, more: Partial<Place> = {}): Place =>
  ({ line, kennzahl, source, ...more });

const ENTRIES: readonly (Entry & { place?: Place })[] = [
  // ── Anlage N ───────────────────────────────────────────────────────────
  // Lines 5–8: "Summe Lohnsteuerbescheinigung(en) der Steuerklassen 1 bis 5";
  // Steuerklasse 6 has its own column (111, 141, 151, 143).
  { key: "n.bruttoarbeitslohn", anlage: "anlage-n", label: "Bruttoarbeitslohn", kind: "amount", scope: "person", prefilled: true, place: at(5, "110", N) },
  { key: "n.lohnsteuer", anlage: "anlage-n", label: "Lohnsteuer", kind: "amount", scope: "person", prefilled: true, place: at(6, "140", N) },
  { key: "n.solidaritaetszuschlag", anlage: "anlage-n", label: "Solidaritätszuschlag", kind: "amount", scope: "person", prefilled: true, place: at(7, "150", N) },
  { key: "n.kirchensteuer", anlage: "anlage-n", label: "Kirchensteuer des Arbeitnehmers", kind: "amount", scope: "person", prefilled: true, place: at(8, "142", N) },
  { key: "werbungskosten.arbeitsmittel", anlage: "werbungskosten-n", label: "Arbeitsmittel", kind: "amount", scope: "person", prefilled: false, place: at(56, "320", N, { formNote: "Summe der Zeilen 54 und 55; die einzelnen Arbeitsmittel stehen dort." }) },
  { key: "werbungskosten.fortbildung", anlage: "werbungskosten-n", label: "Fortbildungskosten", kind: "amount", scope: "person", prefilled: false, place: at(60, "330", N) },
  // Lines 29, 30 and 58 take days and kilometres: the Finanzamt computes the
  // Entfernungspauschale and the Homeoffice-Tagespauschale from them.
  { key: "werbungskosten.arbeitstage", anlage: "werbungskosten-n", label: "Erste Tätigkeitsstätte aufgesucht an Tagen", kind: "count", scope: "person", prefilled: false, place: at(29, "110", N_WEGE, { formNote: "Erste Angabe der Wege zur ersten Tätigkeitsstätte; Art, Ort und Zeitraum in Zeile 27, Arbeitstage je Woche und Urlaubs-, Krankheits- und Heimarbeitstage in Zeile 28." }) },
  { key: "werbungskosten.entfernung_km", anlage: "werbungskosten-n", label: "Einfache Entfernung in Kilometern", kind: "count", scope: "person", prefilled: false, place: at(30, "111", N_WEGE, { formNote: "Auf volle Kilometer abgerundet; davon mit dem eigenen PKW Zeile 31 (Kz 112), mit Sammelbeförderung Zeile 32 (Kz 113)." }) },
  { key: "werbungskosten.homeoffice_tage", anlage: "werbungskosten-n", label: "Kalendertage ganz oder überwiegend im Homeoffice", kind: "count", scope: "person", prefilled: false, place: at(58, "335", N_WEGE, { formNote: "Tage, an denen keine erste Tätigkeitsstätte aufgesucht wurde und ein anderer Arbeitsplatz zur Verfügung stand; steht dauerhaft kein anderer Arbeitsplatz zur Verfügung, Zeile 59 (Kz 336). Nicht zusammen mit einem häuslichen Arbeitszimmer (Zeile 57)." }) },
  { key: "werbungskosten.sonstige", anlage: "werbungskosten-n", label: "Weitere Werbungskosten", kind: "amount", scope: "person", prefilled: false, place: at(64, "380", N, { formNote: "Summe der Zeilen 61 bis 63." }) },

  // ── Anlage Vorsorgeaufwand ─────────────────────────────────────────────
  // One Vordruck for both spouses: Person A in the 300s, Person B in the 400s.
  { key: "vorsorge.rv_arbeitnehmer", anlage: "vorsorgeaufwand", label: "Arbeitnehmeranteil zur gesetzlichen Rentenversicherung", kind: "amount", scope: "person", prefilled: true, place: at(4, "300", VORSORGE, { kennzahlSpouse: "400" }) },
  { key: "vorsorge.rv_arbeitgeber", anlage: "vorsorgeaufwand", label: "Arbeitgeberanteil zur gesetzlichen Rentenversicherung", kind: "amount", scope: "person", prefilled: true, place: at(9, "304", VORSORGE, { kennzahlSpouse: "404" }) },
  { key: "vorsorge.kv_arbeitnehmer", anlage: "vorsorgeaufwand", label: "Arbeitnehmerbeiträge zur gesetzlichen Krankenversicherung", kind: "amount", scope: "person", prefilled: true, place: at(11, "320", VORSORGE, { kennzahlSpouse: "420" }) },
  { key: "vorsorge.pv_arbeitnehmer", anlage: "vorsorgeaufwand", label: "Arbeitnehmerbeiträge zur sozialen Pflegeversicherung", kind: "amount", scope: "person", prefilled: true, place: at(13, "323", VORSORGE, { kennzahlSpouse: "423" }) },
  { key: "vorsorge.av_arbeitnehmer", anlage: "vorsorgeaufwand", label: "Arbeitnehmerbeiträge zur Arbeitslosenversicherung", kind: "amount", scope: "person", prefilled: true, place: at(43, "370", VORSORGE, { kennzahlSpouse: "470" }) },
  { key: "vorsorge.kv_basis_privat", anlage: "vorsorgeaufwand", label: "Beiträge zur privaten Kranken-Basisabsicherung", kind: "amount", scope: "person", prefilled: true, place: at(23, "350", VORSORGE, { kennzahlSpouse: "450" }) },
  { key: "vorsorge.pv_privat", anlage: "vorsorgeaufwand", label: "Beiträge zur privaten Pflege-Pflichtversicherung", kind: "amount", scope: "person", prefilled: true, place: at(24, "351", VORSORGE, { kennzahlSpouse: "451" }) },
  { key: "vorsorge.kv_wahlleistungen", anlage: "vorsorgeaufwand", label: "Beiträge für Wahlleistungen und Zusatzversicherungen", kind: "amount", scope: "person", prefilled: false, place: at(null, null, VORSORGE, { formNote: "Gesetzlich versichert: Zeile 22 (Kz 338, Person B 438); privat versichert: Zeile 27 (Kz 354, Person B 454)." }) },
  { key: "vorsorge.kv_erstattungen", anlage: "vorsorgeaufwand", label: "Erstattete Beiträge zur Kranken- und Pflegeversicherung", kind: "amount", scope: "person", prefilled: true, place: at(null, null, VORSORGE, { formNote: "Erstattungen zu Arbeitnehmerbeiträgen: Zeile 14 (Kz 324, Person B 424); zu selbst gezahlten gesetzlichen Beiträgen: Zeile 19 (Kz 330, Person B 430); zu privaten Beiträgen: Zeile 25 (Person B Kz 452)." }) },
  // Lines 44–48 have one column for the return ("Steuerpflichtige Person /
  // Ehegatten / Lebenspartner").
  { key: "vorsorge.berufsunfaehigkeit", anlage: "vorsorgeaufwand", label: "Beiträge zu freiwilligen eigenständigen Erwerbs- und Berufsunfähigkeitsversicherungen", kind: "amount", scope: "return", prefilled: false, place: at(45, "501", VORSORGE_WEITERE) },
  { key: "vorsorge.unfall_haftpflicht_risiko", anlage: "vorsorgeaufwand", label: "Beiträge zu Unfall- und Haftpflichtversicherungen sowie Risikoversicherungen für den Todesfall", kind: "amount", scope: "return", prefilled: false, place: at(46, "502", VORSORGE_WEITERE) },
  { key: "vorsorge.basisrente", anlage: "vorsorgeaufwand", label: "Beiträge zu eigenen Basisrentenverträgen", kind: "amount", scope: "person", prefilled: true, place: at(8, "303", VORSORGE, { kennzahlSpouse: "403" }) },

  // ── Anlage KAP ─────────────────────────────────────────────────────────
  // Lines 7–15 have a second column "korrigierter Betrag" (Kz 420 ff.).
  { key: "kap.ertraege", anlage: "anlage-kap", label: "Kapitalerträge, die dem inländischen Steuerabzug unterlegen haben", kind: "amount", scope: "person", prefilled: false, place: at(7, "410", KAP) },
  { key: "kap.gewinne_aktien", anlage: "anlage-kap", label: "In den Kapitalerträgen enthaltene Gewinne aus Aktienveräußerungen", kind: "amount", scope: "person", prefilled: false, place: at(8, "412", KAP) },
  { key: "kap.verluste_aktien", anlage: "anlage-kap", label: "Nicht ausgeglichene Verluste aus der Veräußerung von Aktien", kind: "amount", scope: "person", prefilled: false, place: at(13, "416", KAP) },
  { key: "kap.verluste_sonstige", anlage: "anlage-kap", label: "Nicht ausgeglichene Verluste ohne Verluste aus Aktienveräußerungen", kind: "amount", scope: "person", prefilled: false, place: at(12, "415", KAP) },
  { key: "kap.sparer_pauschbetrag", anlage: "anlage-kap", label: "In Anspruch genommener Sparer-Pauschbetrag", kind: "amount", scope: "person", prefilled: false, place: at(16, "417", KAP) },
  { key: "kap.kapitalertragsteuer", anlage: "anlage-kap", label: "Kapitalertragsteuer", kind: "amount", scope: "person", prefilled: false, place: at(37, "480", KAP) },
  { key: "kap.solidaritaetszuschlag", anlage: "anlage-kap", label: "Solidaritätszuschlag", kind: "amount", scope: "person", prefilled: false, place: at(38, "481", KAP) },
  { key: "kap.kirchensteuer", anlage: "anlage-kap", label: "Kirchensteuer zur Kapitalertragsteuer", kind: "amount", scope: "person", prefilled: false, place: at(39, "482", KAP) },
  { key: "kap.angerechnete_auslaendische_steuer", anlage: "anlage-kap", label: "Angerechnete ausländische Steuern", kind: "amount", scope: "person", prefilled: false, place: at(40, "483", KAP_ANGERECHNET) },
  { key: "kap.auslaendische_steuer", anlage: "anlage-kap", label: "Anrechenbare noch nicht angerechnete ausländische Steuern", kind: "amount", scope: "person", prefilled: false, place: at(41, "484", KAP) },

  // ── Anlage R / AV ──────────────────────────────────────────────────────
  { key: "r.rente_jahresbetrag", anlage: "anlage-r", label: "Rentenbetrag (Jahresbetrag der Rente)", kind: "amount", scope: "person", prefilled: true, place: at(4, "101", R, { formNote: "Kz 101 ist die erste Rente; eine zweite Rente derselben Person steht in der Spalte daneben (Kz 151)." }) },
  { key: "av.altersvorsorgebeitraege", anlage: "anlage-av", label: "Altersvorsorgebeiträge (Riester)", kind: "amount", scope: "person", prefilled: true, place: at(null, null, AV, { formNote: "Die Anlage AV hat keine Zeile für die Beiträge: der Anbieter übermittelt sie. Einzutragen sind nur die Angaben der Zeilen 4 bis 15." }) },

  // ── Anlage Sonderausgaben ──────────────────────────────────────────────
  // Filled in jointly under joint assessment: one value per return.
  { key: "sonder.kirchensteuer_gezahlt", anlage: "sonderausgaben", label: "Gezahlte Kirchensteuer", kind: "amount", scope: "return", prefilled: false, place: at(4, "103", SA) },
  { key: "sonder.kirchensteuer_erstattet", anlage: "sonderausgaben", label: "Erstattete Kirchensteuer", kind: "amount", scope: "return", prefilled: false, place: at(4, "104", SA) },
  { key: "sonder.spenden", anlage: "sonderausgaben", label: "Zuwendungen an steuerbegünstigte Organisationen", kind: "amount", scope: "return", prefilled: false, place: at(5, "123", SA) },
  { key: "sonder.spenden_parteien", anlage: "sonderausgaben", label: "Zuwendungen an politische Parteien", kind: "amount", scope: "return", prefilled: false, place: at(7, "127", SA) },

  // ── Anlage Haushaltsnahe Aufwendungen (§ 35a EStG) ─────────────────────
  { key: "haushaltsnahe.dienstleistungen", anlage: "haushaltsnahe", label: "Haushaltsnahe Dienstleistungen (Aufwendungen)", kind: "amount", scope: "return", prefilled: false, place: at(5, "212", HA) },
  { key: "haushaltsnahe.handwerker", anlage: "haushaltsnahe", label: "Handwerkerleistungen (Arbeits-, Fahrt- und Maschinenkosten)", kind: "amount", scope: "return", prefilled: false, place: at(9, "214", HA, { formNote: "Summe der Lohnanteile; je Rechnung Rechnungsbetrag und Lohnanteil in den Zeilen 6 bis 8." }) },

  // ── Anlage Außergewöhnliche Belastungen ────────────────────────────────
  { key: "agb.krankheitskosten", anlage: "aussergewoehnliche", label: "Krankheitskosten", kind: "amount", scope: "return", prefilled: false, place: at(24, "302", AGB) },
  { key: "agb.krankheitskosten_erstattung", anlage: "aussergewoehnliche", label: "Erhaltene oder zu erwartende Erstattungen zu Krankheitskosten", kind: "amount", scope: "return", prefilled: false, place: at(25, "303", AGB) },
  { key: "agb.pflegekosten", anlage: "aussergewoehnliche", label: "Pflegekosten", kind: "amount", scope: "return", prefilled: false, place: at(27, "304", AGB) },

  // One Vordruck for both spouses: Person A in Zeile 4, Person B in Zeile 7.
  { key: "agb.grad_der_behinderung", anlage: "aussergewoehnliche", label: "Grad der Behinderung", kind: "count", scope: "person", prefilled: false, place: at(4, "105", AGB_GDB, { kennzahlSpouse: "155", formNote: "Gültigkeit des Ausweises oder Bescheids in derselben Zeile (Kz 100 bis 102, Person B Zeile 7, Kz 150 bis 152); Merkzeichen in den Zeilen 5 und 6 (Person B 8 und 9)." }) },

  // ── Anlage SO ──────────────────────────────────────────────────────────
  // One Vordruck for both spouses, side by side. The walk takes gains only;
  // a loss goes onto the form with a minus.
  { key: "so.unterhalt", anlage: "anlage-so", label: "Unterhaltsleistungen, die der Geber als Sonderausgaben abzieht (laut Anlage U)", kind: "amount", scope: "person", prefilled: false, place: at(5, "146", SO, { kennzahlSpouse: "147", formNote: "Nur so weit, wie der Geber sie mit Zustimmung in der Anlage U abzieht; darin enthaltene Basis-Kranken- und Pflegeversicherung Zeile 6 (Kz 148, Person B 149)." }) },
  { key: "so.grundstueck_gewinn", anlage: "anlage-so", label: "Gewinn aus der Veräußerung eines Grundstücks", kind: "amount", scope: "person", prefilled: false, place: at(43, "110", SO, { kennzahlSpouse: "111", formNote: "Zurechnung des Betrags aus Zeile 42; Grundstück, Zeitpunkte, Preis, Anschaffungskosten, AfA und Werbungskosten in den Zeilen 34 bis 41." }) },
  { key: "so.wirtschaftsgut_gewinn", anlage: "anlage-so", label: "Gewinn aus der Veräußerung von Kryptowerten und anderen Wirtschaftsgütern", kind: "amount", scope: "person", prefilled: false, place: at(58, "114", SO, { kennzahlSpouse: "115", formNote: "Zurechnung der Beträge aus den Zeilen 51 und 57; je Veräußerung Bezeichnung, Zeitpunkte, Preis, Anschaffungskosten und Werbungskosten in den Zeilen 46 bis 50 bzw. 52 bis 56, für Kryptowerte mit gesonderter Aufstellung." }) },

  // ── Anlage Kind ────────────────────────────────────────────────────────
  { key: "kind.kindergeld_anspruch", anlage: "anlage-kind", label: "Anspruch auf Kindergeld oder vergleichbare Leistungen", kind: "amount", scope: "child", prefilled: false, place: at(6, "15", KIND_KINDERGELD, { formNote: "Der Anspruch für das ganze Jahr, nicht der ausgezahlte Betrag und gleich, an wen er ging. In Zeile 7 die für die Kindergeldfestsetzung zuständige Familienkasse." }) },
  { key: "kind.betreuungskosten", anlage: "anlage-kind", label: "Kinderbetreuungskosten", kind: "amount", scope: "child", prefilled: false, place: at(67, "51", KIND, { formNote: "Berücksichtigungsfähige Gesamtaufwendungen der Eltern; steuerfreier Ersatz in Zeile 68 (Kz 79)." }) },
  { key: "kind.schulgeld", anlage: "anlage-kind", label: "Schulgeld", kind: "amount", scope: "child", prefilled: false, place: at(56, "24", KIND, { formNote: "Berücksichtigungsfähige Gesamtaufwendungen der Eltern." }) },

  // ── Anlage L ───────────────────────────────────────────────────────────
  // A farm's Wirtschaftsjahr touches two calendar years; the form asks for
  // the part of each that falls on this one (§ 4a Abs. 2 Nr. 1 EStG).
  { key: "l.gewinn_wj_vorjahr", anlage: "anlage-l", label: "Gewinn aus dem im Vorjahr begonnenen Wirtschaftsjahr, Anteil dieses Jahres", kind: "amount", scope: "person", prefilled: false, place: at(7, "10", L, { kennzahlSpouse: "11", formNote: "Wirtschaftsjahr 2024/2025 oder Kalenderjahr 2025 bei Gewinnermittlung nach § 4 Abs. 1 oder 3 EStG (Zeile 4: 3 = Einnahmenüberschussrechnung, Zeile 6: Wirtschaftsjahr). Ein Verlust mit Minus." }) },
  { key: "l.gewinn_wj_laufend", anlage: "anlage-l", label: "Gewinn aus dem in diesem Jahr begonnenen Wirtschaftsjahr, Anteil dieses Jahres", kind: "amount", scope: "person", prefilled: false, place: at(8, "12", L, { kennzahlSpouse: "13", formNote: "Wirtschaftsjahr 2025/2026; dazu gehört die Anlage EÜR 2025. Ist der Betrieb im Ganzen verpachtet, den Beginn in Zeile 69. Ein Verlust mit Minus." }) },
  // The Anlage 32c is a Vordruck of its own; filed with the Anlage L here, so
  // the note says where it goes instead of a line of the Anlage L.
  { key: "l.tarifermaessigung_32c", anlage: "anlage-l", label: "Antrag auf Tarifermäßigung nach § 32c EStG (eigene Anlage 32c)", kind: "count", scope: "return", prefilled: false, place: at(null, null, L32C, { formNote: "Eigener Vordruck „Anlage 32c“: in Zeile 4 eine 1 eintragen. Die Ermäßigung rechnet das Finanzamt selbst aus; der Betrag in Zeile 5 ist nur zur Information. Die Zeilen 7 bis 12 betreffen nur größere Forstbetriebe und die Binnenfischerei." }) },

  // ── Anlage V ───────────────────────────────────────────────────────────
  // The 2025 Anlage V prints no Kennzahlen.
  { key: "v.mieteinnahmen", anlage: "anlage-v", label: "Mieteinnahmen", kind: "amount", scope: "property", prefilled: false, place: at(13, null, V, { formNote: "Mieteinnahmen für Wohnungen ohne Umlagen; andere Räume Zeile 16, an Angehörige vermietete Wohnungen Zeile 19." }) },
  { key: "v.umlagen", anlage: "anlage-v", label: "Vereinnahmte Umlagen", kind: "amount", scope: "property", prefilled: false, place: at(20, null, V, { formNote: "Laufend vereinnahmte Umlagen; Nachzahlungen und Erstattungen Zeile 21." }) },
  { key: "v.mieteinnahmen_angehoerige", anlage: "anlage-v", label: "Mieteinnahmen (an Angehörige vermietet)", kind: "amount", scope: "property", prefilled: false, place: at(19, null, V, { formNote: "Liegt die Miete unter 50 % der ortsüblichen, sind die Werbungskosten nur anteilig abziehbar; ab 66 % voll." }) },
  { key: "v.umlagen_angehoerige", anlage: "anlage-v", label: "Vereinnahmte Umlagen (an Angehörige vermietet)", kind: "amount", scope: "property", prefilled: false, place: at(22, null, V) },
  { key: "werbungskosten_v.afa", anlage: "werbungskosten-v", label: "AfA für das Gebäude", kind: "amount", scope: "property", prefilled: false, place: at(33, null, V, { formNote: "Lineare AfA bei direkter Zuordnung; bei nur teilweise vermieteten Gebäuden Zeile 34." }) },
  { key: "werbungskosten_v.schuldzinsen", anlage: "werbungskosten-v", label: "Schuldzinsen", kind: "amount", scope: "property", prefilled: false, place: at(46, null, V) },
  { key: "werbungskosten_v.erhaltung", anlage: "werbungskosten-v", label: "Erhaltungsaufwendungen", kind: "amount", scope: "property", prefilled: false, place: at(55, null, V, { formNote: "2025 voll abzuziehende Erhaltungsaufwendungen; auf bis zu 5 Jahre verteilte Zeile 57." }) },
  { key: "werbungskosten_v.grundsteuer", anlage: "werbungskosten-v", label: "Grundsteuer", kind: "amount", scope: "property", prefilled: false, place: at(null, null, V, { formNote: "Umgelegt: Zeile 73 (umgelegte Kosten); nicht umgelegt: Zeile 76." }) },
  { key: "werbungskosten_v.versicherungen", anlage: "werbungskosten-v", label: "Versicherungen", kind: "amount", scope: "property", prefilled: false, place: at(null, null, V, { formNote: "Umgelegt: Zeile 73 (umgelegte Kosten); nicht umgelegt: Zeile 76." }) },
  { key: "werbungskosten_v.umgelegte_kosten", anlage: "werbungskosten-v", label: "Umlagefähige Betriebskosten", kind: "amount", scope: "property", prefilled: false, place: at(73, null, V, { formNote: "Umgelegte Kosten, denen die Umlagen des Mieters in Zeile 20 gegenüberstehen." }) },
  { key: "werbungskosten_v.verwaltung", anlage: "werbungskosten-v", label: "Verwaltungs- und andere nicht umgelegte Kosten", kind: "amount", scope: "property", prefilled: false, place: at(76, null, V, { formNote: "Nicht umgelegte Kosten, zusammen mit Bank- und Kontoführungsgebühren." }) },
];

export const FORM_FIELDS_2025: readonly FormField[] = ENTRIES.map(({ place, ...e }) => ({
  ...e,
  line: place?.line ?? null,
  kennzahl: place?.kennzahl ?? null,
  kennzahlSpouse: place?.kennzahlSpouse ?? null,
  formNote: place?.formNote ?? null,
  source: place?.source ?? null,
}));
