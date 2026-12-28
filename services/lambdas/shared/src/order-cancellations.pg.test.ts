import { mergeSaleLines } from "@ai-ec/core";
import { channelListings, createDbClient, getLiveOrderProfit, orders, productMaster, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./observability.js", async (orig) => ({ ...(await orig<typeof import("./observability.js")>()), emitSyncErrorMetric: () => undefined }));
const { applyOrderStates, cancelCheckDue, CANCEL_CHECK_INTERVAL_MINUTES, EBAY_CANCEL_REQUEST_CODE, openOrderIds, sentOrderIdsForRefund, sentOrderIdsWithoutFee } = await import("./order-cancellations.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "order-cancellations-test";

describe("which shop is checked when", () => {
  it("each shop once every 15 minutes, at its own minute", () => {
    const due = Array.from({ length: 60 }, (_, m) => m).filter((m) => cancelCheckDue("11111111-2222-4333-8444-555555555555", m));
    expect(due).toHaveLength(60 / CANCEL_CHECK_INTERVAL_MINUTES);
    expect(due[1]! - due[0]!).toBe(CANCEL_CHECK_INTERVAL_MINUTES);
  });
});

describe.skipIf(!DATABASE_URL)("orders cancelled on BASE or eBay (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let bracelet: string;
  let ring: string;

  const product = async (t: string, sku: string) =>
    (await db.insert(productMaster).values({ tenantId: t, sku, sourceChannel: sku.startsWith("base-") ? "base" : "app", title: sku, priceJpy: 1000, contentHash: sku }).returning({ id: productMaster.id }))[0]!.id;
  const order = async (channel: string, externalOrderId: string, productId: string, status = "PAID", t = tenantId, placedAt = new Date()) =>
    (await db.insert(orders).values({ tenantId: t, productId, channel, externalOrderId, quantity: 1, status, placedAt }).returning({ id: orders.id }))[0]!.id;
  const statusOf = async (id: string) => (await db.select({ s: orders.status, c: orders.cancelledAt }).from(orders).where(eq(orders.id, id)))[0]!;
  const requests = async () =>
    db.execute<{ resolved: boolean; payload: { orderId: string }; channel: string | null; error_message: string }>(
      sql`SELECT resolved, payload, channel, error_message FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = ${EBAY_CANCEL_REQUEST_CODE} ORDER BY created_at`,
    );

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["audit_log", "sync_errors", "orders", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    bracelet = await product(tenantId, "base-111");
    ring = await product(tenantId, "app-RING");
    await db.insert(channelListings).values({ tenantId, productId: ring, channel: "base", status: "published", externalId: "222" });
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["audit_log", "sync_errors", "orders", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  describe("the fees eBay takes", () => {
    const feeOf = async (id: string) => (await db.select({ fee: orders.ebayFeeUsdCents }).from(orders).where(eq(orders.id, id)))[0]!.fee;
    const set = (id: string, values: Partial<typeof orders.$inferInsert>) => db.update(orders).set(values).where(eq(orders.id, id));
    const said = (fees: Record<string, number>, more = {}) => new Map([["E-F", { cancelled: false, feeUsdCentsByItem: fees, ...more }]]);

    it("are filled in for each item, also when it is found sent at the same time", async () => {
      const [a, b] = [await order("ebay", "E-F", bracelet), await order("ebay", "E-F", ring)];
      await set(a, { ebayLineItemId: "li-a" });
      await set(b, { ebayLineItemId: "li-b" });
      await applyOrderStates(db, tenantId, "ebay", said({ "li-a": 900, "li-b": 100, "li-other": 5 }, { shippedItemIds: ["li-a"] }));
      expect([await feeOf(a), await feeOf(b), (await statusOf(a)).s]).toEqual([900, 100, "SHIPPED"]);
    });

    it("never replace what the seller entered (0 too), a confirmed profit, a cancelled order or another shop's", async () => {
      const entered = await order("ebay", "E-F", bracelet);
      const confirmed = await order("ebay", "E-F", ring);
      const cancelled = await order("ebay", "E-F", await product(tenantId, "app-3"), "CANCELLED");
      const foreign = await order("ebay", "E-F", await product(otherTenantId, "app-4"), "PAID", otherTenantId);
      await set(entered, { ebayLineItemId: "li", ebayFeeUsdCents: 0 });
      await set(confirmed, { ebayLineItemId: "li", profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: 5 });
      await set(cancelled, { ebayLineItemId: "li" });
      await set(foreign, { ebayLineItemId: "li" });
      await applyOrderStates(db, tenantId, "ebay", said({ li: 900 }));
      expect([await feeOf(entered), await feeOf(confirmed), await feeOf(cancelled), await feeOf(foreign)]).toEqual([0, null, null, null]);
    });

    it("are not taken for an order without its item number, or one cancelled as a whole", async () => {
      const id = await order("ebay", "E-F", bracelet);
      await applyOrderStates(db, tenantId, "ebay", said({ li: 900 }));
      expect(await feeOf(id)).toBeNull();
      await set(id, { ebayLineItemId: "li" });
      await applyOrderStates(db, tenantId, "ebay", said({ li: 900 }, { cancelled: true }));
      expect(await feeOf(id)).toBeNull();
    });

    it("are still asked for after a quick shipment, until known, confirmed or 14 days old", async () => {
      const sent = async (name: string, values: Partial<typeof orders.$inferInsert> = {}, days = 1) =>
        set(await order("ebay", name, bracelet, "SHIPPED", tenantId, new Date(Date.now() - days * 24 * 60 * 60 * 1000)), { ebayLineItemId: "li", ...values });
      await sent("S-ASK");
      await sent("S-KNOWN", { ebayFeeUsdCents: 1 });
      await sent("S-CONFIRMED", { profitFinalizedAt: new Date() });
      await sent("S-OLD", {}, 15);
      await sent("S-NO-ITEM", { ebayLineItemId: null });
      await order("base", "S-BASE", bracelet, "SHIPPED");
      await order("ebay", "S-OPEN", bracelet);
      await set(await order("ebay", "S-OTHER", await product(otherTenantId, "app-5"), "SHIPPED", otherTenantId), { ebayLineItemId: "li" });
      expect(await sentOrderIdsWithoutFee(db, tenantId, 100)).toEqual(["S-ASK"]);
    });
  });

  describe("money given back on eBay", () => {
    const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
    const set = (id: string, values: Partial<typeof orders.$inferInsert>) => db.update(orders).set(values).where(eq(orders.id, id));
    const said = (li: number, more = {}) => applyOrderStates(db, tenantId, "ebay", new Map([["E-R", { cancelled: false, refundUsdCentsByItem: { li }, ...more }]]));
    const logged = async () => (await db.execute<{ after: { returnAmountUsdCents: number } }>(sql`SELECT after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'order_refunded_on_marketplace' ORDER BY created_at`)).map((l) => l.after.returnAmountUsdCents);

    it("comes off the profit once, a second refund too, and a confirmed profit is worked out again", async () => {
      const id = await order("ebay", "E-R", bracelet, "DELIVERED");
      await set(id, { ebayLineItemId: "li", salePriceUsdCents: 5000, profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: 5000 });
      await said(2000);
      expect(await row(id)).toMatchObject({ status: "DELIVERED", returnAmountUsdCents: 2000, profitFinalizedAt: null, finalizedNetProfitUsdCents: null });
      expect(getLiveOrderProfit(await row(id), 0.0065).netProfitUsdCents).toBe(3000);
      await set(id, { profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: 3000 });
      await said(2000);
      expect((await row(id)).profitFinalizedAt).not.toBeNull();
      await said(5000);
      expect((await row(id)).returnAmountUsdCents).toBe(5000);
      expect(await logged()).toEqual([2000, 5000]);
    });

    it("never lowers what the seller entered, nor touches a cancelled order, another item or another shop's", async () => {
      const entered = await order("ebay", "E-R", bracelet, "RETURNED");
      const item = await order("ebay", "E-R", ring, "SHIPPED");
      const gone = await order("ebay", "E-R", await product(tenantId, "app-6"), "CANCELLED");
      const old = await order("ebay", "E-R", await product(tenantId, "app-7"), "SHIPPED"); // no line id kept
      const foreign = await order("ebay", "E-R", await product(otherTenantId, "app-8"), "SHIPPED", otherTenantId);
      await set(entered, { ebayLineItemId: "li", returnAmountUsdCents: 3000 });
      await set(item, { ebayLineItemId: "li-2" });
      await set(gone, { ebayLineItemId: "li" });
      await set(foreign, { ebayLineItemId: "li" });
      await said(2000);
      expect((await Promise.all([entered, item, gone, old, foreign].map(row))).map((r) => r.returnAmountUsdCents)).toEqual([3000, null, null, null, null]);
      expect(await logged()).toEqual([]);
    });

    it("is taken when an order already sent is cancelled on eBay, not for one cancelled before", async () => {
      const sent = await order("ebay", "E-R", bracelet, "SHIPPED");
      const open = await order("ebay", "E-R", ring);
      await set(sent, { ebayLineItemId: "li" });
      await set(open, { ebayLineItemId: "li" });
      await said(5000, { cancelled: true });
      expect(await row(sent)).toMatchObject({ status: "SHIPPED", returnAmountUsdCents: 5000 });
      expect(await row(open)).toMatchObject({ status: "CANCELLED", returnAmountUsdCents: null });
    });

    it("is looked for in every sent order of 90 days, 50 at a time", async () => {
      const day = 24 * 60 * 60 * 1000;
      const sent = async (name: string, status = "SHIPPED", days = 1, channel = "ebay") => set(await order(channel, name, bracelet, status, tenantId, new Date(Date.now() - days * day)), { ebayLineItemId: "li" });
      for (let i = 0; i < 60; i++) await sent(`R-${i}`, "DELIVERED", 1 + i);
      await sent("R-OLD", "DELIVERED", 91);
      await sent("R-OPEN", "PAID");
      await sent("R-GONE", "CANCELLED");
      await sent("R-BASE", "SHIPPED", 1, "base");
      await order("ebay", "R-NO-ITEM", bracelet, "SHIPPED");
      const [first, second, third, again] = await Promise.all([0, 1, 2, 8].map((turn) => sentOrderIdsForRefund(db, tenantId, turn)));
      expect([first!.length, second!.length, third!.length]).toEqual([50, 10, 0]);
      expect(new Set([...first!, ...second!])).toEqual(new Set(Array.from({ length: 60 }, (_, i) => `R-${i}`)));
      expect(again).toEqual(first);
      expect(await sentOrderIdsForRefund(db, otherTenantId, 0)).toEqual([]);
    });
  });

  it("lists only this shop's unshipped orders of the last 60 days, once each", async () => {
    await order("ebay", "E-NEW", bracelet);
    await order("ebay", "E-NEW", ring); // two products, one order
    await order("ebay", "E-SHIPPED", bracelet, "SHIPPED");
    await order("ebay", "E-OLD", bracelet, "PAID", tenantId, new Date(Date.now() - 61 * 24 * 60 * 60 * 1000));
    await order("base", "B-1", bracelet);
    await order("ebay", "E-OTHER", await product(otherTenantId, "base-9"), "PAID", otherTenantId);
    expect(await openOrderIds(db, tenantId, "ebay", 100)).toEqual(["E-NEW"]);
    expect(await openOrderIds(db, tenantId, "base", 100)).toEqual(["B-1"]);
  });

  it("marks a cancelled eBay order CANCELLED (every product in it), and leaves shipped ones alone", async () => {
    const a = await order("ebay", "E-1", bracelet);
    const b = await order("ebay", "E-1", ring);
    const shipped = await order("ebay", "E-2", bracelet, "SHIPPED");
    const r = await applyOrderStates(db, tenantId, "ebay", new Map([["E-1", { cancelled: true }], ["E-2", { cancelled: true }]]));
    expect(r).toEqual({ cancelled: 2, requested: 0, shipped: 0 });
    expect(await statusOf(a)).toMatchObject({ s: "CANCELLED", c: expect.any(Date) });
    expect((await statusOf(b)).s).toBe("CANCELLED");
    expect((await statusOf(shipped)).s).toBe("SHIPPED");
    // Seen again: nothing more happens.
    expect(await applyOrderStates(db, tenantId, "ebay", new Map([["E-1", { cancelled: true }]]))).toEqual({ cancelled: 0, requested: 0, shipped: 0 });
    const logged = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'order_cancelled_on_marketplace'`);
    expect(logged[0]!.n).toBe(2);
  });

  it("puts a buyer's cancellation request on やること once, and takes it off once decided", async () => {
    const id = await order("ebay", "E-3", bracelet);
    expect(await applyOrderStates(db, tenantId, "ebay", new Map([["E-3", { cancelled: false, requested: true }]]))).toEqual({ cancelled: 0, requested: 1, shipped: 0 });
    expect(await applyOrderStates(db, tenantId, "ebay", new Map([["E-3", { cancelled: false, requested: true }]]))).toEqual({ cancelled: 0, requested: 0, shipped: 0 });
    let rows = await requests();
    expect(rows).toHaveLength(1);
    // Not tied to the eBay connection: must not count toward isolating eBay.
    expect(rows[0]).toMatchObject({ resolved: false, channel: null, payload: { orderId: "E-3" } });
    expect(rows[0]!.error_message).toContain("セラーハブ");

    // The seller accepted: the order is cancelled and the request is off the list.
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-3", { cancelled: true }]]));
    rows = await requests();
    expect(rows.map((x) => x.resolved)).toEqual([true]);
    expect((await statusOf(id)).s).toBe("CANCELLED");

    // A request the buyer withdrew (or the seller declined) also goes away.
    await order("ebay", "E-4", bracelet);
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-4", { cancelled: false, requested: true }]]));
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-4", { cancelled: false, requested: false }]]));
    expect((await requests()).map((x) => x.resolved)).toEqual([true, true]);
  });

  it("marks a whole BASE order, or only the cancelled items of it", async () => {
    const whole = await order("base", "B-1", bracelet);
    const partA = await order("base", "B-2", bracelet); // item 111 (from the SKU)
    const partB = await order("base", "B-2", ring); // item 222 (from its BASE listing)
    await applyOrderStates(db, tenantId, "base", new Map([["B-1", { cancelled: true }], ["B-2", { cancelled: false, cancelledItemIds: ["222"] }]]));
    expect((await statusOf(whole)).s).toBe("CANCELLED");
    expect((await statusOf(partA)).s).toBe("PAID");
    expect((await statusOf(partB)).s).toBe("CANCELLED");
    // BASE never makes a cancellation request entry.
    expect(await requests()).toHaveLength(0);
  });

  const shippedRow = async (id: string) =>
    (await db.select({ s: orders.status, at: orders.shippedAt, synced: orders.ebayTrackingSyncedAt, ddp: orders.ddpConfirmedAt }).from(orders).where(eq(orders.id, id)))[0]!;

  it("marks a BASE order shipped once it is on BASE, on BASE's date, without its cancelled items", async () => {
    const at = new Date("2026-12-20T03:00:00Z");
    const a = await order("base", "B-5", bracelet, "ORDER_RECEIVED");
    const b = await order("base", "B-5", ring);
    const r = await applyOrderStates(db, tenantId, "base", new Map([["B-5", { cancelled: false, cancelledItemIds: ["222"], shipped: true, shippedAt: at }]]));
    expect(r).toEqual({ cancelled: 1, requested: 0, shipped: 1 });
    expect(await shippedRow(a)).toMatchObject({ s: "SHIPPED", at, synced: null });
    expect((await statusOf(b)).s).toBe("CANCELLED");
    const logged = await db.execute<{ actor: string }>(sql`SELECT actor FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'order_shipped_on_marketplace'`);
    expect(logged.map((l) => l.actor)).toEqual(["system:base"]);
  });

  it("adds up two lines of one product in an eBay order, and waits until both are known or sent", async () => {
    const [sale] = mergeSaleLines(
      ["li-1", "li-2"].map((externalLineItemId) => ({ channel: "ebay" as const, externalOrderId: "E-2L", externalProductId: "p", quantitySold: 1, occurredAt: new Date(), externalLineItemId })),
    );
    const id = await order("ebay", "E-2L", bracelet);
    await db.update(orders).set({ ebayLineItemId: sale!.externalLineItemId, quantity: 2 }).where(eq(orders.id, id));
    const now = async () => (await db.select({ s: orders.status, fee: orders.ebayFeeUsdCents, back: orders.returnAmountUsdCents }).from(orders).where(eq(orders.id, id)))[0]!;
    const said = (state: object) => applyOrderStates(db, tenantId, "ebay", new Map([["E-2L", { cancelled: false, ...state }]]));

    await said({ shippedItemIds: ["li-1"], feeUsdCentsByItem: { "li-1": 300 } });
    expect(await now()).toEqual({ s: "PAID", fee: null, back: null });
    await said({ shippedItemIds: ["li-2", "li-1"], feeUsdCentsByItem: { "li-1": 300, "li-2": 200, "li-3": 9 } });
    expect(await now()).toEqual({ s: "SHIPPED", fee: 500, back: null });
    // Money back for one of the two is known as it is, and grows with the other's.
    await said({ refundUsdCentsByItem: { "li-2": 1000 } });
    expect((await now()).back).toBe(1000);
    await said({ refundUsdCentsByItem: { "li-1": 1500, "li-2": 1000, "li-3": 9 } });
    expect((await now()).back).toBe(2500);
  });

  it("marks only the items of an order that were sent", async () => {
    const a = await order("base", "B-6", bracelet);
    const b = await order("base", "B-6", ring);
    await applyOrderStates(db, tenantId, "base", new Map([["B-6", { cancelled: false, shippedItemIds: ["222"] }]]));
    expect((await statusOf(a)).s).toBe("PAID");
    expect((await statusOf(b)).s).toBe("SHIPPED");

    const c = await order("ebay", "E-6", bracelet);
    const d = await order("ebay", "E-6", ring);
    const old = await order("ebay", "E-7", ring); // recorded before line ids were kept
    await db.update(orders).set({ ebayLineItemId: "li-1" }).where(eq(orders.id, c));
    await db.update(orders).set({ ebayLineItemId: "li-2" }).where(eq(orders.id, d));
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-6", { cancelled: false, shippedItemIds: ["li-2"] }], ["E-7", { cancelled: false, shippedItemIds: ["li-9"] }]]));
    expect((await statusOf(c)).s).toBe("PAID");
    expect((await statusOf(old)).s).toBe("PAID");
    // eBay has the shipment already: no tracking number is asked for here again.
    expect(await shippedRow(d)).toMatchObject({ s: "SHIPPED", at: expect.any(Date), synced: expect.any(Date) });
  });

  it("records what was sent even when a duty confirmation is missing, and does not invent one", async () => {
    const id = await order("ebay", "E-8", bracelet);
    await db.update(orders).set({ ebayLineItemId: "li-8", shipToCountryCode: "US", salePriceUsdCents: 5000 }).where(eq(orders.id, id));
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-8", { cancelled: false, requested: true, shippedItemIds: ["li-8"] }]]));
    expect(await shippedRow(id)).toMatchObject({ s: "SHIPPED", ddp: null });
    // Sent already: a request to cancel is no longer something to decide before sending.
    expect(await requests()).toHaveLength(0);
  });

  it("a cancelled order is cancelled, whatever else is said of it, and a finished one stays as it is", async () => {
    const a = await order("base", "B-7", bracelet);
    const done = await order("base", "B-8", bracelet, "DELIVERED");
    await applyOrderStates(db, tenantId, "base", new Map([["B-7", { cancelled: true, shipped: true }], ["B-8", { cancelled: false, shipped: true }]]));
    expect((await statusOf(a)).s).toBe("CANCELLED");
    expect((await statusOf(done)).s).toBe("DELIVERED");
  });

  it("never touches another shop's order with the same number", async () => {
    const other = await order("ebay", "E-9", await product(otherTenantId, "base-9"), "PAID", otherTenantId);
    await applyOrderStates(db, tenantId, "ebay", new Map([["E-9", { cancelled: true }]]));
    expect((await statusOf(other)).s).toBe("PAID");
  });
});
