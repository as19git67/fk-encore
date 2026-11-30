/**
 * Utility meters module — business logic (Issue #792).
 *
 * Domain model: a `meters` row is the logical metering point; the physical
 * device installed there for a period lives in `meter_devices`. When a
 * device is swapped, the new one starts at 0 (or any value), so the
 * user-facing "absolute total" of a metering point is the sum of per-device
 * consumption and is monotonic across swaps:
 *
 *   total = Σ over devices of ((end_value ?? latest reading ?? start_value) - start_value)
 *
 * Visibility follows the documents module: a meter is visible to its owner
 * and, when `group_id` is set, to every member of that group. Structural
 * changes (edit, delete, devices, API keys) are for the owner and the owners
 * of that group; see household.service.ts (#1647).
 */

import { collectionScopeCondition } from "../collections/scope";
import { and, asc, count, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { APIError } from "encore.dev/api";
import db from "../db/database";
import { dbAll } from "../db/adapter";
import {
  groupMembers,
  groups,
  homeSystems,
  meterDevices,
  meterReadings,
  meters,
  users,
  type MeterKind,
  type MeterRole,
  type MeterType,
} from "../db/schema";
import { loadHouseholdGroup, loadOwnedGroupIds, loadUserGroupIds, mayManageShared } from "../lib/household";

export const METER_TYPES: readonly MeterType[] = [
  "electricity",
  "water",
  "gas",
  "operating_hours",
  "other",
];
/**
 * `counter` only grows; `level` is a maintenance value that moves around a
 * target (water hardness, system pressure) and is in no consumption figure.
 */
export const METER_KINDS: readonly MeterKind[] = ["counter", "level"];
/** Roles a water meter can take; the rest belong to the electricity picture. */
export const WATER_METER_ROLES: readonly MeterRole[] = ["water_main", "water_garden"];
export const METER_ROLES: readonly MeterRole[] = [
  "grid_import",
  "grid_export",
  "pv_production",
  "heat_pump_total",
  "heat_heating_total",
  "heat_heating_pv",
  "hot_water_total",
  "hot_water_pv",
  "ev_charger_total",
  "ev_charger_pv",
  "compressor_hours",
  "water_main",
  "water_garden",
];

export interface DeviceState {
  startValue: number;
  endValue: number | null;
  /** Latest reading value on this device, if any. */
  latestValue: number | null;
}

/**
 * Absolute total of a metering point across device swaps. Pure function so
 * the arithmetic is unit-testable without a database.
 */
export function computeAbsoluteTotal(devices: DeviceState[]): number {
  let total = 0;
  for (const d of devices) {
    const current = d.endValue ?? d.latestValue ?? d.startValue;
    total += current - d.startValue;
  }
  return total;
}

export interface DeviceOffset {
  /** Consumption of every device installed before this one. */
  baseOffset: number;
  startValue: number;
  serial: string | null;
}

/**
 * Per-device base offset for the absolute (monotonic) series of a metering
 * point. A closed device counts with its `end_value`; a device that was
 * closed without one counts with its latest reading — the schema promises
 * `end_value ?? latest reading`, and a swap entered by hand without an end
 * value must not reset the absolute total to zero.
 */
export function buildDeviceOffsets(
  devices: Array<{
    id: number;
    start_value: string;
    end_value: string | null;
    removed_at: string | null;
    serial_number: string | null;
  }>,
  latestValueByDevice: Map<number, number>,
): Map<number, DeviceOffset> {
  const map = new Map<number, DeviceOffset>();
  let running = 0;
  for (const device of devices) {
    const startValue = parseFloat(device.start_value);
    map.set(device.id, { baseOffset: running, startValue, serial: device.serial_number });
    if (device.removed_at === null) continue;
    const endValue =
      device.end_value !== null ? parseFloat(device.end_value) : latestValueByDevice.get(device.id);
    if (endValue !== undefined && Number.isFinite(endValue)) running += endValue - startValue;
  }
  return map;
}

/** Devices of a metering point in installation order plus their base offsets. */
export async function loadDeviceOffsets(
  meterId: number,
): Promise<{ devices: Array<typeof meterDevices.$inferSelect>; offsets: Map<number, DeviceOffset> }> {
  const devices = await dbAll<typeof meterDevices.$inferSelect>(
    db
      .select()
      .from(meterDevices)
      .where(eq(meterDevices.meter_id, meterId))
      .orderBy(asc(meterDevices.installed_at), asc(meterDevices.id)),
  );
  const latest = new Map<number, number>();
  const needLatest = devices.filter((d) => d.removed_at !== null && d.end_value === null);
  if (needLatest.length > 0) {
    const rows = await dbAll<{ device_id: number; value: string }>(
      db
        .select({ device_id: meterReadings.device_id, value: meterReadings.value })
        .from(meterReadings)
        .where(inArray(meterReadings.device_id, needLatest.map((d) => d.id)))
        .orderBy(desc(meterReadings.taken_at), desc(meterReadings.id)),
    );
    for (const row of rows) {
      if (!latest.has(row.device_id)) latest.set(row.device_id, parseFloat(row.value));
    }
  }
  return { devices, offsets: buildDeviceOffsets(devices, latest) };
}

// Group membership is the household's question, shared with home/.
export { loadOwnedGroupIds, loadUserGroupIds } from "../lib/household";

/**
 * May `userId` change the meter itself — master data, sharing, devices, API
 * keys, deletion? Its owner and the owners of its group may; other members
 * read it, enter readings and work through anomalies (#1647).
 */
export function mayManageMeter(
  userId: number,
  meter: { owner_user_id: number; group_id: number | null },
  ownedGroupIds: number[],
): boolean {
  return mayManageShared(userId, meter, ownedGroupIds);
}

/** Drizzle WHERE fragment selecting every meter visible to `userId`. */
export function visibleMetersWhere(userId: number, groupIds: number[]): SQL {
  const ownerMatch = eq(meters.owner_user_id, userId);
  if (groupIds.length === 0) return ownerMatch;
  return or(ownerMatch, inArray(meters.group_id, groupIds))!;
}

/** The meters whose readings are consumption: every meter but a `level`. */
export const countingMetersWhere: SQL = eq(meters.kind, "counter");

/**
 * Every visible meter whose readings are consumption. Every consumption
 * query (reports, economics, anomalies, trends, costs) takes its meters from
 * here or from `listConsumptionMeters`, so a water hardness never turns up
 * as consumption (Haus › Anlagen, stage 4).
 */
export function consumptionMetersWhere(userId: number, groupIds: number[]): SQL {
  return and(visibleMetersWhere(userId, groupIds), countingMetersWhere)!;
}

/** Is a reading outside the meter's target range? `false` without one. */
export function outsideTarget(value: number, targetMin: number | null, targetMax: number | null): boolean {
  if (targetMin !== null && value < targetMin) return true;
  if (targetMax !== null && value > targetMax) return true;
  return false;
}

/** The kind of a meter, for paths that hold only its id (ingest). */
export async function meterKindOf(meterId: number): Promise<MeterKind> {
  const [row] = await dbAll<{ kind: MeterKind }>(
    db.select({ kind: meters.kind }).from(meters).where(eq(meters.id, meterId)),
  );
  return row?.kind ?? "counter";
}

function numberOrNull(value: string | null): number | null {
  return value === null ? null : parseFloat(value);
}

export interface MeterListItem {
  id: number;
  name: string;
  type: MeterType;
  role: MeterRole | null;
  unit: string;
  location: string | null;
  notes: string | null;
  decimals: number;
  kind: MeterKind;
  /** Target range of a `level` meter; null for counters and open ends. */
  targetMin: number | null;
  targetMax: number | null;
  /** The house system the meter belongs to (Haus › Anlagen), if any. */
  homeSystemId: number | null;
  /** The latest reading lies outside the target range. */
  lastReadingOutside: boolean;
  groupId: number | null;
  /** Name of the group the meter is shared with, if any. */
  groupName: string | null;
  /** The meter is shared with a household group (#1647). */
  household: boolean;
  ownerUserId: number;
  ownerName: string;
  /** The caller may edit, delete, swap devices and manage API keys. */
  canManage: boolean;
  /** Serial number of the currently installed device, if one exists. */
  activeDeviceSerial: string | null;
  /** Latest reading on the active device. */
  lastReadingValue: number | null;
  lastReadingAt: string | null;
  /** Absolute, monotonic total across all devices of this metering point. */
  absoluteTotal: number;
}

/** All meters visible to the user, with active device + latest reading. */
export async function listMeters(
  userId: number,
  opts: { collectionId?: number; consumption?: boolean; homeSystemId?: number } = {},
): Promise<MeterListItem[]> {
  const groupIds = await loadUserGroupIds(userId);
  const ownedGroupIds = await loadOwnedGroupIds(userId);
  const conditions: SQL[] = [
    opts.consumption ? consumptionMetersWhere(userId, groupIds) : visibleMetersWhere(userId, groupIds),
  ];
  if (opts.homeSystemId !== undefined) conditions.push(eq(meters.home_system_id, opts.homeSystemId));
  const visible = and(...conditions)!;
  const meterRows = await dbAll<MeterWithSharing>(
    db
      .select(meterWithSharingColumns)
      .from(meters)
      .innerJoin(users, eq(users.id, meters.owner_user_id))
      .leftJoin(groups, eq(groups.id, meters.group_id))
      .where(
        opts.collectionId
          ? and(visible, collectionScopeCondition("meter", meters.id, opts.collectionId, userId))
          : visible,
      )
      .orderBy(meters.name),
  );
  if (meterRows.length === 0) return [];

  const meterIds = meterRows.map((m) => m.id);
  const deviceRows = await dbAll<typeof meterDevices.$inferSelect>(
    db
      .select()
      .from(meterDevices)
      .where(inArray(meterDevices.meter_id, meterIds)),
  );

  // Latest reading per device — one query, newest-first, first row per
  // device wins. Household-scale data, so no window functions needed yet.
  const deviceIds = deviceRows.map((d) => d.id);
  const latestByDevice = new Map<number, { value: number; taken_at: string }>();
  if (deviceIds.length > 0) {
    const readingRows = await dbAll<{ device_id: number; value: string; taken_at: string }>(
      db
        .select({
          device_id: meterReadings.device_id,
          value: meterReadings.value,
          taken_at: meterReadings.taken_at,
        })
        .from(meterReadings)
        .where(inArray(meterReadings.device_id, deviceIds))
        .orderBy(desc(meterReadings.taken_at)),
    );
    for (const r of readingRows) {
      if (!latestByDevice.has(r.device_id)) {
        latestByDevice.set(r.device_id, { value: parseFloat(r.value), taken_at: r.taken_at });
      }
    }
  }

  return meterRows.map((m) => {
    const devices = deviceRows.filter((d) => d.meter_id === m.id);
    const active = devices.find((d) => d.removed_at === null) ?? null;
    const activeLatest = active ? latestByDevice.get(active.id) ?? null : null;

    const absoluteTotal = computeAbsoluteTotal(
      devices.map((d) => ({
        startValue: parseFloat(d.start_value),
        endValue: d.end_value !== null ? parseFloat(d.end_value) : null,
        latestValue: latestByDevice.get(d.id)?.value ?? null,
      })),
    );

    return {
      id: m.id,
      name: m.name,
      type: m.type,
      role: m.role,
      unit: m.unit,
      location: m.location,
      notes: m.notes,
      decimals: m.decimals,
      ...kindFields(m, activeLatest?.value ?? null),
      ...sharingFields(userId, m, ownedGroupIds),
      activeDeviceSerial: active?.serial_number ?? null,
      lastReadingValue: activeLatest?.value ?? null,
      lastReadingAt: activeLatest?.taken_at ?? null,
      absoluteTotal,
    };
  });
}

/**
 * The visible meters whose readings are consumption — what every report,
 * evaluation and cost figure works on. A `level` meter is never in it.
 */
export async function listConsumptionMeters(userId: number): Promise<MeterListItem[]> {
  return await listMeters(userId, { consumption: true });
}

function kindFields(
  m: typeof meters.$inferSelect,
  latest: number | null,
): Pick<MeterListItem, "kind" | "targetMin" | "targetMax" | "homeSystemId" | "lastReadingOutside"> {
  const targetMin = numberOrNull(m.target_min);
  const targetMax = numberOrNull(m.target_max);
  return {
    kind: m.kind,
    targetMin,
    targetMax,
    homeSystemId: m.home_system_id,
    lastReadingOutside: latest !== null && m.kind === "level" && outsideTarget(latest, targetMin, targetMax),
  };
}

type MeterWithSharing = typeof meters.$inferSelect & {
  owner_name: string;
  group_name: string | null;
  group_household: boolean | null;
};

const meterWithSharingColumns = {
  id: meters.id,
  name: meters.name,
  type: meters.type,
  unit: meters.unit,
  location: meters.location,
  notes: meters.notes,
  photo_path: meters.photo_path,
  role: meters.role,
  decimals: meters.decimals,
  kind: meters.kind,
  target_min: meters.target_min,
  target_max: meters.target_max,
  home_system_id: meters.home_system_id,
  owner_user_id: meters.owner_user_id,
  group_id: meters.group_id,
  created_via: meters.created_via,
  created_at: meters.created_at,
  updated_at: meters.updated_at,
  owner_name: users.name,
  group_name: groups.name,
  group_household: groups.household,
};

function sharingFields(
  userId: number,
  m: MeterWithSharing,
  ownedGroupIds: number[],
): Pick<
  MeterListItem,
  "groupId" | "groupName" | "household" | "ownerUserId" | "ownerName" | "canManage"
> {
  return {
    groupId: m.group_id,
    groupName: m.group_name,
    household: m.group_household === true,
    ownerUserId: m.owner_user_id,
    ownerName: m.owner_name,
    canManage: mayManageMeter(userId, m, ownedGroupIds),
  };
}

// ── CRUD + device management (Etappe 2) ──────────────────────────────────────

export interface DeviceDto {
  id: number;
  serialNumber: string | null;
  installedAt: string;
  removedAt: string | null;
  startValue: number;
  endValue: number | null;
  notes: string | null;
  /** True for the currently installed device (removedAt === null). */
  active: boolean;
  readingCount: number;
  canDelete: boolean;
}

export interface MeterDetail extends MeterListItem {
  createdAt: string;
  updatedAt: string;
  photoPath: string | null;
  /** The MCP client that created it; null = the app. */
  createdVia: string | null;
  /** Full device history, newest installation first. */
  devices: DeviceDto[];
}

export interface InitialDeviceInput {
  serialNumber?: string;
  /** ISO timestamp the device was installed. */
  installedAt: string;
  startValue?: number;
}

/** Target range and system link, shared by create and update. */
export interface MeterLevelInput {
  /** Only for `level` meters; null clears an end of the range. */
  targetMin?: number | null;
  targetMax?: number | null;
  /** The house system the meter belongs to; null removes the link. */
  homeSystemId?: number | null;
}

export interface CreateMeterInput extends MeterLevelInput {
  name: string;
  type: MeterType;
  /** Fixed at creation (default `counter`): a level never becomes consumption. */
  kind?: MeterKind;
  role?: MeterRole | null;
  unit: string;
  location?: string;
  notes?: string;
  decimals?: number;
  groupId?: number | null;
  device: InitialDeviceInput;
  /** The MCP client creating it; omitted for the app. */
  via?: string | null;
}

export interface UpdateMeterInput extends MeterLevelInput {
  name: string;
  type: MeterType;
  role?: MeterRole | null;
  unit: string;
  location?: string;
  notes?: string;
  decimals?: number;
  groupId?: number | null;
}

export interface ReplaceDeviceInput {
  /** Moment of the swap; becomes removedAt (old) and installedAt (new). */
  swapAt: string;
  /** Closing reading of the outgoing device. */
  finalValue: number;
  newSerialNumber?: string;
  newStartValue?: number;
}

export interface UpdateDeviceInput {
  serialNumber?: string | null;
  /** ISO timestamp the device was installed. */
  installedAt: string;
  startValue: number;
  removedAt?: string | null;
  endValue?: number | null;
  notes?: string | null;
}

/**
 * Load a meter the caller may see (owner or group member), else throw
 * `not_found` — deliberately masking existence for meters outside the
 * caller's scope. Used by both view and manage paths (manage additionally
 * needs the `meters.manage` permission, checked at the endpoint).
 */
export async function loadVisibleMeter(
  userId: number,
  meterId: number,
): Promise<typeof meters.$inferSelect> {
  const groupIds = await loadUserGroupIds(userId);
  const [row] = await dbAll<typeof meters.$inferSelect>(
    db
      .select()
      .from(meters)
      .where(and(eq(meters.id, meterId), visibleMetersWhere(userId, groupIds))),
  );
  if (!row) throw APIError.notFound("meter not found");
  return row;
}

/**
 * A visible meter whose readings are consumption. A `level` meter has no
 * consumption, so every consumption report refuses it instead of reading
 * a water hardness as litres.
 */
export async function loadConsumptionMeter(
  userId: number,
  meterId: number,
): Promise<typeof meters.$inferSelect> {
  const row = await loadVisibleMeter(userId, meterId);
  if (row.kind !== "counter") {
    throw APIError.failedPrecondition("a level meter has no consumption; its readings are a value series");
  }
  return row;
}

/**
 * Load a meter the caller may change (see `mayManageMeter`). A meter the
 * caller cannot see stays `not_found`; one they see but may not change is
 * `permission_denied`.
 */
export async function loadManageableMeter(
  userId: number,
  meterId: number,
): Promise<typeof meters.$inferSelect> {
  const row = await loadVisibleMeter(userId, meterId);
  if (!mayManageMeter(userId, row, await loadOwnedGroupIds(userId))) {
    throw APIError.permissionDenied(
      "only the meter's owner or an owner of its group can change it",
    );
  }
  return row;
}

function normalizeType(type: string): MeterType {
  if (!METER_TYPES.includes(type as MeterType)) {
    throw APIError.invalidArgument(
      `type must be one of: ${METER_TYPES.join(", ")}`,
    );
  }
  return type as MeterType;
}

function normalizeRole(role: MeterRole | null | undefined): MeterRole | null {
  if (role === undefined || role === null) return null;
  if (!METER_ROLES.includes(role)) {
    throw APIError.invalidArgument(
      `role must be one of: ${METER_ROLES.join(", ")}`,
    );
  }
  return role;
}

function normalizeKind(kind: MeterKind | undefined): MeterKind {
  if (kind === undefined) return "counter";
  if (!METER_KINDS.includes(kind)) {
    throw APIError.invalidArgument(`kind must be one of: ${METER_KINDS.join(", ")}`);
  }
  return kind;
}

function normalizeTarget(value: number | null | undefined, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || Math.abs(value) >= 1e11) {
    throw APIError.invalidArgument(`${field} must be a number`);
  }
  return value;
}

