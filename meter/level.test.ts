import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";

import db from "../db/database";
import { groupMembers, groups, meterAnomalies, users } from "../db/schema";
import {
  createMeter,
  getMeterDetail,
  listConsumptionMeters,
  listMeters,
  replaceDevice,
  updateMeter,
} from "./meter.service";
import { addReading, listReadings, updateReading } from "./readings.service";
import { getAdvancePaymentsReportForUser } from "./advance-payments.service";
import { runMeterAnomalyDetection } from "./anomalies.service";
import { getComparisonsReportForUser } from "./comparisons.service";
import { getEconomicsReportForUser } from "./economics.service";
import { getEquipmentReportForUser } from "./equipment.service";
import { getHeatingWeatherReportForUser } from "./heating-weather.service";
import { getEnergyReportForUser, getMeterReportForUser, loadAbsoluteReadingSeries } from "./reports.service";
import { getSeasonProfileForUser } from "./season-profile.service";
import { getConsumptionTrendsForUser } from "./trends.service";

// Haus › Anlagen, stage 4: a `level` meter (water hardness, system pressure)
// is a value series, never consumption. Every system and meter is invented.

const cleanupUserIds: number[] = [];
const cleanupGroupIds: number[] = [];

async function createUser(label: string): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({
      email: `meter-level-${label}-${Date.now()}-${Math.random()}@example.test`,
      name: `Tester ${label}`,
      password_hash: "x",
    })
    .returning({ id: users.id });
  cleanupUserIds.push(row.id);
  return row.id;
}

async function createHousehold(ownerId: number, memberIds: number[]): Promise<number> {
  const [row] = await db
    .insert(groups)
    .values({ slug: `meter-level-${Date.now()}-${Math.random()}`, name: "Familie", household: true })
    .returning({ id: groups.id });
  cleanupGroupIds.push(row.id);
  await db.insert(groupMembers).values({ group_id: row.id, user_id: ownerId, role: "owner" });
  for (const userId of memberIds) {
    await db.insert(groupMembers).values({ group_id: row.id, user_id: userId, role: "member" });
  }
  return row.id;
}

let owner: number;
let member: number;
let householdId: number;

