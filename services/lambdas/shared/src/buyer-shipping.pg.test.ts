import { DEFAULT_REPRICING_POLICY, type EbayShippingService, ProfitPolicy } from "@ai-ec/core";
import { createDbClient, type Database, getProfitPolicy, setProfitPolicy } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { refreshEbayBuyerShipping } from "./buyer-shipping.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "refresh-buyer-shipping-test";
const usd = (value: string): EbayShippingService => ({ international: false, service: "x", free: false, cost: { value, currency: "USD" } });

describe.skipIf(!DATABASE_URL)("following the shop's eBay shipping setting (real Postgres)", () => {
  let db: Database;
  let shop: string;
  const paid = async () => (await getProfitPolicy(db, shop))?.ebayBuyerShipping?.usdCents;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    shop = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, ebay_fulfillment_policy_id) VALUES (${NAME}, 'ship-1') RETURNING id`))[0]!.id;
  });
  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("asks eBay only once there are prices to decide, then follows every change", async () => {
    const getShippingServices = vi.fn(async (_token: string, _id: string) => [usd("15.0")]);
    const refresh = () => refreshEbayBuyerShipping(db, shop, { getShippingServices }, "token");
    await refresh();
    expect(getShippingServices).not.toHaveBeenCalled();

    await setProfitPolicy(db, shop, ProfitPolicy.parse({
      ebayFees: [{ label: "a", rateBps: 1325, fixedUsdCents: 40 }], payoutFxSpreadBps: 200, costBasis: "base_price", baseFeeRateBps: 660, baseFeeFixedJpy: 40,
      minimumProfitJpy: 0, targetMarkupBps: 0, repricing: DEFAULT_REPRICING_POLICY, confirmedAt: "2026-12-14T00:00:00.000Z",
    }));
    await refresh();
    expect(getShippingServices).toHaveBeenLastCalledWith("token", "ship-1");
    expect(await paid()).toBe(1500);
    getShippingServices.mockResolvedValueOnce([usd("15.0"), { ...usd("0"), free: true }]);
    await refresh();
    expect(await paid()).toBe(0);
  });

  it("keeps the last reading when eBay does not answer, and does not stop the caller", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await refreshEbayBuyerShipping(db, shop, { getShippingServices: async () => [usd("8")] }, "token");
    await refreshEbayBuyerShipping(db, shop, { getShippingServices: async () => { throw new Error("eBay API 500"); } }, "token");
    expect(await paid()).toBe(800);
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });
});
