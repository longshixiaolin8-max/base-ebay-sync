import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  clearListingHold,
  learnedCategories,
  listListingHolds,
  readTaxonomyCache,
  setMerchantAspects,
  upsertListingHold,
  writeTaxonomyCache,
} from "./rule-listing.js";
import { aiListingDraft, channelListings, productMaster } from "./schema.js";
import { getTodaySummary } from "./today.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "rule-listing-test";

describe.skipIf(!DATABASE_URL)("rule-based listing storage (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  async function product(sku: string, title: string): Promise<string> {
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku, sourceChannel: "base", title, priceJpy: 1000, contentHash: `h-${sku}` })
      .returning({ id: productMaster.id });
    return p!.id;
  }

  async function draft(productId: string, titleEn: string, categoryId: string) {
    await db.insert(aiListingDraft).values({
      tenantId,
      productId,
      sourceContentHash: "h",
      titleEn,
      descriptionHtmlEn: "<p>x</p>",
      categoryCandidates: [{ ebayCategoryId: categoryId, label: `cat ${categoryId}` }],
      itemSpecifics: {},
      condition: "USED_EXCELLENT",
      confidenceFlags: {},
    });
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const [row] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    tenantId = row!.id;
  });
  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key LIKE 'test:%'`);
    await db.execute(sql`DELETE FROM listing_holds WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM channel_listings WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("caches eBay taxonomy answers and lets them expire", async () => {
    const t0 = new Date("2026-12-01T00:00:00Z");
    await writeTaxonomyCache(db, "test:suggest:bracelet", [{ ebayCategoryId: "1", label: "Bracelets" }], t0);
    expect(await readTaxonomyCache(db, "test:suggest:bracelet", new Date("2026-12-02T00:00:00Z"))).toEqual([{ ebayCategoryId: "1", label: "Bracelets" }]);
    expect(await readTaxonomyCache(db, "test:suggest:bracelet", new Date("2027-02-01T00:00:00Z"))).toBeUndefined();
    await writeTaxonomyCache(db, "test:suggest:bracelet", [], new Date("2027-02-01T00:00:00Z"));
    expect(await readTaxonomyCache(db, "test:suggest:bracelet", new Date("2027-02-01T00:00:00Z"))).toEqual([]);
  });

  it("learns categories only from listings live on eBay, latest publish first", async () => {
    const a = await product("rl-a", "a");
    const b = await product("rl-b", "b");
    const c = await product("rl-c", "c");
    await draft(a, "Silver Bracelet", "111");
    await draft(b, "Gold Bracelet", "222"); // newer: wins for "bracelet"
    await draft(c, "Pearl Necklace", "333"); // never published: not learned
    const d = await product("rl-d", "d");
    await draft(d, "Pearl Earrings", "444");
    await db.insert(channelListings).values([
      { tenantId, productId: a, channel: "ebay", status: "published", externalId: "e-a", publishedAt: new Date() },
      { tenantId, productId: b, channel: "ebay", status: "published", externalId: "e-b", publishedAt: new Date() },
      // Made on eBay by the seller and linked: nobody approved the category in the draft here.
      { tenantId, productId: d, channel: "ebay", status: "published", externalId: "e-d" },
      { tenantId, productId: c, channel: "ebay", status: "pending_approval" },
    ]);
    const learned = await learnedCategories(db, tenantId);
    expect(learned.get("bracelet|")?.ebayCategoryId).toBe("222");
    expect(learned.has("necklace|")).toBe(false);
    expect(JSON.stringify([...learned])).not.toContain("444");
  });

  it("keeps one review-queue row per product and clears it", async () => {
    const p = await product("rl-hold", "SEKIRO");
    await upsertListingHold(db, { tenantId, productId: p, contentHash: "h1", gaps: ["condition_not_stated"], missingAspects: [], reason: "needs_merchant" });
    await upsertListingHold(db, { tenantId, productId: p, contentHash: "h2", gaps: ["no_category_rule"], missingAspects: [], reason: "ai_unavailable" });
    const holds = await listListingHolds(db, tenantId);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ sku: "rl-hold", live: false, gaps: ["no_category_rule"], reason: "ai_unavailable" });
    await clearListingHold(db, p);
    expect(await listListingHolds(db, tenantId)).toHaveLength(0);
  });

  it("leaves products already live on eBay out of the review queue and its count", async () => {
    const live = await product("rl-live", "ボールビーズブレスレット");
    const waiting = await product("rl-wait", "SEKIRO");
    for (const p of [live, waiting]) {
      await upsertListingHold(db, { tenantId, productId: p, contentHash: "h", gaps: ["missing_required_aspects"], missingAspects: ["Main Stone"], reason: "ai_unavailable" });
    }
    await db.insert(channelListings).values({ tenantId, productId: live, channel: "ebay", status: "published", externalId: "linked-1" });
    expect((await listListingHolds(db, tenantId)).map((h) => h.sku)).toEqual(["rl-wait"]);
    expect((await getTodaySummary(db, tenantId)).listingHolds).toBe(1);
    await clearListingHold(db, live);
    await clearListingHold(db, waiting);
  });

  it("asks about a live product whose change on BASE cannot be put into English, not about one that is up to date", async () => {
    const outdated = await product("rl-outdated", "見本の腕輪");
    const upToDate = await product("rl-uptodate", "見本の指輪");
    const sellersOwn = await product("rl-own", "見本の首飾り"); // made on eBay by the seller and linked
    await upsertListingHold(db, { tenantId, productId: sellersOwn, contentHash: "h2", gaps: ["condition_not_stated"], missingAspects: [], reason: "needs_merchant" });
    for (const p of [outdated, upToDate, sellersOwn]) {
      await draft(p, "Sample", "111"); // written from the content "h"
      await db.insert(channelListings).values({ tenantId, productId: p, channel: "ebay", status: "published", externalId: `e-${p}`, publishedAt: p === sellersOwn ? null : new Date() });
    }
    await upsertListingHold(db, { tenantId, productId: outdated, contentHash: "h2", gaps: ["condition_not_stated"], missingAspects: [], reason: "needs_merchant" });
    await upsertListingHold(db, { tenantId, productId: upToDate, contentHash: "h", gaps: ["condition_not_stated"], missingAspects: [], reason: "needs_merchant" });
    expect((await listListingHolds(db, tenantId)).map((h) => [h.sku, h.live])).toEqual([["rl-outdated", true]]);
    expect((await getTodaySummary(db, tenantId)).listingHolds).toBe(1);
    // Written again since, from what BASE says now: only the latest text counts.
    await db.insert(aiListingDraft).values({ tenantId, productId: outdated, sourceContentHash: "h2", titleEn: "S", descriptionHtmlEn: "", categoryCandidates: [], itemSpecifics: {}, condition: "NEW", confidenceFlags: {}, createdAt: new Date(Date.now() + 60_000) });
    expect(await listListingHolds(db, tenantId)).toEqual([]);
    for (const p of [outdated, upToDate, sellersOwn]) await clearListingHold(db, p);
  });

  it("writes a large cached value once per statement and overwrites it", async () => {
    const big = Array.from({ length: 6 }, (_, i) => ({ name: `A${i}`, required: true, selectionOnly: true, multi: false, values: Array.from({ length: 300 }, (_, j) => `Value ${i}-${j}`) }));
    await writeTaxonomyCache(db, "test:aspectspec:big", big);
    await writeTaxonomyCache(db, "test:aspectspec:big", big.slice(0, 1));
    expect(await readTaxonomyCache(db, "test:aspectspec:big")).toEqual(big.slice(0, 1));
  });

  it("keeps the merchant's item specifics per product, merged, and the hold's eBay category", async () => {
    const p = await product("rl-aspects", "ボールビーズブレスレット");
    await upsertListingHold(db, {
      tenantId,
      productId: p,
      contentHash: "h1",
      gaps: ["missing_required_aspects"],
      missingAspects: ["Main Stone", "Style", "Type"],
      reason: "needs_merchant",
      ebayCategoryId: "261988",
    });
    expect(await setMerchantAspects(db, tenantId, p, { Type: "Beaded", Style: "Boho" })).toEqual({ Type: "Beaded", Style: "Boho" });
    expect(await setMerchantAspects(db, tenantId, p, { "Main Stone": "Amethyst", Style: "" })).toEqual({ Type: "Beaded", "Main Stone": "Amethyst" });
    const [hold] = await listListingHolds(db, tenantId);
    expect(hold).toMatchObject({ ebayCategoryId: "261988", merchantAspects: { Type: "Beaded", "Main Stone": "Amethyst" } });
    // Another tenant's product is never written.
    expect(await setMerchantAspects(db, "00000000-0000-0000-0000-000000000000", p, { Type: "Cuff" })).toBeNull();
    await clearListingHold(db, p);
  });
});
