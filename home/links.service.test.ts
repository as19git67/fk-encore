import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq } from "drizzle-orm";

import db from "../db/database";
import { documents, groupMembers, groups, homeSystemDocuments, users } from "../db/schema";
import { createMeter, updateMeter } from "../meter/meter.service";
import { addReading } from "../meter/readings.service";
import { createSystem, deleteSystem, getSystemDetail, setSystemDocuments } from "./systems.service";

// Every system, meter and document here is invented.

const cleanupUserIds: number[] = [];
const cleanupGroupIds: number[] = [];

async function createUser(label: string): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({
      email: `home-links-${label}-${Date.now()}-${Math.random()}@example.test`,
      name: `Tester ${label}`,
      password_hash: "x",
    })
    .returning({ id: users.id });
  cleanupUserIds.push(row.id);
  return row.id;
}

async function createGroup(ownerId: number, memberIds: number[]): Promise<number> {
  const [row] = await db
    .insert(groups)
    .values({ slug: `home-links-${Date.now()}-${Math.random()}`, name: "Familie" })
    .returning({ id: groups.id });
  cleanupGroupIds.push(row.id);
  await db.insert(groupMembers).values({ group_id: row.id, user_id: ownerId, role: "owner" });
  for (const userId of memberIds) {
    await db.insert(groupMembers).values({ group_id: row.id, user_id: userId, role: "member" });
  }
  return row.id;
}

