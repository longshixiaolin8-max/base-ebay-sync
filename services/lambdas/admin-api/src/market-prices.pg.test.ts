import type { MarketListing } from "@ai-ec/core";
import { aiListingDraft, channelListings, createDbClient, productMaster, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MARKET_TENANT_QUOTA, marketCacheKey, MarketPriceError, marketPrices, type MarketSearchPort } from "./market-prices.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "market-prices-test";
const TITLE = "Vintage Silver Bangle 925 Made in Japan";

const item = (itemId: string, priceCents: number, title = `other ${itemId}`): MarketListing => ({
  itemId,
  title,
  priceCents,
  currency: "USD",
  shippingCents: 1500,
  condition: "Pre-owned",
  url: `https://www.ebay.com/itm/${itemId}`,
  imageUrl: null,
  country: itemId.startsWith("jp") ? "JP" : "US",
});

describe.skipIf(!DATABASE_URL)("eBay market prices for one product (real Postgres, fake eBay search)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  const search = vi.fn<MarketSearchPort["search"]>();
  const port: MarketSearchPort = { search };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["ai_listing_draft", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key LIKE 'market:v1:%'`);
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'ebay-browse:%'`);
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-1", sourceChannel: "base", title: "バングル", descriptionJa: "d", priceJpy: 20000, images: [], contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    search.mockReset().mockResolvedValue({
      total: 240,
      listings: [item("1", 4000), item("2", 5000), item("jp3", 6000), item("4", 7000), item("jp5", 9000), item("own", 6500, TITLE)],
    });
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["ai_listing_draft", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key LIKE 'market:v1:%'`);
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'ebay-browse:%'`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  const draft = () =>
    db.insert(aiListingDraft).values({
      tenantId,
      productId,
      sourceContentHash: "h",
      titleEn: TITLE,
      descriptionHtmlEn: "<p>x</p>",
      categoryCandidates: [{ ebayCategoryId: "261988", label: "Bracelets" }],
      itemSpecifics: {},
      suggestedPriceUsd: 5500,
      condition: "USED_EXCELLENT",
      confidenceFlags: {},
    });

  it("needs the English title first", async () => {
    await expect(marketPrices(db, tenantId, productId, port)).rejects.toMatchObject({ code: "no_english_title" });
    expect(search).not.toHaveBeenCalled();
  });

  it("searches once with the title and category, leaves out the seller's own listing, and reuses the answer for a day", async () => {
    await draft();
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-1", lastSyncedPriceUsdCents: 8800 });
    const now = new Date("2026-12-24T03:00:00Z");
    const r = await marketPrices(db, tenantId, productId, port, now);
    expect(search).toHaveBeenCalledWith({ q: TITLE, categoryId: "261988", limit: 50 });
    expect(r).toMatchObject({ query: TITLE, categoryId: "261988", ownCents: 8800, cached: false, checkedAt: now.toISOString() });
    expect(r.summary).toMatchObject({ count: 5, totalFound: 240, minCents: 4000, medianCents: 6000, maxCents: 9000, fromJapan: 2 });
    expect(r.verdict.level).toBe("high");

    const again = await marketPrices(db, tenantId, productId, port, new Date("2026-12-24T20:00:00Z"));
    expect(again).toMatchObject({ cached: true, checkedAt: now.toISOString() });
    expect(search).toHaveBeenCalledTimes(1);

    // A day later it asks eBay again.
    await marketPrices(db, tenantId, productId, port, new Date("2026-12-25T03:00:01Z"));
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("uses the suggested price before the product is on eBay", async () => {
    await draft();
    const r = await marketPrices(db, tenantId, productId, port);
    expect(r.ownCents).toBe(5500);
    expect(r.verdict.level).toBe("middle");
  });

  it("stops at the shop's hourly cap without calling eBay", async () => {
    await draft();
    // Later than the clock capacity-governor's tests use (2027-03): their cleanup, running at the
    // same time on the shared test database, drops counters older than three days before it.
    const now = new Date("2027-12-24T03:00:00Z");
    for (let i = 0; i < MARKET_TENANT_QUOTA.perHour; i++) {
      await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key = ${marketCacheKey(TITLE, "261988")}`);
      await marketPrices(db, tenantId, productId, port, now);
    }
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key = ${marketCacheKey(TITLE, "261988")}`);
    search.mockClear();
    const err = await marketPrices(db, tenantId, productId, port, now).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarketPriceError);
    expect(err).toMatchObject({ code: "busy" });
    expect(search).not.toHaveBeenCalled();
  });

  it("says so when eBay cannot be read, and caches nothing", async () => {
    await draft();
    search.mockRejectedValueOnce(new Error("eBay 500"));
    await expect(marketPrices(db, tenantId, productId, port)).rejects.toMatchObject({ code: "ebay_failed" });
    const rows = await db.execute(sql`SELECT 1 FROM ebay_taxonomy_cache WHERE key LIKE 'market:v1:%'`);
    expect(rows.length).toBe(0);
  });

  it("does not show another shop's product", async () => {
    const other = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    await expect(marketPrices(db, other, productId, port)).rejects.toMatchObject({ code: "not_found" });
  });
});
