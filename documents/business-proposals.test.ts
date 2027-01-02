/** A farm, its assets and parcels proposed from documents. All names, places and amounts are made up. */

import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { getAuthData } from "~encore/auth";
import db from "../db/database";
import { documentCategories, documents, financeBusiness, financeBusinessAsset, financeBusinessDocument, financeBusinessParcel } from "../db/schema";
import { areaUnder, assetKindOf, buildBusinessPrompt, businessParts, businessSchema, businessSourceKind, checkBusinessFacts, monthDate, FACTS_VERSION, NO_FACTS, parseArea, printedYearStart, usageOf, type AssetFact, type BusinessFacts, type ParcelFact } from "./business-facts";
import { modelBusinessReader, queueBusinessFacts, runBusinessFacts } from "./business-facts-job";
import { printedLines, type PageWords } from "./page-words";
import { replacePageWords } from "./page-words-store";
import { AnswerCutOffError } from "./llm-client";
import { assetProposals, derivedCost, matchLand, parcelProposals, type BusinessReading, type KnownParcel } from "./business-proposals";
import { dismissBusinessProposal, getBusinessProposals, readBusinessDocuments, takeBusinessProposals } from "./business-proposals-api";

describe("businessSourceKind", () => {
  it("reads registers, leases, land papers and purchases of the farm", () => {
    expect(businessSourceKind("landwirtschaft-steuer", "Anlagenverzeichnis 2024")).toBe("anlagenverzeichnis");
    expect(businessSourceKind(null, "Anlage AVEÜR Land- und Forstwirtschaft")).toBe("anlagenverzeichnis");
    expect(businessSourceKind("landwirtschaft-pacht", "Pachtvertrag")).toBe("pachtvertrag");
    expect(businessSourceKind(null, "Grundbuch Flurstück 12 Ackerland")).toBe("grundbesitz");
    expect(businessSourceKind("landwirtschaft-instandhaltung", "Rechnung Traktor Muster 500")).toBe("kauf");
  });

  it("leaves out a trade's register, a house plot and an assessment", () => {
    expect(businessSourceKind(null, "Anlagenverzeichnis Gewerbebetrieb")).toBeNull();
    expect(businessSourceKind("wohnen", "Grundsteuererklärung Land- und Forstwirtschaft Flurstück 7 Wohngrundstück")).toBeNull();
    expect(businessSourceKind(null, "Rechnung Traktor")).toBeNull();
    expect(businessSourceKind("landwirtschaft-steuer", "Einkommensteuerbescheid Anlagenverzeichnis Rechtsbehelfsbelehrung")).toBeNull();
  });
});

