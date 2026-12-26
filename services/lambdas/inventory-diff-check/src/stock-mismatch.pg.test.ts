/** A site showing the wrong stock, reported once and closed when it agrees again (real Postgres, fake eBay). */
import type { ChannelAdapter } from "@ai-ec/core";
import { channelListings, createDbClient, type Database, inventoryMaster, productMaster, syncErrors } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ai-ec/lambda-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/lambda-shared")>()),
  getValidAccessToken: async () => "token",
  listConnectedAccountIds: async () => ["account"],
}));
const { checkTenant } = await import("./handler.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "stock-mismatch-test";

describe.skipIf(!DATABASE_URL)("a site showing the wrong stock (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let live: number | null;
  const ebay = { getInventory: async () => live } as unknown as ChannelAdapter;
  const check = () => checkTenant(db, tenantId, { ebay });
  const reports = () => db.select().from(syncErrors).where(eq(syncErrors.tenantId, tenantId)).orderBy(syncErrors.createdAt);
  const clear = async () => {
    for (const table of ["sync_errors", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-1", sourceChannel: "base", title: "リング", descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h", status: "active" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 1 });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-1" });
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("reports it once, keeps the numbers up to date, and closes it when they agree", async () => {
    live = 2;
    await check();
    await check();
    expect(await reports()).toEqual([expect.objectContaining({ resolved: false, payload: expect.objectContaining({ liveQuantity: 2, expectedQuantity: 1 }) })]);
    live = 3;
    await check();
    expect(await reports()).toEqual([expect.objectContaining({ resolved: false, payload: expect.objectContaining({ liveQuantity: 3 }) })]);
    live = 1;
    await check();
    expect(await reports()).toEqual([expect.objectContaining({ resolved: true })]);
    live = 2;
    await check();
    expect((await reports()).map((r) => r.resolved)).toEqual([true, false]);
  });

  it("clears the pile the old check left, and only this site's", async () => {
    const row = { tenantId, productId, errorCode: "inventory_drift", errorMessage: "x", payload: { liveQuantity: 2, expectedQuantity: 1 } };
    await db.insert(syncErrors).values([{ ...row, channel: "ebay" }, { ...row, channel: "ebay" }, { ...row, channel: "base" }, { ...row, channel: "ebay", errorCode: "possible_double_sale" }]);
    live = 2;
    await check();
    expect((await reports()).filter((r) => !r.resolved)).toHaveLength(3);
    live = 1;
    await check();
    expect((await reports()).filter((r) => !r.resolved).map((r) => [r.channel, r.errorCode]).sort()).toEqual([["base", "inventory_drift"], ["ebay", "possible_double_sale"]]);
  });

  it("sees nothing wrong with the last unit still for sale on eBay after a sale", async () => {
    await db.update(inventoryMaster).set({ quantity: 1, safetyStockBuffer: 1 }).where(eq(inventoryMaster.productId, productId));
    live = 1;
    await check();
    expect(await reports()).toEqual([]);
  });

  it("sees nothing wrong with BASE showing the whole stock of a product that began on eBay", async () => {
    await db.update(productMaster).set({ sourceChannel: "ebay" }).where(eq(productMaster.id, productId));
    await db.update(inventoryMaster).set({ quantity: 4, safetyStockBuffer: 1 }).where(eq(inventoryMaster.productId, productId));
    await db.insert(channelListings).values({ tenantId, productId, channel: "base", status: "published", externalId: "777" });
    const base = { listProducts: async () => ({ items: [{ externalId: "777", quantity: 4 }] }) } as unknown as ChannelAdapter;
    live = 4;
    await checkTenant(db, tenantId, { base, ebay });
    expect(await reports()).toEqual([]);
  });

  it("closes nothing when eBay's number could not be read", async () => {
    live = 2;
    await check();
    live = null;
    await check();
    expect((await reports()).map((r) => r.resolved)).toEqual([false]);
  });
});
