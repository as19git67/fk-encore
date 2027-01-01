/**
 * The questions of the guided tax return (documentation/plans/
 * steuer-durchgang.md): 13 blocks in the order the walk asks them, each
 * with an optional gate question whose "nein" skips the whole block.
 *
 * A question is data, not code: what it asks, what kind of answer it takes,
 * when it is asked (`when`, all conditions must hold) and, for an amount,
 * which field of the form catalogue it feeds (`formKey`). The walk itself
 * (`walk.ts`) only reads this list.
 *
 * Keys are stable across years like the keys of the form catalogue: last
 * year's answer is this year's proposal.
 */


/**
 * Whom an answer is about:
 * - `return`: once for the return (household under joint assessment);
 * - `person`: once per person of the return (twice when joint);
 * - `child`: once per child of the household.
 */
export type InterviewScope = "return" | "person" | "child";

export type AnswerKind = "flag" | "choice" | "amount" | "count" | "date" | "items";

/**
 * One entry of an `items` answer: several amounts under one question
 * ("Weitere Werbungskosten"), each with its own text and, where there is
 * one, the date, the Beleg or the booking it comes from. The answer's value
 * is their sum.
 */
export interface AnswerItem {
  text: string;
  cents: number;
  /** YYYY-MM-DD. */
  date: string | null;
  document_id: number | null;
  transaction_id: number | null;
}

export interface AnswerOption {
  value: string;
  label: string;
}

/** Holds when the answer to `question` (for the same person or child, else for the return) is `is`, or one of them. */
export interface Condition {
  question: string;
  is: boolean | string | string[];
}

export interface InterviewQuestion {
  key: string;
  label: string;
  /** What the question means or why it is asked, where the label alone can mislead. */
  help?: string;
  kind: AnswerKind;
  options?: AnswerOption[];
  /** The block's scope unless the question is about someone else (church tax per person in the household block). */
  scope?: InterviewScope;
  when?: Condition[];
  /** For an amount, a count or items: the form field the answer feeds as a value without a Beleg (kind matching the field's). A flag's "ja" is entered as 1 in a count field. */
  formKey?: string;
  /** A form field whose Belege the step lists for its person, one line per document (each employer's Lohnsteuerbescheinigung). */
  shows?: string;
  /** The step lists the farms' profit with its share of the year. */
  showsBusinesses?: boolean;
  /** Asked only in the returns of these years (§ 32c EStG: the last year of each period of three). */
  years?: readonly number[];
  /** Asked only where the app knows of a farm: one of the user's businesses, or a Beleg of one. */
  farmOnly?: boolean;
  /** The step lists the user's documents that mention § 32c EStG. */
  showsAveraging?: boolean;
  /** Said under the question once "Nein" is picked: what to do then. */
  onNo?: string;
}

export interface InterviewBlock {
  key: string;
  /** 1 … 13, as in the plan's tree. */
  number: number;
  title: string;
  scope: InterviewScope;
  /** Answered "nein", the block is skipped. Asked once per person for a person block, else once for the return. */
  gate: InterviewQuestion | null;
  questions: InterviewQuestion[];
  /** A Beleg of one of these kinds in the year, or last year's "ja", answers the gate in advance. */
  evidenceKinds: string[];
  /**
   * The sections of the form the block fills (slugs from TAX_SECTIONS). A plain string
   * because Encore cannot parse `TaxSectionSlug` in an API type; a test checks the slugs.
   */
  anlagen: string[];
}

const UNMARRIED = ["ledig", "verwitwet", "geschieden", "getrennt"];

const flag = (key: string, label: string, extra: Partial<InterviewQuestion> = {}): InterviewQuestion => ({ key, label, kind: "flag", ...extra });

/**
 * The years whose assessment grants the Tarifermäßigung of § 32c EStG: the
 * last of each period of three (2023–2025, then 2026–2028, the last one the
 * law knows).
 */
export const AVERAGING_YEARS: readonly number[] = [2016, 2019, 2022, 2025, 2028];