describe("reading", () => {
  it("knows areas, uses and kinds as printed", () => {
    expect(["1,2345 ha", "12.345 m²", "1 ha 23 a 45 m²", "1.2345 ha", "850 qm", "12.345", "3 Stück"].map(parseArea)).toEqual([12345, 12345, 12345, 12345, 850, null, null]);
    expect(["Ackerland", "Grünland", "Holzung", "Gebäude- und Freifläche", "Weg"].map(usageOf)).toEqual(["acker", "gruenland", "wald", "hof", null]);
    expect(["Maschinenhalle", "Traktor Muster 500", "Ackerschlepper", "Grund und Boden", "Zaun"].map(assetKindOf)).toEqual(["gebaeude", "maschine", "maschine", "flaeche", "sonstiges"]);
    expect(printedYearStart("Wirtschaftsjahr vom 01.07.2024 bis 30.06.2025")).toBe(7);
    expect(printedYearStart("Wirtschaftsjahr 2024/2025")).toBeNull();
  });

  it("keeps of a register only rows and values the text prints", () => {
    const text = "Anlagenverzeichnis zum 30.06.2024\nTraktor Muster 500 12.03.2018 45.000,00 12,5 % 20.000,00\nMaschinenhalle 01.07.2005 60.000,00 33 Jahre 1.800,00\nSumme 105.000,00";
    const row = (r: object) => ({ name: null, acquired_on: null, cost: null, rate: null, useful_life: null, disposed_on: null, ...r });
    const facts = checkBusinessFacts("anlagenverzeichnis", {
      assets: [
        row({ name: "Traktor Muster 500", acquired_on: "12.03.2018", cost: "45.000,00", rate: "12,5 %", book_value: "20.000,00" }),
        row({ name: "Maschinenhalle", acquired_on: "01.07.2005", cost: "60.000,00", useful_life: "33 Jahre", afa: "1.800,00" }),
        row({ name: "Summe", cost: "105.000,00" }),
        row({ name: "Mähdrescher", cost: "45.000,00" }),
        row({ name: "Traktor Muster 500", cost: "99.000,00", acquired_on: "1.1.2001" }),
      ],
      period_end: "30.06.2024",
    }, text);
    expect(facts.period_end).toBe("2024-06-30");
    expect(facts.assets).toEqual([
      { name: "Traktor Muster 500", kind: "maschine", acquired_on: "2018-03-12", cost_cents: 4_500_000, net_cents: null, rate_bp: 1250, disposed_on: null, afa_cents: null, book_cents: 2_000_000 },
      { name: "Maschinenhalle", kind: "gebaeude", acquired_on: "2005-07-01", cost_cents: 6_000_000, net_cents: null, rate_bp: 303, disposed_on: null, afa_cents: 180_000, book_cents: null },
    ]);
  });

  it("takes a parcel's number only as a number of its own", () => {
    const text = "Gemarkung Musterfeld Flur 2 Flurstück 123/4 Ackerland 1,5000 ha\nVerpächter Max Beispiel Pächter Agrar Muster GbR vom 01.10.2020 Pachtzins 600,00 €";
    const facts = checkBusinessFacts("pachtvertrag", {
      parcels: [
        { gemarkung: "Gemarkung Musterfeld", flur: "Flur 2", flurstueck: "123 / 4", area: "1,5000 ha", usage: "Ackerland" },
        { gemarkung: "Musterfeld", flur: null, flurstueck: "23", area: null, usage: null },
      ],
      lessor: "Max Beispiel", lessee: "Agrar Muster GbR", from: "01.10.2020", to: "30.09.2030", rent: "600,00 €",
    }, text);
    expect(facts.parcels).toEqual([{ gemarkung: "Musterfeld", flur: "2", flurstueck: "123/4", area_m2: 15000, usage: "acker" }]);
    expect(facts.lease).toEqual({ lessor: "Max Beispiel", lessee: "Agrar Muster GbR", from: "2020-10-01", to: null, rent_cents: 60_000 });
  });

  const LAND = [
    "Einnahmenüberschussrechnung Land- und Forstwirtschaft", "Entwicklung des Anlagevermögens, Grund und Boden",
    "Fl.Nr. Gemarkung Nutzung qm Anschaffung Buchwert",
    "123/4 Musterfeld Ackerland 12.345 01.07.1998 20.000,00", "56 Musterfeld Wald 800 1.500,00", "Traktor Muster 500 12.03.2018 45.000,00",
  ].join("\n");
  const land = (r: object) => ({ gemarkung: "Musterfeld", flur: null, flurstueck: null, area: null, area_unit: "qm", usage: null, value: null, acquired_on: null, ...r });

  it("reads the land of a profit statement parcel by parcel, with its value", () => {
    expect(businessSourceKind("landwirtschaft-steuer", LAND)).toBe("anlagenverzeichnis");
    expect(businessSourceKind(null, LAND)).toBe("anlagenverzeichnis");
    // The form names "Land- und Forstwirtschaft" for a trade too.
    expect(businessSourceKind(null, "Anlage Einnahmenüberschussrechnung Land- und Forstwirtschaft Photovoltaik")).toBeNull();
    const facts = checkBusinessFacts("anlagenverzeichnis", {
      assets: [
        { name: "Traktor Muster 500", acquired_on: "12.03.2018", cost: "45.000,00", rate: null, useful_life: null, disposed_on: null },
        { name: "123/4 Musterfeld Ackerland", acquired_on: "01.07.1998", cost: "20.000,00", rate: null, useful_life: null, disposed_on: null },
      ],
      parcels: [
        land({ flur: "123/4", flurstueck: "Fl.Nr. 123/4", area: "12.345", usage: "Ackerland", value: "20.000,00", acquired_on: "01.07.1998" }),
        land({ flurstueck: "56", area: "800", usage: "Wald", value: "1.500,00" }),
        land({ flurstueck: "99", value: "1.500,00" }),
      ],
    }, LAND);
    expect(facts.assets.map((a) => a.name)).toEqual(["Traktor Muster 500"]);
    expect(facts.parcels).toEqual([
      { gemarkung: "Musterfeld", flur: null, flurstueck: "123/4", area_m2: 12345, usage: "acker", value_cents: 2_000_000, acquired_on: "1998-07-01" },
      { gemarkung: "Musterfeld", flur: null, flurstueck: "56", area_m2: 800, usage: "wald", value_cents: 150_000, acquired_on: null },
    ]);
  });

  const SCAN = [
    "Anlagenverzeichnis zum 30.06.2021", "InvNr. Bezeichnung   Datum Art ND   kosten   (Anfang)   (Ende)",
    "900001 FI. Nr. 123/4 Beispielfeld A   04113   20.000,00   20.000,00   20.000,00", "Fläche WJ Anfang   1,2345 ha",
    "900002 FI. Nr. 9", "Musterweg 1 HF   0413   1.500,00   1.500,00", "Fläche WJ Anfang   0,0800 ha",
    "900003 FI. Nr. 77 Beispielfeld A   043   300,00   300,00   300,00",
    "300 Wirtschaftsgebäude", "1 Remise   07/10 150   10.000,00   7.400,00   200,00   7.200,00", "18.000,00   7.400,00   200,00   7.200,00",
    "40001 Pflug   05/68 110   1,00   1,00   1,00",
  ].join("\n");

  it("reads a scanned register with months, codes and misread slashes", () => {
    const a = (r: object) => ({ name: null, acquired_on: null, cost: null, rate: null, useful_life: null, afa: null, book_value: null, disposed_on: null, ...r });
    const shed = { name: "1 Remise", acquired_on: "07/10", useful_life: "150", afa: "200,00", book_value: "7.200,00" };
    const facts = checkBusinessFacts("anlagenverzeichnis", {
      period_end: "30.06.2021",
      assets: [
        a({ ...shed, cost: "10.000,00" }), a({ ...shed, cost: "7.400,00" }),
        a({ name: "Wirtschaftsgebäude", cost: "18.000,00", afa: "200,00", book_value: "7.200,00" }),
        a({ name: "Pflug", acquired_on: "05/68", cost: "1,00", useful_life: "1 10", book_value: "1,00" }),
      ],
      parcels: [
        land({ gemarkung: "Beispielfeld", flurstueck: "FI. Nr. 123/4", area: "1,2345 ha", usage: "A", value: "20.000,00", acquired_on: "04/13" }),
        land({ flurstueck: "9", area: "0,0800 ha", usage: "HF", value: "1.500,00", acquired_on: "0413" }),
        land({ flurstueck: "77", value: "300,00", acquired_on: "043" }),
      ],
    }, SCAN);
    expect(facts.assets.map((x) => [x.name, x.kind, x.acquired_on, x.cost_cents, x.rate_bp])).toEqual([
      ["Remise", "gebaeude", "2010-07-01", 1_000_000, 200],
      // The book value at the start of the year is not the cost.
      ["Remise", "gebaeude", "2010-07-01", null, 200],
      ["Pflug", "maschine", "1968-05-01", 100, 1000],
    ]);
    expect(facts.parcels.map((p) => [p.gemarkung, p.flurstueck, p.area_m2, p.usage, p.value_cents, p.acquired_on])).toEqual([
      [null, "123/4", 12345, "acker", 2_000_000, "2013-04-01"],
      [null, "9", 800, "hof", 150_000, "2013-04-01"],
      // A date the scan lost a digit of stays open.
      [null, "77", null, null, 30_000, null],
    ]);
    expect([monthDate("13/10", 2024), monthDate("07/2010", 2024), monthDate("07/30", 2024), monthDate("77", 2024)]).toEqual([null, "2010-07-01", "1930-07-01", null]);
  });

  it("cuts a register where a row begins, and never inside a line", () => {
    const rows = Array.from({ length: 120 }, (_, i) => `${900001 + i} FI. Nr. ${i + 1}\nBeispielfeld A   04/13   1.000,00\nBuchwert   1,00 Euro/qm`);
    const { parts } = businessParts("anlagenverzeichnis", ["Anlagenverzeichnis", ...rows].join("\n"));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts.slice(1)) expect(p.trim()).toMatch(/^9\d{5} FI/);
    for (const p of parts) expect(p.trim()).toMatch(/Euro\/qm$/);
  });

  it("puts the words of a printed line in one line", () => {
    const w = (text: string, left: number, top: number) => ({ text, left, top, right: left + text.length * 5, bottom: top + 10 });
    const page: PageWords = { page: 1, width: 600, height: 800, unit: "pt", rotation: 0, words: [
      w("07/10", 200, 101), w("10.000,00", 300, 99), w("Remise", 20, 100), w("1", 10, 100), w("Pflug", 20, 120), w("1,00", 300, 121),
    ] };
    expect(printedLines([page, { ...page, page: 2, words: [w("Ende", 10, 10)] }])).toBe("1 Remise   07/10   10.000,00\nPflug   1,00\n\nEnde");
  });

  it("takes the unit of an area from the heading of its column", () => {
    expect([areaUnder("12.345", "qm"), areaUnder("1 23 45", "ha a qm"), areaUnder("1,5", "ha"), areaUnder("1,5 ha", "qm"), areaUnder("12.345", null), areaUnder("1 23", "ha a qm")])
      .toEqual([12345, 12345, 15000, 15000, null, null]);
  });

  it("says when an answer is full and may have lost rows", () => {
    const text = Array.from({ length: 50 }, (_, i) => `Flurstück ${i + 1}`).join("\n");
    const parcels = Array.from({ length: 36 }, (_, i) => ({ gemarkung: null, flur: null, flurstueck: String(i + 1), area: null, area_unit: null, usage: null }));
    expect(checkBusinessFacts("grundbesitz", { parcels }, text).cut).toBe(true);
    expect(checkBusinessFacts("grundbesitz", { parcels: parcels.slice(1) }, text).cut).toBe(false);
  });

  it("splits a long text between its rows and says when it is not read to the end", () => {
    const row = (i: number) => `Flurstück ${i} Gemarkung Musterfeld Ackerland 1,0000 ha`;
    const text = Array.from({ length: 300 }, (_, i) => row(i)).join("\n");
    const { parts, cut } = businessParts("grundbesitz", text);
    expect(cut).toBe(false);
    expect(parts.length).toBeGreaterThan(1);
    const read = parts.join("\n").split("\n").filter(Boolean);
    expect(read.filter((l) => l !== "…")).toEqual(text.split("\n"));
    // A contract of many pages is read to its end.
    expect(businessParts("grundbesitz", Array(6).fill(text).join("\n")).cut).toBe(false);
    expect(businessParts("grundbesitz", Array(9).fill(text).join("\n")).cut).toBe(true);
    expect(buildBusinessPrompt("pachtvertrag", "x")).toContain('"lessee"');
    expect(businessSchema("kauf").required).toEqual(["assets"]);
  });
});

