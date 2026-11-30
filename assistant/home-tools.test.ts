/**
 * The house tools (Haus › Anlagen, stage 5): what the model reads of a
 * system, and what the three proposals put on the card and run. Services
 * are mocked; every system, part and meter here is invented.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("~encore/clients", async () => (await import("./clients.test-helper")).clients);

import { clients, resetClients } from "./clients.test-helper";
import { HAND_TOOLS } from "./catalog";
import { addHomeNote, adjustHomePartStock, guideText, recordMeterReading } from "./tools/home";
import { areasByKeywords } from "./router";
import type { ToolContext } from "./types";

const PERMS = ["module.assistant", "module.home", "home.view", "home.manage", "module.meters", "meters.view", "meters.read_entry"];
const ctx: ToolContext = { user: { userID: "711", permissions: PERMS }, today: "2026-10-15" };

function tool(name: string) {
  const t = HAND_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

const SOFTENER = {
  id: 22,
  name: "Enthärtungsanlage",
  category: "water",
  location: "Keller",
  manufacturer: "Beispielwerk",
  model: "Soft 3",
  installedOn: "2021-04-01",
  description: null,
  archived: false,
  guides: [
    { id: 1, title: "Salz nachfüllen", body: "> [!WARNING]\n> Nur Regeneriersalz verwenden.\n\n1. Deckel öffnen.\n![Foto](media:5)\n2. Salz bis zur Markierung einfüllen." },
    { id: 2, title: "Lange Anleitung", body: "x".repeat(20000) },
  ],
  items: [{ id: 3, label: "Bypass-Ventil", location: "am Zulauf", attributes: [{ key: "Gewinde", value: "1 Zoll" }], partId: null, partName: null }],
  notes: [{ id: 4, notedOn: "2026-09-30", body: "Salz nachgefüllt", authorName: "Tester" }],
  parts: [{ id: 41, name: "Regeneriersalz 25 kg", partNumber: null, storageLocation: "Keller", stock: 2 }],
  meters: [{ id: 31, name: "Härte nach Enthärtung", kind: "level", unit: "°dH", targetMin: 4, targetMax: 8, lastReadingValue: 9.1, lastReadingAt: "2026-10-01T08:00:00Z", lastReadingOutside: true }],
  documents: [{ documentId: 90, role: "manual", title: "Bedienungsanleitung", originalFilename: "anleitung.pdf", docDate: "2021-04-01" }],
};

beforeEach(() => resetClients());

describe("reading the house", () => {
  it("lists systems with where a search term was found, and links each to its page", async () => {
    clients.home.listHomeSystems.mockResolvedValue({
      systems: [{ id: 22, name: "Enthärtungsanlage", category: "water", location: "Keller", manufacturer: null, model: null, guideCount: 1, itemCount: 1, noteCount: 3, lastNoteOn: "2026-09-30", matches: ["Anleitung: Salz nachfüllen"] }],
    });
    const out = await tool("list_home_systems").run({ q: "Salz" }, ctx);
    expect(clients.home.listHomeSystems).toHaveBeenCalledWith({ q: "Salz", category: undefined, archived: false });
    expect(out.text).toContain("22 | Enthärtungsanlage | water | Keller");
    expect(out.text).toContain("Anleitung: Salz nachfüllen");
    expect(out.block).toMatchObject({ kind: "home_systems", route: "/haus/anlagen", rows: [{ id: 22, route: "/haus/anlagen/22" }] });
  });

  it("says so when nothing is recorded, without inventing systems", async () => {
    clients.home.listHomeSystems.mockResolvedValue({ systems: [] });
    const out = await tool("list_home_systems").run({}, ctx);
    expect(out.text).toContain("never name systems a house usually has");
  });

  it("reads a system with its guides as text, items, parts, notes, meters and documents", async () => {
    clients.home.getHomeSystem.mockResolvedValue(SOFTENER);
    const out = await tool("home_system_detail").run({ system_id: 22 }, ctx);
    expect(out.text).toContain("System 22: Enthärtungsanlage (water)");
    expect(out.text).toContain("## Salz nachfüllen\n> [!WARNING]\n> Nur Regeneriersalz verwenden.");
    expect(out.text).not.toContain("media:5");
    expect(out.text).toContain("… (gekürzt)");
    expect(out.text).toContain("3 | Bypass-Ventil | am Zulauf | Gewinde: 1 Zoll");
    expect(out.text).toContain("41 | Regeneriersalz 25 kg | - | Keller | 2");
    expect(out.text).toContain("31 | Härte nach Enthärtung | level | 9.1 °dH | 2026-10-01 | 4–8 °dH | yes");
    expect(out.text).toContain("90 | manual | Bedienungsanleitung");
  });

  it("leaves the meters out when the user may not see them", async () => {
    clients.home.getHomeSystem.mockResolvedValue({ ...SOFTENER, meters: null, documents: null });
    const out = await tool("home_system_detail").run({ system_id: 22 }, ctx);
    expect(out.text).not.toContain("meter_id");
    expect(out.text).not.toContain("document_id");
  });

  it("finds spare parts, and lists the ones that ran out", async () => {
    clients.home.listHomeParts.mockResolvedValue({
      parts: [{ id: 41, name: "Luftfilter G4", manufacturer: null, partNumber: "LF-04", specification: null, storageLocation: "Keller, Regal 2", stock: 0, systems: [{ id: 23, name: "Lüftungsanlage" }] }],
    });
    const out = await tool("find_home_part").run({ empty: true }, ctx);
    expect(clients.home.listHomeParts).toHaveBeenCalledWith({ q: undefined, empty: true, systemId: undefined });
    expect(out.text).toContain("41 | Luftfilter G4 | - | LF-04 | - | Keller, Regal 2 | 0 | Lüftungsanlage");
    expect(out.block).toMatchObject({ kind: "home_parts", route: "/haus/ersatzteile?empty=true" });
  });

  it("drops images from a guide and cuts a long one", () => {
    expect(guideText("a ![x](media:1) b\n\n\n\nc", 100)).toBe("a  b\n\nc");
    expect(guideText("abcdef", 3)).toBe("abc … (gekürzt)");
  });
});

describe("dictating at a system", () => {
  it("proposes a note on the system by its name, today unless told otherwise, never in the future", async () => {
    clients.home.getHomeSystem.mockResolvedValue(SOFTENER);
    const prepared = await addHomeNote.prepare({ system_id: 22, body: "Salz nachgefüllt" }, ctx);
    expect(prepared.summary).toBe("Notiz an „Enthärtungsanlage“ vom 15.10.2026: „Salz nachgefüllt“");
    expect(prepared.arguments).toMatchObject({ system_id: 22, noted_on: "2026-10-15" });
    await expect(addHomeNote.prepare({ system_id: 22, body: "x", noted_on: "2026-10-16" }, ctx)).rejects.toThrow("future");

    await addHomeNote.execute(prepared.arguments, ctx);
    expect(clients.home.createHomeNote).toHaveBeenCalledWith({ id: 22, body: "Salz nachgefüllt", notedOn: "2026-10-15" });
  });

  it("proposes a reading in the meter's unit and tells the model when it lies outside the target", async () => {
    clients.meter.getMeter.mockResolvedValue({ id: 31, name: "Härte nach Enthärtung", unit: "°dH", kind: "level", decimals: 1, targetMin: 4, targetMax: 8 });
    const inside = await recordMeterReading.prepare({ meter_id: 31, value: 6.5, taken_at: "2026-10-14" }, ctx);
    expect(inside.summary).toBe("Messwert 6,5 °dH für „Härte nach Enthärtung“ am 14.10.2026 erfassen");
    expect(inside.note).toBeUndefined();
    const outside = await recordMeterReading.prepare({ meter_id: 31, value: 9.4 }, ctx);
    expect(outside.note).toContain("outside the target range 4–8 °dH");
    await expect(recordMeterReading.prepare({ meter_id: 31, value: "viel" }, ctx)).rejects.toThrow("number");

    await recordMeterReading.execute(inside.arguments, ctx);
    expect(clients.meter.addReading).toHaveBeenCalledWith({ id: 31, value: 6.5, takenAt: "2026-10-14T12:00:00.000Z", notes: undefined });
  });

  it("proposes taking a part out of stock, and refuses more than there is or an uncounted part", async () => {
    clients.home.getHomePart.mockResolvedValue({ id: 41, name: "Luftfilter G4", stock: 1, storageLocation: "Keller" });
    const prepared = await adjustHomePartStock.prepare({ part_id: 41, delta: -1 }, ctx);
    expect(prepared.summary).toBe("1 × „Luftfilter G4“ entnehmen (Bestand 1 → 0)");
    expect(prepared.note).toContain("None will be left");
    await expect(adjustHomePartStock.prepare({ part_id: 41, delta: -2 }, ctx)).rejects.toThrow("only 1");
    await expect(adjustHomePartStock.prepare({ part_id: 41, delta: 0 }, ctx)).rejects.toThrow("other than 0");
    clients.home.getHomePart.mockResolvedValue({ id: 41, name: "Luftfilter G4", stock: null, storageLocation: null });
    await expect(adjustHomePartStock.prepare({ part_id: 41, delta: 1 }, ctx)).rejects.toThrow("not counted");

    clients.home.adjustHomePartStock.mockResolvedValue({ stock: 0 });
    const done = await adjustHomePartStock.execute(prepared.arguments, ctx);
    expect(clients.home.adjustHomePartStock).toHaveBeenCalledWith({ id: 41, delta: -1 });
    expect(done.summary).toBe("Bestand von „Luftfilter G4“ ist jetzt 0");
  });
});

describe("routing to the house", () => {
  it("knows the house words, but not a company that merely has 'Haus' in its name", () => {
    expect(areasByKeywords("Wie entkalke ich den Perlator in der Küche?")).toEqual(["home"]);
    expect(areasByKeywords("Welche Ersatzteile sind aufgebraucht?")).toEqual(["home"]);
    expect(areasByKeywords("Was steht in der Anleitung der Enthärtung?")).toContain("home");
    expect(areasByKeywords("Was haben wir im Haus alles installiert?")).toEqual(["home"]);
    expect(areasByKeywords("Was habe ich an die Musterfirma Haustechnik gezahlt?")).not.toContain("home");
  });
});