/** A level's target range; a counter has none. */
function normalizeTargets(
  kind: MeterKind,
  input: MeterLevelInput,
  existing?: { target_min: string | null; target_max: string | null },
): { target_min: string | null; target_max: string | null } {
  const min = "targetMin" in input ? normalizeTarget(input.targetMin, "targetMin") : numberOrNull(existing?.target_min ?? null);
  const max = "targetMax" in input ? normalizeTarget(input.targetMax, "targetMax") : numberOrNull(existing?.target_max ?? null);
  if (kind === "counter") {
    if (min !== null || max !== null) {
      throw APIError.invalidArgument("only a level meter has a target range");
    }
    return { target_min: null, target_max: null };
  }
  if (min !== null && max !== null && min > max) {
    throw APIError.invalidArgument("targetMin must not be above targetMax");
  }
  return { target_min: min?.toFixed(3) ?? null, target_max: max?.toFixed(3) ?? null };
}

/** A level is no part of the energy picture, so it takes no role. */
function roleForKind(kind: MeterKind, role: MeterRole | null): MeterRole | null {
  if (kind === "level" && role !== null) {
    throw APIError.invalidArgument("a level meter takes no role");
  }
  return role;
}

/** The house system must be one the caller sees (owner or a member of its group). */
async function assertSystemLinkable(userId: number, systemId: number | null | undefined): Promise<number | null> {
  if (systemId === undefined || systemId === null) return null;
  const groupIds = await loadUserGroupIds(userId);
  const visible = groupIds.length
    ? or(eq(homeSystems.owner_user_id, userId), inArray(homeSystems.group_id, groupIds))!
    : eq(homeSystems.owner_user_id, userId);
  const [row] = await dbAll<{ id: number }>(
    db.select({ id: homeSystems.id }).from(homeSystems).where(and(eq(homeSystems.id, systemId), visible)),
  );
  if (!row) throw APIError.notFound("house system not found");
  return row.id;
}