const asset = (a: Partial<AssetFact>): AssetFact => ({ name: "Traktor Muster 500", kind: "maschine", acquired_on: "2018-03-12", cost_cents: 4_500_000, net_cents: null, rate_bp: 1000, disposed_on: null, ...a });
const parcel = (p: Partial<ParcelFact>): ParcelFact => ({ gemarkung: "Musterfeld", flur: null, flurstueck: "123/4", area_m2: null, usage: "acker", ...p });
let nextId = 1;
const reading = (kind: BusinessReading["kind"], facts: Partial<BusinessFacts>, more: Partial<BusinessReading> = {}): BusinessReading => {
  const id = nextId++;
  return { document_id: id, title: `Dokument ${id}`, kind, doc_date: `20${10 + id}-01-01`, farm: true, facts: { ...NO_FACTS, ...facts }, ...more };
};
const NONE = new Set<string>();

describe("assetProposals", () => {
  beforeEach(() => { nextId = 1; });

  it("proposes an asset once over the registers of several years and its invoice", () => {
    const list = assetProposals([
      reading("anlagenverzeichnis", { assets: [asset({})] }),
      reading("anlagenverzeichnis", { assets: [asset({ disposed_on: "2022-05-01" })] }),
      reading("kauf", { assets: [asset({ name: "Muster 500 Schlepper", acquired_on: "2018-03-02", rate_bp: null })] }),
    ], [], NONE, null);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ acquisition_date: "2018-03-12", cost_cents: 4_500_000, rate_bp: 1000, disposal_date: "2022-05-01", sure: true, notes: [] });
    expect(list[0]!.sources).toHaveLength(3);
  });

  it("works the cost out from write-off and book value where a register prints none", () => {
    const row = (f: Partial<AssetFact>) => asset({ name: "Maschinenhalle", kind: "gebaeude", acquired_on: "2010-07-01", cost_cents: null, rate_bp: null, ...f });
    const at = (end: string | null, f: Partial<AssetFact>) => ({ fact: row(f), end });
    // 60.000 € at 3 %: 14 full years by 30.06.2024.
    const year = { afa_cents: 180_000, book_cents: 3_480_000 };
    expect(derivedCost([at("2024-06-30", { ...year, rate_bp: 300 })], "2010-07-01")).toMatchObject({ cents: 6_000_000, rate_bp: 300, confirmed: true });
    expect(derivedCost([at("2024-06-30", year)], "2010-07-01")).toMatchObject({ cents: 6_000_000, rate_bp: 300, confirmed: false });
    // A book value that does not fit, e.g. after a Sonderabschreibung.
    const odd = derivedCost([at("2024-06-30", { ...year, book_cents: 2_000_000, rate_bp: 300 })], "2010-07-01")!;
    expect(odd.confirmed).toBe(false);
    expect(odd.note).toContain("Sonderabschreibung");
    // The first year holds only its months; a written-off asset and a lone write-off say nothing.
    expect(derivedCost([at("2010-12-31", { afa_cents: 90_000, book_cents: 5_910_000, rate_bp: 300 })], "2010-07-01")).toBeNull();
    expect(derivedCost([at("2024-06-30", { afa_cents: null, book_cents: 100, rate_bp: 300 })], "2010-07-01")).toBeNull();
    expect(derivedCost([at(null, { afa_cents: 180_000 })], null)).toBeNull();

    const register = (end: string, f: Partial<AssetFact>) => reading("anlagenverzeichnis", { period_end: end, assets: [row(f)] });
    const list = assetProposals([register("2023-06-30", { ...year, book_cents: 3_660_000, rate_bp: 300 }), register("2024-06-30", { ...year, rate_bp: 300 })], [], NONE, null);
    expect(list).toMatchObject([{ cost_cents: 6_000_000, cost_derived: true, rate_bp: 300, sure: true }]);
    // Without a date the years still join, and the date stays for the user.
    const undated = [2023, 2024].map((y) => register(`${y}-06-30`, { ...year, acquired_on: null, rate_bp: 300 }));
    expect(assetProposals(undated, [], NONE, null)).toMatchObject([{ cost_cents: 6_000_000, acquisition_date: null, sure: false }]);
    expect(assetProposals(undated, [{ name: "Maschinenhalle", acquisition_date: "2010-07-01", cost_cents: 6_010_000 }], NONE, null)).toEqual([]);
    // A printed cost always wins.
    expect(assetProposals([register("2024-06-30", { ...year, cost_cents: 5_500_000, rate_bp: 300 })], [], NONE, null)).toMatchObject([{ cost_cents: 5_500_000, cost_derived: false }]);
  });

  it("keeps two equal rows of one register apart, and one of them once the other is entered", () => {
    const readings = [reading("anlagenverzeichnis", { assets: [asset({ name: "Anhänger" }), asset({ name: "Anhänger" })] })];
    const two = assetProposals(readings, [], NONE, null);
    expect(new Set(two.map((a) => a.key)).size).toBe(2);
    const entered = { name: "Anhänger", acquisition_date: "2018-03-12", cost_cents: 4_500_000 };
    expect(assetProposals(readings, [entered], NONE, null)).toHaveLength(1);
    expect(assetProposals(readings, [entered, entered], NONE, null)).toEqual([]);
  });

  it("does not choose when amounts differ, and leaves what is missing open", () => {
    const [a] = assetProposals([reading("anlagenverzeichnis", { assets: [asset({})] }), reading("anlagenverzeichnis", { assets: [asset({ cost_cents: 2_000_000 })] })], [], NONE, null);
    expect(a!.sure).toBe(false);
    expect(a!.notes[0]).toMatch(/verschiedene Beträge/);
    const [b] = assetProposals([reading("anlagenverzeichnis", { assets: [asset({ acquired_on: null })] })], [], NONE, null);
    expect(b).toMatchObject({ acquisition_date: null, sure: false });
  });

  it("takes an invoice's net price for a business that deducts VAT, and no small goods", () => {
    const bought = [reading("kauf", { assets: [asset({ cost_cents: 1_190_000, net_cents: 1_000_000, rate_bp: null })] })];
    expect(assetProposals(bought, [], NONE, false)[0]!.cost_cents).toBe(1_000_000);
    expect(assetProposals(bought, [], NONE, null)[0]!.cost_cents).toBe(1_190_000);
    expect(assetProposals([reading("kauf", { assets: [asset({ name: "Motorsäge", cost_cents: 90_000, net_cents: 75_630 })] })], [], NONE, null)).toEqual([]);
    const key = assetProposals(bought, [], NONE, null)[0]!.key;
    expect(assetProposals(bought, [], new Set([`asset:${key}`]), null)).toEqual([]);
  });
});