beforeEach(async () => {
  vi.mocked(getAuthData).mockReturnValue({ userID: "0", permissions: [] });
  owner = await createUser("owner");
  member = await createUser("member");
  householdId = await createHousehold(owner, [member]);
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

/** A water hardness meter: type `water` on purpose, the worst case for any water filter. */
async function hardnessMeter(name: string, target: { targetMin?: number; targetMax?: number } = {}) {
  return await createMeter(owner, {
    name,
    type: "water",
    kind: "level",
    unit: "°dH",
    groupId: householdId,
    ...target,
    device: { installedAt: "2025-01-01T00:00:00Z" },
  });
}

describe("a level meter", () => {
  it("accepts falling values and marks readings outside its target range", async () => {
    const { id } = await hardnessMeter("Härte nach Enthärtung", { targetMin: 4, targetMax: 8 });
    await addReading(owner, id, { value: 6.5, takenAt: "2025-02-01T08:00:00Z" });
    await addReading(member, id, { value: 2.1, takenAt: "2025-03-01T08:00:00Z" });
    const { id: high } = await addReading(member, id, { value: 9.4, takenAt: "2025-04-01T08:00:00Z" });
    await updateReading(member, false, high, { value: 3.0, takenAt: "2025-04-01T08:00:00Z" });
    await addReading(owner, id, { value: -0.5, takenAt: "2025-05-01T08:00:00Z" });

    const { readings } = await listReadings(member, id);
    expect(readings.map((r) => [r.value, r.outsideTarget])).toEqual([
      [-0.5, true],
      [3, true],
      [2.1, true],
      [6.5, false],
    ]);
    const detail = await getMeterDetail(member, id);
    expect(detail).toMatchObject({ kind: "level", targetMin: 4, targetMax: 8, lastReadingValue: -0.5, lastReadingOutside: true });
  });

  it("has a target range only as a level, takes no role and keeps its one device", async () => {
    await expect(
      createMeter(owner, {
        name: "Wasser",
        type: "water",
        unit: "m³",
        targetMin: 1,
        device: { installedAt: "2025-01-01T00:00:00Z" },
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      createMeter(owner, {
        name: "Druck",
        type: "other",
        kind: "level",
        role: "water_main",
        unit: "bar",
        device: { installedAt: "2025-01-01T00:00:00Z" },
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(hardnessMeter("Härte", { targetMin: 8, targetMax: 4 })).rejects.toMatchObject({
      code: "invalid_argument",
    });

    const { id } = await createMeter(owner, {
      name: "Anlagendruck",
      type: "other",
      kind: "level",
      unit: "bar",
      targetMin: 1.2,
      device: { installedAt: "2025-01-01T00:00:00Z" },
    });
    await updateMeter(owner, id, { name: "Anlagendruck", type: "other", unit: "bar", targetMax: 2 });
    expect(await getMeterDetail(owner, id)).toMatchObject({ targetMin: 1.2, targetMax: 2 });
    await expect(
      replaceDevice(owner, id, { swapAt: "2025-06-01T00:00:00Z", finalValue: 1.5 }),
    ).rejects.toMatchObject({ code: "failed_precondition" });
  });

  it("appears in no report, evaluation or cost figure", async () => {
    const name = `Härte-${Math.random().toString(36).slice(2)}`;
    const { id: level } = await hardnessMeter(name, { targetMin: 4, targetMax: 8 });
    const { id: counter } = await createMeter(owner, {
      name: "Hauswasser",
      type: "water",
      role: "water_main",
      unit: "m³",
      groupId: householdId,
      device: { installedAt: "2025-01-01T00:00:00Z", startValue: 0 },
    });
    // Up, down, a big jump and a fall: as consumption this would be noise,
    // negative months and anomalies.
    const values = [6, 14, 2, 30, 1, 7, 5, 40, 3, 6, 4, 8, 2, 9];
    for (const [i, value] of values.entries()) {
      const month = String((i % 12) + 1).padStart(2, "0");
      const year = 2025 + Math.floor(i / 12);
      await addReading(owner, level, { value, takenAt: `${year}-${month}-01T08:00:00Z` });
      await addReading(owner, counter, { value: 10 * (i + 1), takenAt: `${year}-${month}-01T08:00:00Z` });
    }

    expect((await listMeters(member)).map((m) => m.id)).toEqual(expect.arrayContaining([level, counter]));
    expect((await listConsumptionMeters(member)).map((m) => m.id)).toEqual([counter]);
    await expect(getMeterReportForUser(member, level, "month", null, null)).rejects.toMatchObject({
      code: "failed_precondition",
    });
    await expect(loadAbsoluteReadingSeries(member, level)).rejects.toMatchObject({ code: "failed_precondition" });

    const reports: Record<string, unknown> = {
      energy: await getEnergyReportForUser(member, "month", null, null),
      trends: await getConsumptionTrendsForUser(member),
      economics: await getEconomicsReportForUser(member, "month", null, null),
      equipment: await getEquipmentReportForUser(member, "month", null, null),
      comparisons: await getComparisonsReportForUser(member, "month", null, null),
      seasonProfile: await getSeasonProfileForUser(member, null, null),
      heatingWeather: await getHeatingWeatherReportForUser(member, null, null),
      advancePayments: await getAdvancePaymentsReportForUser({ userId: member, permissions: [] }),
    };
    for (const [report, result] of Object.entries(reports)) {
      const text = JSON.stringify(result);
      expect(text.includes(name), `${report} names the level meter`).toBe(false);
      expect(new RegExp(`"meterId":${level}\\b`).test(text), `${report} carries the level meter`).toBe(false);
    }
    // The counter is there, so the reports did look at the household.
    expect(JSON.stringify(reports.trends)).toContain("Hauswasser");

    await runMeterAnomalyDetection(new Date("2026-03-01T00:00:00Z"));
    expect(await db.select().from(meterAnomalies).where(eq(meterAnomalies.meter_id, level))).toEqual([]);
  });
});

describe("consumption paths", () => {
  // The risky part of the level kind is a consumption path that forgets it.
  // So a new caller of the unfiltered meter list or visibility condition in
  // the meters module has to say here why it is not about consumption.
  const NOT_CONSUMPTION: Record<string, string> = {
    "meter.service.ts": "defines the lists and conditions",
    "meter.ts": "the meter list of the meters page shows every meter",
    "quick-entry.service.ts": "quick entry records readings, levels included",
    "anomalies.ts": "lists stored anomalies; the job only writes them for counters",
    "readings.service.ts": "records and lists readings of one meter",
    "readings-ocr.ts": "reads a reading from a photo",
    "reading-transactions.service.ts": "links a reading to a booking",
    "tools.ts": "create_meter checks a new name against every meter, levels included",
  };

  it("take their meters from the consumption list or condition", async () => {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const offenders: string[] = [];
    for (const file of await fs.readdir(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file in NOT_CONSUMPTION) continue;
      const source = await fs.readFile(path.join(dir, file), "utf8");
      if (/\b(listMeters|visibleMetersWhere|loadVisibleMeter)\(/.test(source)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
