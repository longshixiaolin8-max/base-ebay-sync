import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { awaitsRestockDecision, channelListings, createDbClient, getLiveOrderProfit, inventoryMaster, listProductChanges, orders, productMaster, syncErrors, type Database } from "@ai-ec/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseItemAccess } from "./product-edit.js";
import { declineRestock, orderRestockState, restockOrder } from "./order-restock.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "order-restock-test";

describe.skipIf(!DATABASE_URL)("putting a cancelled or returned order's stock back (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;
  let remote: ExternalProduct;
  const setStock = vi.fn<(stock: number) => Promise<void>>();
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = (t?: string) => ({
    db,
    tenantId: t ?? tenantId,
    actor: "owner@example.com",
    baseItem: async (): Promise<BaseItemAccess> => ({
      getItem: async () => remote,
      editItem: async () => undefined,
      setStock: async (stock: number) => {
        await setStock(stock);
        remote = { ...remote, quantity: stock, updatedAt: new Date(remote.updatedAt.getTime() + 1000) };
      },
    }),
    enqueueEbayUpdate,
  });
  const order = async (status: string, quantity = 1) =>
    (
      await db
        .insert(orders)
        .values({ tenantId, productId, channel: "ebay", externalOrderId: `o-${status}-${Math.random()}`, quantity, status, placedAt: new Date("2026-12-20T00:00:00Z") })
        .returning({ id: orders.id })
    )[0]!.id;
  const stock = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)))[0]!.quantity;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["audit_log", "sync_errors", "orders", "product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const images = ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"];
    // Sold out: the one piece sold on eBay, and BASE was set to 0.
    remote = { externalId: "100000001", title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, quantity: 0, images, updatedAt: new Date("2026-12-20T00:00:00Z") };
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-100000001", sourceChannel: "base", title: remote.title, descriptionJa: "d", priceJpy: 56000, images, contentHash: contentHash({ title: remote.title, descriptionHtml: "d", priceJpy: 56000, images }) })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 0, soldOut: true, lastBaseSeq: new Date("2026-12-19T00:00:00Z") });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-100000001" });
    setStock.mockReset().mockResolvedValue(undefined);
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["audit_log", "sync_errors", "orders", "product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("puts a cancelled order's units back on BASE, here and on eBay, once", async () => {
    const id = await order("CANCELLED");
    expect(await orderRestockState(db, tenantId, id)).toEqual({ eligible: true, quantity: 1, stock: 0 });

    const r = await restockOrder(deps(), id, 0);
    expect(r).toMatchObject({ before: 0, after: 1, base: { status: "applied" }, ebay: { status: "queued" } });
    expect(setStock).toHaveBeenCalledWith(1);
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(productId, r.changeId);
    expect(await stock()).toBe(1);
    // In the product's history like any stock change.
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change).toMatchObject({ fields: { stock: { before: 0, after: 1 } } });

    // Only once per order: shown as done, and a second press changes nothing.
    const state = await orderRestockState(db, tenantId, id);
    expect(state).toMatchObject({ eligible: false, stock: 1, restocked: { before: 0, after: 1 } });
    await expect(restockOrder(deps(), id, 1)).rejects.toMatchObject({ code: "nothing_to_restore" });
    expect(setStock).toHaveBeenCalledTimes(1);
  });

  it("offers it only once the item is back: cancelled, returned or refunded, not while it is with the buyer", async () => {
    for (const status of ["ORDER_RECEIVED", "PAID", "SHIPPED", "DELIVERED", "RETURN_REQUESTED"]) {
      const id = await order(status);
      expect((await orderRestockState(db, tenantId, id)).eligible).toBe(false);
      await expect(restockOrder(deps(), id, 0)).rejects.toMatchObject({ code: "invalid_edit" });
    }
    for (const status of ["RETURNED", "REFUNDED"]) {
      expect((await orderRestockState(db, tenantId, await order(status))).eligible).toBe(true);
    }
    expect(setStock).not.toHaveBeenCalled();
  });

  it("puts back every unit of the order, and refuses when the stock moved since the seller looked", async () => {
    const id = await order("CANCELLED", 2);
    // BASE already shows 1 (the seller changed it there, not imported yet): nothing is written.
    remote = { ...remote, quantity: 1 };
    await expect(restockOrder(deps(), id, 0)).rejects.toMatchObject({ code: "stock_changed" });
    expect(setStock).not.toHaveBeenCalled();
    expect((await orderRestockState(db, tenantId, id)).eligible).toBe(true); // still offered

    remote = { ...remote, quantity: 0 };
    const r = await restockOrder(deps(), id, 0);
    expect(r.after).toBe(2);
    expect(setStock).toHaveBeenCalledWith(2);
  });

  it("leaves the button for another try when BASE could not be written", async () => {
    const id = await order("CANCELLED");
    setStock.mockRejectedValueOnce(new Error("BASE 503"));
    const r = await restockOrder(deps(), id, 0);
    expect(r.base).toMatchObject({ status: "failed" });
    expect(await stock()).toBe(0);
    expect((await orderRestockState(db, tenantId, id)).eligible).toBe(true);
  });

  it("no longer takes the cost of an item that came back off that order: it comes off the next sale", async () => {
    const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
    const sold = { salePriceUsdCents: 20000, costJpy: 10000, shippingCostJpy: 1000 };
    const returned = await order("RETURNED");
    await db.update(orders).set({ ...sold, returnAmountUsdCents: 20000, profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: -11000 }).where(eq(orders.id, returned));
    // Not back in stock yet: the cost is still spent.
    expect(getLiveOrderProfit(await row(returned), 0.01).netProfitUsdCents).toBe(-11000);
    await restockOrder(deps(), returned, 0);
    const again = await order("SHIPPED");
    await db.update(orders).set(sold).where(eq(orders.id, again));
    // The shipping is lost; the one item's cost is counted once over both orders.
    expect(getLiveOrderProfit(await row(returned), 0.01).netProfitUsdCents).toBe(-1000);
    expect(getLiveOrderProfit(await row(again), 0.01).netProfitUsdCents).toBe(9000);
    expect(await row(returned)).toMatchObject({ costJpy: 0, profitFinalizedAt: null, finalizedNetProfitUsdCents: null });
    expect((await orderRestockState(db, tenantId, returned)).restocked).toMatchObject({ costTakenOffJpy: 10000 });
    // The product keeps its own cost, for the next sale.
    const [logged] = await db.execute<{ after: { costTakenOffJpy: number } }>(sql`SELECT after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'order_restocked'`);
    expect(logged!.after.costTakenOffJpy).toBe(10000);
  });

  it("leaves the cost alone when BASE refused, for a cancelled order, and says nothing of a cost nobody entered", async () => {
    const costOf = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!.costJpy;
    const id = await order("REFUNDED");
    await db.update(orders).set({ costJpy: 500 }).where(eq(orders.id, id));
    setStock.mockRejectedValueOnce(new Error("BASE 503"));
    await restockOrder(deps(), id, 0);
    expect(await costOf(id)).toBe(500);

    const cancelled = await order("CANCELLED");
    await db.update(orders).set({ costJpy: 500 }).where(eq(orders.id, cancelled));
    await restockOrder(deps(), cancelled, 0);
    expect(await costOf(cancelled)).toBe(500);

    const unknown = await order("RETURNED");
    await restockOrder(deps(), unknown, 1);
    expect(await costOf(unknown)).toBe(0);
    expect((await orderRestockState(db, tenantId, unknown)).restocked).not.toHaveProperty("costTakenOffJpy");
  });

  it("remembers that the stock stays out, once, and can still put it back", async () => {
    const id = await order("RETURNED");
    const first = await declineRestock(db, tenantId, "owner@example.com", id);
    expect(await declineRestock(db, tenantId, "owner@example.com", id)).toEqual(first);
    expect(await orderRestockState(db, tenantId, id)).toEqual({ eligible: true, quantity: 1, stock: 0, declinedAt: first.declinedAt });
    expect(await stock()).toBe(0);
    expect(setStock).not.toHaveBeenCalled();
    await restockOrder(deps(), id, 0);
    expect(await orderRestockState(db, tenantId, id)).not.toHaveProperty("declinedAt");
    await expect(declineRestock(db, tenantId, "owner@example.com", id)).rejects.toMatchObject({ code: "nothing_to_restore" });
    await expect(declineRestock(db, tenantId, "owner@example.com", await order("SHIPPED"))).rejects.toMatchObject({ code: "invalid_edit" });
    await expect(declineRestock(db, otherTenantId, "x", await order("RETURNED"))).rejects.toMatchObject({ code: "product_not_found" });
  });

  describe("an order there was no stock for", () => {
    /** As alertDoubleSale records it (services/lambdas/shared/src/double-sale-alert.ts). */
    const short = async (id: string, payload: { quantitySold: number; short?: number }) => {
      const o = (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
      await db.insert(syncErrors).values({ tenantId, channel: o.channel, productId, errorCode: "possible_double_sale", errorMessage: "x", resolved: true, payload: { ...payload, externalOrderId: o.externalOrderId } });
    };
    const set = (id: string, values: Partial<typeof orders.$inferInsert>) => db.update(orders).set(values).where(eq(orders.id, id));
    const at = (day: number) => new Date(Date.UTC(2026, 11, day));
    const waiting = async () => (await db.select({ id: orders.id }).from(orders).where(and(eq(orders.tenantId, tenantId), awaitsRestockDecision(at(27))))).map((r) => r.id);

    it("gives nothing back when it is cancelled: the one piece goes to the other buyer", async () => {
      const taken = await order("PAID");
      const second = await order("CANCELLED");
      await set(second, { cancelledAt: at(21) });
      await short(second, { quantitySold: 1 });
      const state = await orderRestockState(db, tenantId, second);
      expect(state).toMatchObject({ eligible: false, quantity: 0 });
      expect(state.reason).toContain("在庫は減っていない");
      await expect(restockOrder(deps(), second, 0)).rejects.toMatchObject({ code: "nothing_to_restore" });
      expect(setStock).not.toHaveBeenCalled();
      expect(await waiting()).toEqual([]);

      // Both cancelled: the piece is free again, once.
      await set(taken, { status: "CANCELLED", cancelledAt: at(22) });
      expect(await orderRestockState(db, tenantId, taken)).toMatchObject({ eligible: true, quantity: 1 });
      expect((await orderRestockState(db, tenantId, second)).eligible).toBe(false);
      expect(await waiting()).toEqual([taken]);
    });

    it("keeps the piece for the order that is short when the other one is cancelled", async () => {
      const taken = await order("CANCELLED");
      await set(taken, { cancelledAt: at(21) });
      const second = await order("PAID");
      await short(second, { quantitySold: 1, short: 1 });
      const state = await orderRestockState(db, tenantId, taken);
      expect(state).toMatchObject({ eligible: false, quantity: 0 });
      expect(state.reason).toContain("在庫が足りない注文");
      expect(await waiting()).toEqual([]);
      // Sent with that piece: still nothing to put back.
      await set(second, { status: "SHIPPED", shippedAt: at(22) });
      expect((await orderRestockState(db, tenantId, taken)).eligible).toBe(false);
      // It was sent before the other was cancelled, so from another piece: this one is free.
      await set(second, { shippedAt: at(20) });
      expect((await orderRestockState(db, tenantId, taken)).eligible).toBe(true);
      // It came back: the piece is there.
      await set(second, { status: "RETURNED", returnedAt: at(26) });
      expect(await orderRestockState(db, tenantId, second)).toMatchObject({ eligible: true, quantity: 1 });
    });

    it("puts back only the units it took", async () => {
      const id = await order("CANCELLED", 3);
      await short(id, { quantitySold: 3, short: 1 });
      expect(await orderRestockState(db, tenantId, id)).toMatchObject({ eligible: true, quantity: 2 });
      expect((await restockOrder(deps(), id, 0)).after).toBe(2);
      expect(setStock).toHaveBeenCalledWith(2);
    });

    it("an old short order does not hold back the stock of later ones", async () => {
      const old = await order("DELIVERED");
      await short(old, { quantitySold: 1 });
      await set(old, { shippedAt: null });
      const later = await order("CANCELLED");
      await set(later, { cancelledAt: at(25) });
      expect(await orderRestockState(db, tenantId, later)).toMatchObject({ eligible: true, quantity: 1 });
    });
  });

  it("never reaches another shop's order", async () => {
    const id = await order("CANCELLED");
    await expect(orderRestockState(db, otherTenantId, id)).rejects.toMatchObject({ code: "product_not_found" });
    await expect(restockOrder(deps(otherTenantId), id, 0)).rejects.toMatchObject({ code: "product_not_found" });
  });
});