describe("parcelProposals", () => {
  beforeEach(() => { nextId = 1; });
  const lease = { lessor: "Max Beispiel", lessee: "Agrar Muster GbR", from: "2020-10-01", to: null, rent_cents: 60_000 };
  const known = (k: Partial<KnownParcel>): KnownParcel => ({ id: 1, gemarkung: "Musterfeld", flur: null, flurstueck: "123/4", area_m2: null, lessee: null, lease_from: null, lease_to: null, annual_rent_cents: null, valued: false, ...k });
  const run = (readings: BusinessReading[], k: KnownParcel[] = [], household = ["Max Beispiel"]) => parcelProposals(readings, k, household, NONE, "2027-01-01");

  it("joins the land register with the lease", () => {
    const { proposals } = run([
      reading("grundbesitz", { parcels: [parcel({ flur: "02", area_m2: 15000 })] }),
      reading("pachtvertrag", { parcels: [parcel({ usage: null })], lease }),
    ]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ gemarkung: "Musterfeld", flur: "02", area_m2: 15000, usage: "acker", lessee: "Agrar Muster GbR", annual_rent_cents: 60_000, sure: true });
  });

  it("proposes the value of the land once, and not where one is entered", () => {
    const readings = [
      reading("anlagenverzeichnis", { parcels: [parcel({ value_cents: 2_000_000, acquired_on: "1998-07-01" })] }),
      reading("anlagenverzeichnis", { parcels: [parcel({ value_cents: 2_000_000, acquired_on: null })] }),
    ];
    expect(run(readings).proposals).toMatchObject([{ value_cents: 2_000_000, acquisition_date: "1998-07-01", notes: [] }]);
    expect(run(readings, [known({})]).proposals).toMatchObject([{ parcel_id: 1, value_cents: 2_000_000, acquisition_date: "1998-07-01" }]);
    expect(run(readings, [known({ valued: true })]).proposals).toEqual([]);
    expect(run(readings.slice(1)).proposals[0]!.notes.join(" ")).toMatch(/als Notiz/);
  });

  it("does not split one rent over several parcels, and says so", () => {
    const { proposals } = run([reading("pachtvertrag", { parcels: [parcel({}), parcel({ flurstueck: "125" })], lease: { ...lease, to: "2025-09-30" } })]);
    expect(proposals.map((p) => p.annual_rent_cents)).toEqual([null, null]);
    expect(proposals[0]!.notes.join(" ")).toMatch(/endete die Pacht am 30\.09\.2025.*2 Flurstücke zusammen/);
  });

  it("leaves out land the household rents itself", () => {
    const r = run([reading("pachtvertrag", { parcels: [parcel({})], lease: { ...lease, lessor: "Mia Muster", lessee: "Beispiel, Max" } })]);
    expect(r.proposals).toEqual([]);
    expect(r.rentedIn).toHaveLength(1);
  });

  it("fills only what an entered parcel lacks, never another lessee's terms", () => {
    const readings = [reading("pachtvertrag", { parcels: [parcel({ area_m2: 15000 })], lease })];
    expect(run(readings, [known({})]).proposals[0]).toMatchObject({ parcel_id: 1, area_m2: 15000, lessee: "Agrar Muster GbR" });
    expect(run(readings, [known({ area_m2: 14000, lessee: "Hof Anders" })]).proposals).toEqual([]);
  });

  it("does not guess which parcel a bare number means, and doubts land outside the farm", () => {
    const two = run([
      reading("grundbesitz", { parcels: [parcel({}), parcel({ gemarkung: "Beispielau" })] }),
      reading("grundbesitz", { parcels: [parcel({ gemarkung: null, area_m2: 1 })] }),
    ]).proposals;
    expect(two.map((p) => [p.gemarkung, p.area_m2])).toEqual([["Beispielau", null], ["Musterfeld", null]]);
    expect(run([reading("grundbesitz", { parcels: [parcel({ usage: "hof" })] }, { farm: false })]).proposals[0]!.sure).toBe(false);
  });
});

