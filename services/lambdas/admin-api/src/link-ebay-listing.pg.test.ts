import { createDbClient, schedulePublish, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchStockAfterLink } from "./ebay-stock.js";
import { linkEbayListing, unmanagedListings, type LinkPort } from "./link-ebay-listing.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "link-ebay-listing-test";
const item = (externalId: string, title: string) => ({ externalId, title, descriptionHtml: "<p>mine</p>", images: ["https://i.ebayimg.com/a.jpg"], quantity: 3 });

describe.skipIf(!DATABASE_URL)("joining a product to a listing the seller made on eBay (real Postgres, fake eBay)", () => {
  let db: Database;
  let shop: string;
  let states: Record<string, string>;
  const state = vi.fn(async (sku: string) => states[sku] ?? "unknown");
  const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute<T>(q))[0]!;
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["sync_errors", "audit_log", "channel_listings", "ai_listing_draft", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  const tenant = async () => (await one<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`)).id;
  /** A product, as this service leaves it once its English is written: waiting for an approval. */
  async function product(sku: string, title: string, titleEn: string | null, row: { status: string; externalId?: string } | null = { status: "pending_approval" }, tenantId = shop) {
    const { id } = await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, content_hash, status) VALUES (${tenantId}, ${sku}, 'base', ${title}, 'd', 9000, 'h', 'ai_generated') RETURNING id`);
    if (titleEn) await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition) VALUES (${tenantId}, ${id}, 'h', ${titleEn}, '<p>x</p>', '[]', '{}', '{}', 'NEW')`);
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenantId}, ${id}, 2)`);
    if (row) await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id, last_error) VALUES (${tenantId}, ${id}, 'ebay', ${row.status}, ${row.externalId ?? null}, 'x')`);
    return id;
  }
  const link = (productId: string, externalId = "hand-listed-sku", tenantId = shop) => linkEbayListing(db, tenantId, "seller", productId, externalId, state);
  const list = (...items: ReturnType<typeof item>[]) => unmanagedListings(db, shop, { list: async () => ({ items }), state } satisfies LinkPort);
  const listing = (productId: string) => one<Record<string, unknown>>(sql`SELECT status, external_id, published_at, last_error, last_synced_price_jpy, last_synced_price_usd_cents FROM channel_listings WHERE product_id = ${productId} AND channel = 'ebay'`);

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    await clear();
    shop = await tenant();
    states = { "hand-listed-sku": "live" };
    state.mockClear();
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("joins a product that already has English here: nothing waits for an approval, and nothing typed for the other listing is sent", async () => {
    const id = await product("base-100000001", "見本の腕輪", "Sample Silver Bracelet");
    await db.execute(sql`UPDATE ai_listing_draft SET human_corrected_fields = '{"titleEn":"Typed before"}', price_set_by = 'merchant', suggested_price_usd_cents = 5000 WHERE product_id = ${id}`);
    await db.execute(sql`UPDATE product_master SET merchant_aspects = '{"Main Stone":"Unknown"}' WHERE id = ${id}`);
    await db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES (${shop}, 'ebay', ${id}, 'ebay_publish_failed', 'x')`);
    await schedulePublish(db, { type: "ebay_publish", tenantId: shop, productId: id }, new Date(Date.now() + 86_400_000));

    expect(await link(id)).toBeNull();

    expect(await listing(id)).toMatchObject({ status: "published", external_id: "hand-listed-sku", published_at: null, last_error: null, last_synced_price_jpy: 9000, last_synced_price_usd_cents: null });
    expect(await one(sql`SELECT status, merchant_aspects FROM product_master WHERE id = ${id}`)).toEqual({ status: "active", merchant_aspects: {} });
    expect(await one(sql`SELECT human_corrected_fields AS h, price_set_by AS p FROM ai_listing_draft WHERE product_id = ${id}`)).toEqual({ h: null, p: null });
    expect(await one(sql`SELECT count(*)::int AS n FROM jobs WHERE payload ->> 'tenantId' = ${shop}`)).toEqual({ n: 0 });
    expect(await one(sql`SELECT resolved FROM sync_errors WHERE product_id = ${id}`)).toEqual({ resolved: true });
    // What was typed stays on record.
    expect((await one<{ before: unknown }>(sql`SELECT before FROM audit_log WHERE entity_id = ${id} AND action = 'ebay_listing_linked'`)).before).toEqual({
      english: { titleEn: "Typed before" }, priceUsdCents: 5000, aspects: { "Main Stone": "Unknown" }, scheduledPublish: true,
    });
  });

  it("joins one without any English yet, and one whose listing ended", async () => {
    expect(await link(await product("base-100000001", "a", null, null))).toBeNull();
    states["relisted-sku"] = "live";
    const ended = await product("base-100000002", "b", "B", { status: "delisted" });
    await db.execute(sql`UPDATE channel_listings SET published_at = now(), last_synced_price_usd_cents = 7000, paused_reason = 'loss' WHERE product_id = ${ended}`);
    expect(await link(ended, "relisted-sku")).toBeNull();
    expect(await listing(ended)).toMatchObject({ status: "published", published_at: null, last_synced_price_usd_cents: null });
  });

  it("does not join what is on eBay already, on its way there, not on sale, or another shop's", async () => {
    const live = await product("base-100000001", "a", "A", { status: "published", externalId: "base-100000001" });
    expect(await link(live)).toEqual({ status: 409, error: "product_already_has_an_ebay_listing" });
    const failedUpdate = await product("base-100000002", "b", "B", { status: "error", externalId: "base-100000002" });
    expect(await link(failedUpdate)).toEqual({ status: 409, error: "product_already_has_an_ebay_listing" });

    const free = await product("base-100000003", "c", "C");
    expect(await link(free, "base-100000001")).toEqual({ status: 409, error: "ebay_listing_already_linked_to_another_product" });
    for (const s of ["ended_by_seller", "ended_by_ebay", "unknown"]) {
      states["old-sku"] = s;
      expect(await link(free, "old-sku")).toEqual({ status: 409, error: "ebay_listing_not_on_sale" });
    }
    for (const status of ["pending", "processing"]) {
      await db.execute(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_sync', ${JSON.stringify({ type: "ebay_publish", tenantId: shop, productId: free })}::jsonb, ${status})`);
      expect(await link(free)).toEqual({ status: 409, error: "ebay_publish_under_way" });
      await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' = ${shop}`);
    }
    expect(await listing(free)).toMatchObject({ status: "pending_approval", external_id: null, last_error: "x" });

    const other = await tenant();
    state.mockClear();
    expect(await link(free, "hand-listed-sku", other)).toEqual({ status: 404, error: "product_not_found" });
    expect(state).not.toHaveBeenCalled();
    expect(await link(free)).toBeNull();
  });

  it("lowers eBay's number to the stock once joined, never raises it, and puts what is left to do on the seller's list", async () => {
    const after = async (live: number | null, write = vi.fn(async (_sku: string, _q: number) => undefined)) => {
      await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${shop}`);
      await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${shop}`);
      const id = await product("base-100000001", "a", "A");
      expect(await link(id)).toBeNull();
      const r = await matchStockAfterLink(db, shop, "seller", id, { read: async () => live, write });
      const { n } = await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM sync_errors WHERE product_id = ${id} AND error_code = 'inventory_drift' AND NOT resolved`);
      return [r, write.mock.calls, n];
    };
    expect(await after(3)).toEqual([{ status: "lowered", live: 3, expected: 2 }, [["hand-listed-sku", 2]], 0]);
    expect(await after(2)).toEqual([{ status: "same", live: 2, expected: 2 }, [], 0]);
    // Sold on eBay before the link: raising it would sell that one again.
    expect(await after(0)).toEqual([{ status: "ebay_has_fewer", live: 0, expected: 2 }, [], 1]);
    expect(await after(3, vi.fn(async () => Promise.reject(new Error("eBay 500"))))).toEqual([{ status: "failed" }, [["hand-listed-sku", 2]], 1]);
    expect(await after(null)).toEqual([{ status: "failed" }, [], 0]);
  });

  it("offers products with English here too, compared by that English, and never another shop's", async () => {
    const bracelet = await product("base-100000001", "見本の腕輪", "Vintage Sterling Silver Ball Bead Bracelet Cross");
    const plain = await product("base-100000002", "見本の指輪", null, null);
    await product("base-100000003", "出品中", "On Sale", { status: "published", externalId: "base-100000003" });
    const gone = await product("base-100000004", "消した商品", null, null);
    await db.execute(sql`UPDATE product_master SET status = 'archived' WHERE id = ${gone}`);
    await product("base-100000005", "よその商品", "Old Coin Japan 1900", null, await tenant());

    const r = await list(item("hand-listed-sku", "Vintage Sterling Silver Ball Bead Bracelet Cross"), item("base-100000002", "Ring"), item("base-100000003", "On Sale"), item("coin", "Old Coin Japan 1900"));
    expect(r.unmanagedListings.map((l) => [l.externalId, l.suggestedProductId, l.sameNumber])).toEqual([
      ["hand-listed-sku", bracelet, false],
      ["base-100000002", plain, true],
      ["coin", null, false],
    ]);
    expect(r.unmanagedListings[0]).toMatchObject({ descriptionHtml: "<p>mine</p>", images: ["https://i.ebayimg.com/a.jpg"] });
    expect(r.products.map((p) => p.id).sort()).toEqual([bracelet, plain].sort());
    expect([r.unmanagedListings[0]!.quantity, r.products[0]!.ebayStock]).toEqual([3, 2]);
  });

  it("leaves out what a listing of this service that failed left behind on eBay, and keeps one it cannot check", async () => {
    await product("base-100000001", "a", "A", { status: "error" });
    await product("base-100000002", "b", "B", { status: "error" });
    states["base-100000002"] = "live";
    expect((await list(item("base-100000001", "A"), item("base-100000002", "B"))).unmanagedListings.map((l) => l.externalId)).toEqual(["base-100000002"]);
    state.mockRejectedValueOnce(new Error("eBay 500"));
    expect((await list(item("base-100000001", "A"))).unmanagedListings).toHaveLength(1);
  });
});
