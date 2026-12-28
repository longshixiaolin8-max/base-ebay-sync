import type { EbayAdapter } from "@ai-ec/adapter-ebay";
import { contentHash } from "@ai-ec/core";
import { createDbClient, recordProductChange, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** A live listing whose BASE price jumps, or whose stock moves oddly (decision 180). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "big-price-change-test";
let db: Database;

const updateListing = vi.fn(async (..._args: unknown[]) => undefined);
const setInventory = vi.fn(async (..._args: unknown[]) => undefined);
const claimed: { id: string; payload: unknown; attempts: number }[] = [];
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  getAppCredentials: async () => ({}),
  listConnectedAccountIds: async () => ["account"],
  getValidAccessToken: async () => "token",
  checkConditionForCategory: async () => ({ status: "ok", send: "NEW" }),
  fetchFxRate: async () => ({ fxRateUsdPerJpy: 0.0065 }),
  // Only this file's own jobs: other files share the queue.
  claimJobs: async () => claimed.splice(0),
  createEbayAdapter: () =>
    ({ updateListing, setInventory, getApplicationAccessToken: async () => "app", getRequiredItemAspects: async () => [] }) as unknown as EbayAdapter,
}));
const { handler } = await import("./handler.js");

const text = { title: "見本の腕輪", descriptionHtml: "見本です。", images: [] as string[] };
const hashAt = (priceJpy: number, title = text.title) => contentHash({ ...text, title, priceJpy });

