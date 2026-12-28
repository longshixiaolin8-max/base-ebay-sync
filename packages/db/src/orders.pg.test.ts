import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { and, eq } from "drizzle-orm";
import { enqueueJobs } from "./jobs.js";
import { findHandledSaleOrderIds, orderStatusCondition } from "./orders.js";
import { orders } from "./schema.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("findHandledSaleOrderIds (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const idOf = (rows: Array<{ id: string }>) => rows[0]!.id;
    tenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('handled-orders-a') RETURNING id`));
    otherTenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('handled-orders-b') RETURNING id`));
    const productId = idOf(await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, 'base-1', 'base', 't', 100, 'h') RETURNING id`,
    ));
    await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at)
      VALUES (${tenantId}, ${productId}, 'base', 'recorded', 1, 'ORDER_RECEIVED', now())`);
    const sale = (tenant: string, order: string, status: string) =>
      db.execute(sql`INSERT INTO jobs (type, status, payload) VALUES ('inventory_sync', ${status},
        ${JSON.stringify({ type: "sale_detected", tenantId: tenant, sale: { channel: "base", externalOrderId: order } })}::jsonb)`);
    await sale(tenantId, "queued", "pending");
    await sale(tenantId, "running", "processing");
    await sale(tenantId, "finished", "completed");
    await sale(tenantId, "finished-long-ago", "completed");
    await sale(tenantId, "gave-up", "dead");
    await db.execute(sql`UPDATE jobs SET available_at = now() - interval '3 hours' WHERE payload -> 'sale' ->> 'externalOrderId' = 'finished-long-ago'`);
    await sale(otherTenantId, "other-tenant", "pending");
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (${tenantId}, ${otherTenantId})`);
    await db.execute(sql`DELETE FROM orders WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
    await db.$client.end();
  });

  it("lists what still has to be sent, one status, or everything for a status it does not know", async () => {
    const [recorded] = await db.select().from(orders).where(eq(orders.tenantId, tenantId));
    const { id: _id, ...row } = recorded!;
    await db.insert(orders).values(["PAID", "ALLOCATED", "SHIPPED", "CANCELLED", "RETURNED"].map((status) => ({ ...row, status, externalOrderId: `list-${status}` })));
    const list = async (status?: string) =>
      (await db.select({ s: orders.status }).from(orders).where(and(eq(orders.tenantId, tenantId), orderStatusCondition(status)))).map((o) => o.s).sort();
    expect(await list("UNSHIPPED")).toEqual(["ALLOCATED", "ORDER_RECEIVED", "PAID"]);
    expect(await list("SHIPPED")).toEqual(["SHIPPED"]);
    const day = 86_400_000;
    await db.update(orders).set({ returnedAt: new Date(Date.now() - day) }).where(and(eq(orders.tenantId, tenantId), eq(orders.status, "RETURNED")));
    await db.update(orders).set({ cancelledAt: new Date(Date.now() - 15 * day) }).where(and(eq(orders.tenantId, tenantId), eq(orders.status, "CANCELLED")));
    expect(await list("RESTOCK")).toEqual(["RETURNED"]);
    expect(await list("nonsense")).toHaveLength(6);
    expect(await list()).toHaveLength(6);
  });

  it("queues all products of an order, or none: a half queued order would count as handled", async () => {
    const payload = (order: string, product: unknown) => ({ type: "sale_detected", tenantId, sale: { channel: "base", externalOrderId: order, externalProductId: product } });
    await enqueueJobs(db, "inventory_sync", []);
    // Postgres cannot keep a NUL character in jsonb: the second product fails.
    await expect(enqueueJobs(db, "inventory_sync", [payload("two-products", "1"), payload("two-products", "\u0000")])).rejects.toThrow();
    expect(await findHandledSaleOrderIds(db, tenantId, "base", ["two-products"])).toEqual(new Set());
    await enqueueJobs(db, "inventory_sync", [payload("two-products", "1"), payload("two-products", "2")]);
    expect(await findHandledSaleOrderIds(db, tenantId, "base", ["two-products"])).toEqual(new Set(["two-products"]));
    const [row] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM jobs WHERE payload -> 'sale' ->> 'externalOrderId' = 'two-products' AND payload ->> 'tenantId' = ${tenantId}`);
    expect(row!.n).toBe(2);
  });

  it("finds recorded orders and queued, running or just finished sale jobs, of this tenant and channel only", async () => {
    const handled = await findHandledSaleOrderIds(db, tenantId, "base", ["recorded", "queued", "running", "finished", "finished-long-ago", "gave-up", "other-tenant", "new"]);
    expect([...handled].sort()).toEqual(["finished", "queued", "recorded", "running"]);
    expect(await findHandledSaleOrderIds(db, tenantId, "ebay", ["recorded", "queued"])).toEqual(new Set());
    expect(await findHandledSaleOrderIds(db, tenantId, "base", [])).toEqual(new Set());
  });
});