function normalizeDecimals(decimals: number | undefined): number {
  if (decimals === undefined) return 1;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 3) {
    throw APIError.invalidArgument("decimals must be an integer in 0..3");
  }
  return decimals;
}

function normalizeName(name: string): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) throw APIError.invalidArgument("name must not be empty");
  return trimmed;
}

function normalizeUnit(unit: string): string {
  const trimmed = (unit ?? "").trim();
  if (!trimmed) throw APIError.invalidArgument("unit must not be empty");
  return trimmed;
}

/** When a group is assigned, the caller must belong to it (no cross-posting). */
async function assertGroupAssignable(
  userId: number,
  groupId: number | null | undefined,
): Promise<number | null> {
  if (groupId === undefined || groupId === null) return null;
  const groupIds = await loadUserGroupIds(userId);
  if (!groupIds.includes(groupId)) {
    throw APIError.invalidArgument("you are not a member of this group");
  }
  return groupId;
}

function toIso(value: string, field: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw APIError.invalidArgument(`${field} is not a valid timestamp`);
  }
  return d.toISOString();
}

export async function createMeter(
  userId: number,
  input: CreateMeterInput,
): Promise<{ id: number }> {
  const name = normalizeName(input.name);
  const type = normalizeType(input.type);
  const kind = normalizeKind(input.kind);
  const role = roleForKind(kind, normalizeRole(input.role));
  const unit = normalizeUnit(input.unit);
  const decimals = normalizeDecimals(input.decimals);
  const targets = normalizeTargets(kind, input);
  const homeSystemId = await assertSystemLinkable(userId, input.homeSystemId);
  // Without a choice a meter belongs to the household (#1647); an explicit
  // null keeps it private.
  const groupId =
    input.groupId === undefined
      ? (await loadHouseholdGroup(userId))?.id ?? null
      : await assertGroupAssignable(userId, input.groupId);

  if (!input.device) {
    throw APIError.invalidArgument("an initial device is required");
  }
  const installedAt = toIso(input.device.installedAt, "device.installedAt");
  // A level has no running total, so its one device starts at 0.
  const startValue = kind === "level" ? 0 : input.device.startValue ?? 0;
  if (!Number.isFinite(startValue) || startValue < 0) {
    throw APIError.invalidArgument("device.startValue must be >= 0");
  }

  const id = await db.transaction(async (tx) => {
    const [meter] = await tx
      .insert(meters)
      .values({
        name,
        type,
        role,
        unit,
        location: input.location?.trim() || null,
        notes: input.notes?.trim() || null,
        decimals,
        kind,
        ...targets,
        home_system_id: homeSystemId,
        owner_user_id: userId,
        group_id: groupId,
        created_via: input.via ?? null,
      })
      .returning({ id: meters.id });
    await tx.insert(meterDevices).values({
      meter_id: meter.id,
      serial_number: input.device.serialNumber?.trim() || null,
      installed_at: installedAt,
      start_value: startValue.toFixed(3),
    });
    return meter.id;
  });
  return { id };
}