export const INTERVIEW_BLOCKS: readonly InterviewBlock[] = [
  {
    key: "haushalt",
    number: 1,
    title: "Haushalt und Personen",
    scope: "return",
    gate: null,
    evidenceKinds: [],
    anlagen: [],
    questions: [
      {
        key: "haushalt.familienstand",
        label: "Familienstand am Ende des Jahres",
        kind: "choice",
        options: [
          { value: "ledig", label: "ledig" },
          { value: "verheiratet", label: "verheiratet oder verpartnert" },
          { value: "verwitwet", label: "verwitwet" },
          { value: "geschieden", label: "geschieden" },
          { value: "getrennt", label: "dauernd getrennt lebend" },
        ],
      },
      {
        key: "haushalt.familienstand_geaendert",
        label: "Hat sich der Familienstand im Jahr geändert?",
        help: "Heirat, Trennung, Scheidung oder Tod des Ehegatten im Jahr: davon hängt ab, welche Veranlagung möglich ist.",
        kind: "flag",
        when: [{ question: "haushalt.familienstand", is: ["verheiratet", "verwitwet", "geschieden", "getrennt"] }],
      },
      {
        key: "haushalt.familienstand_seit",
        label: "Seit wann gilt der Familienstand?",
        kind: "date",
        when: [{ question: "haushalt.familienstand_geaendert", is: true }],
      },
      {
        key: "haushalt.veranlagung",
        label: "Wie wollt ihr veranlagt werden?",
        kind: "choice",
        options: [
          { value: "zusammen", label: "Zusammenveranlagung" },
          { value: "einzeln", label: "Einzelveranlagung" },
        ],
        when: [{ question: "haushalt.familienstand", is: "verheiratet" }],
      },
      {
        key: "haushalt.religion",
        label: "Kirchensteuerpflichtig?",
        kind: "choice",
        scope: "person",
        options: [
          { value: "keine", label: "nein" },
          { value: "rk", label: "römisch-katholisch" },
          { value: "ev", label: "evangelisch" },
          { value: "andere", label: "andere Religionsgemeinschaft" },
        ],
      },
    ],
  },
  {
    key: "kinder",
    number: 2,
    title: "Kinder",
    scope: "child",
    gate: flag("kinder.gate", "Gab es im Jahr Kinder, für die ihr Kindergeld bekommen habt oder hättet bekommen können?"),
    evidenceKinds: ["kindergeldbescheid", "kinderbetreuung", "schulgeld"],
    anlagen: ["anlage-kind"],
    questions: [
      flag("kind.kindergeld_ganzjaehrig", "Gab es Kindergeld für alle zwölf Monate?", {
        help: "Einzutragen ist der Anspruch, nicht die Auszahlung; die Monate stehen im Kindergeldbescheid.",
      }),
      flag("kind.volljaehrig", "Ist das Kind im Jahr 18 geworden oder war es schon älter?", {
        help: "Auch „ja“, wenn der 18. Geburtstag in diesem Jahr lag: dann zählt ab dann, ob das Kind in Ausbildung oder Studium war.",
      }),
      flag("kind.ausbildung", "War das Kind in Ausbildung oder Studium?", { when: [{ question: "kind.volljaehrig", is: true }] }),
      flag("kind.auswaerts", "War es dafür auswärts untergebracht?", { when: [{ question: "kind.ausbildung", is: true }] }),
      flag("kind.betreuung", "Gab es Kosten für Kita, Hort, Tagesmutter oder Babysitter?", {
        help: "Abziehbar bis zum 14. Geburtstag, bei Behinderung auch danach; bezahlt aufs Konto, nicht bar.",
      }),
      flag("kind.schulgeld", "Ging das Kind auf eine Privatschule mit Schulgeld?"),
      flag("kind.kv_beitraege", "Habt ihr Kranken- oder Pflegeversicherungsbeiträge für das Kind gezahlt?"),
      flag("kinder.alleinerziehend", "Habt ihr allein mit dem Kind in einer Wohnung gelebt?", {
        help: "Entlastungsbetrag für Alleinerziehende.",
        scope: "return",
        when: [{ question: "haushalt.familienstand", is: UNMARRIED }],
      }),
    ],
  },
  {
    key: "arbeit",
    number: 3,
    title: "Arbeitslohn (Anlage N)",
    scope: "person",
    gate: flag("arbeit.gate", "Gab es im Jahr Arbeitslohn?"),
    evidenceKinds: ["lohnsteuerbescheinigung"],
    anlagen: ["anlage-n", "werbungskosten-n"],
    questions: [
      flag("n.alle_arbeitgeber", "Sind das alle Arbeitgeber des Jahres?", {
        help: "Jedes Arbeitsverhältnis im Jahr hat eine eigene Lohnsteuerbescheinigung: auch ein Wechsel im Lauf des Jahres, ein Zweitjob mit Steuerklasse 6 oder eine kurze Aushilfe. Ein Minijob mit Pauschalsteuer gehört nicht in die Erklärung.",
        shows: "n.bruttoarbeitslohn",
        onNo: "Lade die fehlende Lohnsteuerbescheinigung unter Dokumente hoch. Sobald sie gelesen ist, steht sie hier in der Liste und ihre Werte in der Ausfüllhilfe; bis dahin fehlen sie in der Erklärung.",
      }),
      flag("n.lohnsteuerbescheinigung_ok", "Stimmen die Zahlen der Lohnsteuerbescheinigungen?", {
        help: "Die Arbeitgeber haben sie ans Finanzamt übermittelt; nur Abweichungen sind einzutragen. Die Werte jeder Bescheinigung prüfst du in der Ausfüllhilfe.",
        shows: "n.bruttoarbeitslohn",
      }),
      flag("n.pendeln", "Bist du zur Arbeit gefahren oder gegangen?", {
        help: "Gemeint ist die erste Tätigkeitsstätte, also der Betrieb, dem dich der Arbeitgeber dauerhaft zugeordnet hat. Das Verkehrsmittel ist egal: Auto, Bus und Bahn, Fahrrad oder zu Fuß zählen gleich, die Pauschale richtet sich nur nach der Entfernung. Nicht dazu zählen Flüge und eine kostenlose Sammelbeförderung des Arbeitgebers. Waren Bus- und Bahntickets im Jahr teurer als die Pauschale, zählen stattdessen die Ticketkosten; dafür hat die Anlage N eine eigene Zeile für öffentliche Verkehrsmittel.",
      }),
      {
        key: "n.entfernung_km",
        label: "Einfache Entfernung in vollen Kilometern",
        help: "Die kürzeste Straßenverbindung, abgerundet.",
        kind: "count",
        when: [{ question: "n.pendeln", is: true }],
        formKey: "werbungskosten.entfernung_km",
      },
      {
        key: "n.arbeitstage",
        label: "An wie vielen Tagen?",
        help: "Nur Tage, an denen du wirklich hingefahren bist; Urlaub, Krankheit und Homeoffice zählen nicht.",
        kind: "count",
        when: [{ question: "n.pendeln", is: true }],
        formKey: "werbungskosten.arbeitstage",
      },
      {
        key: "n.homeoffice_tage",
        label: "An wie vielen Tagen hast du überwiegend zu Hause gearbeitet?",
        help: "Nur Tage ohne Fahrt zur ersten Tätigkeitsstätte; das Finanzamt rechnet daraus die Tagespauschale.",
        kind: "count",
        formKey: "werbungskosten.homeoffice_tage",
      },
      flag("n.arbeitsmittel", "Hast du Arbeitsmittel gekauft (Computer, Fachliteratur, Werkzeug)?"),
      flag("n.fortbildung", "Gab es Kosten für Fortbildung?"),
      {
        key: "n.weitere_werbungskosten",
        label: "Weitere Werbungskosten",
        help: "Je Posten eine Zeile, mit Beleg oder Buchung, wo es eine gibt: Gewerkschaftsbeitrag, Berufskleidung, Bewerbungen. Die Kontoführungspauschale von 16 € erkennt das Finanzamt ohne Nachweis an.",
        kind: "items",
        formKey: "werbungskosten.sonstige",
      },
      flag("n.zweitwohnung", "Hattest du am Arbeitsort eine zweite Wohnung (doppelte Haushaltsführung)?"),
      flag("n.lohnersatz", "Gab es Elterngeld, Krankengeld, Kurzarbeiter- oder Arbeitslosengeld?", {
        help: "Steuerfrei, erhöht aber den Steuersatz (Progressionsvorbehalt).",
      }),
    ],
  },
  {
    key: "rente",
    number: 4,
    title: "Renten (Anlage R)",
    scope: "person",
    gate: flag("rente.gate", "Gab es im Jahr eine Rente?"),
    evidenceKinds: ["rentenbezugsmitteilung"],
    anlagen: ["anlage-r"],
    questions: [
      flag("r.bezugsmitteilung_ok", "Stimmen die Zahlen der Rentenbezugsmitteilung?"),
      flag("r.riester_bav", "Gab es Leistungen aus Riester oder einer Betriebsrente?"),
    ],
  },
  {
    key: "kapital",
    number: 5,
    title: "Kapitalerträge (Anlage KAP)",
    scope: "person",
    gate: flag("kapital.gate", "Sollen Kapitalerträge in die Erklärung?", {
      help: "Lohnt sich nur, wenn der Sparer-Pauschbetrag nicht ausgeschöpft ist, ausländische Steuer angerechnet werden soll oder Verluste verrechnet werden.",
    }),
    evidenceKinds: [],
    anlagen: ["anlage-kap"],
    questions: [
      flag("kap.pauschbetrag_uebrig", "Ist vom Sparer-Pauschbetrag etwas übrig geblieben?"),
      flag("kap.auslaendische_steuer", "Wurde ausländische Steuer einbehalten, die noch nicht angerechnet ist?"),
      flag("kap.verluste", "Gibt es eine Verlustbescheinigung einer Bank?"),
      flag("kap.guenstigerpruefung", "Soll das Finanzamt prüfen, ob der persönliche Steuersatz günstiger ist?"),
    ],
  },
  {
    key: "vermietung",
    number: 6,
    title: "Vermietung (Anlage V)",
    scope: "return",
    gate: flag("vermietung.gate", "Habt ihr eine Wohnung, ein Haus oder Räume vermietet?"),
    evidenceKinds: ["mietabrechnung", "weg_jahresabrechnung", "grundsteuerbescheid", "darlehen_zinsbescheinigung", "erhaltungsrechnung", "gebaeudeversicherung"],
    anlagen: ["anlage-v", "werbungskosten-v"],
    questions: [
      flag("v.ganzjaehrig", "War das ganze Jahr vermietet?"),
      flag("v.angehoerige", "Ist an Angehörige vermietet?", { help: "Unter 66 % der ortsüblichen Miete werden die Werbungskosten gekürzt." }),
      flag("v.erhaltung_verteilen", "Sollen größere Reparaturen auf bis zu fünf Jahre verteilt werden?"),
    ],
  },
  {
    key: "betrieb",
    number: 7,
    title: "Betriebe und Verpachtung",
    scope: "return",
    gate: flag("betrieb.gate", "Gab es einen Betrieb, eine Verpachtung von Flächen oder eine PV-Anlage?"),
    evidenceKinds: ["pachtvertrag_flaechen", "pachtabrechnung", "grundsteuerbescheid_l", "berufsgenossenschaft_l", "betriebsversicherung_l", "betriebsrechnung_l"],
    anlagen: ["anlage-l", "anlage-euer", "betriebsausgaben-l"],
    questions: [
      flag("b.euer_vollstaendig", "Sind alle Einnahmen und Ausgaben der Betriebe in der App gebucht?", {
        help: "Der Gewinn kommt aus den Buchungen mit dem Tag des Betriebs und der Abschreibung. Bei Land- und Forstwirtschaft geht das Wirtschaftsjahr meist von Juli bis Juni; jedes Kalenderjahr bekommt seinen Anteil.",
        showsBusinesses: true,
        onNo: "Buche den Rest nach und gib den Buchungen den Tag des Betriebs. Auf der Seite des Betriebs siehst du unter „Belege“, welchen noch eine Zahlung fehlt.",
      }),
      flag("b.tarifermaessigung_32c", "Soll die Tarifermäßigung für Land- und Forstwirtschaft beantragt werden (§ 32c EStG)?", {
        help: "Das Finanzamt verteilt den Gewinn aus Land- und Forstwirtschaft rechnerisch gleichmäßig auf drei Jahre und erstattet, was die Schwankungen zu viel an Steuer gekostet haben. Der Antrag kann die Steuer nur senken. Bedingung: Verluste aus der Landwirtschaft werden nicht in den vorigen Dreijahreszeitraum zurückgetragen, und in mindestens zwei der drei Jahre gab es Einkünfte daraus. Gefragt wird nur im letzten Jahr eines Zeitraums.",
        years: AVERAGING_YEARS,
        farmOnly: true,
        showsAveraging: true,
        formKey: "l.tarifermaessigung_32c",
      }),
      flag("b.pv_steuerfrei", "Ist die PV-Anlage nach § 3 Nr. 72 EStG steuerfrei (bis 30 kWp)?"),
    ],
  },
  {
    key: "sonstige",
    number: 8,
    title: "Sonstige Einkünfte (Anlage SO)",
    scope: "return",
    gate: flag("sonstige.gate", "Gab es sonstige Einkünfte, etwa einen privaten Verkauf innerhalb der Haltefrist?"),
    evidenceKinds: [],
    anlagen: ["anlage-so"],
    questions: [
      flag("so.immobilie", "Wurde eine Immobilie innerhalb von zehn Jahren nach dem Kauf verkauft?"),
      {
        key: "so.immobilie_gewinn",
        label: "Wie hoch war der Gewinn aus dem Verkauf?",
        help: "Verkaufspreis abzüglich Anschaffungskosten und Verkaufskosten, zuzüglich der abgezogenen Abschreibung. Ein Verlust kommt mit Minus direkt in den Vordruck.",
        kind: "amount",
        scope: "person",
        when: [{ question: "so.immobilie", is: true }],
        formKey: "so.grundstueck_gewinn",
      },
      flag("so.krypto", "Wurden Kryptowährungen oder Gold innerhalb eines Jahres verkauft?"),
      {
        key: "so.krypto_gewinn",
        label: "Wie hoch war der Gewinn aus diesen Verkäufen?",
        help: "Summe aller Verkäufe innerhalb der Haltefrist. Bleibt sie unter 1.000 € im Jahr, ist sie steuerfrei, gehört aber trotzdem in die Erklärung.",
        kind: "amount",
        scope: "person",
        when: [{ question: "so.krypto", is: true }],
        formKey: "so.wirtschaftsgut_gewinn",
      },
      flag("so.unterhalt_erhalten", "Gab es Unterhalt vom früheren Ehegatten, den er als Sonderausgabe abzieht?", {
        when: [{ question: "haushalt.familienstand", is: ["geschieden", "getrennt"] }],
      }),
      {
        key: "so.unterhalt_betrag",
        label: "Wie viel davon zieht er als Sonderausgabe ab?",
        help: "Der Betrag, dem du in der Anlage U zugestimmt hast.",
        kind: "amount",
        scope: "person",
        when: [{ question: "so.unterhalt_erhalten", is: true }],
        formKey: "so.unterhalt",
      },
    ],
  },
  {
    key: "vorsorge",
    number: 9,
    title: "Vorsorge und Versicherungen",
    scope: "person",
    gate: null,
    evidenceKinds: ["beitragsbescheinigung_kv", "versicherungsbeitrag", "basisrente_bescheinigung", "riester_bescheinigung"],
    anlagen: ["vorsorgeaufwand", "anlage-av"],
    questions: [
      {
        key: "vorsorge.kv_art",
        label: "Wie war die Krankenversicherung?",
        kind: "choice",
        options: [
          { value: "gesetzlich", label: "gesetzlich" },
          { value: "privat", label: "privat" },
        ],
      },
      flag("vorsorge.zusatztarife", "Gab es private Zusatztarife (Zahn, Krankenhaus, Brille)?"),
      flag("vorsorge.erstattungen", "Gab es Beitragserstattungen oder Bonuszahlungen der Krankenkasse?"),
      flag("vorsorge.basisrente", "Gab es Beiträge zu einer Basisrente (Rürup)?"),
      flag("vorsorge.riester", "Gab es Beiträge zu einem Riester-Vertrag?"),
      flag("vorsorge.weitere", "Gab es Haftpflicht-, Unfall- oder Berufsunfähigkeitsversicherungen?", {
        help: "Wirkt sich nur aus, wenn die Kranken- und Pflegeversicherung den Höchstbetrag nicht schon ausschöpft.",
      }),
    ],
  },
  {
    key: "sonderausgaben",
    number: 10,
    title: "Sonderausgaben",
    scope: "return",
    gate: null,
    evidenceKinds: ["zuwendungsbestaetigung", "kirchensteuerbescheid"],
    anlagen: ["sonderausgaben"],
    questions: [
      flag("sonder.spenden", "Gab es Spenden oder Mitgliedsbeiträge an gemeinnützige Organisationen oder Parteien?"),
      flag("sonder.kirchensteuer", "Wurde Kirchensteuer direkt gezahlt oder erstattet (nicht über den Lohn)?"),
      flag("sonder.unterhalt_ex", "Habt ihr dem früheren Ehegatten Unterhalt gezahlt?", {
        when: [{ question: "haushalt.familienstand", is: ["geschieden", "getrennt"] }],
      }),
    ],
  },
  {
    key: "haushaltsnah",
    number: 11,
    title: "Haushaltsnahe Leistungen",
    scope: "return",
    gate: flag("haushaltsnah.gate", "Gab es Handwerker, eine Haushaltshilfe oder eine Nebenkostenabrechnung?"),
    evidenceKinds: ["handwerkerrechnung", "dienstleistungsrechnung", "nebenkostenabrechnung"],
    anlagen: ["haushaltsnahe"],
    questions: [
      flag("h.nebenkosten", "Gibt es eine Nebenkosten- oder Hausgeldabrechnung für das Jahr?"),
      flag("h.handwerker", "Gab es Handwerkerrechnungen?", { help: "Nur der Lohnanteil zählt, und nur bei Zahlung aufs Konto." }),
      flag("h.haushaltshilfe", "Gab es eine Haushaltshilfe, Gärtner oder Reinigung?"),
    ],
  },
  {
    key: "belastungen",
    number: 12,
    title: "Außergewöhnliche Belastungen",
    scope: "return",
    gate: flag("belastungen.gate", "Gab es hohe Kosten für Krankheit, Pflege, Behinderung oder Unterhalt an Bedürftige?", {
      help: "Krankheitskosten wirken erst über der zumutbaren Belastung, die vom Einkommen abhängt.",
    }),
    evidenceKinds: ["krankheitskosten", "krankheitskosten_erstattung"],
    anlagen: ["aussergewoehnliche"],
    questions: [
      flag("agb.krankheit", "Gab es Krankheitskosten, die keine Kasse erstattet hat?"),
      flag("agb.pflege", "Gab es Pflegekosten?"),
      flag("agb.behinderung", "Hat jemand im Haushalt einen Grad der Behinderung?"),
      {
        key: "agb.gdb",
        label: "Welchen Grad der Behinderung?",
        help: "Laut Ausweis oder Bescheid; nur für die, die einen haben, sonst leer lassen.",
        kind: "count",
        scope: "person",
        when: [{ question: "agb.behinderung", is: true }],
        formKey: "agb.grad_der_behinderung",
      },
      flag("agb.unterhalt", "Habt ihr eine bedürftige Person unterstützt?"),
    ],
  },
  {
    key: "abschluss",
    number: 13,
    title: "Abschluss",
    scope: "return",
    gate: null,
    evidenceKinds: [],
    anlagen: [],
    questions: [flag("abschluss.vollstaendig", "Ist alles erfasst, was es im Jahr gab?")],
  },
];

