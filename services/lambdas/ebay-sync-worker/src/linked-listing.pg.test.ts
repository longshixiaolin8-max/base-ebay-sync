import type { EbayAdapter } from "@ai-ec/adapter-ebay";
import { contentHash } from "@ai-ec/core";
import { applyEnglishEdit, createDbClient, recordProductChange, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** A listing the seller made on eBay themselves and linked here: its text is theirs (decision 215). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "linked-listing-test";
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
  checkConditionForCategory: async (...args: unknown[]) => ({ status: "ok", send: args[3] }),
  fetchFxRate: async () => ({ fxRateUsdPerJpy: 0.0065 }),
  // Only this file's own jobs: other files share the queue.
  claimJobs: async () => claimed.splice(0),
  createEbayAdapter: () =>
    ({ updateListing, setInventory, getApplicationAccessToken: async () => "app", getRequiredItemAspects: async () => [] }) as unknown as EbayAdapter,
}));
const { handler } = await import("./handler.js");

const PHOTO = "https://base-ec2.akamaized.net/images/item/origin/a.jpg";
const text = { title: "見本の腕輪", descriptionHtml: "見本です。", images: [PHOTO] };
const hash = (title = text.title) => contentHash({ ...text, title, priceJpy: 10000 });

describe.skipIf(!DATABASE_URL)("an update to a listing the seller made on eBay (real Postgres)", () => {
  let tenant: string;
  let product: string;
  let draft: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const tables = ["sync_errors", "inventory_events", "inventory_master", "channel_listings", "ai_listing_draft", "product_change_targets", "product_changes", "audit_log", "idempotency_keys", "usage_counters", "product_master"];
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of tables) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  /** Runs one eBay update and gives back what eBay was sent. */
  async function run(changeId?: string) {
    const payload = { type: "ebay_update" as const, tenantId: tenant, productId: product, ...(changeId ? { changeId } : {}) };
    const { id } = await one<{ id: string }>(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_sync', ${JSON.stringify(payload)}::jsonb, 'processing') RETURNING id`);
    claimed.push({ id, payload, attempts: 0 });
    updateListing.mockClear();
    await handler();
    expect((await one<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${id}`)).status).toBe("completed");
    const sent = updateListing.mock.calls[0]?.[2] as Record<string, unknown> | undefined;
    return Object.fromEntries(Object.entries(sent ?? {}).filter(([, v]) => v !== undefined));
  }

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    claimed.length = 0;
    await clear();
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, image_sizes, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', ${text.title}, ${text.descriptionHtml}, 10000, ${JSON.stringify([PHOTO])}::jsonb, ${JSON.stringify({ [PHOTO]: [1000, 1000] })}::jsonb, ${hash()}, 'active') RETURNING id`)).id;
    draft = (await one<{ id: string }>(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, source_price_jpy, suggested_price_usd_cents, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
      VALUES (${tenant}, ${product}, ${hash()}, 10000, 10000, 'Sample Bracelet', '<p>x</p>', '[{"ebayCategoryId":"1","label":"Cat"}]', '{"Brand":"Unbranded"}', '{}', 'NEW') RETURNING id`)).id;
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenant}, ${product}, 8)`);
    // As the link leaves it: on eBay, but never put there by this service.
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenant}, ${product}, 'ebay', 'hand-listed-sku', 'published')`);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("sends the stock alone: the title, description, price, photos and specifics stay as the seller wrote them", async () => {
    expect(await run()).toEqual({ quantity: 8 });
  });

  it("follows a price changed on BASE after it was linked, by the shop's own settings", async () => {
    await db.execute(sql`UPDATE channel_listings SET last_synced_price_jpy = 10000 WHERE product_id = ${product}`);
    await db.execute(sql`UPDATE product_master SET price_jpy = 11000, content_hash = ${contentHash({ ...text, priceJpy: 11000 })} WHERE id = ${product}`);
    const sent = await run();
    expect(Object.keys(sent).sort()).toEqual(["priceUsd", "quantity"]);
  });

  it("does so while the English here is out of date too, without asking for it to be written again", async () => {
    await db.execute(sql`UPDATE product_master SET title = '別の腕輪', content_hash = ${hash("別の腕輪")} WHERE id = ${product}`);
    expect(await run()).toEqual({ quantity: 8 });
    expect((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM jobs WHERE type = 'ai_generate' AND payload ->> 'tenantId' = ${tenant}`)).n).toBe(0);
  });

  it("sends what the seller writes or chooses here, and nothing else of the draft", async () => {
    await applyEnglishEdit(db, tenant, draft, { titleEn: "Silver Bracelet" }, { contentHash: hash(), priceJpy: 10000 }, { title: text.title, descriptionJa: text.descriptionHtml });
    expect(await run()).toEqual({ quantity: 8, titleEn: "Silver Bracelet" });
    await db.execute(sql`UPDATE product_master SET merchant_aspects = '{"Metal":"Silver"}' WHERE id = ${product}`);
    await db.execute(sql`UPDATE ai_listing_draft SET condition = 'USED_GOOD', price_set_by = 'merchant', human_corrected_fields = '{"condition":{"chosen":"USED_GOOD","instead":"NEW"}}' WHERE id = ${draft}`);
    // The specifics the seller gave join those on eBay (mergeItemSpecifics) instead of replacing them.
    expect(await run()).toEqual({ quantity: 8, condition: "USED_GOOD", priceUsd: 100, itemSpecifics: { Metal: "Silver" }, mergeItemSpecifics: true });
  });

  it("sends the photos when it is the photos the seller changed here", async () => {
    const change = (fields: Record<string, { before: unknown; after: unknown }>) =>
      recordProductChange(db, { tenantId: tenant, productId: product, source: "admin", actor: "a", fields, baseContentHash: hash(), channels: ["ebay"] });
    expect(await run(await change({ images: { before: [], after: [PHOTO] } }))).toEqual({ quantity: 8, images: [PHOTO] });
    expect(await run(await change({ stock: { before: 7, after: 8 } }))).toEqual({ quantity: 8 });
  });

  it("a listing this service put on eBay is sent whole, as before", async () => {
    await db.execute(sql`UPDATE channel_listings SET published_at = now() WHERE product_id = ${product}`);
    expect(await run()).toMatchObject({ quantity: 8, titleEn: "Sample Bracelet", images: [PHOTO], condition: "NEW", itemSpecifics: { Brand: "Unbranded" } });
  });
});
