/**
 * The house of the demo household (documentation/plans/demodaten.md,
 * documentation/plans/haus-anlagen.md stage 5): a handful of systems with
 * guides, items in place, spare parts with stock, dated notes over the span
 * and one maintenance reading (water hardness after the softener).
 *
 * Pure and seeded like the other plans: the same seed gives the same house.
 * Every name, brand and model here is invented.
 */

import type { HomeSystemCategory } from "../db/schema";
import type { DemoSize, HouseholdPlan } from "./household";
import { createRandom } from "./random";

export interface PlannedPart {
  key: string;
  name: string;
  manufacturer: string | null;
  partNumber: string | null;
  specification: string | null;
  storageLocation: string;
  stock: number | null;
}

export interface PlannedHomeSystem {
  name: string;
  category: HomeSystemCategory;
  location: string;
  manufacturer: string | null;
  model: string | null;
  installedOn: string | null;
  description: string | null;
  guides: Array<{ title: string; body: string }>;
  items: Array<{ label: string; location: string | null; attributes: Array<{ key: string; value: string }>; part: string | null }>;
  /** Keys of the parts that fit. */
  parts: string[];
  /** Oldest first. */
  notes: Array<{ notedOn: string; body: string }>;
}

export interface PlannedLevel {
  /** Index into `systems`. */
  system: number;
  name: string;
  unit: string;
  decimals: number;
  targetMin: number;
  targetMax: number;
  readings: Array<{ takenAt: string; value: number }>;
}

export interface HomePlan {
  systems: PlannedHomeSystem[];
  parts: PlannedPart[];
  levels: PlannedLevel[];
}

const PARTS: PlannedPart[] = [
  { key: "salt", name: "Regeneriersalz 25 kg", manufacturer: null, partNumber: null, specification: "Tablettenform", storageLocation: "Keller, neben der Enthärtung", stock: 3 },
  { key: "strips", name: "Teststreifen Wasserhärte", manufacturer: "Beispiel Labor", partNumber: "TS-50", specification: "50 Stück", storageLocation: "Keller, Regal 1", stock: 0 },
  { key: "filter_g4", name: "Luftfilter G4", manufacturer: "Musterluft", partNumber: "ML-G4-180", specification: "180 × 250 mm", storageLocation: "Dachboden, Kiste Lüftung", stock: 2 },
  { key: "filter_f7", name: "Luftfilter F7", manufacturer: "Musterluft", partNumber: "ML-F7-180", specification: "180 × 250 mm", storageLocation: "Dachboden, Kiste Lüftung", stock: 1 },
  { key: "aerator_m24", name: "Perlator M24 Außengewinde", manufacturer: null, partNumber: null, specification: "M24 × 1, Schlüsselweite 22", storageLocation: "Keller, Regal 2, Schublade Sanitär", stock: 2 },
  { key: "aerator_m22", name: "Perlator M22 Innengewinde", manufacturer: null, partNumber: null, specification: "M22 × 1", storageLocation: "Keller, Regal 2, Schublade Sanitär", stock: 0 },
  { key: "seal_kit", name: "Dichtungssatz Heizkreis", manufacturer: "Beispieltherm", partNumber: "BT-DS-12", specification: null, storageLocation: "Heizraum, Wandschrank", stock: 1 },
  { key: "cistern_filter", name: "Filtereinsatz Zisterne", manufacturer: null, partNumber: null, specification: "Edelstahl, 0,35 mm", storageLocation: "Garage, Regal", stock: null },
];