export function findQuestion(key: string): { block: InterviewBlock; question: InterviewQuestion; isGate: boolean } | undefined {
  for (const block of INTERVIEW_BLOCKS) {
    if (block.gate?.key === key) return { block, question: block.gate, isGate: true };
    const question = block.questions.find((q) => q.key === key);
    if (question) return { block, question, isGate: false };
  }
  return undefined;
}

/** Whether the return of `year` asks the question at all. */
export function askedIn(question: InterviewQuestion, year: number): boolean {
  return !question.years || question.years.includes(year);
}

/** Whom a question's answer is about: the question's own scope, else its block's; a gate is per person only in a person block. */
export function scopeOf(block: InterviewBlock, question: InterviewQuestion, isGate: boolean): InterviewScope {
  if (isGate) return block.scope === "person" ? "person" : "return";
  return question.scope ?? block.scope;
}

/** The posts of an `items` answer; a plain amount stored before the question took posts is one post. */
export function itemsOf(value: unknown, label = "Weitere Werbungskosten"): AnswerItem[] {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return [{ text: label, cents: value, date: null, document_id: null, transaction_id: null }];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    if (!v || typeof v !== "object") return [];
    const o = v as Record<string, unknown>;
    const cents = Number(o.cents);
    if (typeof o.text !== "string" || !Number.isInteger(cents)) return [];
    const id = (x: unknown) => (typeof x === "number" && Number.isInteger(x) ? x : null);
    return [{
      text: o.text,
      cents,
      date: typeof o.date === "string" ? o.date : null,
      document_id: id(o.document_id),
      transaction_id: id(o.transaction_id),
    }];
  });
}

export const itemsSum = (items: readonly AnswerItem[]): number => items.reduce((sum, i) => sum + i.cents, 0);
