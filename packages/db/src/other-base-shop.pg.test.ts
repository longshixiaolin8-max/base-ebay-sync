import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { onEbayNow, otherBaseShopsProducts } from "./reconnect.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "other-base-shop-test";

describe.skipIf(!DATABASE_URL)("leaving a BASE shop (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let neighbour: string;
  const newTenant = async () => (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  async function product(tenant: string, sku: string, quantity: number, listings: [channel: string, status: string, externalId: string | null][]) {
    const [p] = await db.execute<{ id: string }>(sql`
      INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${tenant}, ${sku}, 't', 1000, 'base', 'h') RETURNING id`);
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenant}, ${p!.id}, ${quantity})`);
    for (const [channel, status, externalId] of listings) {
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenant}, ${p!.id}, ${channel}, ${status}, ${externalId})`);
    }
  }
  const connected = (tenant: string, entity: string, daysAgo: number) =>
    db.execute(sql`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, created_at)
      VALUES (${tenant}, 't', 'oauth_connected', 'oauth_connection', ${entity}, now() - make_interval(days => ${daysAgo}))`);

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    tenantId = await newTenant();
    neighbour = await newTenant();
  });
  afterAll(async () => {
    if (!db) return;
    for (const t of ["audit_log", "channel_listings", "inventory_master", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  });

  it("knows another shop from the same one, by the shop connected last", async () => {
    await product(tenantId, "a", 1, [["base", "published", "100000001"]]);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-a")).toBe(false); // nothing was connected before
    await connected(tenantId, "base/shop-a", 5);
    await connected(tenantId, "ebay/seller", 1);
    await connected(neighbour, "base/shop-n", 0);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-a")).toBe(false);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-b")).toBe(true);
    await connected(tenantId, "base/shop-b", 3);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-b")).toBe(false);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-a")).toBe(true); // going back is a change as well
  });

  it("says nothing when the first shop left no product here", async () => {
    await connected(tenantId, "base/shop-a", 5);
    await product(tenantId, "own", 1, [["ebay", "published", "sku-own"], ["base", "draft", null]]);
    await product(neighbour, "theirs", 1, [["base", "published", "100000009"]]);
    expect(await otherBaseShopsProducts(db, tenantId, "shop-b")).toBe(false);
  });

  it("counts what goes on selling on eBay without each site", async () => {
    await product(tenantId, "both", 2, [["base", "published", "100000001"], ["ebay", "published", "s1"]]);
    await product(tenantId, "waits", 1, [["base", "published", "100000002"], ["ebay", "update_pending", "s2"]]);
    await product(tenantId, "ebay-only", 1, [["ebay", "published", "s3"]]);
    await product(tenantId, "sold-out", 0, [["base", "published", "100000004"], ["ebay", "published", "s4"]]);
    await product(tenantId, "ended", 1, [["base", "published", "100000005"], ["ebay", "delisted", "s5"]]);
    await product(tenantId, "never", 1, [["base", "published", "100000006"], ["ebay", "pending_approval", null]]);
    await product(neighbour, "theirs", 1, [["base", "published", "100000007"], ["ebay", "published", "s7"]]);
    expect(await onEbayNow(db, tenantId)).toEqual({ base: 2, ebay: 3 });
    expect(await onEbayNow(db, neighbour)).toEqual({ base: 1, ebay: 1 });
    expect(await onEbayNow(db, "00000000-0000-4000-8000-000000000000")).toEqual({ base: 0, ebay: 0 });
  });
});