const USER = 991810;
const OTHER = 991811;
const DOCS = [991812, 991813, 991814];
const ALL = ["module.documents", "documents.view", "documents.edit", "module.finance", "finance.view", "finance.accounts.manage"];
const auth = (userID = USER, permissions = ALL) => vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions } as never);

async function cleanup() {
  await db.delete(documents).where(inArray(documents.id, DOCS));
  await db.delete(financeBusiness).where(inArray(financeBusiness.owner_user_id, [USER, OTHER]));
  await db.execute(sql`DELETE FROM finance_business_dismissal WHERE user_id IN (${USER}, ${OTHER})`);
}

describe("land already entered as a fixed asset", () => {
  const p = (flurstueck: string, value_cents: number | null) => ({ key: flurstueck, flurstueck, value_cents });
  const l = (id: number, name: string, cost_cents: number) => ({ id, name, cost_cents });
  it("is found by its number, then by a value only it has", () => {
    const found = matchLand([p("12", 500_00), p("12/1", 700_00), p("30", 900_00), p("31", 900_00), p("40", 1_000_00), p("50", 3_000_00)],
      [l(1, "Fl.Nr. 12/1", 700_00), l(2, "Boden Flst. 12", 499_00), l(3, "Wiese", 900_00), l(4, "Acker", 1_000_40)]);
    // Two parcels of one value: which of them the meadow is, nobody guesses.
    expect([...found]).toEqual([["12", 2], ["12/1", 1], ["30", "unclear"], ["31", "unclear"], ["40", 4]]);
  });
});

