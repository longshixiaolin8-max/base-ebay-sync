import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publishAppProductOnBase } from "./base-import.js";
import { createDbClient, type Database } from "./client.js";
import { applySaleWithOutbox, writeSoldElsewhereToBase } from "./inventory.js";
import { channelListings, inventoryMaster, productMaster, syncJobs } from "./schema.js";

/**
 * A product of this service's own, listed from here to BASE and to eBay directly (its home is
 * this service, sku app-…): a sale on either site comes off the common stock once and reaches
 * the other site, and never comes off BASE twice.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "app-product-sales-test";

describe.skipIf(!DATABASE_URL)("sales of a product listed on BASE and eBay from this service (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let baseStock: number;

  const row = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)))[0]!;
  const sale = (channel: "base" | "ebay", id: string) =>
    applySaleWithOutbox(db, tenantId, productId, 1, { channel, externalEventId: id, otherChannels: channel === "base" ? ["ebay"] : ["base"] });

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["sync_jobs", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "app-NL00000000000000AB", sourceChannel: "ebay", title: "t", priceJpy: 1000, contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 3 });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "app-NL00000000000000AB" });
    baseStock = 3;
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["sync_jobs", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("an eBay sale before BASE goes live is in the number BASE is shown, and is not taken off BASE again", async () => {
    await sale("ebay", "e1");
    expect(await row()).toMatchObject({ quantity: 2, ebaySoldSinceBaseSync: 1 });
    // BASE is not live yet: nothing to push to it.
    expect(await db.select().from(syncJobs).where(eq(syncJobs.productId, productId))).toEqual([]);

    const { quantity } = await publishAppProductOnBase(db, tenantId, productId, "777", async (q) => {
      baseStock = q;
    });
    expect(quantity).toBe(2);
    expect(baseStock).toBe(2);
    expect(await row()).toMatchObject({ quantity: 2, ebaySoldSinceBaseSync: 0 });
    const [listing] = await db.select().from(channelListings).where(sql`${channelListings.productId} = ${productId} AND ${channelListings.channel} = 'base'`);
    expect(listing).toMatchObject({ productId, status: "published", externalId: "777" });
  });

  it("after BASE is live: an eBay sale reaches BASE once, a BASE sale reaches eBay", async () => {
    await publishAppProductOnBase(db, tenantId, productId, "777", async (q) => {
      baseStock = q;
    });

    const ebaySold = await sale("ebay", "e2");
    expect(ebaySold.outboxJobs.map((j) => j.channel)).toEqual(["base"]);
    const io = {
      readBaseStock: async () => ({ quantity: baseStock }),
      writeBaseStock: async (q: number) => {
        baseStock = q;
      },
    };
    expect(await writeSoldElsewhereToBase(db, tenantId, productId, io)).toEqual({ written: 2, covered: 1 });
    // A second push for the same sale writes nothing.
    expect(await writeSoldElsewhereToBase(db, tenantId, productId, io)).toEqual({ written: null, covered: 0 });
    expect(baseStock).toBe(2);

    const baseSold = await sale("base", "b1");
    expect(baseSold.sale).toMatchObject({ quantity: 1 });
    expect(baseSold.outboxJobs.map((j) => j.channel)).toEqual(["ebay"]);
    expect(await row()).toMatchObject({ quantity: 1, ebaySoldSinceBaseSync: 0 });

    // The last unit sold on eBay: sold out everywhere, never below zero.
    await sale("ebay", "e3");
    expect(await row()).toMatchObject({ quantity: 0, soldOut: true });
    const again = await sale("base", "b2");
    expect(again.sale).toMatchObject({ alreadyZero: true });
    expect(again.outboxJobs).toEqual([]);
  });

  it("a failed BASE write leaves nothing recorded, so the step runs again", async () => {
    await expect(
      publishAppProductOnBase(db, tenantId, productId, "777", async () => {
        throw new Error("BASE API error 503");
      }),
    ).rejects.toThrow("503");
    expect(await db.select().from(channelListings).where(sql`${channelListings.productId} = ${productId} AND ${channelListings.channel} = 'base'`)).toEqual([]);
  });
});
