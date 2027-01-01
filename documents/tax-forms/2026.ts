/**
 * Form fields for the tax year 2026: the fields of 2025 with the places of
 * the 2026 Vordrucke. On 1.1.2027 only the Anlage L could be checked; every
 * other field has no line, Kennzahl or source until its Vordruck is released
 * and read, and the worksheet prints "Kennzahl prüfen" for it. Nothing is
 * carried over from 2025: lines move from year to year.
 */

import { FORM_FIELDS_2025 } from "./2025";
import type { FormField } from "./catalogue";

type Place = Pick<FormField, "line" | "kennzahl" | "kennzahlSpouse" | "formNote" | "source">;

const UNCHECKED: Place = { line: null, kennzahl: null, kennzahlSpouse: null, formNote: null, source: null };

// A reproduction of the official print, not the FMS edition itself. It prints
// Kz 10 and 12 under Person A and Kz 11 and 13 under Person B.
const L = "Anlage L 2026, Druck 2026AnlL071 (nicht-amtliche Vorlage von Lohnsteuer-kompakt), Zeilen 7–8 geprüft am 01.01.2027";

const PLACES: Readonly<Record<string, Place>> = {
  "l.gewinn_wj_vorjahr": {
    line: 7, kennzahl: "10", kennzahlSpouse: "11", source: L,
    formNote: "Wirtschaftsjahr 2025/2026 oder Kalenderjahr 2026 bei Gewinnermittlung nach § 4 Abs. 1 oder 3 EStG (Zeile 4: 3 = Einnahmenüberschussrechnung, Zeile 6: Wirtschaftsjahr). Ein Verlust mit Minus.",
  },
  "l.gewinn_wj_laufend": {
    line: 8, kennzahl: "12", kennzahlSpouse: "13", source: L,
    formNote: "Wirtschaftsjahr 2026/2027; dazu gehört die Anlage EÜR 2026. Ist der Betrieb im Ganzen verpachtet, den Beginn in Zeile 69. Ein Verlust mit Minus.",
  },
};

export const FORM_FIELDS_2026: readonly FormField[] = FORM_FIELDS_2025.map((f) => ({ ...f, ...(PLACES[f.key] ?? UNCHECKED) }));
