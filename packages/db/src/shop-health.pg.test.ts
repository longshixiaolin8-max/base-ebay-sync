import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { aiListingDraft, syncErrors } from "./schema.js";
import { getShopHealth } from "./shop-health.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "shop-health-test";

describe.skipIf(!DATABASE_URL)("getShopHealth (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  let quiet: string;
  const DAY = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["sync_errors", "ai_listing_draft", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}), (${NAME}), (${NAME}) RETURNING id`);
    [shop, other, quiet] = [made[0]!.id, made[1]!.id, made[2]!.id];
    const product = async (tenant: string, sku: string) =>
      (await db.execute<{ id: string }>(sql`
        INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenant}, ${sku}, 'base', 't', 100, 'h') RETURNING id`))[0]!.id;
    const [ring, bag, theirs] = [await product(shop, "ring"), await product(shop, "bag"), await product(other, "theirs")];
    const error = (tenantId: string, productId: string, errorCode: string, days: number, resolved = false) => ({ tenantId, productId, errorCode, errorMessage: "x", createdAt: ago(days), resolved });
    await db.insert(syncErrors).values([
      error(shop, ring, "inventory_drift", 0.1, true),
      error(shop, bag, "inventory_drift", 5), // older, still open
      error(shop, bag, "inventory_drift", 9, true), // older and over
      error(shop, ring, "ai_generate_failed", 0.2),
      error(shop, ring, "ai_generate_failed", 0.1), // the same product, tried again
      error(shop, bag, "ai_generate_failed", 0.1, true),
      error(other, theirs, "ai_generate_failed", 0.1),
      error(other, theirs, "inventory_drift", 0.1),
    ]);
    const draft = (tenantId: string, productId: string, days: number) => ({ tenantId, productId, sourceContentHash: "h", titleEn: "t", descriptionHtmlEn: "d", categoryCandidates: [], itemSpecifics: {}, condition: "USED_EXCELLENT", confidenceFlags: {}, createdAt: ago(days) });
    await db.insert(aiListingDraft).values([draft(shop, bag, 0.1), draft(shop, bag, 0.05), draft(shop, ring, 3), draft(other, theirs, 0.1)]);
    // Not due for a year: no worker of another test takes the pending one.
    const job = (tenant: string, type: string, status: string, days: number) =>
      db.execute(sql`INSERT INTO jobs (type, payload, status, updated_at, available_at) VALUES (${type}, ${JSON.stringify({ tenantId: tenant })}::jsonb, ${status}, ${ago(days).toISOString()}::timestamptz, now() + interval '1 year')`);
    await job(shop, "ebay_sync", "dead", 0.1);
    await job(shop, "ebay_sync", "dead", 2);
    await job(shop, "ebay_sync", "pending", 0.1);
    await job(other, "ebay_sync", "dead", 0.1);
    await job(other, "ai_generate", "dead", 0.1);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("counts this shop's own, never another's", async () => {
    expect(await getShopHealth(db, shop, ago(1))).toEqual({
      stock: { found: 1, open: 1 },
      english: { made: 1, open: 1 },
      stopped: [{ type: "ebay_sync", count: 1 }],
    });
    expect(await getShopHealth(db, other, ago(1))).toMatchObject({ stopped: [{ type: "ai_generate", count: 1 }, { type: "ebay_sync", count: 1 }] });
  });

  it("covers the period asked for", async () => {
    expect(await getShopHealth(db, shop, ago(7))).toEqual({
      stock: { found: 2, open: 1 },
      english: { made: 2, open: 1 },
      stopped: [{ type: "ebay_sync", count: 2 }],
    });
  });

  it("is all zero for a shop with nothing", async () => {
    expect(await getShopHealth(db, quiet, ago(30))).toEqual({ stock: { found: 0, open: 0 }, english: { made: 0, open: 0 }, stopped: [] });
  });
});