export async function updateMeter(
  userId: number,
  meterId: number,
  input: UpdateMeterInput,
): Promise<void> {
  const existing = await loadManageableMeter(userId, meterId);
  const name = normalizeName(input.name);
  const type = normalizeType(input.type);
  const role = roleForKind(existing.kind, "role" in input ? normalizeRole(input.role) : existing.role);
  const unit = normalizeUnit(input.unit);
  const decimals = normalizeDecimals(input.decimals);
  const groupId = await assertGroupAssignable(userId, input.groupId);
  const targets = normalizeTargets(existing.kind, input, existing);
  const homeSystemId =
    "homeSystemId" in input ? await assertSystemLinkable(userId, input.homeSystemId) : existing.home_system_id;

  await db
    .update(meters)
    .set({
      name,
      type,
      role,
      unit,
      location: input.location?.trim() || null,
      notes: input.notes?.trim() || null,
      decimals,
      ...targets,
      home_system_id: homeSystemId,
      group_id: groupId,
      updated_at: new Date().toISOString(),
    })
    .where(eq(meters.id, meterId));
}

/** A meter's last change and how many readings it has; null when it is gone. */
export async function meterStamp(meterId: number): Promise<{ updatedAt: string; readings: number } | null> {
  const [row] = await dbAll<{ updated_at: string }>(
    db.select({ updated_at: meters.updated_at }).from(meters).where(eq(meters.id, meterId)),
  );
  if (!row) return null;
  const [n] = await dbAll<{ n: number }>(
    db
      .select({ n: count() })
      .from(meterReadings)
      .innerJoin(meterDevices, eq(meterDevices.id, meterReadings.device_id))
      .where(eq(meterDevices.meter_id, meterId)),
  );
  return { updatedAt: row.updated_at, readings: Number(n?.n ?? 0) };
}