const SYSTEMS: Array<Omit<PlannedHomeSystem, "notes" | "installedOn"> & { installedYearsAgo: number; chores: Array<{ every: number; body: string }> }> = [
  {
    name: "Gas-Brennwerttherme",
    category: "heating",
    location: "Heizraum im Keller",
    manufacturer: "Beispieltherm",
    model: "BT 24 Kombi",
    installedYearsAgo: 9,
    description: "Heizt das Haus und bereitet das Warmwasser. Wartung einmal im Jahr durch den Fachbetrieb.",
    guides: [
      {
        title: "Anlagendruck prüfen und Wasser nachfüllen",
        body: [
          "Der Druck steht auf dem Manometer unten an der Therme. Richtig sind **1,5 bis 2,0 bar** bei kalter Anlage.",
          "",
          "> [!WARNING]",
          "> Nur bei kalter Anlage nachfüllen und nie über 2,5 bar: dann öffnet das Sicherheitsventil.",
          "",
          "1. Füllschlauch am Hahn unter der Therme anschließen und mit Wasser füllen, damit keine Luft ins Heizwasser kommt.",
          "2. Füllhahn langsam öffnen, bis das Manometer 1,8 bar zeigt.",
          "3. Hahn schließen, Schlauch abnehmen, Druck nach einer Stunde noch einmal ansehen.",
          "",
          "> [!NOTE]",
          "> Fällt der Druck öfter als zweimal im Jahr, eine Notiz anlegen und bei der Wartung ansprechen.",
        ].join("\n"),
      },
      {
        title: "Störung F28 (keine Flamme)",
        body: [
          "1. Prüfen, ob der Gashahn vor der Therme offen ist (Griff längs zur Leitung).",
          "2. Taste **Reset** drei Sekunden drücken.",
          "3. Kommt die Meldung wieder, Fachbetrieb anrufen; nicht öfter als zweimal zurücksetzen.",
        ].join("\n"),
      },
    ],
    items: [
      { label: "Sicherheitsventil", location: "rechts neben der Therme", attributes: [{ key: "Öffnet bei", value: "3 bar" }], part: null },
      { label: "Füllhahn", location: "unter der Therme", attributes: [{ key: "Anschluss", value: "1/2 Zoll" }], part: null },
    ],
    parts: ["seal_kit"],
    chores: [
      { every: 12, body: "Jahreswartung durch den Fachbetrieb, Brenner gereinigt, Abgaswerte in Ordnung." },
      { every: 7, body: "Anlagendruck war auf 1,2 bar, auf 1,8 bar nachgefüllt." },
    ],
  },
  {
    name: "Enthärtungsanlage",
    category: "water",
    location: "Keller, Hausanschlussraum",
    manufacturer: "Musterwerk",
    model: "Soft 3",
    installedYearsAgo: 5,
    description: "Enthärtet das Trinkwasser hinter dem Hauswasserzähler. Ziel nach der Anlage: 4 bis 8 °dH.",
    guides: [
      {
        title: "Regeneriersalz nachfüllen",
        body: [
          "> [!WARNING]",
          "> Nur Regeneriersalz in Tablettenform verwenden, kein Speise- oder Streusalz.",
          "",
          "1. Deckel des Salzbehälters abnehmen.",
          "2. Salz bis knapp unter die Markierung einfüllen, höchstens einen Sack.",
          "3. Deckel wieder aufsetzen; eine Notiz anlegen.",
        ].join("\n"),
      },
      {
        title: "Wasserhärte messen",
        body: [
          "1. Am Hahn in der Küche kaltes Wasser eine halbe Minute laufen lassen.",
          "2. Teststreifen eine Sekunde eintauchen und nach einer Minute mit der Farbskala vergleichen.",
          "3. Wert unter Messwerte eintragen. Liegt er über 8 °dH, Salzstand und Verschneideventil prüfen.",
        ].join("\n"),
      },
    ],
    items: [{ label: "Verschneideventil", location: "am Ausgang der Anlage", attributes: [{ key: "Stellung", value: "3 von 6" }], part: null }],
    parts: ["salt", "strips"],
    chores: [{ every: 2, body: "Salz nachgefüllt, ein Sack." }],
  },
  {
    name: "Lüftungsanlage mit Wärmerückgewinnung",
    category: "ventilation",
    location: "Dachboden",
    manufacturer: "Musterluft",
    model: "WRG 300",
    installedYearsAgo: 9,
    description: null,
    guides: [
      {
        title: "Filter wechseln",
        body: [
          "Zweimal im Jahr, im Frühjahr und im Herbst. Zuluft: F7, Abluft: G4.",
          "",
          "> [!WARNING]",
          "> Vorher die Anlage am Schalter neben der Bodentreppe ausschalten.",
          "",
          "1. Die beiden Klappen an der Stirnseite öffnen.",
          "2. Alte Filter herausziehen; die Pfeile auf den neuen zeigen in Luftrichtung.",
          "3. Klappen schließen, Anlage einschalten, am Bedienteil „Filter zurücksetzen“ wählen.",
        ].join("\n"),
      },
    ],
    items: [
      { label: "Zuluftventil Kinderzimmer", location: "Decke über der Tür", attributes: [{ key: "Durchmesser", value: "125 mm" }], part: null },
      { label: "Abluftventil Bad", location: "Decke über der Dusche", attributes: [{ key: "Durchmesser", value: "100 mm" }], part: null },
    ],
    parts: ["filter_g4", "filter_f7"],
    chores: [{ every: 6, body: "Filter gewechselt (Zuluft F7, Abluft G4)." }],
  },
  {
    name: "Armaturen und Perlatoren",
    category: "sanitary",
    location: "Küche und Bäder",
    manufacturer: null,
    model: null,
    installedYearsAgo: 9,
    description: "Welcher Perlator wohin passt. Entkalken etwa alle drei Monate.",
    guides: [
      {
        title: "Perlator entkalken",
        body: [
          "1. Perlator mit dem Schlüssel aus der Schublade Sanitär abschrauben (Größe siehe Einzelteile).",
          "2. Über Nacht in Essigwasser (1 : 1) legen.",
          "3. Ausspülen und wieder handfest einschrauben, Dichtung nicht vergessen.",
        ].join("\n"),
      },
    ],
    items: [
      { label: "Küche", location: "Spüle", attributes: [{ key: "Gewinde", value: "M24 × 1 außen" }, { key: "Schlüsselweite", value: "22" }], part: "aerator_m24" },
      { label: "Bad oben", location: "Waschtisch", attributes: [{ key: "Gewinde", value: "M22 × 1 innen" }], part: "aerator_m22" },
      { label: "Gäste-WC", location: "Handwaschbecken", attributes: [{ key: "Gewinde", value: "M22 × 1 innen" }], part: "aerator_m22" },
    ],
    parts: [],
    chores: [{ every: 3, body: "Perlatoren in Küche und Bad entkalkt." }],
  },
  {
    name: "Regenwasserzisterne",
    category: "garden",
    location: "Garten, unter der Terrasse",
    manufacturer: null,
    model: null,
    installedYearsAgo: 6,
    description: "5.000 Liter für die Gartenbewässerung, Pumpe im Schacht.",
    guides: [
      {
        title: "Filter reinigen",
        body: [
          "Im Frühjahr und nach Starkregen.",
          "",
          "1. Schachtdeckel öffnen, Filtereinsatz am Griff herausziehen.",
          "2. Mit dem Gartenschlauch von innen nach außen ausspülen.",
          "3. Einsatz wieder einsetzen, Deckel schließen.",
        ].join("\n"),
      },
    ],
    items: [{ label: "Tauchpumpe", location: "Schacht", attributes: [{ key: "Förderhöhe", value: "max. 30 m" }], part: null }],
    parts: ["cistern_filter"],
    chores: [{ every: 6, body: "Filter der Zisterne gereinigt." }],
  },
];

