import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { channelListings, inventoryEvents, productMaster, syncErrors, tenants } from "./schema.js";
import { computeSyncConfidence, scoreSyncConfidence } from "./sync-confidence.js";

describe("scoreSyncConfidence", () => {
  const none = { successCount: 0, failureCount: 0, totalEventCount: 0, outOfOrderEventCount: 0 };

  it("scores 100 with no recent activity — absence of evidence isn't evidence of a problem", () => {
    expect(scoreSyncConfidence(none)).toBe(100);
  });

  it("scores 0 when every attempt failed, and 100 when every attempt succeeded", () => {
    expect(scoreSyncConfidence({ ...none, failureCount: 3 })).toBe(0);
    expect(scoreSyncConfidence({ ...none, successCount: 2, totalEventCount: 2 })).toBe(100);
  });

  it("averages only the components that have samples", () => {
    // 2 successes / 2 failures -> 50; 3 applied / 4 events -> 75
    expect(scoreSyncConfidence({ successCount: 2, failureCount: 2, totalEventCount: 4, outOfOrderEventCount: 1 })).toBe(63);
    // no attempts: the event component alone decides
    expect(scoreSyncConfidence({ ...none, totalEventCount: 4, outOfOrderEventCount: 1 })).toBe(75);
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

/** The same scenarios the score has always been held to, now against real rows: the
 *  counting (pattern filter, distinct products, "unchanged" exclusion, window, tenant and
 *  channel scoping) happens in SQL. */
describe.skipIf(!DATABASE_URL)("computeSyncConfidence (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const products: Record<string, string> = {};

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    // Left behind, these shops add up: other tests go through every shop there is.
    const mine = sql`(SELECT id FROM tenants WHERE name IN ('sync-confidence', 'sync-confidence-other'))`;
    for (const t of ["sync_errors", "inventory_events", "channel_listings", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN ${mine}`);
    await db.execute(sql`DELETE FROM tenants WHERE name IN ('sync-confidence', 'sync-confidence-other')`);
    await db.$client.end();
  });

  beforeEach(async () => {
    const [t] = await db.insert(tenants).values({ name: "sync-confidence" }).returning({ id: tenants.id });
    const [o] = await db.insert(tenants).values({ name: "sync-confidence-other" }).returning({ id: tenants.id });
    tenantId = t!.id;
    otherTenantId = o!.id;
    for (const key of ["a", "b", "c"]) {
      const [p] = await db
        .insert(productMaster)
        .values({ tenantId, sku: `sc-${key}-${tenantId}`, sourceChannel: "base", title: key, descriptionJa: "", priceJpy: 1000, images: [], status: "draft", contentHash: "h" })
        .returning({ id: productMaster.id });
      products[key] = p!.id;
    }
  });

  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

  async function errors(rows: Array<{ productId?: string | null; message: string; channel?: string; at?: Date; tenant?: string }>) {
    for (const r of rows) {
      await db.insert(syncErrors).values({
        tenantId: r.tenant ?? tenantId,
        channel: r.channel ?? "ebay",
        productId: r.productId ?? null,
        errorCode: "x",
        errorMessage: r.message,
        createdAt: r.at ?? ago(1),
      });
    }
  }
  async function listings(keys: string[], channel = "ebay", at = ago(1)) {
    for (const k of keys) {
      await db.insert(channelListings).values({ tenantId, productId: products[k]!, channel, status: "published", lastSyncedAt: at });
    }
  }
  async function events(rows: Array<{ applied: boolean; skippedReason?: string }>, channel = "base") {
    for (const r of rows) {
      await db.insert(inventoryEvents).values({
        tenantId,
        productId: products.a!,
        channel,
        eventType: "base_stock_report",
        sequenceAt: new Date(),
        applied: r.applied,
        skippedReason: r.skippedReason ?? null,
        createdAt: ago(1),
      });
    }
  }

  it("scores 100 with no recent activity", async () => {
    const r = await computeSyncConfidence(db, tenantId, "ebay");
    expect(r).toMatchObject({ score: 100, successCount: 0, failureCount: 0 });
  });

  it("counts successes and genuine API errors, scoring 0 when everything failed", async () => {
    await errors([
      { productId: products.a, message: "eBay API error 500: internal server error" },
      { productId: products.b, message: "eBay API error 503: service unavailable" },
      { productId: products.c, message: "eBay API error 400: invalid category" },
    ]);
    const r = await computeSyncConfidence(db, tenantId, "ebay");
    expect(r).toMatchObject({ score: 0, failureCount: 3, successCount: 0 });
  });

  it("averages the error-rate and reversal-rate components", async () => {
    await errors([
      { productId: products.a, message: "BASE API error 500: internal server error", channel: "base" },
      { productId: products.b, message: "BASE API error 429: rate limited", channel: "base" },
    ]);
    await listings(["a", "b"], "base");
    await events([{ applied: true }, { applied: true }, { applied: true }, { applied: false, skippedReason: "out_of_order" }]);
    const r = await computeSyncConfidence(db, tenantId, "base");
    expect(r).toMatchObject({ score: 63, successCount: 2, failureCount: 2, outOfOrderEventCount: 1, totalEventCount: 4 });
  });

  it("does not let an unrelated AI-generation failure tagged with this channel count against it", async () => {
    await errors([
      { message: "Too many tokens per day, please wait before trying again." },
      { message: "Too many tokens per day, please wait before trying again." },
    ]);
    await listings(["a", "b"]);
    const r = await computeSyncConfidence(db, tenantId, "ebay");
    expect(r).toMatchObject({ failureCount: 0, score: 100 });
  });

  it("counts repeated failures of one stuck product once, two products twice, and product-less rows each", async () => {
    await errors(Array.from({ length: 6 }, () => ({ productId: products.a, message: "eBay API error 400: selling privilege required" })));
    expect((await computeSyncConfidence(db, tenantId, "ebay")).failureCount).toBe(1);

    await errors([{ productId: products.b, message: "eBay API error 500: internal server error" }]);
    expect((await computeSyncConfidence(db, tenantId, "ebay")).failureCount).toBe(2);

    await errors([{ message: "eBay API error 401: unauthorized" }, { message: "eBay API error 401: unauthorized" }]);
    expect((await computeSyncConfidence(db, tenantId, "ebay")).failureCount).toBe(4);
  });

  it("does not let ordinary 'nothing changed' BASE polls count against the reversal rate", async () => {
    await events([{ applied: true }, { applied: false, skippedReason: "unchanged" }, { applied: false, skippedReason: "unchanged" }]);
    const r = await computeSyncConfidence(db, tenantId, "base");
    expect(r).toMatchObject({ totalEventCount: 1, outOfOrderEventCount: 0, score: 100 });
  });

  it("only looks at this tenant, this channel and the window", async () => {
    await errors([
      { productId: products.a, message: "eBay API error 500: x", at: ago(30) }, // outside 24h
      { productId: products.b, message: "eBay API error 500: x", channel: "shopify" },
      { message: "eBay API error 500: x", tenant: otherTenantId },
    ]);
    await listings(["c"], "ebay", ago(30));
    const r = await computeSyncConfidence(db, tenantId, "ebay");
    expect(r).toMatchObject({ successCount: 0, failureCount: 0, score: 100 });
    expect((await computeSyncConfidence(db, tenantId, "ebay", 48)).failureCount).toBe(1);
  });

  it("uses the indexes added for it (no sequential scan of the whole table)", async () => {
    const plans: unknown[] = [];
    // With hardly a row in the tables every index costs the same, and which one is used is chance.
    // So: a shop with many rows beside this one, undone at the end.
    const undone = new Error("undone");
    const measured = db.transaction(async (tx) => {
      // Pin to one connection: a pooled SET would land on whichever connection ran it.
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, status, content_hash)
        SELECT ${otherTenantId}, 'many-' || n, 'base', 'x', '', 1, '[]', 'draft', 'h' FROM generate_series(1, 2000) n`);
      await tx.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, last_synced_at) SELECT tenant_id, id, 'ebay', 'published', now() FROM product_master WHERE tenant_id = ${otherTenantId}`);
      await tx.execute(sql`INSERT INTO sync_errors (tenant_id, product_id, channel, error_code, error_message) SELECT tenant_id, id, 'ebay', 'x', 'x' FROM product_master WHERE tenant_id = ${otherTenantId}`);
      await tx.execute(sql`INSERT INTO inventory_events (tenant_id, product_id, channel, event_type, sequence_at, quantity_delta, applied) SELECT tenant_id, id, 'base', 'sale', now(), 1, true FROM product_master WHERE tenant_id = ${otherTenantId}`);
      await tx.execute(sql`ANALYZE channel_listings, sync_errors, inventory_events`);
      for (const q of [
        sql`EXPLAIN SELECT count(*) FROM sync_errors WHERE tenant_id = ${tenantId} AND channel = 'ebay' AND created_at >= now() - interval '1 day'`,
        sql`EXPLAIN SELECT count(*) FROM channel_listings WHERE tenant_id = ${tenantId} AND channel = 'ebay' AND last_synced_at >= now() - interval '1 day'`,
        sql`EXPLAIN SELECT count(*) FROM inventory_events WHERE tenant_id = ${tenantId} AND channel = 'base' AND created_at >= now() - interval '1 day'`,
      ]) {
        plans.push(await tx.execute(q));
      }
      throw undone;
    });
    await expect(measured).rejects.toBe(undone);
    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(JSON.stringify(plan)).toMatch(/_tenant_channel_\w+_idx/);
    }
  });
});
