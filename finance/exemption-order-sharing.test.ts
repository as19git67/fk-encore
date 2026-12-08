/**
 * Exemption orders shared with the household (#1549, sharing): a new order
 * goes to the creator's household, its members see it with the owner as they
 * read it and count it in their allowance, only the creator and the
 * household's owners change it, and an account a member may not read stays
 * hidden from them and linked to the order. Data is synthetic.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { getAuthData } from "~encore/auth";
import { eq, inArray, sql } from "drizzle-orm";

import db from "../db/database";
import {
  financeAccount,
  financeAccountAccess,
  financeAccountType,
  financeExemptionOrder,
  financeExemptionOrderAccount,
  groupMembers,
  groups,
  userAssessmentSettings,
  userSubjectPersons,
} from "../db/schema";
import { createExemptionOrder, deleteExemptionOrder, getExemptionSummary, listExemptionOrders, updateExemptionOrder } from "./exemption-orders";

const A = 7460;
const B = 7461;
const C = 7462;
const VIEW = ["module.finance", "finance.view"];
const createdGroups: number[] = [];

function as(userID: number) {
  vi.mocked(getAuthData).mockReturnValue({ userID: String(userID), permissions: VIEW });
}

async function ensureUser(id: number, name: string) {
  await db.execute(sql`INSERT INTO users (id, email, name, password_hash) VALUES (${id}, ${`u${id}@test.local`}, ${name}, 'x') ON CONFLICT (id) DO NOTHING`);
}

async function household(members: Array<{ id: number; role: "owner" | "member" }>): Promise<number> {
  const [g] = await db.insert(groups).values({ slug: `fsa-share-${Date.now()}-${Math.random()}`, name: "Haushalt Muster", household: true }).returning({ id: groups.id });
  createdGroups.push(g!.id);
  await db.insert(groupMembers).values(members.map((m) => ({ group_id: g!.id, user_id: m.id, role: m.role })));
  return g!.id;
}

async function account(label: string, owner: number): Promise<number> {
  const [type] = await db.select({ id: financeAccountType.id }).from(financeAccountType).limit(1);
  const [row] = await db
    .insert(financeAccount)
    .values({ type_id: type!.id, currency_code: "EUR", account_number: `acc-${label}-${Math.random()}`, label })
    .returning({ id: financeAccount.id });
  await db.insert(financeAccountAccess).values({ account_id: row!.id, user_id: owner, level: "write" });
  return row!.id;
}

beforeEach(async () => {
  await ensureUser(A, "Person A");
  await ensureUser(B, "Person B");
  await ensureUser(C, "Person C");
  await db.delete(financeExemptionOrder).where(inArray(financeExemptionOrder.user_id, [A, B, C]));
  if (createdGroups.length) await db.delete(groups).where(inArray(groups.id, createdGroups.splice(0)));
  for (const id of [A, B]) {
    await db.delete(userAssessmentSettings).where(eq(userAssessmentSettings.user_id, id));
    await db.delete(userSubjectPersons).where(eq(userSubjectPersons.user_id, id));
  }
});

afterAll(async () => {
  if (createdGroups.length) await db.delete(groups).where(inArray(groups.id, createdGroups));
});

describe("exemption orders shared with the household", () => {
  it("shares a new order with the household, and the other spouse reads it from their side", async () => {
    const g = await household([{ id: A, role: "owner" }, { id: B, role: "member" }]);
    as(A);
    const mine = await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 40000, valid_from_tax_year: 2026 });
    const joint = await createExemptionOrder({ bank_name: "Musterbank", owner: "joint", amount_cents: 60000, valid_from_tax_year: 2026 });
    const secret = await createExemptionOrder({ bank_name: "Andere Bank", owner: "self", amount_cents: 10000, valid_from_tax_year: 2026, shared: false });
    expect(mine).toMatchObject({ group_id: g, group_name: "Haushalt Muster", created_by: null, may_manage: true });
    expect(secret.group_id).toBeNull();

    as(B);
    const { items } = await listExemptionOrders({});
    expect(items.map((o) => [o.bank_name, o.owner, o.created_by, o.may_manage])).toEqual([
      ["Beispielbank", "spouse", "Person A", false],
      ["Musterbank", "joint", "Person A", false],
    ]);
    await expect(updateExemptionOrder({ id: mine.id, amount_cents: 1 })).rejects.toThrow(/creator/);
    await expect(deleteExemptionOrder({ id: joint.id })).rejects.toThrow(/creator/);
    await expect(updateExemptionOrder({ id: secret.id, amount_cents: 1 })).rejects.toThrow(/not found/);

    // In B's summary A's own order counts in the spouse's pool.
    const summary = await getExemptionSummary({ year: 2026 });
    expect(summary.used_cents).toBe(100000);
  });

  it("lets an owner of the household change an order, storing the owner as its creator reads it", async () => {
    await household([{ id: A, role: "member" }, { id: B, role: "owner" }]);
    as(A);
    const order = await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 40000, valid_from_tax_year: 2026 });
    as(B);
    const changed = await updateExemptionOrder({ id: order.id, owner: "self", amount_cents: 50000 });
    expect(changed).toMatchObject({ owner: "self", amount_cents: 50000, may_manage: true });
    const [row] = await db.select().from(financeExemptionOrder).where(eq(financeExemptionOrder.id, order.id));
    expect(row!.owner).toBe("spouse");
    as(A);
    expect((await listExemptionOrders({})).items[0]!.owner).toBe("spouse");
  });

  it("hides an account the member may not read and keeps its link when they edit", async () => {
    await household([{ id: A, role: "owner" }, { id: B, role: "owner" }]);
    const aOnly = await account("Tagesgeld A", A);
    const bOwn = await account("Tagesgeld B", B);
    as(A);
    const order = await createExemptionOrder({ bank_name: "Beispielbank", owner: "joint", amount_cents: 80000, valid_from_tax_year: 2026, account_ids: [aOnly] });
    as(B);
    expect((await listExemptionOrders({})).items[0]!.accounts).toEqual([]);
    await updateExemptionOrder({ id: order.id, account_ids: [bOwn] });
    const links = await db.select().from(financeExemptionOrderAccount).where(eq(financeExemptionOrderAccount.order_id, order.id));
    expect(links.map((l) => l.account_id).sort((x, y) => x - y)).toEqual([aOnly, bOwn].sort((x, y) => x - y));
  });

  it("keeps an order private without a household and refuses to share it", async () => {
    as(C);
    const order = await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 10000, valid_from_tax_year: 2026 });
    expect(order.group_id).toBeNull();
    await expect(updateExemptionOrder({ id: order.id, shared: true })).rejects.toThrow(/household/);
  });

  it("stops sharing when the creator says so", async () => {
    await household([{ id: A, role: "owner" }, { id: B, role: "member" }]);
    as(A);
    const order = await createExemptionOrder({ bank_name: "Beispielbank", owner: "self", amount_cents: 10000, valid_from_tax_year: 2026 });
    await updateExemptionOrder({ id: order.id, shared: false });
    as(B);
    expect((await listExemptionOrders({})).items).toEqual([]);
  });
});
