import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { EBAY_ACCOUNT_SWITCH_NOTE, switchEbayAccount } from "./ebay-account-switch.js";
import { getEbayListingSetup } from "./ebay-listing-setup.js";
import { computeSyncConfidence } from "./sync-confidence.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ebay-account-switch-test";

describe.skipIf(!DATABASE_URL)("switching a tenant to another eBay account (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  async function product(tenant: string, sku: string): Promise<string> {
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${tenant}, ${sku}, 't', 1000, 'base', 'h') RETURNING id`,
    );
    return row!.id;
  }
  async function listing(tenant: string, productId: string, status: string, externalId: string | null): Promise<void> {
    await db.execute(
      sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id, published_at, last_synced_price_usd_cents)
          VALUES (${tenant}, ${productId}, 'ebay', ${status}, ${externalId}, ${externalId ? sql`now()` : null}, ${externalId ? 1234 : null})`,
    );
  }
  async function connection(tenant: string, account: string): Promise<void> {
    await db.execute(
      sql`INSERT INTO oauth_connections (tenant_id, channel, external_account_id, encrypted_token, expires_at)
          VALUES (${tenant}, 'ebay', ${account}, 'enc', now() + interval '1 hour')`,
    );
  }
  async function ebayListings(tenant: string) {
    return db.execute<{ sku: string; status: string; external_id: string | null; published_at: Date | null; last_error: string | null; last_synced_price_usd_cents: number | null }>(
      sql`SELECT p.sku, l.status, l.external_id, l.published_at, l.last_error, l.last_synced_price_usd_cents
          FROM channel_listings l JOIN product_master p ON p.id = l.product_id
          WHERE l.tenant_id = ${tenant} AND l.channel = 'ebay' ORDER BY p.sku`,
    );
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    const scoped = sql`tenant_id IN (${tenantId}, ${otherTenantId})`;
    for (const table of ["sync_errors", "audit_log", "idempotency_keys", "oauth_connections", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
    await db.execute(
      sql`UPDATE tenants SET ebay_fulfillment_policy_id = 'fp', ebay_payment_policy_id = 'pp', ebay_return_policy_id = 'rp', ebay_location_key = 'loc', auto_publish_policy = NULL
          WHERE id IN (${tenantId}, ${otherTenantId})`,
    );
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    for (const table of ["sync_errors", "audit_log", "idempotency_keys", "oauth_connections", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("gives each shop its own ship-from place and policies, and nothing while one is missing", async () => {
    await db.execute(sql`UPDATE tenants SET ebay_location_key = 'other' WHERE id = ${otherTenantId}`);
    const setup = { merchantLocationKey: "loc", fulfillmentPolicyId: "fp", paymentPolicyId: "pp", returnPolicyId: "rp" };
    expect(await getEbayListingSetup(db, tenantId)).toEqual(setup);
    expect(await getEbayListingSetup(db, otherTenantId)).toEqual({ ...setup, merchantLocationKey: "other" });
    await db.execute(sql`UPDATE tenants SET ebay_return_policy_id = NULL WHERE id = ${tenantId}`);
    expect(await getEbayListingSetup(db, tenantId)).toBeNull();
  });

  it("changes nothing when the same eBay account connects again", async () => {
    await connection(tenantId, "seller-1");
    const p = await product(tenantId, "A");
    await listing(tenantId, p, "published", "A");
    expect(await switchEbayAccount(db, tenantId, "seller-1")).toEqual({ switched: false, listingsToRelist: 0, jobsDropped: 0, autoPublishStopped: false });
    expect((await ebayListings(tenantId))[0]).toMatchObject({ status: "published", external_id: "A" });
    const [t] = await db.execute<{ ebay_location_key: string | null }>(sql`SELECT ebay_location_key FROM tenants WHERE id = ${tenantId}`);
    expect(t!.ebay_location_key).toBe("loc");
  });

  it("drops the old account, and puts every eBay listing back to wait for the seller's approval", async () => {
    await connection(tenantId, "sandbox-user");
    await connection(otherTenantId, "sandbox-user");
    const a = await product(tenantId, "A");
    const b = await product(tenantId, "B");
    const c = await product(tenantId, "C");
    const d = await product(tenantId, "D");
    const e = await product(tenantId, "E");
    await listing(tenantId, a, "published", "A");
    await listing(tenantId, b, "pending_approval", null);
    await listing(tenantId, c, "error", "C");
    await listing(tenantId, d, "delisted", "D");
    await listing(tenantId, e, "update_pending", "E");
    const other = await product(otherTenantId, "X");
    await listing(otherTenantId, other, "published", "X");
    await db.execute(sql`INSERT INTO jobs (type, payload) VALUES ('ebay_sync', ${JSON.stringify({ type: "ebay_update", tenantId, productId: a })}::jsonb)`);
    await db.execute(sql`INSERT INTO jobs (type, payload) VALUES ('ebay_sync', ${JSON.stringify({ type: "ebay_update", tenantId: otherTenantId, productId: other })}::jsonb)`);
    await db.execute(sql`INSERT INTO jobs (type, payload) VALUES ('product_fetch', ${JSON.stringify({ tenantId })}::jsonb)`);
    for (const key of [`${tenantId}:ebay_publish:${a}:h`, `${tenantId}:ebay_update:${a}:h:1`, `${tenantId}:shopify_publish:${a}:h`, `${otherTenantId}:ebay_publish:${other}:h`]) {
      const owner = key.startsWith(otherTenantId) ? otherTenantId : tenantId;
      await db.execute(sql`INSERT INTO idempotency_keys (key, tenant_id, status, expires_at) VALUES (${key}, ${owner}, 'completed', now() + interval '1 day')`);
    }

    const result = await switchEbayAccount(db, tenantId, "real-seller");
    expect(result).toEqual({ switched: true, listingsToRelist: 3, jobsDropped: 1, autoPublishStopped: false });

    const rows = await ebayListings(tenantId);
    expect(rows.map((r) => [r.sku, r.status, r.external_id])).toEqual([
      ["A", "pending_approval", null],
      ["B", "pending_approval", null],
      ["C", "pending_approval", null],
      ["D", "delisted", null],
      ["E", "pending_approval", null],
    ]);
    expect(rows[0]).toMatchObject({ published_at: null, last_synced_price_usd_cents: null, last_error: EBAY_ACCOUNT_SWITCH_NOTE });
    expect(rows[1]!.last_error).toBeNull();

    const conns = await db.execute<{ tenant_id: string; external_account_id: string }>(
      sql`SELECT tenant_id, external_account_id FROM oauth_connections WHERE tenant_id IN (${tenantId}, ${otherTenantId}) AND channel = 'ebay'`,
    );
    expect(conns.map((c) => c.tenant_id)).toEqual([otherTenantId]);

    const [t] = await db.execute<Record<string, string | null>>(
      sql`SELECT ebay_fulfillment_policy_id, ebay_payment_policy_id, ebay_return_policy_id, ebay_location_key FROM tenants WHERE id = ${tenantId}`,
    );
    expect(Object.values(t!)).toEqual([null, null, null, null]);

    const keys = await db.execute<{ key: string }>(sql`SELECT key FROM idempotency_keys WHERE tenant_id IN (${tenantId}, ${otherTenantId}) ORDER BY key`);
    expect(keys.map((k) => k.key).sort()).toEqual([`${otherTenantId}:ebay_publish:${other}:h`, `${tenantId}:shopify_publish:${a}:h`].sort());

    const left = await db.execute<{ type: string; tenant: string }>(
      sql`SELECT type, payload->>'tenantId' AS tenant FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId}) ORDER BY type, tenant`,
    );
    expect(left.map((j) => [j.type, j.tenant === tenantId])).toEqual([
      ["ebay_sync", false],
      ["product_fetch", true],
    ]);

    // The other tenant is untouched.
    expect((await ebayListings(otherTenantId))[0]).toMatchObject({ status: "published", external_id: "X" });

    const [audit] = await db.execute<{ action: string; after: Record<string, number> }>(
      sql`SELECT action, after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'ebay_account_switched'`,
    );
    expect(audit!.after).toEqual({ previousAccounts: 1, listingsToRelist: 3, jobsDropped: 1, autoPublishStopped: false });

    // Running it again (a retry of the same connect) is a no-op.
    expect(await switchEbayAccount(db, tenantId, "real-seller")).toEqual({ switched: false, listingsToRelist: 0, jobsDropped: 0, autoPublishStopped: false });
  });

  const POLICY = { enabled: true, acknowledgedListingFees: true, minPriceJpy: null, maxPriceJpy: 50000, maxPerDay: 2, allowSellerStatedBrands: false };
  const setPolicy = (tenant: string) => db.execute(sql`UPDATE tenants SET auto_publish_policy = ${JSON.stringify(POLICY)}::jsonb WHERE id = ${tenant}`);
  const policyOf = async (tenant: string) =>
    (await db.execute<{ auto_publish_policy: Record<string, unknown> }>(sql`SELECT auto_publish_policy FROM tenants WHERE id = ${tenant}`))[0]!.auto_publish_policy;
  const audited = (tenant: string, action: string, entityId: string, at: string) =>
    db.execute(
      sql`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, created_at) VALUES (${tenant}, 'x', ${action}, 'oauth_connection', ${entityId}, ${at}::timestamptz)`,
    );

  it("turns auto-publish off on the new account, for this seller only, and forgets eBay's cached answers", async () => {
    await connection(tenantId, "sandbox-user");
    await setPolicy(tenantId);
    await setPolicy(otherTenantId);
    for (const key of ["suggest:switch-test", "aspectspec:v1:switch-test", "conditions:v1:switch-test", "market:v1:switch-test", "tr:switch-test"]) {
      await db.execute(sql`INSERT INTO ebay_taxonomy_cache (key, value) VALUES (${key}, '[]'::jsonb) ON CONFLICT (key) DO NOTHING`);
    }
    expect(await switchEbayAccount(db, tenantId, "real-seller")).toMatchObject({ switched: true, autoPublishStopped: true });
    // Only the two agreements go; the seller's own conditions stay.
    expect(await policyOf(tenantId)).toEqual({ ...POLICY, enabled: false, acknowledgedListingFees: false });
    expect(await policyOf(otherTenantId)).toEqual(POLICY);
    const left = await db.execute<{ key: string }>(sql`SELECT key FROM ebay_taxonomy_cache WHERE key LIKE '%switch-test'`);
    expect(left.map((r) => r.key)).toEqual(["tr:switch-test"]);
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key LIKE '%switch-test'`);
  });

  it("keeps auto-publish on when the same account connects again", async () => {
    await connection(tenantId, "seller-1");
    await setPolicy(tenantId);
    expect((await switchEbayAccount(db, tenantId, "seller-1")).switched).toBe(false);
    expect(await policyOf(tenantId)).toEqual(POLICY);
  });

  it("also cleans up when the seller disconnected the old account first", async () => {
    await audited(tenantId, "oauth_connected", "ebay/sandbox-user", "2026-12-15T00:00:00Z");
    await audited(tenantId, "oauth_connected", "base/shop", "2026-12-16T00:00:00Z");
    await audited(tenantId, "oauth_disconnected", "ebay", "2026-12-20T00:00:00Z");
    const a = await product(tenantId, "A");
    await listing(tenantId, a, "published", "A");
    await setPolicy(tenantId);

    // The same account coming back changes nothing.
    expect((await switchEbayAccount(db, tenantId, "sandbox-user")).switched).toBe(false);
    expect((await ebayListings(tenantId))[0]).toMatchObject({ status: "published", external_id: "A" });

    expect(await switchEbayAccount(db, tenantId, "real-seller")).toEqual({ switched: true, listingsToRelist: 1, jobsDropped: 0, autoPublishStopped: true });
    expect((await ebayListings(tenantId))[0]).toMatchObject({ status: "pending_approval", external_id: null });
    // Saving the connection failed and the seller tries again: already cleaned up.
    expect((await switchEbayAccount(db, tenantId, "real-seller")).switched).toBe(false);
  });

  it("does nothing on a seller's very first eBay connection", async () => {
    await setPolicy(tenantId);
    expect((await switchEbayAccount(db, tenantId, "seller-1")).switched).toBe(false);
    expect(await policyOf(tenantId)).toEqual(POLICY);
  });

  it("does not hold the old account's errors against the new one, but still counts new errors", async () => {
    const pollFailed = (tenant: string, ago: string) =>
      db.execute(
        sql`INSERT INTO sync_errors (tenant_id, channel, error_code, error_message, created_at)
            VALUES (${tenant}, 'ebay', 'sales_poll_failed', 'eBay API error 401: Invalid access token', now() - ${ago}::interval)`,
      );
    await connection(tenantId, "sandbox-user");
    for (let i = 1; i <= 6; i++) {
      await pollFailed(tenantId, `${i} minutes`);
      await pollFailed(otherTenantId, `${i} minutes`);
    }
    expect(await computeSyncConfidence(db, tenantId, "ebay")).toMatchObject({ score: 0, failureCount: 6 });

    await switchEbayAccount(db, tenantId, "real-user");
    expect(await computeSyncConfidence(db, tenantId, "ebay")).toMatchObject({ score: 100, failureCount: 0 });
    // Another shop did not switch: its errors still count.
    expect(await computeSyncConfidence(db, otherTenantId, "ebay")).toMatchObject({ score: 0, failureCount: 6 });

    await pollFailed(tenantId, "-1 seconds");
    expect(await computeSyncConfidence(db, tenantId, "ebay")).toMatchObject({ score: 0, failureCount: 1 });
  });
});