describe.skipIf(!DATABASE_URL)("a big change on BASE to a product on eBay (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const tables = ["sync_errors", "inventory_events", "inventory_master", "channel_listings", "ai_listing_draft", "product_changes", "audit_log", "idempotency_keys", "usage_counters", "product_master"];
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of tables) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  const baseChanges = (yen: number) => db.execute(sql`UPDATE product_master SET price_jpy = ${yen}, content_hash = ${hashAt(yen)} WHERE id = ${product}`);
  /** Runs one eBay update; gives back how its job ended. */
  async function run() {
    const payload = { type: "ebay_update" as const, tenantId: tenant, productId: product };
    const { id } = await one<{ id: string }>(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_sync', ${JSON.stringify(payload)}::jsonb, 'processing') RETURNING id`);
    claimed.push({ id, payload, attempts: 0 });
    updateListing.mockClear();
    setInventory.mockClear();
    await handler();
    return one<{ status: string; attempts: number; later: boolean }>(sql`SELECT status, attempts, available_at > now() + interval '5 minutes' AS later FROM jobs WHERE id = ${id}`);
  }
  const sent = () => updateListing.mock.calls[0]?.[2] as { priceUsd?: number; quantity?: number; titleEn?: string } | undefined;
  const notices = async () => (await db.execute<{ c: string; m: string }>(sql`SELECT error_code AS c, error_message AS m FROM sync_errors WHERE tenant_id = ${tenant} AND NOT resolved`)).map((r) => r);
  const listing = () => one<{ status: string; error: string | null; yen: number }>(sql`SELECT status, last_error AS error, last_synced_price_jpy AS yen FROM channel_listings WHERE product_id = ${product}`);

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    claimed.length = 0;
    await clear();
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', ${text.title}, ${text.descriptionHtml}, 10000, ${hashAt(10000)}, 'active') RETURNING id`)).id;
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, source_price_jpy, suggested_price_usd_cents, price_set_by, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
      VALUES (${tenant}, ${product}, ${hashAt(10000)}, 10000, 10000, 'merchant', 'Sample Bracelet', '<p>x</p>', '[{"ebayCategoryId":"1","label":"Cat"}]', '{}', '{}', 'NEW')`);
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenant}, ${product}, 8)`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, published_at, last_synced_price_jpy, last_synced_price_usd_cents) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published', now(), 10000, 10000)`);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("still sends stock and text, keeps eBay's price, and says so once", async () => {
    await baseChanges(20000);
    expect(await run()).toMatchObject({ status: "completed", attempts: 0 });
    expect(sent()).toMatchObject({ titleEn: "Sample Bracelet" });
    expect(sent()!.quantity).toBeGreaterThan(0);
    expect(sent()!.priceUsd).toBeUndefined();
    expect(await listing()).toEqual({ status: "published", error: null, yen: 10000 });
    await run();
    const open = await notices();
    expect(open.map((n) => n.c)).toEqual(["price_swing_hold"]);
    expect(open[0]!.m).toMatch(/¥10,000.*¥20,000/);
  });

  it("goes on when BASE goes back, and takes an ordinary change as before", async () => {
    await baseChanges(1000);
    await run();
    await baseChanges(12000);
    await run();
    expect(sent()!.priceUsd).toBe(120);
    expect(await notices()).toEqual([]);
  });

  it("sends the price the seller decides on the product's page, and the notice goes", async () => {
    await baseChanges(20000);
    await run();
    // What apply-dynamic-price writes (admin-api, draft-price.pg.test.ts).
    await db.execute(sql`UPDATE ai_listing_draft SET suggested_price_usd_cents = 15000, source_content_hash = ${hashAt(20000)}, source_price_jpy = 20000 WHERE product_id = ${product}`);
    await db.execute(sql`UPDATE channel_listings SET last_synced_price_jpy = 20000 WHERE product_id = ${product}`);
    await run();
    expect(sent()!.priceUsd).toBe(150);
    expect(await notices()).toEqual([]);
  });

  it("sends a price the seller set in this service, but not one BASE changed after that", async () => {
    const byUs = (before: number, after: number) => recordProductChange(db, { tenantId: tenant, productId: product, source: "admin", actor: "u", fields: { priceJpy: { before, after } }, baseContentHash: null, channels: [] });
    await byUs(10000, 20000);
    await baseChanges(1000); // e.g. a slip on BASE's own screen
    await run();
    expect(sent()!.priceUsd).toBeUndefined();
    await baseChanges(20000);
    await run();
    expect(sent()!.priceUsd).toBe(200);
    expect(await notices()).toEqual([]);
  });

  it("ends the notice of another price on eBay only when a price went with the update (decision 203)", async () => {
    await db.execute(sql`INSERT INTO sync_errors (tenant_id, product_id, channel, error_code, error_message) VALUES (${tenant}, ${product}, 'ebay', 'ebay_price_changed', 'x')`);
    await baseChanges(20000); // the price is held back
    await run();
    expect(sent()!.priceUsd).toBeUndefined();
    expect((await notices()).map((n) => n.c)).toContain("ebay_price_changed");
    await baseChanges(10000);
    await run();
    expect(sent()!.priceUsd).toBe(100);
    expect(await notices()).toEqual([]);
  });

  it("waits for unusual sales to pass instead of giving up, with the stock sent", async () => {
    for (let i = 0; i < 6; i++) {
      await db.execute(sql`INSERT INTO inventory_events (tenant_id, product_id, channel, event_type, quantity_delta, sequence_at, applied) VALUES (${tenant}, ${product}, 'base', 'sale', 1, now(), true)`);
    }
    expect(await run()).toMatchObject({ status: "pending", attempts: 0, later: true });
    expect(updateListing).not.toHaveBeenCalled();
    expect(setInventory).toHaveBeenCalledWith("token", "base-100000001", expect.any(Number));
    expect(await notices()).toEqual([]);
    expect(await listing()).toMatchObject({ status: "published", error: null });
  });

  it("is not stopped by one or two pieces selling or coming back", async () => {
    for (const [i, n] of [1, 2, 0, 3].entries()) {
      await db.execute(sql`INSERT INTO inventory_events (tenant_id, product_id, channel, event_type, absolute_quantity, sequence_at, applied) VALUES (${tenant}, ${product}, 'base', 'base_stock_report', ${n}, now() - ${`${10 - i} minutes`}::interval, true)`);
    }
    expect(await run()).toMatchObject({ status: "completed" });
    expect(updateListing).toHaveBeenCalledOnce();
  });
});
