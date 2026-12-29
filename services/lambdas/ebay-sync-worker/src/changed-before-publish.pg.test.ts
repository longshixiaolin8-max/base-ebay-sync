import type { EbayAdapter } from "@ai-ec/adapter-ebay";
import { contentHash } from "@ai-ec/core";
import { approvedContentKey, CHANGED_AFTER_APPROVAL, createDbClient, PLAN_STOPPED_AT_SCHEDULE, SOLD_OUT_AT_SCHEDULE, upsertListingHold, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Approved, then changed on BASE before it reached eBay (decision 181). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "changed-before-publish-test";
let db: Database;

let baseSays: "ok" | "hidden" = "ok";
const createListing = vi.fn(async (..._args: unknown[]) => ({ externalId: "base-100000001" }));
const updateListing = vi.fn(async (..._args: unknown[]) => ({}));
const claimed: { id: string; payload: unknown; attempts: number }[] = [];
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  getAppCredentials: async () => ({}),
  listConnectedAccountIds: async () => ["account"],
  getValidAccessToken: async () => "token",
  checkBaseItemForEbay: async () => baseSays,
  measureImageSize: async () => ({ width: 1280, height: 1280 }),
  checkConditionForCategory: async () => ({ status: "ok", send: "NEW" }),
  fetchFxRate: async () => ({ fxRateUsdPerJpy: 0.0065 }),
  // Only this file's own jobs: other files share the queue.
  claimJobs: async () => claimed.splice(0, 1),
  createEbayAdapter: () =>
    ({ createListing, updateListing, getApplicationAccessToken: async () => "app", getRequiredItemAspects: async () => [] }) as unknown as EbayAdapter,
}));
const { handler } = await import("./handler.js");
const { HIDDEN_ON_BASE_MESSAGE } = await import("@ai-ec/lambda-shared");

const text = { title: "見本の腕輪", descriptionHtml: "見本です。", images: ["https://img.example/1.jpg"] };
const hashAt = (priceJpy: number, title = text.title) => contentHash({ ...text, title, priceJpy });

