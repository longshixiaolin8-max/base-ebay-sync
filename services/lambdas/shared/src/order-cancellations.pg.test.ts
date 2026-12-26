import { channelListings, createDbClient, orders, productMaster, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./observability.js", async (orig) => ({ ...(await orig<typeof import("./observability.js")>()), emitSyncErrorMetric: () => undefined }));
const { applyOrderStates, cancelCheckDue, CANCEL_CHECK_INTERVAL_MINUTES, EBAY_CANCEL_REQUEST_CODE, openOrderIds } = await import("./order-cancellations.js");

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
