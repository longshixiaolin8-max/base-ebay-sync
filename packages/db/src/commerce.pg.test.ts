import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { listCommerceProducts } from "./commerce.js";
import { aiListingDraft, channelListings, inventoryMaster, orders, productMaster } from "./schema.js";
import { findStaleProducts } from "./stale-products.js";
import { upsertSnsScript } from "./sns-content.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY - 60_000);

describe.skipIf(!DATABASE_URL)("listCommerceProducts (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const ids: Record<string, string> = {};

  async function product(tenant: string, sku: string, quantity: number, daysOld: number, costJpy: number | null = null) {
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId: tenant, sku, sourceChannel: "base", title: sku, priceJpy: 1000, costJpy, contentHash: sku, createdAt: ago(daysOld) })
      .returning({ id: productMaster.id });
    await db.insert(inventoryMaster).values({ productId: p!.id, tenantId: tenant, quantity, soldOut: quantity === 0 });
    ids[sku] = p!.id;
  }
  const order = (tenant: string, sku: string, ext: string, status: string, daysOld: number, more: Partial<typeof orders.$inferInsert> = {}) =>
    db.insert(orders).values({ tenantId: tenant, productId: ids[sku]!, channel: "ebay", externalOrderId: ext, quantity: 1, status, salePriceUsdCents: 10_000, placedAt: ago(daysOld), ...more });

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const tenant = async () => [...(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('commerce-test') RETURNING id`))][0]!.id;
    tenantId = await tenant();
    otherTenantId = await tenant();
    await product(tenantId, "never-sold", 2, 40, 3000);
    await product(tenantId, "sold-lately", 2, 200);
    await product(tenantId, "only-cancelled", 1, 95);
    await product(tenantId, "sold-out", 0, 300);
    await product(otherTenantId, "foreign", 1, 300);
    await order(tenantId, "sold-lately", "a", "DELIVERED", 50, { profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: 2000 });
    await order(tenantId, "sold-lately", "b", "PAID", 5, { ebayFeeUsdCents: 1000 });
    await order(tenantId, "only-cancelled", "c", "CANCELLED", 3);
    await order(tenantId, "sold-out", "d", "DELIVERED", 250);
    await order(otherTenantId, "foreign", "e", "PAID", 1);
    await db.insert(channelListings).values([
      { tenantId, productId: ids["never-sold"]!, channel: "base", status: "published" },
      { tenantId, productId: ids["never-sold"]!, channel: "ebay", status: "published", lastSyncedPriceUsdCents: 5000, repricedUsdCents: 5500 },
      { tenantId, productId: ids["sold-lately"]!, channel: "ebay", status: "published", lastSyncedPriceUsdCents: 7000 },
    ]);
    const draft = (tenant: string, sku: string, titleEn: string, itemSpecifics: Record<string, string | null>, daysOld: number) =>
      db.insert(aiListingDraft).values({ tenantId: tenant, productId: ids[sku]!, sourceContentHash: "h", titleEn, descriptionHtmlEn: "<p>x</p>", categoryCandidates: [], itemSpecifics, condition: "USED_GOOD", confidenceFlags: {}, createdAt: ago(daysOld) });
    await draft(tenantId, "never-sold", "Newest Title", { Brand: "Unbranded", Color: null, Material: "", Size: "Unknown", Style: null }, 1);
    await draft(tenantId, "never-sold", "Older Title", { Era: null }, 9);
    await draft(otherTenantId, "foreign", "Foreign", {}, 1);
    await db.execute(sql`UPDATE product_master SET merchant_aspects = '{"Style":"Vintage"}'::jsonb WHERE id = ${ids["never-sold"]!}`);
    await upsertSnsScript(db, tenantId, ids["never-sold"]!, "見本の台本", "v1");
  });

  afterAll(async () => {
    for (const t of ["ai_listing_draft", "sns_content", "orders", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
    await db.$client.end();
  });

  const load = async (limit = 100) => {
    const page = await listCommerceProducts(db, tenantId, 0.01, limit);
    return { ...page, by: Object.fromEntries(page.products.map((p) => [p.sku, p])) };
  };

  it("counts the days since the last sale, and none for a sold-out product", async () => {
    const { by } = await load();
    expect(by["never-sold"]).toMatchObject({ daysUnsold: 40, staleLevel: "stale_30" });
    expect(by["sold-lately"]).toMatchObject({ daysUnsold: 5, staleLevel: "fresh" });
    expect(by["only-cancelled"]).toMatchObject({ daysUnsold: 95, staleLevel: "stale_90" });
    expect(by["sold-out"]).toMatchObject({ daysUnsold: null, staleLevel: "fresh" });
  });

  it("adds up every sale's revenue and profit, settled or not, without cancelled ones", async () => {
    const { by } = await load();
    expect(by["sold-lately"]).toMatchObject({ revenueUsdCents: 20_000, netProfitUsdCents: 11_000, profitMarginBasisPoints: 5500 });
    expect(by["only-cancelled"]).toMatchObject({ revenueUsdCents: 0, netProfitUsdCents: 0, profitMarginBasisPoints: null });
  });

  it("gives the price last sent to eBay, the cost in yen and the written script", async () => {
    const { by } = await load();
    expect(by["never-sold"]).toMatchObject({ channelStatus: { base: "published", ebay: "published" }, currentEbayPriceUsdCents: 5000, costJpy: 3000, snsScript: "見本の台本" });
    expect(by["sold-lately"]).toMatchObject({ currentEbayPriceUsdCents: 7000, costJpy: null, snsScript: null });
    expect(by["only-cancelled"]!.currentEbayPriceUsdCents).toBeNull();
  });

  it("gives the newest English title, and the details nobody has filled in", async () => {
    const { by } = await load();
    // Style is the seller's own answer, kept apart from the draft.
    const english = by["never-sold"]!.english!;
    expect(english.title).toBe("Newest Title");
    expect(english.emptyDetails.sort()).toEqual(["Color", "Material", "Size"]);
    expect(by["sold-lately"]!.english).toBeNull();
  });

  it("says how many products there are when only some are given, and never another shop's", async () => {
    const some = await load(2);
    expect([some.products.length, some.total]).toEqual([2, 4]);
    expect((await load()).products.map((p) => p.sku).sort()).toEqual(["never-sold", "only-cancelled", "sold-lately", "sold-out"]);
  });

  it("findStaleProducts leaves out what sold lately too", async () => {
    expect((await findStaleProducts(db, tenantId)).map((p) => [p.sku, p.daysListed])).toEqual([["only-cancelled", 95], ["never-sold", 40]]);
  });
});
