/**
 * Who sees an exemption order (documentation/plans/freistellungsauftraege.md,
 * sharing): its creator, and every member of the household group it is
 * shared with. The `owner` of an order is stored as its creator sees it
 * (`self` = the creator); a household member reads the creator's `self` as
 * their spouse and the creator's `spouse` as themselves — a household that
 * shares its orders is a married couple, so one person's "ich" is the
 * other's "Ehegatte".
 */

import { eq, inArray, or, type SQL } from "drizzle-orm";
import { financeExemptionOrder, type ExemptionOrderOwner } from "../db/schema";

/** The orders `userId` sees: their own and those shared with one of their groups. */
export function visibleOrdersWhere(userId: number, groupIds: number[]): SQL {
  const own = eq(financeExemptionOrder.user_id, userId);
  return groupIds.length ? or(own, inArray(financeExemptionOrder.group_id, groupIds))! : own;
}

/** The owner as `viewerId` reads an order that `creatorId` entered (and back: the swap is its own inverse). */
export function ownerFor(owner: ExemptionOrderOwner, creatorId: number, viewerId: number): ExemptionOrderOwner {
  if (creatorId === viewerId || owner === "joint") return owner;
  return owner === "self" ? "spouse" : "self";
}

/**
 * The holder of an account as `viewerId` reads it. Stored as the user who
 * set it saw it (`holder_set_by`), like the owner of an order; null when
 * nobody said, and as stored when the setter is gone.
 */
export function holderFor(holder: string | null, setBy: number | null, viewerId: number): ExemptionOrderOwner | null {
  if (holder !== "self" && holder !== "spouse" && holder !== "joint") return null;
  if (setBy === null) return holder;
  return ownerFor(holder, setBy, viewerId);
}
