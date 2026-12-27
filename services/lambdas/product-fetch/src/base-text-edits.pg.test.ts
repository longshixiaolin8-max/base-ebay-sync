import type { ExternalProduct } from "@ai-ec/core";
import { aiListingDraft, baseItemContentHash, channelListings, createDbClient, inventoryMaster, listingHolds, productMaster, syncJobs, type Database } from "@ai-ec/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { reconcileAppBaseItems, upsertProduct } from "./handler.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "base-text-edits-test";

describe.skipIf(!DATABASE_URL)("a product not on eBay yet, changed on BASE's own screen (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let minute = 0;
  const at = (over: Partial<ExternalProduct> = {}): ExternalProduct => ({ externalId: "100000001", title: "見本の腕輪", descriptionHtml: "見本です。", priceJpy: 5000, quantity: 1, images: [], updatedAt: new Date(Date.now() + ++minute * 60_000), ...over });
  const poll = (over: Partial<ExternalProduct> = {}) => upsertProduct(db, tenantId, at(over), true);
  const asked = async () => (await db.select().from(syncJobs).where(and(eq(syncJobs.productId, productId), eq(syncJobs.type, "ai_generate")))).map((j) => j.payload as { retry?: string; reviewFirst?: boolean });
  const held = async () => (await db.select().from(listingHolds).where(eq(listingHolds.productId, productId))).length;
  const hold = (contentHash: string) => db.insert(listingHolds).values({ tenantId, productId, gaps: ["condition"], missingAspects: [], reason: "needs_merchant", contentHash });
  const draft = (contentHash: string) =>
    db.insert(aiListingDraft).values({ tenantId, productId, sourceContentHash: contentHash, sourcePriceJpy: 5000, titleEn: "Sample Bracelet", descriptionHtmlEn: "<p>x</p>", categoryCandidates: [], itemSpecifics: {}, condition: "NEW", confidenceFlags: {} });
  const clear = async () => {
    for (const t of ["sync_jobs", "product_change_targets", "product_changes", "listing_holds", "ai_listing_draft", "channel_listings", "inventory_events", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    const item = at();
    const contentHash = baseItemContentHash(item);
    productId = (await db.insert(productMaster).values({ tenantId, sku: "base-100000001", sourceChannel: "base", title: item.title, descriptionJa: item.descriptionHtml, priceJpy: 5000, images: [], contentHash, status: "ai_generated" }).returning({ id: productMaster.id }))[0]!.id;
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "pending_approval" });
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 1 });
    await draft(contentHash);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("has its English written again, and still waits for the seller's approval", async () => {
    await poll({ descriptionHtml: "見本です。\n刻印 : 925" });
    expect(await asked()).toEqual([expect.objectContaining({ productId, retry: expect.stringMatching(/^base:/), reviewFirst: true })]);
    await poll({ descriptionHtml: "見本です。\n刻印 : 925" }); // the next poll: nothing new
    expect(await asked()).toHaveLength(1);
    await poll({ title: "見本の指輪", descriptionHtml: "見本です。\n刻印 : 925" });
    expect(await asked()).toHaveLength(2);
  });

  it("is looked at again when it was held for missing information", async () => {
    await db.delete(aiListingDraft).where(eq(aiListingDraft.productId, productId));
    await hold("x");
    await poll({ descriptionHtml: "見本です。\n【商品の状態】新品・未開封" });
    expect(await asked()).toHaveLength(1);
  });

  it("keeps its English for a price or stock change", async () => {
    await poll({ priceJpy: 6000 });
    await poll({ priceJpy: 6000, quantity: 3 });
    expect(await asked()).toEqual([]);
  });

  it("is no longer held, nor written again, once the text its English was made from is back", async () => {
    await poll({ descriptionHtml: "見本" });
    await hold("the short text's");
    await poll({ priceJpy: 6000 });
    expect([await held(), (await asked()).length]).toEqual([0, 1]);
    await hold("this text's"); // held for what it says now: a price does not answer that
    await poll({ priceJpy: 7000 });
    expect(await held()).toBe(1);
  });

  it("is left alone when it is off this service, on eBay, or was never drafted", async () => {
    await db.update(productMaster).set({ status: "archived" }).where(eq(productMaster.id, productId));
    await poll({ title: "一" });
    await db.update(productMaster).set({ status: "active" }).where(eq(productMaster.id, productId));
    await db.update(channelListings).set({ status: "published", externalId: "base-100000001" }).where(eq(channelListings.productId, productId));
    await poll({ title: "二" }); // its eBay update sees to the English
    await db.delete(channelListings).where(eq(channelListings.productId, productId));
    await db.delete(aiListingDraft).where(eq(aiListingDraft.productId, productId));
    await poll({ title: "三" }); // the first draft, still to come, reads what is current then
    expect(await asked()).toEqual([]);
  });

  it("goes the same way for a product made in this service", async () => {
    await db.update(productMaster).set({ sku: "app-NL00000000000000B1", sourceChannel: "ebay", updatedAt: new Date(0) }).where(eq(productMaster.id, productId));
    await db.insert(channelListings).values({ tenantId, productId, channel: "base", status: "published", externalId: "100000001" });
    await reconcileAppBaseItems(db, tenantId, [at({ descriptionHtml: "見本です。\n刻印 : 925" })]);
    expect(await asked()).toEqual([expect.objectContaining({ reviewFirst: true })]);
  });
});