export async function deleteMeter(userId: number, meterId: number): Promise<void> {
  await loadManageableMeter(userId, meterId);
  await db.delete(meters).where(eq(meters.id, meterId));
}

export async function getMeterDetail(
  userId: number,
  meterId: number,
): Promise<MeterDetail> {
  const visible = await loadVisibleMeter(userId, meterId);
  const [m] = await dbAll<MeterWithSharing>(
    db
      .select(meterWithSharingColumns)
      .from(meters)
      .innerJoin(users, eq(users.id, meters.owner_user_id))
      .leftJoin(groups, eq(groups.id, meters.group_id))
      .where(eq(meters.id, visible.id)),
  );
  const ownedGroupIds = await loadOwnedGroupIds(userId);

  const deviceRows = await dbAll<typeof meterDevices.$inferSelect>(
    db
      .select()
      .from(meterDevices)
      .where(eq(meterDevices.meter_id, meterId))
      .orderBy(desc(meterDevices.installed_at)),
  );

  const deviceIds = deviceRows.map((d) => d.id);
  const latestByDevice = new Map<number, { value: number; taken_at: string }>();
  if (deviceIds.length > 0) {
    const readingRows = await dbAll<{ device_id: number; value: string; taken_at: string }>(
      db
        .select({
          device_id: meterReadings.device_id,
          value: meterReadings.value,
          taken_at: meterReadings.taken_at,
        })
        .from(meterReadings)
        .where(inArray(meterReadings.device_id, deviceIds))
        .orderBy(desc(meterReadings.taken_at)),
    );
    for (const r of readingRows) {
      if (!latestByDevice.has(r.device_id)) {
        latestByDevice.set(r.device_id, { value: parseFloat(r.value), taken_at: r.taken_at });
      }
    }
  }

  const active = deviceRows.find((d) => d.removed_at === null) ?? null;
  const activeLatest = active ? latestByDevice.get(active.id) ?? null : null;
  const readingCountByDevice = new Map<number, number>();
  if (deviceIds.length > 0) {
    const counts = await dbAll<{ device_id: number; count: number }>(
      db
        .select({ device_id: meterReadings.device_id, count: count() })
        .from(meterReadings)
        .where(inArray(meterReadings.device_id, deviceIds))
        .groupBy(meterReadings.device_id),
    );
    for (const row of counts) readingCountByDevice.set(row.device_id, Number(row.count));
  }
  const newestDeviceId = deviceRows[0]?.id ?? null;
  const absoluteTotal = computeAbsoluteTotal(
    deviceRows.map((d) => ({
      startValue: parseFloat(d.start_value),
      endValue: d.end_value !== null ? parseFloat(d.end_value) : null,
      latestValue: latestByDevice.get(d.id)?.value ?? null,
    })),
  );

  return {
    id: m.id,
    name: m.name,
    type: m.type,
    role: m.role,
    unit: m.unit,
    location: m.location,
    notes: m.notes,
    decimals: m.decimals,
    ...kindFields(m, activeLatest?.value ?? null),
    ...sharingFields(userId, m, ownedGroupIds),
    photoPath: m.photo_path,
    createdVia: m.created_via,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
    activeDeviceSerial: active?.serial_number ?? null,
    lastReadingValue: activeLatest?.value ?? null,
    lastReadingAt: activeLatest?.taken_at ?? null,
    absoluteTotal,
    devices: deviceRows.map((d) => ({
      id: d.id,
      serialNumber: d.serial_number,
      installedAt: d.installed_at,
      removedAt: d.removed_at,
      startValue: parseFloat(d.start_value),
      endValue: d.end_value !== null ? parseFloat(d.end_value) : null,
      notes: d.notes,
      active: d.removed_at === null,
      readingCount: readingCountByDevice.get(d.id) ?? 0,
      canDelete: d.id === newestDeviceId && (readingCountByDevice.get(d.id) ?? 0) === 0,
    })),
  };
}

