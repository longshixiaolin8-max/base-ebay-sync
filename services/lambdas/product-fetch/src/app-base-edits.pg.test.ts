import type { ExternalProduct } from "@ai-ec/core";
import { channelListings, createDbClient, listingTemplates, listProductChanges, productMaster, syncJobs, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { reconcileAppBaseItems, upsertProduct } from "./handler.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "app-base-edits-test";

/**
 * 独立直接出品: a product made in this service and sent to BASE directly, then changed by the
 * seller on BASE itself. The change comes into this service (and on to eBay), never back.
 */
describe.skipIf(!DATABASE_URL)("reconcileAppBaseItems (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  const TEMPLATE = "【発送について】\nゆうパケットで発送します。";
  const writtenAt = new Date("2026-12-21T08:00:00Z");

  function baseItem(over: Partial<ExternalProduct> = {}): ExternalProduct {
    return {
      externalId: "170504351",
      title: "ベルトモチーフ バングル シルバーカラー",
      // As this service sent it: the description, then the shop's template.
      descriptionHtml: `ベルトのデザインのバングルです。\n\n【商品の状態】新品・未開封\n\n${TEMPLATE}`,
      priceJpy: 98600,
      quantity: 1,
      images: [],
      updatedAt: new Date(writtenAt.getTime() + 60_000),
      ...over,
    };
  }

  async function product() {
    return (await db.select().from(productMaster).where(eq(productMaster.id, productId)))[0]!;
  }

  async function ebayJobs() {
    return db.select().from(syncJobs).where(eq(syncJobs.productId, productId));
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["sync_jobs", "product_change_targets", "product_changes", "channel_listings", "listing_templates", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const [p] = await db
      .insert(productMaster)
      .values({
        tenantId,
        sku: "app-NL00000000000000A1",
        sourceChannel: "ebay",
        title: "ベルトモチーフ バングル シルバーカラー",
        descriptionJa: "ベルトのデザインのバングルです。\n\n【商品の状態】新品・未開封",
        priceJpy: 98600,
        images: [],
        contentHash: "app-hash",
        updatedAt: writtenAt,
      })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(channelListings).values({ tenantId, productId, channel: "base", status: "published", externalId: "170504351" });
    await db.insert(listingTemplates).values({ tenantId, channel: "base", body: TEMPLATE });
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["sync_jobs", "product_change_targets", "product_changes", "channel_listings", "listing_templates", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("changes nothing while BASE holds what this service sent (its template and line endings aside)", async () => {
    const sent = baseItem();
    expect(await reconcileAppBaseItems(db, tenantId, [sent])).toBe(0);
    expect(await reconcileAppBaseItems(db, tenantId, [{ ...sent, descriptionHtml: sent.descriptionHtml.replace(/\n/g, "\r\n") + "  " }])).toBe(0);
    expect((await product()).contentHash).toBe("app-hash");
    expect(await listProductChanges(db, tenantId, productId)).toEqual([]);
  });

  it("takes in a change made on BASE, without the template, and records it as BASE's", async () => {
    const fixed = baseItem({
      descriptionHtml: `ベルトのデザインのバングルです。\n\n【商品の状態】やや傷や汚れあり\n\n${TEMPLATE}`,
      priceJpy: 89000,
    });
    expect(await reconcileAppBaseItems(db, tenantId, [fixed])).toBe(1);

    const p = await product();
    expect(p.descriptionJa).toBe("ベルトのデザインのバングルです。\n\n【商品の状態】やや傷や汚れあり");
    expect(p.priceJpy).toBe(89000);
    expect(p.title).toBe("ベルトモチーフ バングル シルバーカラー");
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change!.source).toBe("base");
    expect(Object.keys(change!.fields).sort()).toEqual(["descriptionJa", "priceJpy"]);
    // Not on eBay yet: nothing to send there.
    expect(await ebayJobs()).toEqual([]);

    // Read again (the next poll): already in, nothing more.
    expect(await reconcileAppBaseItems(db, tenantId, [fixed])).toBe(0);
    expect(await listProductChanges(db, tenantId, productId)).toHaveLength(1);
  });

  it("sends the change on to eBay when the product is listed there", async () => {
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "app-NL00000000000000A1" });
    expect(await reconcileAppBaseItems(db, tenantId, [baseItem({ title: "ベルトモチーフ バングル SV925" })])).toBe(1);
    const jobs = await ebayJobs();
    expect(jobs.map((j) => [j.type, j.status])).toEqual([["ebay_update", "pending"]]);
  });

  it("sends every change on to eBay, also back to a price it had before", async () => {
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "app-NL00000000000000A1" });
    const at = (minutes: number, priceJpy: number) => baseItem({ priceJpy, updatedAt: new Date(Date.now() + minutes * 60_000) });
    for (const [i, yen] of [80000, 98600, 80000].entries()) expect(await reconcileAppBaseItems(db, tenantId, [at(i + 1, yen)])).toBe(1);
    expect(await ebayJobs()).toHaveLength(3);

    // The same for a product imported from BASE.
    await db.update(productMaster).set({ sourceChannel: "base", sku: "base-170504351" }).where(eq(productMaster.id, productId));
    await db.delete(syncJobs).where(eq(syncJobs.productId, productId));
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenantId}, ${productId}, 1)`);
    for (const [i, yen] of [70000, 98600, 70000, 70000].entries()) await upsertProduct(db, tenantId, at(i + 10, yen), true);
    expect((await ebayJobs()).filter((j) => !j.idempotencyKey.includes(":stock:"))).toHaveLength(3);
  });

  it("never puts back an older BASE state over a newer edit made here", async () => {
    // The list was read before this service last wrote the product (an edit made here).
    const stale = baseItem({ title: "古い商品名", updatedAt: new Date(writtenAt.getTime() - 60_000) });
    expect(await reconcileAppBaseItems(db, tenantId, [stale])).toBe(0);
    expect((await product()).title).toBe("ベルトモチーフ バングル シルバーカラー");
  });

  it("leaves BASE products and other shops' items to the usual import", async () => {
    await db.update(productMaster).set({ sourceChannel: "base", sku: "base-170504351" }).where(eq(productMaster.id, productId));
    expect(await reconcileAppBaseItems(db, tenantId, [baseItem({ title: "BASE で変更" })])).toBe(0);
    expect(await reconcileAppBaseItems(db, tenantId, [baseItem({ externalId: "999", title: "別の商品" })])).toBe(0);
  });
});
