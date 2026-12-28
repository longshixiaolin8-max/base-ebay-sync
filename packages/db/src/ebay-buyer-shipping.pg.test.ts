import { DEFAULT_REPRICING_POLICY, ProfitPolicy } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { getProfitPolicy, saveEbayBuyerShipping, setProfitPolicy, shippingPolicyForPrices } from "./profit.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ebay-buyer-shipping-test";
const policy = ProfitPolicy.parse({
  ebayFees: [{ label: "a", rateBps: 1325, fixedUsdCents: 40 }],
  payoutFxSpreadBps: 200,
  costBasis: "base_price",
  baseFeeRateBps: 660,
  baseFeeFixedJpy: 40,
  minimumProfitJpy: 0,
  targetMarkupBps: 0,
  repricing: DEFAULT_REPRICING_POLICY,
  confirmedAt: "2026-12-14T00:00:00.000Z",
});

describe.skipIf(!DATABASE_URL)("what buyers pay for shipping under the shop's eBay setting (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  const waiting = async (id: string) =>
    (await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM channel_listings WHERE tenant_id = ${id} AND price_checked_at IS NULL`))[0]!.n;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const add = async () => {
      const id = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
      const [p] = await db.execute<{ id: string }>(
        sql`INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${id}, 'base-100000001', 't', 1000, 'base', 'h') RETURNING id`,
      );
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${id}, ${p!.id}, 'ebay', 'published', '1')`);
      return id;
    };
    [shop, other] = [await add(), await add()];
  });
  beforeEach(async () => {
    for (const id of [shop, other]) {
      await setProfitPolicy(db, id, policy);
      await db.execute(sql`UPDATE tenants SET ebay_fulfillment_policy_id = 'ship-1' WHERE id = ${id}`);
      await db.execute(sql`UPDATE channel_listings SET price_checked_at = now() WHERE tenant_id = ${id}`);
    }
  });
  afterAll(async () => {
    if (!db) return;
    for (const table of ["channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("keeps one shop's reading for that shop, and has its live prices checked again only when it changed", async () => {
    expect(await saveEbayBuyerShipping(db, shop, "ship-1", 1500)).toBe(true);
    expect(await getProfitPolicy(db, shop)).toEqual({ ...policy, ebayBuyerShipping: { policyId: "ship-1", usdCents: 1500 } });
    expect(await getProfitPolicy(db, other)).toEqual(policy);
    expect([await waiting(shop), await waiting(other)]).toEqual([1, 0]);

    await db.execute(sql`UPDATE channel_listings SET price_checked_at = now() WHERE tenant_id = ${shop}`);
    expect(await saveEbayBuyerShipping(db, shop, "ship-1", 1500)).toBe(false);
    expect(await waiting(shop)).toBe(0);
    expect(await saveEbayBuyerShipping(db, shop, "ship-1", 0)).toBe(true);
    expect(await waiting(shop)).toBe(1);
  });

  it("does not use a reading of a setting the shop left, or take one for it", async () => {
    await saveEbayBuyerShipping(db, shop, "ship-1", 1500);
    await db.execute(sql`UPDATE tenants SET ebay_fulfillment_policy_id = 'ship-2' WHERE id = ${shop}`);
    expect(await getProfitPolicy(db, shop)).toEqual(policy);
    expect(await saveEbayBuyerShipping(db, shop, "ship-1", 900)).toBe(false);
    await db.execute(sql`UPDATE tenants SET ebay_fulfillment_policy_id = NULL WHERE id = ${shop}`);
    expect(await getProfitPolicy(db, shop)).toEqual(policy);
    expect(await shippingPolicyForPrices(db, shop)).toBeNull();
  });

  it("is nothing to a shop without price settings", async () => {
    await setProfitPolicy(db, shop, null);
    expect(await shippingPolicyForPrices(db, shop)).toBeNull();
    expect(await saveEbayBuyerShipping(db, shop, "ship-1", 1500)).toBe(false);
    expect(await getProfitPolicy(db, shop)).toBeNull();
  });
});