async function loadManageableDevice(
  userId: number,
  deviceId: number,
): Promise<typeof meterDevices.$inferSelect> {
  const [device] = await dbAll<typeof meterDevices.$inferSelect>(
    db.select().from(meterDevices).where(eq(meterDevices.id, deviceId)),
  );
  if (!device) throw APIError.notFound("meter device not found");
  await loadManageableMeter(userId, device.meter_id);
  return device;
}

async function loadNewestDevice(meterId: number): Promise<typeof meterDevices.$inferSelect | null> {
  const [device] = await dbAll<typeof meterDevices.$inferSelect>(
    db
      .select()
      .from(meterDevices)
      .where(eq(meterDevices.meter_id, meterId))
      .orderBy(desc(meterDevices.installed_at), desc(meterDevices.id))
      .limit(1),
  );
  return device ?? null;
}

async function assertDeviceHasNoReadings(deviceId: number): Promise<void> {
  const [row] = await dbAll<{ count: number }>(
    db
      .select({ count: count() })
      .from(meterReadings)
      .where(eq(meterReadings.device_id, deviceId)),
  );
  if (Number(row?.count ?? 0) > 0) {
    throw APIError.failedPrecondition("device has readings and cannot be deleted");
  }
}

export async function updateDevice(
  userId: number,
  deviceId: number,
  input: UpdateDeviceInput,
): Promise<void> {
  const device = await loadManageableDevice(userId, deviceId);
  const installedAt = toIso(input.installedAt, "installedAt");
  const removedAt = input.removedAt ? toIso(input.removedAt, "removedAt") : null;
  if (removedAt && new Date(removedAt).getTime() < new Date(installedAt).getTime()) {
    throw APIError.invalidArgument("removedAt must be at or after installedAt");
  }
  if (!Number.isFinite(input.startValue) || input.startValue < 0) {
    throw APIError.invalidArgument("startValue must be >= 0");
  }
  const endValue = input.endValue ?? null;
  if (!removedAt && endValue !== null) {
    throw APIError.invalidArgument("endValue requires removedAt");
  }
  if (endValue !== null && (!Number.isFinite(endValue) || endValue < input.startValue)) {
    throw APIError.invalidArgument("endValue must be >= startValue");
  }
  await db
    .update(meterDevices)
    .set({
      serial_number: input.serialNumber?.trim() || null,
      installed_at: installedAt,
      removed_at: removedAt,
      start_value: input.startValue.toFixed(3),
      end_value: endValue === null ? null : endValue.toFixed(3),
      notes: input.notes?.trim() || null,
    })
    .where(eq(meterDevices.id, device.id));
}

