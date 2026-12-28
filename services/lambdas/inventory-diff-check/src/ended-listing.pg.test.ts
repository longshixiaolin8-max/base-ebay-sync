import type { ChannelAdapter, ChannelListingState } from "@ai-ec/core";
import { channelListings, createDbClient, inventoryMaster, productMaster, syncErrors, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ended-listing-test";

vi.mock("@ai-ec/lambda-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/lambda-shared")>()),
  getValidAccessToken: async () => "token",
  listConnectedAccountIds: async () => ["acct"],
}));
const { checkTenant } = await import("./handler.js");

/** Decision 111: a listing that ended on eBay itself. */
describe.skipIf(!DATABASE_URL)("listings ended on eBay (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let state: ChannelListingState;
  let priceUsdCents: number | null;
  const getInventory = vi.fn(async () => 2);
  const getListingState = vi.fn(async () => ({ state, priceUsdCents }));
  const ebay = { getInventory, getListingState } as unknown as ChannelAdapter;

  const check = () => checkTenant(db, tenantId, { ebay });
  const listing = async () => (await db.select().from(channelListings).where(eq(channelListings.productId, productId)))[0]!;
  const errors = () => db.select().from(syncErrors).where(eq(syncErrors.tenantId, tenantId));

  async function clear() {
    for (const table of ["sync_errors", "audit_log", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  }
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    vi.clearAllMocks();
    state = "live";
    priceUsdCents = 5000;
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-1", sourceChannel: "base", title: "リング", descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h", status: "active" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 2 });
    await db.insert(channelListings).values({
      tenantId,
      productId,
      channel: "ebay",
      status: "published",
      externalId: "base-1",
      publishedAt: new Date("2026-12-20T00:00:00Z"),
      lastSyncedPriceUsdCents: 5000,
    });
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("marks it ended, says so once, and stops reading it", async () => {
    state = "ended_by_seller";
    await check();
    await check();
    expect(await listing()).toMatchObject({
      status: "delisted",
      externalId: null,
      lastSyncedPriceUsdCents: null,
      publishedAt: new Date("2026-12-20T00:00:00Z"),
      lastError: expect.stringContaining("終了しています"),
    });
    expect(await errors()).toEqual([
      expect.objectContaining({ productId, channel: "ebay", errorCode: "ebay_listing_ended", resolved: false, payload: { externalId: "base-1", end: "ended_by_seller" } }),
    ]);
    expect(getListingState).toHaveBeenCalledTimes(1);
    expect(getInventory).not.toHaveBeenCalled();
  });

  it("tells the seller to look at eBay's reason when eBay ended it", async () => {
    state = "ended_by_ebay";
    await check();
    expect((await errors())[0]!.errorMessage).toContain("eBay が");
  });

  it("changes nothing while it is live, or while eBay's answer is not clear", async () => {
    for (const s of ["live", "unknown"] as const) {
      state = s;
      await check();
      expect(await listing()).toMatchObject({ status: "published", externalId: "base-1" });
    }
    expect(await errors()).toEqual([]);
    expect(getInventory).toHaveBeenCalledTimes(2);
  });

  it("reports a listing eBay put on hold once per hold, and still checks its stock", async () => {
    const holds = async () => (await errors()).map((e) => ({ code: e.errorCode, resolved: e.resolved }));
    const open = { code: "ebay_listing_on_hold", resolved: false };
    const closed = { code: "ebay_listing_on_hold", resolved: true };
    state = "on_hold";
    await check();
    await check();
    expect(await holds()).toEqual([open]);
    expect((await errors())[0]!.errorMessage).toContain("一時的に止めています");
    expect(await listing()).toMatchObject({ status: "published", externalId: "base-1" });
    expect(getInventory).toHaveBeenCalledTimes(2);

    // The seller closed the report and waits for eBay: not repeated, nor on an unclear answer.
    await db.update(syncErrors).set({ resolved: true }).where(eq(syncErrors.tenantId, tenantId));
    await check();
    state = "unknown";
    await check();
    state = "on_hold";
    await check();
    expect(await holds()).toEqual([closed]);

    // Back on sale, then held again: a new report, closed by itself once it is over.
    state = "live";
    await check();
    state = "on_hold";
    await check();
    expect(await holds()).toEqual(expect.arrayContaining([closed, open]));
    state = "live";
    await check();
    expect(await holds()).toEqual([closed, closed]);
  });

  it("closes the hold's report when eBay ends the listing", async () => {
    state = "on_hold";
    await check();
    state = "ended_by_ebay";
    await check();
    expect((await errors()).filter((e) => !e.resolved).map((e) => e.errorCode)).toEqual(["ebay_listing_ended"]);
  });

  describe("another price on eBay than the one sent (decision 203)", () => {
    const told = async () => (await errors()).map((e) => ({ code: e.errorCode, resolved: e.resolved, payload: e.payload }));
    const change = (ebayUsdCents: number, resolved = false) => ({ code: "ebay_price_changed", resolved, payload: { ebayUsdCents, sentUsdCents: 5000 } });
    const over = { code: "ebay_price_changed", resolved: true, payload: { over: "true" } };

    it("is told once, follows eBay's price, and closes when the two agree", async () => {
      await check();
      expect(await told()).toEqual([]);
      priceUsdCents = 4000;
      await check();
      await check();
      expect(await told()).toEqual([change(4000)]);
      expect((await errors())[0]!.errorMessage).toBe("eBay の価格が $40.00 になっています。このサービスから送った価格は $50.00 です。");
      priceUsdCents = 3500;
      await check();
      expect(await told()).toEqual([change(3500)]);
      priceUsdCents = 5000;
      await check();
      expect(await told()).toEqual([over]);
      // The same change made again later is news.
      priceUsdCents = 3500;
      await check();
      expect(await told()).toEqual(expect.arrayContaining([over, change(3500)]));
      // Nothing on either side is changed, and the stock is still compared.
      expect(await listing()).toMatchObject({ status: "published", lastSyncedPriceUsdCents: 5000 });
      expect(getInventory).toHaveBeenCalledTimes(6);
    });

    it("is not repeated once the seller closed it, unless the price moves again", async () => {
      priceUsdCents = 4000;
      await check();
      await db.update(syncErrors).set({ resolved: true }).where(eq(syncErrors.tenantId, tenantId));
      await check();
      expect(await told()).toEqual([change(4000, true)]);
      priceUsdCents = 3000;
      await check();
      expect(await told()).toEqual(expect.arrayContaining([change(4000, true), change(3000)]));
    });

    it("concludes nothing without a clear price, or for a listing whose price was never sent from here", async () => {
      priceUsdCents = null;
      await check();
      await db.update(channelListings).set({ lastSyncedPriceUsdCents: null }).where(eq(channelListings.productId, productId));
      priceUsdCents = 4000;
      await check();
      expect(await told()).toEqual([]);
    });

    it("compares with the price sent while the check was running", async () => {
      getListingState.mockImplementationOnce(async () => {
        await db.update(channelListings).set({ lastSyncedPriceUsdCents: 6000 }).where(eq(channelListings.productId, productId));
        return { state: "live", priceUsdCents: 6000 };
      });
      await check();
      expect(await told()).toEqual([]);
    });

    it("is over when the listing ends", async () => {
      priceUsdCents = 4000;
      await check();
      state = "ended_by_seller";
      await check();
      expect((await errors()).filter((e) => !e.resolved).map((e) => e.errorCode)).toEqual(["ebay_listing_ended"]);
    });
  });

  it("does not ask about a sold-out product: its listing ending is not news", async () => {
    await db.execute(sql`UPDATE inventory_master SET quantity = 0 WHERE product_id = ${productId}`);
    getInventory.mockResolvedValueOnce(0);
    state = "ended_by_seller";
    await check();
    expect(getListingState).not.toHaveBeenCalled();
    expect(await listing()).toMatchObject({ status: "published" });
    expect(await errors()).toEqual([]);
  });
});
