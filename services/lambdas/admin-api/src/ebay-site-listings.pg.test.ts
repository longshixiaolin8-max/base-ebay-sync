import { aiListingDraft, channelListings, createDbClient, type Database, productMaster } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ebaySiteListings, type SiteListing } from "./ebay-site-listings.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ebay-site-listings-test";
const on = (itemId: string, title: string, sku: string | null = null): SiteListing => ({ itemId, title, sku, price: null, quantityAvailable: 1, imageUrl: null, pageUrl: `https://www.ebay.com/itm/${itemId}` });

describe.skipIf(!DATABASE_URL)("listings made on eBay's own site (real Postgres, fake eBay)", () => {
  let db: Database;
  let shop: string;
  const clean = async () => {
    for (const table of ["ai_listing_draft", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };
  const tenant = async () => (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  const product = async (tenantId: string, sku: string, title: string, titleEn: string | null) => {
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku, sourceChannel: "base", title, descriptionJa: "d", priceJpy: 9000, images: [], contentHash: "h" })
      .returning({ id: productMaster.id });
    if (titleEn) {
      await db.insert(aiListingDraft).values({ tenantId, productId: p!.id, sourceContentHash: "h", titleEn, descriptionHtmlEn: "<p>x</p>", categoryCandidates: [], itemSpecifics: {} as never, condition: "Used", seoKeywords: [], confidenceFlags: {} as never, needsHumanReview: false, reviewNotes: [] as never });
    }
    return p!.id;
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clean();
    shop = await tenant();
  });
  afterAll(async () => {
    if (!db) return;
    await clean();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  });

  it("leaves out what this service manages, and points out what may be the same item", async () => {
    const live = await product(shop, "base-1", "指輪", "Vintage Gold Ring");
    await db.insert(channelListings).values({ tenantId: shop, productId: live, channel: "ebay", externalId: "base-1", status: "published" });
    const bracelet = await product(shop, "base-2", "ボールビーズブレスレット", "Vintage Sterling Silver Ball Bead Bracelet Cross Charm");
    // Waiting for approval: not on eBay yet, so it can still be pointed out.
    await db.insert(channelListings).values({ tenantId: shop, productId: bracelet, channel: "ebay", status: "pending_approval" });
    const other = await tenant();
    await product(other, "base-3", "コイン", "Old Coin Japan 1900");

    const r = await ebaySiteListings(
      db,
      shop,
      { list: async () => ({ total: 4, pages: 1, listings: [on("1", "Vintage Gold Ring", "base-1"), on("2", "Vintage Sterling Silver Ball Bead Bracelet Cross Charm"), on("3", "Old Coin Japan 1900"), on("4", "Renamed", "base-2")] }) },
      1,
    );
    expect(r.listings.map((l) => [l.itemId, l.maybeSame?.productId ?? null])).toEqual([
      ["2", bracelet],
      ["3", null], // another shop's product is never suggested
      ["4", bracelet],
    ]);
    expect(r.listings[0]!.maybeSame!.title).toBe("ボールビーズブレスレット");
  });

  it("passes a failed read on, instead of answering that there is nothing", async () => {
    await expect(ebaySiteListings(db, shop, { list: async () => Promise.reject(new Error("eBay 500")) }, 1)).rejects.toThrow("eBay 500");
  });
});
