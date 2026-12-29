/** A site showing the wrong stock, reported once and closed when it agrees again (real Postgres, fake eBay). */
import { BaseAdapter } from "@ai-ec/adapter-base";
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

  it("compares BASE's stock too: BASE answers the item number as a number, and we keep text", async () => {
    await db.insert(channelListings).values({ tenantId, productId, channel: "base", status: "published", externalId: "100000001" });
    const read = new Date("2026-12-28T00:00:00Z");
    await db.update(inventoryMaster).set({ lastBaseSeq: read }).where(eq(inventoryMaster.productId, productId));
    const shows = async (stock: number, modified: Date) => {
      vi.stubGlobal("fetch", async () => Response.json({ items: [{ item_id: 100000001, title: "リング", detail: "", price: 5000, stock, modified: modified.getTime() / 1000 }] }));
      await checkTenant(db, tenantId, { base: new BaseAdapter({ clientId: "c", clientSecret: "s" }) });
      vi.unstubAllGlobals();
      return (await reports()).map((r) => [r.channel, r.resolved, (r.payload as { liveQuantity: number }).liveQuantity]);
    };
    // Changed on BASE a moment ago: the import brings it in, nothing is wrong.
    expect(await shows(3, new Date(read.getTime() + 60_000))).toEqual([]);
    expect(await shows(3, read)).toEqual([["base", false, 3]]);
    // Still wrong for all we know: a later change on BASE does not close it by itself.
    expect(await shows(4, new Date(read.getTime() + 60_000))).toEqual([["base", false, 3]]);
    expect(await shows(1, read)).toEqual([["base", true, 3]]);
  });

  it("forgets that a site could not be read once it can be", async () => {
    const [other] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-2", sourceChannel: "base", title: "時計", descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h", status: "active" })
      .returning({ id: productMaster.id });
    await db.insert(inventoryMaster).values({ tenantId, productId: other!.id, quantity: 1 });
    await db.insert(channelListings).values({ tenantId, productId: other!.id, channel: "ebay", status: "published", externalId: "base-2" });
    let down: string[] = ["base-1", "base-2"];
    const flaky = {
      getInventory: async (_token: string, id: string) => {
        if (down.includes(id)) throw new Error("HTTP request timed out after 10000ms");
        return 1;
      },
    } as unknown as ChannelAdapter;
    // A whole-site failure of BASE, which the eBay check says nothing about.
    await db.insert(syncErrors).values([
      { tenantId, channel: "base", errorCode: "inventory_diff_check_failed", errorMessage: "x" },
      { tenantId, channel: "ebay", errorCode: "inventory_diff_check_failed", errorMessage: "x" },
    ]);
    const open = async () => (await reports()).filter((r) => !r.resolved).map((r) => [r.channel, r.productId]);
    await checkTenant(db, tenantId, { ebay: flaky });
    expect((await open()).sort()).toEqual([["base", null], ["ebay", productId], ["ebay", other!.id]].sort());
    down = ["base-2"];
    await checkTenant(db, tenantId, { ebay: flaky });
    expect(new Set((await open()).map((r) => r[1]))).toEqual(new Set([null, other!.id]));
    down = [];
    await checkTenant(db, tenantId, { ebay: flaky, base: { listProducts: async () => ({ items: [] }) } as unknown as ChannelAdapter });
    expect(await open()).toEqual([]);
  });

  it("closes nothing when eBay's number could not be read", async () => {
    live = 2;
    await check();
    live = null;
    await check();
    expect((await reports()).map((r) => r.resolved)).toEqual([false]);
  });

  describe("when eBay does not answer about a listing", () => {
    /** Two more listings, so that three are asked about. */
    async function threeListings() {
      const ids = [productId];
      for (const sku of ["base-2", "base-3"]) {
        const [p] = await db.insert(productMaster).values({ tenantId, sku, sourceChannel: "base", title: sku, descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h", status: "active" }).returning({ id: productMaster.id });
        await db.insert(inventoryMaster).values({ tenantId, productId: p!.id, quantity: 1 });
        await db.insert(channelListings).values({ tenantId, productId: p!.id, channel: "ebay", status: "published", externalId: sku });
        ids.push(p!.id);
      }
      return ids;
    }
    const asked: string[] = [];
    const answer = (say: (sku: string) => number) =>
      ({ getInventory: async (_t: string, sku: string) => (asked.push(sku), say(sku)) }) as unknown as ChannelAdapter;
    const refuse = (message: string) => () => {
      throw Object.assign(new Error(message), { status: Number(/error (\d+)/.exec(message)![1]) });
    };
    beforeEach(() => void (asked.length = 0));

    it.each([
      ["the login is no longer taken", 'eBay API error 401: {"errors":[{"errorId":1001,"message":"Invalid access token"}]}'],
      ["the day's calls are used up", 'eBay API error 429: {"errors":[{"errorId":2001,"message":"Too many requests"}]}'],
    ])("says it once for the shop, and asks no more, when %s", async (_what, message) => {
      await threeListings();
      await checkTenant(db, tenantId, { ebay: answer(refuse(message)) });
      expect((await reports()).map((r) => [r.productId, r.resolved])).toEqual([[null, false]]);
      expect(asked).toHaveLength(1);
      await checkTenant(db, tenantId, { ebay: answer(() => 1) });
      expect((await reports()).map((r) => r.resolved)).toEqual([true]);
    });

    it("goes on with the others when only one listing fails", async () => {
      const ids = await threeListings();
      const broken = (sku: string) => (sku === "base-1" ? refuse('eBay API error 500: {"errors":[{"errorId":25001,"message":"A system error has occurred"}]}')() : 1);
      await checkTenant(db, tenantId, { ebay: answer(broken) });
      expect([...asked].sort()).toEqual(["base-1", "base-2", "base-3"]);
      expect((await reports()).map((r) => [r.productId, r.resolved])).toEqual([[ids[0], false]]);
    });
  });
});
