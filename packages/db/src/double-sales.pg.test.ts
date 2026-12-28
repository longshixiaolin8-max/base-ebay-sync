import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { transitionOrderStatus } from "./orders.js";
import { orders, productMaster, syncErrors } from "./schema.js";

/** The notice of a double sale goes away by itself once nobody is waiting for a missing item. */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "double-sales-test";

describe.skipIf(!DATABASE_URL)("a settled double sale (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let minute: number;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  const product = async (sku: string) =>
    (await db.insert(productMaster).values({ tenantId, sku, sourceChannel: "base", title: "t", priceJpy: 1000, contentHash: "h" }).returning({ id: productMaster.id }))[0]!.id;
  beforeEach(async () => {
    for (const table of ["sync_errors", "orders", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    productId = await product("base-100000001");
    minute = 0;
  });
  afterAll(async () => {
    if (!db) return;
    for (const table of ["sync_errors", "orders", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  /** Orders come in one minute after another, an hour ago. `short`: units there was no stock for. */
  const order = async (channel: "base" | "ebay", over: { quantity?: number; short?: number; status?: string; cancelledAt?: Date; productId?: string } = {}) => {
    const at = new Date(Date.now() - 3_600_000 + minute++ * 60_000);
    const externalOrderId = `${channel}-${minute}`;
    const { short, ...rest } = over;
    const [row] = await db
      .insert(orders)
      .values({ tenantId, productId, channel, externalOrderId, quantity: 1, status: "ORDER_RECEIVED", placedAt: at, createdAt: at, ...rest })
      .returning({ id: orders.id });
    if (short) {
      await db.insert(syncErrors).values({ tenantId, channel, productId: over.productId ?? productId, errorCode: "possible_double_sale", errorMessage: "x", payload: { externalOrderId, quantitySold: over.quantity ?? 1, short } });
    }
    return row!.id;
  };
  const open = async () => (await db.select({ id: syncErrors.id }).from(syncErrors).where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.resolved, false)))).length;
  const move = (id: string, to: "CANCELLED" | "SHIPPED") => transitionOrderStatus(db, tenantId, id, to, to === "SHIPPED" ? { ddpConfirmed: true } : {});

  it("goes when the order without stock is cancelled", async () => {
    await order("ebay");
    const short = await order("base", { short: 1 });
    await move(short, "CANCELLED");
    expect(await open()).toBe(0);
  });

  it("goes when the other order is cancelled: its item is for the one that was short", async () => {
    const first = await order("ebay");
    await order("base", { short: 1 });
    await move(first, "CANCELLED");
    expect(await open()).toBe(0);
  });

  it("stays while one of the two is still to be sent, and goes once both are", async () => {
    const first = await order("ebay");
    const short = await order("base", { short: 1 });
    await move(short, "SHIPPED");
    expect(await open()).toBe(1); // the one item went to the later buyer: the first still waits
    await move(first, "SHIPPED");
    expect(await open()).toBe(0);
  });

  it("stays when what was cancelled does not cover what is missing", async () => {
    const first = await order("ebay");
    await order("ebay", { quantity: 2 });
    await order("base", { quantity: 3, short: 2 });
    await move(first, "CANCELLED");
    expect(await open()).toBe(1);
  });

  it("one cancelled item settles one of two short orders at most", async () => {
    const first = await order("ebay");
    const a = await order("base", { short: 1 });
    await order("base", { short: 1 });
    await move(first, "CANCELLED");
    expect(await open()).toBe(2);
    await move(a, "CANCELLED");
    expect(await open()).toBe(0);
  });

  it("does not count an order cancelled before the short one came, nor a later or another product's order", async () => {
    await order("ebay", { status: "CANCELLED", cancelledAt: new Date(Date.now() - 7_200_000) });
    await order("ebay");
    await order("base", { short: 1 });
    const later = await order("base");
    const other = await order("ebay", { productId: await product("base-100000002") });
    await move(later, "CANCELLED");
    await move(other, "CANCELLED");
    expect(await open()).toBe(1);
  });

  it("leaves other notices of the product alone", async () => {
    const short = await order("base", { short: 1 });
    await db.insert(syncErrors).values({ tenantId, channel: "ebay", productId, errorCode: "inventory_drift", errorMessage: "x" });
    await move(short, "CANCELLED");
    expect(await open()).toBe(1);
  });
});
