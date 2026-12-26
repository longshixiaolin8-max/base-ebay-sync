import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { resolveTrackingErrors, setEbayOrderTracking } from "./orders.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("tracking number of a shipped eBay order (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;
  const idOf = (rows: Array<{ id: string }>) => rows[0]!.id;
  const tracking = { trackingNumber: "EN123456789JP", shippingCarrierCode: "JapanPost" };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('tracking-a') RETURNING id`));
    otherTenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('tracking-b') RETURNING id`));
    productId = idOf(await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, 'base-1', 'base', 't', 100, 'h') RETURNING id`,
    ));
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM sync_jobs WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM orders WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
    await db.$client.end();
  });

  const order = async (ref: string, channel: string, status: string, synced = false) =>
    idOf(await db.execute<{ id: string }>(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, ebay_tracking_synced_at)
      VALUES (${tenantId}, ${productId}, ${channel}, ${ref}, 1, ${status}, now(), ${synced ? sql`now()` : null}) RETURNING id`));

  it("changes only this shop's shipped eBay orders eBay has no number for", async () => {
    const shipped = await order("shipped", "ebay", "SHIPPED");
    expect(await setEbayOrderTracking(db, otherTenantId, shipped, tracking)).toBeUndefined();
    expect(await setEbayOrderTracking(db, tenantId, shipped, tracking)).toMatchObject({ id: shipped, ...tracking });
    for (const id of [await order("base", "base", "SHIPPED"), await order("early", "ebay", "ALLOCATED"), await order("done", "ebay", "SHIPPED", true)]) {
      expect(await setEbayOrderTracking(db, tenantId, id, tracking)).toBeUndefined();
    }
  });

  it("clears only the tracking failures of that job", async () => {
    const job = async (key: string) =>
      idOf(await db.execute<{ id: string }>(sql`INSERT INTO sync_jobs (tenant_id, type, idempotency_key, payload, status) VALUES (${tenantId}, 'ebay_tracking_upload', ${key}, '{}'::jsonb, 'failed') RETURNING id`));
    const [mine, other] = [await job("a"), await job("b")];
    const fail = (jobId: string, code: string) =>
      db.execute(sql`INSERT INTO sync_errors (tenant_id, job_id, channel, error_code, error_message) VALUES (${tenantId}, ${jobId}, 'ebay', ${code}, 'x')`);
    await fail(mine, "ebay_tracking_sync_failed");
    await fail(mine, "something_else");
    await fail(other, "ebay_tracking_sync_failed");
    await resolveTrackingErrors(db, tenantId, mine);
    const left = await db.execute<{ job_id: string; error_code: string }>(sql`SELECT job_id, error_code FROM sync_errors WHERE tenant_id = ${tenantId} AND NOT resolved ORDER BY error_code`);
    expect([...left].map((r) => [r.job_id, r.error_code])).toEqual([[other, "ebay_tracking_sync_failed"], [mine, "something_else"]]);
  });
});