function addMonths(iso: string, months: number, day: number): string {
  const [y, m] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

export function planHome(seed: number, size: DemoSize, household: HouseholdPlan): HomePlan {
  const random = createRandom(seed ^ 0x4a55);
  const chosen = size === "full" ? SYSTEMS : SYSTEMS.slice(0, 2);
  const systems: PlannedHomeSystem[] = chosen.map(({ installedYearsAgo, chores, ...s }) => {
    const notes: Array<{ notedOn: string; body: string }> = [];
    for (const chore of chores) {
      for (let at = addMonths(household.from, random.int(0, chore.every - 1), random.int(1, 28)); at <= household.to; ) {
        notes.push({ notedOn: at, body: chore.body });
        at = addMonths(at, chore.every, random.int(1, 28));
      }
    }
    notes.sort((a, b) => a.notedOn.localeCompare(b.notedOn));
    return { ...s, installedOn: addMonths(household.from, -12 * installedYearsAgo, random.int(1, 28)), notes };
  });
  const keys = new Set(systems.flatMap((s) => [...s.parts, ...s.items.map((i) => i.part).filter((p): p is string => p !== null)]));
  const parts = PARTS.filter((p) => keys.has(p.key));

  // Water hardness after the softener, measured about once a month, now and then above the target.
  const softener = systems.findIndex((s) => s.name === "Enthärtungsanlage");
  const readings: Array<{ takenAt: string; value: number }> = [];
  for (let at = addMonths(household.from, 0, random.int(1, 28)); at <= household.to; at = addMonths(at, 1, random.int(1, 28))) {
    const value = random.chance(0.15) ? 8.5 + random.int(0, 20) / 10 : 5 + random.int(0, 25) / 10;
    readings.push({ takenAt: `${at}T08:00:00.000Z`, value: Math.round(value * 10) / 10 });
  }
  const levels: PlannedLevel[] =
    softener < 0
      ? []
      : [{ system: softener, name: "Härte nach Enthärtung", unit: "°dH", decimals: 1, targetMin: 4, targetMax: 8, readings }];
  return { systems, parts, levels };
}
