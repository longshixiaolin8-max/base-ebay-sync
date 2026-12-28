import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { getTodaySummary } from "./today.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;
const NOW = new Date("2026-12-15T03:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

describe.skipIf(!DATABASE_URL)("getTodaySummary (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const idOf = (rows: Array<{ id: string }>) => rows[0]!.id;
    tenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('today-a') RETURNING id`));
    otherTenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('today-b') RETURNING id`));
    const product = async (t: string, sku: string) =>
      idOf(
        await db.execute<{ id: string }>(
          sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${t}, ${sku}, 'base', ${`title ${sku}`}, 100, 'h') RETURNING id`,
        ),
      );
    const p1 = await product(tenantId, "t-1");
    const p2 = await product(tenantId, "t-2");
    const p3 = await product(tenantId, "t-3");
    const pOther = await product(otherTenantId, "o-1");
    const order = (t: string, p: string, ext: string, channel: string, status: string, placed: string, extra = sql``) =>
      db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at) VALUES
        (${t}, ${p}, ${channel}, ${ext}, 1, ${status}, ${placed}::timestamptz) ${extra}`);
    await order(tenantId, p1, "old-paid", "ebay", "PAID", daysAgo(5));
    await order(tenantId, p2, "new-received", "base", "ORDER_RECEIVED", daysAgo(0.5));
    await order(tenantId, p1, "cancelled", "base", "CANCELLED", daysAgo(6));
    await order(tenantId, p3, "shipped-untracked", "ebay", "SHIPPED", daysAgo(4));
    await db.execute(sql`UPDATE orders SET tracking_number = 'JP123', shipped_at = now() WHERE external_order_id = 'shipped-untracked'`);
    await order(otherTenantId, pOther, "other", "ebay", "PAID", daysAgo(9));

    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, paused_reason)
      VALUES (${tenantId}, ${p1}, 'ebay', 'e1', 'published', 'loss_risk')`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, last_error)
      VALUES (${tenantId}, ${p2}, 'ebay', 'pending_approval', '赤字防止のため出品を保留しました: 仕入れ値が未入力')`);
    await db.execute(sql`INSERT INTO listing_holds (product_id, tenant_id, content_hash, gaps, missing_aspects, reason)
      VALUES (${p3}, ${tenantId}, 'h', '["no_category_rule"]'::jsonb, '[]'::jsonb, 'needs_merchant')`);
    await db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES
      (${tenantId}, 'ebay', ${p1}, 'x', 'x'), (${tenantId}, 'ebay', ${p2}, 'possible_double_sale', 'x'),
      (${otherTenantId}, 'ebay', ${pOther}, 'x', 'x'), (${otherTenantId}, 'ebay', ${pOther}, 'possible_double_sale', 'x')`);
  });

  afterAll(async () => {
    for (const table of ["sync_errors", "listing_holds", "channel_listings", "orders", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
    await db.$client.end();
  });

  it("collects this tenant's open work: unshipped (oldest first, overdue), tracking, holds, pauses, errors", async () => {
    const s = await getTodaySummary(db, tenantId, NOW);
    expect(s.unshipped.count).toBe(2);
    expect(s.unshipped.overdueCount).toBe(1);
    expect(s.unshipped.oldest.map((o) => o.externalOrderId)).toEqual(["old-paid", "new-received"]);
    expect(s.unshipped.oldest[0]!.title).toBe("title t-1");
    expect(s).toMatchObject({ trackingNotSynced: 1, listingHolds: 1, priceHolds: 1, pausedForLoss: 1, syncErrors: 2, doubleSales: 1, profitPolicySet: false });
    // The CANCELLED fixture has no cancelled_at (cancelled long ago, not through this service).
    expect(s).toMatchObject({ cancelRequests: 0, awaitingRestock: 0 });
  });

  it("counts eBay cancellation requests, and recent cancellations and returns whose stock nobody decided on", async () => {
    const [p] = await db.execute<{ id: string }>(sql`SELECT id FROM product_master WHERE tenant_id = ${tenantId} AND sku = 't-2'`);
    const cancelled = async (ext: string, at: string) =>
      (
        await db.execute<{ id: string }>(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, cancelled_at)
          VALUES (${tenantId}, ${p!.id}, 'ebay', ${ext}, 1, 'CANCELLED', ${at}::timestamptz, ${at}::timestamptz) RETURNING id`)
      )[0]!.id;
    await cancelled("c-new", daysAgo(1));
    const restocked = await cancelled("c-restocked", daysAgo(1));
    await cancelled("c-old", daysAgo(20));
    const back = async (ext: string, status: string, returned: string | null, refunded: string | null = null) =>
      (
        await db.execute<{ id: string }>(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, returned_at, refunded_at)
          VALUES (${tenantId}, ${p!.id}, 'ebay', ${ext}, 1, ${status}, ${daysAgo(60)}::timestamptz, ${returned}::timestamptz, ${refunded}::timestamptz) RETURNING id`)
      )[0]!.id;
    await back("c-returned", "RETURNED", daysAgo(2));
    await back("c-refunded", "REFUNDED", daysAgo(20), daysAgo(1));
    await back("c-returned-old", "RETURNED", daysAgo(20));
    await back("c-asked", "RETURN_REQUESTED", null);
    const declined = await back("c-declined", "RETURNED", daysAgo(2));
    await db.execute(sql`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES (${tenantId}, 'u', 'order_restock_declined', 'order', ${declined})`);
    await db.execute(sql`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES (${tenantId}, 'u', 'order_restocked', 'order', ${restocked})`);
    await db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, error_code, error_message) VALUES
      (${tenantId}, NULL, 'ebay_cancel_requested', 'x'), (${otherTenantId}, NULL, 'ebay_cancel_requested', 'x')`);
    await db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, error_code, error_message, resolved) VALUES (${tenantId}, NULL, 'ebay_cancel_requested', 'x', true)`);
    try {
      const s = await getTodaySummary(db, tenantId, NOW);
      expect(s).toMatchObject({ cancelRequests: 1, awaitingRestock: 3, syncErrors: 3 });
    } finally {
      await db.execute(sql`DELETE FROM audit_log WHERE tenant_id = ${tenantId}`);
      await db.execute(sql`DELETE FROM orders WHERE tenant_id = ${tenantId} AND external_order_id LIKE 'c-%'`);
      await db.execute(sql`DELETE FROM sync_errors WHERE error_code = 'ebay_cancel_requested' AND tenant_id IN (${tenantId}, ${otherTenantId})`);
    }
  });
});
