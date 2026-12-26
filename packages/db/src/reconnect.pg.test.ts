import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isChannelIsolated } from "./channel-isolation.js";
import { createDbClient, type Database } from "./client.js";
import { resumeJobsAfterReconnect } from "./reconnect.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "reconnect-test";

describe.skipIf(!DATABASE_URL)("connecting a site again (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const products: Record<string, string> = {};

  async function job(tenant: string, type: string, payload: object, status = "dead"): Promise<void> {
    await db.execute(sql`
      INSERT INTO jobs (type, payload, status, attempts, available_at)
      VALUES (${type}, ${JSON.stringify({ ...payload, tenantId: tenant })}::jsonb, ${status}, 5, now() - interval '1 day')`);
  }
  const waiting = async () =>
    [
      ...(await db.execute<{ note: string }>(sql`
        SELECT payload->>'note' AS note FROM jobs
        WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId}) AND status = 'pending' AND attempts = 0 AND available_at > now() - interval '1 minute'
        ORDER BY 1`)),
    ].map((r) => r.note);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    for (const [name, status, externalId] of [
      ["live", "published", "sku-live"],
      ["never", "error", null],
      ["ended", "delisted", null],
    ] as const) {
      products[name] = (
        await db.execute<{ id: string }>(sql`
          INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${tenantId}, ${`rc-${name}`}, 't', 1000, 'base', 'h') RETURNING id`)
      )[0]!.id;
      await db.execute(sql`
        INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenantId}, ${products[name]!}, 'ebay', ${status}, ${externalId})`);
    }
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
    await job(tenantId, "ebay_sync", { type: "ebay_update", productId: products.live, note: "live update" });
    await job(tenantId, "ebay_sync", { type: "ebay_update", productId: products.never, note: "never listed" });
    await job(tenantId, "ebay_sync", { type: "ebay_update", productId: products.ended, note: "ended" });
    await job(tenantId, "ebay_sync", { type: "ebay_publish", productId: products.never, note: "first listing" });
    await job(tenantId, "ebay_sync", { type: "ebay_tracking_upload", orderId: "o1", note: "tracking" });
    await job(tenantId, "inventory_sync", { type: "sale_detected", note: "sale" });
    await job(tenantId, "ebay_sync", { type: "ebay_update", productId: products.live, note: "done" }, "completed");
    await job(tenantId, "ai_generate", { productId: products.live, note: "ai" });
    await job(otherTenantId, "inventory_sync", { type: "sale_detected", note: "other shop" });
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
    for (const table of ["sync_errors", "oauth_connections", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("eBay: sales, updates of live listings and tracking numbers go again; a first listing never does", async () => {
    expect(await resumeJobsAfterReconnect(db, tenantId, "ebay")).toBe(3);
    expect(await waiting()).toEqual(["live update", "sale", "tracking"]);
    expect(await resumeJobsAfterReconnect(db, tenantId, "ebay")).toBe(0);
  });

  it("BASE: only the sales it was never told about", async () => {
    expect(await resumeJobsAfterReconnect(db, tenantId, "base")).toBe(1);
    expect(await waiting()).toEqual(["sale"]);
  });

  it("an expired login stops holding the shop back the moment it connects again", async () => {
    await db.execute(sql`
      INSERT INTO oauth_connections (tenant_id, channel, external_account_id, encrypted_token, expires_at, updated_at)
      VALUES (${tenantId}, 'ebay', 'seller', 'enc', now(), now() - interval '1 hour')`);
    await db.execute(sql`
      INSERT INTO sync_errors (tenant_id, channel, error_code, error_message)
      VALUES (${tenantId}, 'ebay', 'ebay_update_failed', 'Access token for ebay/seller expired and no refresh token is stored')`);
    expect((await isChannelIsolated(db, tenantId, "ebay")).isolated).toBe(true);
    await db.execute(sql`UPDATE oauth_connections SET updated_at = now() WHERE tenant_id = ${tenantId}`);
    expect((await isChannelIsolated(db, tenantId, "ebay")).isolated).toBe(false);
  });
});