describe.skipIf(!DATABASE_URL)("a product changed on BASE between the approval and eBay (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const tables = ["listing_holds", "sync_errors", "inventory_events", "inventory_master", "channel_listings", "ai_listing_draft", "audit_log", "idempotency_keys", "usage_counters", "product_master"];
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of tables) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  const baseChanges = (title: string) => db.execute(sql`UPDATE product_master SET title = ${title}, content_hash = ${hashAt(10000, title)} WHERE id = ${product}`);
  const rewrites = () => db.execute<{ first: boolean | null }>(sql`SELECT (payload ->> 'reviewFirst')::boolean AS first FROM jobs WHERE type = 'ai_generate' AND payload ->> 'productId' = ${product}`);
  const listing = () => one<{ status: string; error: string | null }>(sql`SELECT status, last_error AS error FROM channel_listings WHERE product_id = ${product}`);
  /** The approved publish job, run again each time it comes due. */
  let job: { id: string; payload: unknown };
  async function run() {
    claimed.push({ ...job, attempts: 0 });
    await handler();
    return (await one<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${job.id}`)).status;
  }
  const draftFor = (title: string, titleEn: string) => db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, source_price_jpy, suggested_price_usd_cents, price_set_by, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
      VALUES (${tenant}, ${product}, ${hashAt(10000, title)}, 10000, 10000, 'merchant', ${titleEn}, '<p>x</p>', '[{"ebayCategoryId":"1","label":"Cat"}]', '{}', '{}', 'NEW')`);

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    claimed.length = 0;
    baseSays = "ok";
    await clear();
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status, ebay_location_key, ebay_fulfillment_policy_id, ebay_payment_policy_id, ebay_return_policy_id) VALUES (${NAME}, 'pro', 'active', 'shop', 'f', 'p', 'r') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', ${text.title}, ${text.descriptionHtml}, 10000, ${JSON.stringify(text.images)}::jsonb, ${hashAt(10000)}, 'active') RETURNING id`)).id;
    await draftFor(text.title, "Sample Bracelet");
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenant}, ${product}, 8)`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status) VALUES (${tenant}, ${product}, 'ebay', 'pending_approval')`);
    const payload = { type: "ebay_publish", tenantId: tenant, productId: product, approvedContent: await approvedContentKey(db, tenant, product) };
    job = { id: (await one<{ id: string }>(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_sync', ${JSON.stringify(payload)}::jsonb, 'processing') RETURNING id`)).id, payload };
    createListing.mockClear();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("at the reserved time, lists what is still in stock on a running plan, and says why otherwise", async () => {
    job.payload = { ...(job.payload as object), scheduledFor: new Date().toISOString() };
    await db.execute(sql`UPDATE inventory_master SET quantity = 0 WHERE product_id = ${product}`);
    expect([await run(), await listing()]).toEqual(["completed", { status: "pending_approval", error: SOLD_OUT_AT_SCHEDULE }]);
    await db.execute(sql`UPDATE inventory_master SET quantity = 8 WHERE product_id = ${product}`);
    await db.execute(sql`UPDATE tenants SET status = 'canceled_grace' WHERE id = ${tenant}`);
    expect([await run(), await listing()]).toEqual(["completed", { status: "pending_approval", error: PLAN_STOPPED_AT_SCHEDULE }]);
    expect(createListing).not.toHaveBeenCalled();
    await db.execute(sql`UPDATE tenants SET status = 'active' WHERE id = ${tenant}`);
    await run();
    expect(createListing).toHaveBeenCalledOnce();
    expect(await listing()).toEqual({ status: "published", error: null });
  });

  it("approved twice at the same moment: listed once, and the second one finds it there", async () => {
    createListing.mockImplementation(() => new Promise((r) => setTimeout(() => r({ externalId: "base-100000001" }), 60)));
    const second = { ...job, id: (await one<{ id: string }>(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_sync', ${JSON.stringify(job.payload)}::jsonb, 'processing') RETURNING id`)).id };
    const runs = [job, second].map((j) => {
      claimed.push({ ...j, attempts: 0 });
      return handler();
    });
    await Promise.all(runs);
    createListing.mockImplementation(async () => ({ externalId: "base-100000001" }));
    expect(createListing).toHaveBeenCalledOnce();
    expect(await listing()).toEqual({ status: "published", error: null });
    // The one that came second is tried again, and then only brings the listing up to date.
    const waiting = await db.execute<{ id: string; status: string }>(sql`SELECT id, status FROM jobs WHERE id IN (${job.id}, ${second.id}) ORDER BY status`);
    expect(waiting.map((j) => j.status)).toEqual(["completed", "pending"]);
    job = { ...job, id: waiting[1]!.id };
    expect(await run()).toBe("completed");
    expect(createListing).toHaveBeenCalledOnce();
    expect(updateListing).toHaveBeenCalledOnce();
    expect(await listing()).toEqual({ status: "published", error: null });
  });

  it("does not list by itself what is hidden on BASE; the seller's own approval does", async () => {
    baseSays = "hidden";
    const approved = job.payload as object;
    job.payload = { ...approved, auto: true };
    expect([await run(), await listing()]).toEqual(["completed", { status: "pending_approval", error: HIDDEN_ON_BASE_MESSAGE }]);
    expect(createListing).not.toHaveBeenCalled();
    expect(await db.execute(sql`SELECT 1 FROM sync_errors WHERE tenant_id = ${tenant}`)).toHaveLength(0);
    job.payload = approved;
    await run();
    expect(createListing).toHaveBeenCalledOnce();
    expect(await listing()).toEqual({ status: "published", error: null });
  });

  it("asks for new English once, for the seller to look at, and says so", async () => {
    await baseChanges("別の見本の腕輪");
    expect([await run(), await run(), await run()]).toEqual(["pending", "pending", "pending"]);
    expect(await rewrites()).toEqual([{ first: true }]);
    expect((await listing()).error).toContain("作り直しています");
    expect(createListing).not.toHaveBeenCalled();
  });

  it("waits for the seller again once the new English says something else", async () => {
    await baseChanges("別の見本の腕輪");
    await run();
    await draftFor("別の見本の腕輪", "Another Sample Bracelet");
    expect(await run()).toBe("completed");
    expect(await listing()).toEqual({ status: "pending_approval", error: CHANGED_AFTER_APPROVAL });
    expect(createListing).not.toHaveBeenCalled();
  });

  it("goes out as approved when the new English is the same", async () => {
    await baseChanges("見本の腕輪 ");
    await run();
    await draftFor("見本の腕輪 ", "Sample Bracelet");
    expect(await run()).toBe("completed");
    expect(createListing).toHaveBeenCalledOnce();
    expect(await listing()).toEqual({ status: "published", error: null });
  });

  it("does not ask again while a failed try is still to be repeated, and stops waiting after that", async () => {
    await baseChanges("別の見本の腕輪");
    await run();
    await db.execute(sql`UPDATE jobs SET status = 'dead' WHERE type = 'ai_generate' AND payload ->> 'productId' = ${product}`);
    expect([await run(), await run()]).toEqual(["pending", "pending"]);
    expect(await rewrites()).toHaveLength(1);
    await db.execute(sql`UPDATE jobs SET created_at = now() - interval '4 days' WHERE type = 'ai_generate' AND payload ->> 'productId' = ${product}`);
    expect(await run()).toBe("completed");
    expect(await rewrites()).toHaveLength(1);
    expect((await listing()).error).toBe(CHANGED_AFTER_APPROVAL);
  });

  it("stops asking when the new text lacks something only the seller can give", async () => {
    await baseChanges("別の見本の腕輪");
    const hold = (contentHash: string) => upsertListingHold(db, { tenantId: tenant, productId: product, contentHash, gaps: [], missingAspects: ["Brand"], reason: "needs_merchant", ebayCategoryId: null });
    await hold(hashAt(10000, "その前の腕輪")); // what an earlier text lacked says nothing about this one
    expect(await run()).toBe("pending");
    await db.execute(sql`DELETE FROM jobs WHERE type = 'ai_generate' AND payload ->> 'productId' = ${product}`);
    await hold(hashAt(10000, "別の見本の腕輪"));
    expect(await run()).toBe("completed");
    expect(await rewrites()).toEqual([]);
    expect((await listing()).error).toBe(CHANGED_AFTER_APPROVAL);
  });
});
