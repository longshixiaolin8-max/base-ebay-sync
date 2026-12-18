import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { getInventoryBreakdown, getInventoryBreakdowns } from "./inventory-breakdown.js";
import { channelListings, inventoryMaster, orders, productMaster } from "./schema.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "inventory-breakdowns-test";

describe.skipIf(!DATABASE_URL)("getInventoryBreakdowns (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const ids: Record<string, string> = {};

  async function product(t: string, sku: string, source: string, quantity: number | null, buffer = 0): Promise<string> {
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId: t, sku, sourceChannel: source, title: sku, priceJpy: 1000, contentHash: `h-${sku}` })
      .returning({ id: productMaster.id });
    if (quantity !== null) await db.insert(inventoryMaster).values({ productId: p!.id, tenantId: t, quantity, safetyStockBuffer: buffer });
    return p!.id;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const [a] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    const [b] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    tenantId = a!.id;
    otherTenantId = b!.id;
    ids.listed = await product(tenantId, "ib-listed", "base", 5, 2);
    ids.plain = await product(tenantId, "ib-plain", "base", 0);
    ids.noInventory = await product(tenantId, "ib-noinv", "base", null);
    ids.foreign = await product(otherTenantId, "ib-foreign", "base", 9);
    await db.insert(channelListings).values([
      { tenantId, productId: ids.listed!, channel: "base", status: "published" },
      { tenantId, productId: ids.listed!, channel: "ebay", status: "published" },
    ]);
    const order = (productId: string, n: number, status: string, ext: string) => ({
      tenantId,
      productId,
      channel: "ebay",
      externalOrderId: ext,
      quantity: n,
      status,
      placedAt: new Date(),
    });
    await db.insert(orders).values([order(ids.listed!, 1, "PAID", "ib-o1"), order(ids.listed!, 2, "ALLOCATED", "ib-o2"), order(ids.listed!, 4, "SHIPPED", "ib-o3")]);
  });

  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM channel_listings WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM inventory_master WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("returns exactly what the per-product version returns, for every product", async () => {
    const batch = await getInventoryBreakdowns(db, tenantId, [ids.listed!, ids.plain!, ids.noInventory!]);
    for (const id of [ids.listed!, ids.plain!, ids.noInventory!]) {
      expect(batch.get(id) ?? null).toEqual(await getInventoryBreakdown(db, tenantId, id));
    }
    expect(batch.get(ids.listed!)).toMatchObject({ onHand: 5, reserved: 3, safetyBuffer: 2, sellableByChannel: { base: 5, ebay: 3 } });
    expect(batch.has(ids.noInventory!)).toBe(false);
  });

  it("never returns another tenant's product, and handles empty / duplicate input", async () => {
    const batch = await getInventoryBreakdowns(db, tenantId, [ids.foreign!, ids.plain!, ids.plain!]);
    expect([...batch.keys()]).toEqual([ids.plain]);
    expect((await getInventoryBreakdowns(db, tenantId, [])).size).toBe(0);
  });
});
