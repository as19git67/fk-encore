/**
 * Lays the planned house down (demo/home.ts) through the house module's own
 * functions, as the energy writer does for the meters: same validation as
 * the endpoints, without their auth layer. Systems and parts are shared with
 * the household like any new one. Systems and parts are registered; guides,
 * items, notes and part links go with their system. The water hardness is a
 * `level` meter of the softener, registered as a meter, so the energy
 * remover takes it back with its readings.
 */

import { inArray } from "drizzle-orm";
import db from "../db/database";
import { homeParts, homeSystems } from "../db/schema";
import { createGuide, createItem, createNote, createSystem, setSystemParts } from "../home/systems.service";
import { createPart } from "../home/parts.service";
import { createMeter } from "../meter/meter.service";
import { addReading } from "../meter/readings.service";
import type { HomePlan } from "./home";
import { register } from "./registry";
import { DemoCancelled, type WriteHooks } from "./writer";

export interface WrittenHome {
  systems: number;
  parts: number;
  notes: number;
  readings: number;
}

export async function writeHome(runId: number, ownerId: number, plan: HomePlan, hooks: WriteHooks = {}): Promise<WrittenHome> {
  const partIds = new Map<string, number>();
  for (const p of plan.parts) {
    const { id } = await createPart(ownerId, {
      name: p.name,
      manufacturer: p.manufacturer,
      partNumber: p.partNumber,
      specification: p.specification,
      storageLocation: p.storageLocation,
      stock: p.stock,
    });
    await register(runId, "home_parts", [id]);
    partIds.set(p.key, id);
  }

  const systemIds: number[] = [];
  let notes = 0;
  for (const s of plan.systems) {
    if (hooks.cancelled && (await hooks.cancelled())) throw new DemoCancelled();
    const { id } = await createSystem(ownerId, {
      name: s.name,
      category: s.category,
      location: s.location,
      manufacturer: s.manufacturer,
      model: s.model,
      installedOn: s.installedOn,
      description: s.description,
    });
    // Registered right away: if a guide fails, removal still finds the system.
    await register(runId, "home_systems", [id]);
    systemIds.push(id);
    for (const g of s.guides) await createGuide(ownerId, id, g);
    const fitting = s.parts.map((key) => partIds.get(key)).filter((v): v is number => v !== undefined);
    if (fitting.length) await setSystemParts(ownerId, id, fitting);
    for (const item of s.items) {
      await createItem(ownerId, id, {
        label: item.label,
        location: item.location,
        attributes: item.attributes,
        partId: item.part ? (partIds.get(item.part) ?? null) : null,
      });
    }
    for (const n of s.notes) {
      await createNote(ownerId, id, n);
      notes += 1;
    }
    await hooks.progress?.(systemIds.length, plan.systems.length);
  }

  let readings = 0;
  for (const level of plan.levels) {
    const systemId = systemIds[level.system];
    if (systemId === undefined || level.readings.length === 0) continue;
    const { id } = await createMeter(ownerId, {
      name: level.name,
      type: "other",
      kind: "level",
      unit: level.unit,
      decimals: level.decimals,
      targetMin: level.targetMin,
      targetMax: level.targetMax,
      homeSystemId: systemId,
      device: { installedAt: level.readings[0]!.takenAt },
    });
    await register(runId, "meters", [id]);
    for (const r of level.readings) {
      await addReading(ownerId, id, { value: r.value, takenAt: r.takenAt });
      readings += 1;
    }
  }
  return { systems: systemIds.length, parts: partIds.size, notes, readings };
}

export async function removeHome(ids: { systems: number[]; parts: number[] }): Promise<void> {
  if (ids.systems.length) await db.delete(homeSystems).where(inArray(homeSystems.id, ids.systems));
  if (ids.parts.length) await db.delete(homeParts).where(inArray(homeParts.id, ids.parts));
}