describe("end to end", () => {
  const REGISTER = "Anlagenverzeichnis Wirtschaftsjahr vom 01.05.2024 bis 30.04.2025 Traktor Muster 500 12.03.2018 45.000,00 10 % Scheune 50.000,00";
  const LAND = "Grundbuch Gemarkung Musterfeld Flurstück 123/4 Ackerland 1,5000 ha";
  beforeEach(async () => {
    for (const id of [USER, OTHER]) {
      await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${`User${id}`}, 'x') ON CONFLICT (id) DO NOTHING`);
    }
    await db.insert(documentCategories).values({ slug: "landwirtschaft-steuer", name: "Steuer" }).onConflictDoNothing();
    await cleanup();
    const insert = (id: number, user: number, text: string, title: string) => db.execute(sql`
      INSERT INTO documents (id, user_id, sha256, original_filename, mime_type, size_bytes, disk_path, status, extracted_text, title, category_id)
      VALUES (${id}, ${user}, ${`sha-${id}`}, 'd.pdf', 'application/pdf', 1, ${`/tmp/d-${id}.pdf`}, 'ready', ${text}, ${title}, (SELECT id FROM document_categories WHERE slug = 'landwirtschaft-steuer'))`);
    await insert(DOCS[0]!, USER, REGISTER, "Verzeichnis");
    await insert(DOCS[1]!, USER, LAND, "Grundbuch");
    await insert(DOCS[2]!, OTHER, LAND, "Fremdes Grundbuch");
    auth();
  });
  afterAll(cleanup);

  const row = (r: object) => ({ name: null, acquired_on: null, cost: null, rate: null, useful_life: null, disposed_on: null, ...r });
  const model = { read: async (kind: string) => (kind === "anlagenverzeichnis"
    ? { assets: [row({ name: "Traktor Muster 500", acquired_on: "12.03.2018", cost: "45.000,00", rate: "10 %" }), row({ name: "Scheune", cost: "50.000,00" })] }
    : { parcels: [{ gemarkung: "Musterfeld", flur: null, flurstueck: "123/4", area: "1,5000 ha", usage: "Ackerland" }] }) };

  it("recognises the farm, enters what is taken with its documents, and proposes nothing twice", async () => {
    // Nobody who never asked pays for a reading.
    expect(await queueBusinessFacts(DOCS[0]!)).toBe(false);
    expect((await readBusinessDocuments()).queued).toBe(2);
    for (const id of DOCS) await runBusinessFacts(id, model);
    expect(await queueBusinessFacts(DOCS[0]!)).toBe(true);

    const before = await getBusinessProposals({});
    expect(before.farm).toMatchObject({ name: "Landwirtschaft", fiscal_year_start: 5, document_count: 2, year_source: { title: "Verzeichnis" } });
    expect(before.assets.map((a) => [a.name, a.sure])).toEqual([["Traktor Muster 500", true], ["Scheune", false]]);
    expect(before.parcels.map((p) => p.sources.map((s) => s.title))).toEqual([["Grundbuch"]]);

    const keys = { assets: before.assets.map((a) => ({ key: a.key })), parcels: before.parcels.map((p) => ({ key: p.key })) };
    await expect(takeBusinessProposals({ business_id: null, name: "Hof Beispielheim", ...keys })).rejects.toThrow(/Scheune.*braucht/);
    await expect(takeBusinessProposals({ business_id: null, name: "Hof", assets: [{ key: "x" }], parcels: [] })).rejects.toThrow(/geändert/);
    expect(await db.select().from(financeBusiness).where(inArray(financeBusiness.owner_user_id, [USER]))).toEqual([]);

    keys.assets[1] = { ...keys.assets[1]!, acquisition_date: "2001-07-01" } as never;
    const done = await takeBusinessProposals({ business_id: null, name: "Hof Beispielheim", ...keys });
    const [farm] = await db.select().from(financeBusiness).where(inArray(financeBusiness.id, [done.business_id]));
    expect(farm).toMatchObject({ owner_user_id: USER, name: "Hof Beispielheim", fiscal_year_start: 5, booking_tag: "Landwirtschaft", document_category: "landwirtschaft" });
    const assets = await db.select().from(financeBusinessAsset).where(inArray(financeBusinessAsset.business_id, [done.business_id]));
    expect(assets.map((a) => [a.name, a.acquisition_date, a.acquisition_cost, a.afa_rate_pct])).toEqual([["Traktor Muster 500", "2018-03-12", "45000.00", "10.000"], ["Scheune", "2001-07-01", "50000.00", "2.000"]]);
    const parcels = await db.select().from(financeBusinessParcel).where(inArray(financeBusinessParcel.business_id, [done.business_id]));
    expect(parcels).toMatchObject([{ gemarkung: "Musterfeld", flurstueck: "123/4", area_m2: 15000, usage: "acker" }]);
    const links = await db.select().from(financeBusinessDocument).where(inArray(financeBusinessDocument.business_id, [done.business_id]));
    expect(links.map((l) => [l.document_id, l.target_kind]).sort()).toEqual([[DOCS[0], "asset"], [DOCS[0], "asset"], [DOCS[1], "parcel"]]);

    expect(await getBusinessProposals({ business: done.business_id })).toMatchObject({ farm: null, assets: [], parcels: [] });
  });

  it("enters the land of a register with its value, and reads again what an older version read", async () => {
    await db.execute(sql`UPDATE documents SET extracted_text = ${"Anlagenverzeichnis Gemarkung Musterfeld Flurstück 7 01.07.1998 20.000,00 Flurstück 8 1.500,00"} WHERE id = ${DOCS[0]!}`);
    const parcels = [
      { gemarkung: "Musterfeld", flur: null, flurstueck: "7", area: null, area_unit: null, usage: null, value: "20.000,00", acquired_on: "01.07.1998" },
      { gemarkung: "Musterfeld", flur: null, flurstueck: "8", area: null, area_unit: null, usage: null, value: "1.500,00", acquired_on: null },
    ];
    await runBusinessFacts(DOCS[0]!, { read: async () => ({ assets: [], parcels }) });
    await runBusinessFacts(DOCS[1]!, model);
    expect((await readBusinessDocuments()).queued).toBe(0);
    const found = (await getBusinessProposals({})).parcels.filter((p) => p.value_cents !== null);
    const { business_id } = await takeBusinessProposals({ business_id: null, name: "Hof", assets: [], parcels: found.map((p) => ({ key: p.key })) });
    const [land, ...none] = await db.select().from(financeBusinessAsset).where(inArray(financeBusinessAsset.business_id, [business_id]));
    expect(none).toEqual([]);
    expect(land).toMatchObject({ name: "Grund und Boden Musterfeld, Flst. 7", kind: "flaeche", acquisition_date: "1998-07-01", acquisition_cost: "20000.00", afa_rate_pct: "0.000" });
    const rows = await db.select().from(financeBusinessParcel).where(inArray(financeBusinessParcel.business_id, [business_id]));
    expect(rows.sort((a, b) => a.flurstueck.localeCompare(b.flurstueck)).map((p) => [p.flurstueck, p.asset_id, p.notes])).toEqual([["7", land!.id, null], ["8", null, "Wert laut Anlagenverzeichnis: 1.500,00 €"]]);
    expect((await getBusinessProposals({ business: business_id })).parcels.filter((p) => p.value_cents !== null)).toEqual([]);

    await db.execute(sql`UPDATE document_business_reading SET facts = facts - 'version' WHERE document_id = ${DOCS[0]!}`);
    expect((await readBusinessDocuments()).queued).toBe(1);
  });

  it("reads a register line by line as it is printed", async () => {
    const seen: string[] = [];
    const reader = { read: async (_: unknown, text: string) => (seen.push(text), { assets: [], parcels: [] }) };
    await runBusinessFacts(DOCS[0]!, reader);
    const w = (text: string, left: number, top: number) => ({ text, left, top, right: left + 30, bottom: top + 10 });
    await db.transaction((tx) => replacePageWords(tx, DOCS[0]!, [{ page: 1, width: 600, height: 800, unit: "pt", rotation: 0, words: [w("45.000,00", 300, 50), w("Traktor", 10, 50)] }]));
    await runBusinessFacts(DOCS[0]!, reader);
    expect(seen).toEqual([REGISTER, "Traktor   45.000,00"]);
  });

  it("reads a passage in halves when its answer does not fit, and takes a repeating answer for what it is", async () => {
    const numbers = Array.from({ length: 50 }, (_, i) => String(i + 101));
    await db.execute(sql`UPDATE documents SET extracted_text = ${numbers.map((n) => `Flurstück ${n} Ackerland`).join("\n")} WHERE id = ${DOCS[1]!}`);
    const row = (flurstueck: string) => ({ gemarkung: null, flur: null, flurstueck, area: null, area_unit: null, usage: null });
    const rows = (text: string) => [...text.matchAll(/Flurstück (\d+)/g)].map((m) => row(m[1]!));
    const full = await runBusinessFacts(DOCS[1]!, { read: async (_, text) => ({ parcels: rows(text).slice(0, 36) }) });
    expect(full!.parcels.map((p) => p.flurstueck)).toEqual(numbers);
    expect(full!.cut).toBe(false);
    const cutOff = await runBusinessFacts(DOCS[1]!, { read: async (_, text) => {
      if (rows(text).length > 20) throw new AnswerCutOffError("too long");
      return { parcels: rows(text) };
    } });
    expect(cutOff!.parcels.map((p) => p.flurstueck)).toEqual(numbers);
    expect(cutOff!.cut).toBe(false);
    expect((await runBusinessFacts(DOCS[1]!, { read: async () => ({ parcels: Array(36).fill(row("101")) }) }))!.cut).toBe(false);
  });

  it("asks for no longer an answer than the llm-service allows", async () => {
    const service = readFileSync("llm-service/main.py", "utf8");
    const allowed = Number(/class JsonPromptRequest[\s\S]*?max_tokens: int = Field\([^)]*le=(\d+)/.exec(service)![1]);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    try {
      await modelBusinessReader.read("anlagenverzeichnis", "x");
      const sent = fetch.mock.calls.flatMap(([url, init]) => (String(url).endsWith("/json-prompt") ? [JSON.parse(String(init!.body))] : []));
      expect(sent).toHaveLength(1);
      expect(sent[0].max_tokens).toBeLessThanOrEqual(allowed);
      fetch.mockImplementation(async () => new Response('{"detail":"llm output cut off at max_tokens=4096, JSON incomplete"}', { status: 422 }));
      await expect(modelBusinessReader.read("anlagenverzeichnis", "x")).rejects.toBeInstanceOf(AnswerCutOffError);
    } finally {
      fetch.mockRestore();
    }
  });

  it("names documents whose reading failed, and calls none too long by an older reading", async () => {
    await runBusinessFacts(DOCS[1]!, model);
    const setCut = (version: number) => db.execute(sql`UPDATE document_business_reading SET facts = facts || ${JSON.stringify({ cut: true, version })}::jsonb WHERE document_id = ${DOCS[1]!}`);
    await setCut(FACTS_VERSION);
    expect((await getBusinessProposals({})).notes.join(" ")).toMatch(/Zu lang.*Grundbuch/);
    await setCut(1);
    expect((await getBusinessProposals({})).notes).toEqual([]);
    await readBusinessDocuments();
    await db.execute(sql`UPDATE document_scan_queue SET status = 'failed' WHERE service = 'business_facts' AND document_id = ${DOCS[1]!}`);
    expect((await getBusinessProposals({})).notes.join(" ")).toMatch(/Konnte nicht gelesen werden: „Grundbuch“/);
    await readBusinessDocuments();
    expect((await getBusinessProposals({})).notes).toEqual([]);
  });

  it("links a parcel to the land the user entered by hand instead of entering it twice", async () => {
    await db.execute(sql`UPDATE documents SET extracted_text = ${"Anlagenverzeichnis Gemarkung Musterfeld Flurstück 7 04/13 20.000,00 Flurstück 8 04/13 1.500,00"} WHERE id = ${DOCS[0]!}`);
    const parcels = [["7", "20.000,00"], ["8", "1.500,00"]].map(([flurstueck, value]) => ({ gemarkung: "Musterfeld", flur: null, flurstueck, area: null, area_unit: null, usage: null, value, acquired_on: "04/13" }));
    await runBusinessFacts(DOCS[0]!, { read: async () => ({ assets: [], parcels }) });
    const [farm] = await db.insert(financeBusiness).values({ owner_user_id: USER, name: "Hof", kind: "landwirtschaft", tax_section: "anlage-l" }).returning();
    const [land] = await db.insert(financeBusinessAsset).values({ business_id: farm!.id, name: "Acker am Bach", kind: "flaeche", acquisition_date: "2013-04-15", acquisition_cost: "20000.00", afa_rate_pct: "0" }).returning();
    const found = (await getBusinessProposals({ business: farm!.id })).parcels;
    await takeBusinessProposals({ business_id: farm!.id, assets: [], parcels: found.map((p) => ({ key: p.key })) });
    const assets = await db.select().from(financeBusinessAsset).where(inArray(financeBusinessAsset.business_id, [farm!.id]));
    expect(assets.map((a) => a.name).sort()).toEqual(["Acker am Bach", "Grund und Boden Musterfeld, Flst. 8"]);
    const rows = await db.select().from(financeBusinessParcel).where(inArray(financeBusinessParcel.business_id, [farm!.id]));
    expect(rows.find((r) => r.flurstueck === "7")!.asset_id).toBe(land!.id);
  });

  it("remembers what is turned down and keeps to the user's own farms and rights", async () => {
    for (const id of DOCS) await runBusinessFacts(id, model);
    const [p] = (await getBusinessProposals({})).parcels;
    await dismissBusinessProposal({ kind: "parcel", key: p!.key });
    expect((await getBusinessProposals({})).parcels).toEqual([]);
    auth(OTHER);
    const theirs = await getBusinessProposals({});
    expect(theirs.assets).toEqual([]);
    const made = await takeBusinessProposals({ business_id: null, name: "Hof Anders", assets: [], parcels: theirs.parcels.map((x) => ({ key: x.key })) });
    auth();
    await expect(getBusinessProposals({ business: made.business_id })).rejects.toThrow(/nicht gefunden/);
    auth(USER, ALL.filter((x) => x !== "finance.accounts.manage"));
    await expect(takeBusinessProposals({ business_id: null, name: "Hof", assets: [], parcels: [] })).rejects.toThrow();
  });
});