export async function deleteNewestDevice(userId: number, deviceId: number): Promise<void> {
  const device = await loadManageableDevice(userId, deviceId);
  const newest = await loadNewestDevice(device.meter_id);
  if (!newest || newest.id !== device.id) {
    throw APIError.failedPrecondition("only the newest device can be deleted");
  }
  await assertDeviceHasNoReadings(device.id);
  await db.delete(meterDevices).where(eq(meterDevices.id, device.id));

  const previous = await loadNewestDevice(device.meter_id);
  if (previous && previous.removed_at !== null) {
    await db
      .update(meterDevices)
      .set({ removed_at: null, end_value: null })
      .where(eq(meterDevices.id, previous.id));
  }
}

/**
 * Atomic device swap: close the currently installed device with a final
 * reading and install a replacement. Enforces monotonicity — the closing
 * value must not fall below the outgoing device's start value or its latest
 * reading, and the swap must happen after that reading.
 */
export async function replaceDevice(
  userId: number,
  meterId: number,
  input: ReplaceDeviceInput,
): Promise<{ newDeviceId: number }> {
  const meter = await loadManageableMeter(userId, meterId);
  if (meter.kind === "level") {
    // Nobody swaps a hardness test kit; a level keeps one device for life.
    throw APIError.failedPrecondition("a level meter keeps its one device");
  }

  const swapAt = toIso(input.swapAt, "swapAt");
  const finalValue = input.finalValue;
  if (!Number.isFinite(finalValue)) {
    throw APIError.invalidArgument("finalValue must be a number");
  }
  const newStartValue = input.newStartValue ?? 0;
  if (!Number.isFinite(newStartValue) || newStartValue < 0) {
    throw APIError.invalidArgument("newStartValue must be >= 0");
  }

  const [active] = await dbAll<typeof meterDevices.$inferSelect>(
    db
      .select()
      .from(meterDevices)
      .where(and(eq(meterDevices.meter_id, meterId), isNull(meterDevices.removed_at))),
  );
  if (!active) {
    throw APIError.failedPrecondition("meter has no active device to replace");
  }

  const startValue = parseFloat(active.start_value);
  if (finalValue < startValue) {
    throw APIError.invalidArgument(
      `finalValue (${finalValue}) must be >= the device's start value (${startValue})`,
    );
  }
  if (new Date(swapAt).getTime() < new Date(active.installed_at).getTime()) {
    throw APIError.invalidArgument("swapAt must be at or after the device's installation");
  }

  // The closing reading must not undercut the last recorded reading, and the
  // swap must not predate it.
  const [latest] = await dbAll<{ value: string; taken_at: string }>(
    db
      .select({ value: meterReadings.value, taken_at: meterReadings.taken_at })
      .from(meterReadings)
      .where(eq(meterReadings.device_id, active.id))
      .orderBy(desc(meterReadings.taken_at))
      .limit(1),
  );
  if (latest) {
    if (finalValue < parseFloat(latest.value)) {
      throw APIError.invalidArgument(
        `finalValue (${finalValue}) must be >= the last reading (${latest.value})`,
      );
    }
    if (new Date(swapAt).getTime() < new Date(latest.taken_at).getTime()) {
      throw APIError.invalidArgument("swapAt must be at or after the last reading");
    }
  }

  const newDeviceId = await db.transaction(async (tx) => {
    await tx
      .update(meterDevices)
      .set({ removed_at: swapAt, end_value: finalValue.toFixed(3) })
      .where(eq(meterDevices.id, active.id));
    const [created] = await tx
      .insert(meterDevices)
      .values({
        meter_id: meterId,
        serial_number: input.newSerialNumber?.trim() || null,
        installed_at: swapAt,
        start_value: newStartValue.toFixed(3),
      })
      .returning({ id: meterDevices.id });
    return created.id;
  });

  return { newDeviceId };
}