let seq = 0;
async function createDocument(userId: number, title: string, opts: { groupId?: number; docDate?: string } = {}) {
  seq += 1;
  const [row] = await db
    .insert(documents)
    .values({
      user_id: userId,
      sha256: `home-links-${Date.now()}-${seq}-${Math.random()}`,
      original_filename: `beleg-${seq}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1000,
      disk_path: `/tmp/home-links-${seq}.pdf`,
      status: "ready",
      title,
      doc_date: opts.docDate ?? "2025-06-01",
      visibility: opts.groupId ? "group" : "private",
      group_id: opts.groupId ?? null,
    })
    .returning({ id: documents.id });
  return row.id;
}

const BOTH = { meters: true, documents: true };

let owner: number;
let member: number;
let outsider: number;
let groupId: number;

beforeEach(async () => {
  vi.mocked(getAuthData).mockReturnValue({ userID: "0", permissions: [] });
  owner = await createUser("owner");
  member = await createUser("member");
  outsider = await createUser("outsider");
  groupId = await createGroup(owner, [member]);
});

afterEach(async () => {
  for (const id of cleanupUserIds.splice(0)) {
    await db.delete(users).where(eq(users.id, id));
  }
  for (const id of cleanupGroupIds.splice(0)) {
    await db.delete(groups).where(eq(groups.id, id));
  }
  vi.restoreAllMocks();
});

describe("meters of a system", () => {
  it("shows the meters the caller sees with the last value, and only to who may read meters", async () => {
    const { id: system } = await createSystem(owner, { name: "Enthärtung", category: "water", groupId });
    const { id: hardness } = await createMeter(owner, {
      name: "Härte nach Enthärtung",
      type: "water",
      kind: "level",
      unit: "°dH",
      targetMin: 4,
      targetMax: 8,
      groupId,
      homeSystemId: system,
      device: { installedAt: "2025-01-01T00:00:00Z" },
    });
    await addReading(member, hardness, { value: 9.1, takenAt: "2025-03-01T08:00:00Z" });
    const { id: privateMeter } = await createMeter(owner, {
      name: "Salzverbrauch",
      type: "other",
      unit: "kg",
      groupId: null,
      homeSystemId: system,
      device: { installedAt: "2025-01-01T00:00:00Z" },
    });

    const forMember = await getSystemDetail(member, system, BOTH);
    expect(forMember.meters).toEqual([
      expect.objectContaining({
        id: hardness,
        kind: "level",
        unit: "°dH",
        lastReadingValue: 9.1,
        lastReadingOutside: true,
      }),
    ]);
    expect((await getSystemDetail(owner, system, BOTH)).meters?.map((m) => m.id).sort()).toEqual(
      [hardness, privateMeter].sort(),
    );
    expect((await getSystemDetail(member, system)).meters).toBeNull();

    await updateMeter(owner, hardness, { name: "Härte", type: "water", unit: "°dH", homeSystemId: null });
    expect((await getSystemDetail(member, system, BOTH)).meters).toEqual([]);
  });

  it("links a meter only to a system the caller sees, and a deleted system lets go", async () => {
    const { id: hidden } = await createSystem(outsider, { name: "Fremde Pumpe", category: "garden" });
    await expect(
      createMeter(member, {
        name: "Druck",
        type: "other",
        kind: "level",
        unit: "bar",
        homeSystemId: hidden,
        device: { installedAt: "2025-01-01T00:00:00Z" },
      }),
    ).rejects.toMatchObject({ code: "not_found" });

    const { id: system } = await createSystem(owner, { name: "Heizung", category: "heating", groupId });
    const { id: pressure } = await createMeter(member, {
      name: "Anlagendruck",
      type: "other",
      kind: "level",
      unit: "bar",
      groupId,
      homeSystemId: system,
      device: { installedAt: "2025-01-01T00:00:00Z" },
    });
    await deleteSystem(owner, system);
    const { id: other } = await createSystem(owner, { name: "Heizung neu", category: "heating", groupId });
    expect((await getSystemDetail(owner, other, BOTH)).meters).toEqual([]);
    const { listMeters } = await import("../meter/meter.service");
    expect((await listMeters(member)).find((m) => m.id === pressure)?.homeSystemId).toBeNull();
  });
});

describe("documents of a system", () => {
  it("links documents the caller sees, manuals first, and keeps links to documents they cannot see", async () => {
    const { id: system } = await createSystem(owner, { name: "Lüftung", category: "ventilation", groupId });
    const manual = await createDocument(owner, "Bedienungsanleitung", { groupId, docDate: "2020-01-01" });
    const invoice = await createDocument(member, "Rechnung Einbau", { groupId, docDate: "2024-05-01" });
    const privateReport = await createDocument(owner, "Wartungsbericht privat", { docDate: "2025-01-01" });
    const foreign = await createDocument(outsider, "Fremdes Dokument");

    await setSystemDocuments(owner, system, [
      { documentId: invoice, role: "invoice" },
      { documentId: manual, role: "manual" },
      { documentId: privateReport, role: "service_report" },
    ]);
    expect((await getSystemDetail(owner, system, BOTH)).documents?.map((d) => [d.title, d.role])).toEqual([
      ["Bedienungsanleitung", "manual"],
      ["Rechnung Einbau", "invoice"],
      ["Wartungsbericht privat", "service_report"],
    ]);
    expect((await getSystemDetail(member, system, BOTH)).documents?.map((d) => d.documentId)).toEqual([manual, invoice]);
    expect((await getSystemDetail(member, system, { meters: true })).documents).toBeNull();

    // The member changes the links: the owner's private report stays.
    await setSystemDocuments(member, system, [{ documentId: manual, role: "other" }]);
    expect((await getSystemDetail(owner, system, BOTH)).documents?.map((d) => [d.title, d.role])).toEqual([
      ["Wartungsbericht privat", "service_report"],
      ["Bedienungsanleitung", "other"],
    ]);

    await expect(setSystemDocuments(member, system, [{ documentId: foreign }])).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(setSystemDocuments(outsider, system, [])).rejects.toMatchObject({ code: "not_found" });
    await expect(
      setSystemDocuments(owner, system, [{ documentId: manual, role: "receipt" as never }]),
    ).rejects.toMatchObject({ code: "invalid_argument" });

    await db.delete(documents).where(eq(documents.id, manual));
    expect(await db.select().from(homeSystemDocuments).where(eq(homeSystemDocuments.document_id, manual))).toEqual([]);
  });
});
