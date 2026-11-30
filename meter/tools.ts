/**
 * The meters' write tool that the MCP endpoint and the in-app assistant
 * share (documentation/plans/haus-anlagen.md, "Tools (second set)"):
 * `create_meter` sets up a measuring point — a counter, or a level such as
 * the water hardness after the softener — with the same checks and the same
 * household visibility as the app's form, linked to a system of the house
 * when one is named. See `lib/tool-kit.ts` for plan/apply.
 */

import {
  ToolInputError,
  decimal,
  deNumber,
  integer,
  needPermissions,
  optionalRef,
  required,
  text,
  type SharedWriteTool,
} from "../lib/tool-kit";
import type { MeterKind, MeterType } from "../db/schema";
import { systemRef } from "../home/tools";
import { METER_KINDS, METER_TYPES, createMeter, listMeters, meterStamp } from "./meter.service";

const fold = (s: string) => s.toLocaleLowerCase("de-DE").trim();

function rangeText(min: number | null, max: number | null, unit: string): string {
  if (min !== null && max !== null) return `${deNumber(min)}–${deNumber(max)} ${unit}`;
  if (min !== null) return `ab ${deNumber(min)} ${unit}`;
  if (max !== null) return `bis ${deNumber(max)} ${unit}`;
  return "";
}

export const createMeterTool: SharedWriteTool = {
  name: "create_meter",
  title: "Neuer Messpunkt",
  description:
    "Creates a meter: kind \"counter\" for a value that only grows (electricity, water), \"level\" for a maintenance value that moves around a target (water hardness, system pressure) and never counts as consumption. A level may have target_min/target_max. system links it to a system of the house. It belongs to the user's household like a meter made in the app. Refused when a meter of that name exists.",
  summary: "Propose a new meter: kind counter (grows) or level (maintenance value such as water hardness, with optional target_min/target_max), unit, optionally linked to a house system.",
  scope: "meters:manage",
  permissions: ["module.meters", "meters.view", "meters.manage"],
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "e.g. \"Wasserhärte nach Enthärtung\"" },
      kind: { type: "string", enum: [...METER_KINDS] },
      unit: { type: "string", description: "e.g. \"°dH\", \"bar\", \"kWh\"" },
      system: { type: ["string", "integer"], description: "name or id of the house system it belongs to" },
      target_min: { type: "number", description: "only for a level" },
      target_max: { type: "number", description: "only for a level" },
      type: { type: "string", enum: [...METER_TYPES], description: "default other" },
      decimals: { type: "integer", minimum: 0, maximum: 3, description: "decimal places shown, default 1" },
      location: { type: "string" },
    },
    required: ["name", "kind", "unit"],
    additionalProperties: false,
  },
  async plan(caller, args) {
    const name = required(args, "name", 200);
    const kind = required(args, "kind", 10) as MeterKind;
    if (!METER_KINDS.includes(kind)) throw new ToolInputError(`kind must be one of ${METER_KINDS.join(", ")}.`);
    const unit = required(args, "unit", 20);
    const type = (text(args, "type", 40) ?? "other") as MeterType;
    if (!METER_TYPES.includes(type)) throw new ToolInputError(`type must be one of ${METER_TYPES.join(", ")}.`);
    const decimals = integer(args, "decimals");
    if (decimals !== undefined && (decimals < 0 || decimals > 3)) throw new ToolInputError("decimals must be 0 to 3.");
    const targetMin = decimal(args, "target_min") ?? null;
    const targetMax = decimal(args, "target_max") ?? null;
    if (kind === "counter" && (targetMin !== null || targetMax !== null)) {
      throw new ToolInputError("Only a level has a target range; a counter only grows.");
    }
    if (targetMin !== null && targetMax !== null && targetMin > targetMax) {
      throw new ToolInputError("target_min must not be above target_max.");
    }
    const location = text(args, "location", 500);
    const systemArg = optionalRef(args, "system");
    let system: { id: number; name: string } | null = null;
    if (systemArg !== undefined) {
      needPermissions(caller, ["module.home", "home.view"], "Linking a meter to a system");
      const s = await systemRef(caller, systemArg);
      system = { id: s.id, name: s.name };
    }
    const same = (await listMeters(caller.userId)).find((m) => fold(m.name) === fold(name));
    if (same) throw new ToolInputError(`„${same.name}“ exists already (id ${same.id}). Nothing was written.`);
    const range = rangeText(targetMin, targetMax, unit);
    const what = kind === "level" ? "Messpunkt" : "Zähler";
    return {
      summary: `${what} „${name}“ (${unit}${range ? `, Ziel ${range}` : ""}) anlegen${system ? `, verknüpft mit „${system.name}“` : ""}.`,
      input: {
        name,
        kind,
        unit,
        type,
        decimals: decimals ?? null,
        target_min: targetMin,
        target_max: targetMax,
        location: location ?? null,
        system_id: system?.id ?? null,
        system_name: system?.name ?? null,
      },
    };
  },
  async apply(caller, input) {
    const kind = input.kind as MeterKind;
    const name = String(input.name);
    const unit = String(input.unit);
    const { id } = await createMeter(caller.userId, {
      name,
      kind,
      type: input.type as MeterType,
      unit,
      decimals: (input.decimals as number | null) ?? undefined,
      targetMin: (input.target_min as number | null) ?? null,
      targetMax: (input.target_max as number | null) ?? null,
      homeSystemId: (input.system_id as number | null) ?? null,
      location: (input.location as string | null) ?? undefined,
      device: { installedAt: new Date().toISOString() },
      via: caller.via,
    });
    const stamp = await meterStamp(id);
    const what = kind === "level" ? "Messpunkt" : "Zähler";
    const system = input.system_name as string | null;
    return {
      text: `${what} „${name}“ (${unit}) angelegt${system ? `, verknüpft mit „${system}“` : ""}.`,
      data: {
        meterId: id,
        name,
        kind,
        unit,
        targetMin: input.target_min ?? null,
        targetMax: input.target_max ?? null,
        systemId: input.system_id ?? null,
      },
      route: `/zaehler/${id}`,
      change: { kind: "meter", targetId: id, previous: null, result: { updatedAt: stamp!.updatedAt, systemId: input.system_id ?? null } },
    };
  },
};

export const METER_SHARED_WRITE_TOOLS: readonly SharedWriteTool[] = [createMeterTool];
