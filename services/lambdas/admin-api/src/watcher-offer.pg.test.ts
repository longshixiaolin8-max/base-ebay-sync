import { type FxQuote, type ProfitPolicy } from "@ai-ec/core";
import { channelListings, createDbClient, type Database, productMaster, setProfitPolicy } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendWatcherOffer, WatcherOfferError, type WatcherOfferPort, watcherOfferState } from "./watcher-offer.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "watcher-offer-test";
const NOW = new Date("2026-12-24T03:00:00Z");
const fx: FxQuote = { usdPerJpy: 0.0065, rateDate: "2026-12-23", fetchedAt: NOW };
const policy: ProfitPolicy = {
  ebayFees: [{ label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 }],
  payoutFxSpreadBps: 300,
  costBasis: "product_cost",
  baseFeeRateBps: 0,
  baseFeeFixedJpy: 0,
  minimumProfitJpy: 500,
  targetMarkupBps: 3000,
  repricing: {
    enabled: false,
    maxIncreaseBps: 1000,
    maxDecreaseBps: 0,
    driftThresholdBps: 300,
    markdown: { enabled: false, afterDays: 30, stepBps: 500, everyDays: 14 },
    maxChangesPerDay: 50,
    onLoss: "hold",
  },
  confirmedAt: "2026-12-01T00:00:00.000Z",
};

describe.skipIf(!DATABASE_URL)("discount offer to interested eBay buyers (real Postgres, fake eBay)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let rateReadAt = NOW;
  const snapshot = vi.fn<WatcherOfferPort["snapshot"]>();
  const hasInterestedBuyers = vi.fn<WatcherOfferPort["hasInterestedBuyers"]>();
  const send = vi.fn<WatcherOfferPort["send"]>();
  const port: WatcherOfferPort = { fx: async () => ({ ...fx, fetchedAt: rateReadAt }), snapshot, hasInterestedBuyers, send };

  const clean = async () => {
    for (const table of ["audit_log", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };
  const state = (now = NOW) => watcherOfferState(db, tenantId, productId, port, now);
  const press = (body: unknown, now = NOW) => sendWatcherOffer(db, tenantId, "shop@example.com", productId, body, port, now);
  const code = (p: Promise<unknown>) => p.then(() => "sent", (e: unknown) => (e instanceof WatcherOfferError ? e.code : String(e)));

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clean();
    rateReadAt = NOW;
    await setProfitPolicy(db, tenantId, policy);
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "s1", sourceChannel: "base", title: "バングル", descriptionJa: "d", priceJpy: 9000, costJpy: 5000, shippingCostUsdCents: 1500, images: [], contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", externalId: "s1", status: "published" });
    snapshot.mockReset().mockResolvedValue({ listingId: "110", offerStatus: "PUBLISHED", price: { cents: 10000, currency: "USD" } });
    hasInterestedBuyers.mockReset().mockResolvedValue(true);
    send.mockReset().mockResolvedValue({ offers: 3 });
  });
  afterAll(async () => {
    if (!db) return;
    await clean();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("offers only discounts at or above the no-loss floor, and sends nothing by itself", async () => {
    const s = await state();
    expect(s.available).toBe(true);
    expect(s.choices[0]).toMatchObject({ percent: 5, priceUsdCents: 9500 });
    expect(s.choices.length).toBeGreaterThan(1);
    for (const c of s.choices) {
      expect(c.priceUsdCents).toBeGreaterThanOrEqual(s.floorUsdCents!);
      expect(c.profitJpy).toBeGreaterThanOrEqual(0);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the price shown once, records it, and waits until the offer has expired", async () => {
    const out = await press({ percent: 5, priceUsdCents: 9500 });
    expect(out).toMatchObject({ offers: 3, percent: 5, priceUsdCents: 9500 });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ listingId: "110", priceCents: 9500, currency: "USD" }));
    const rows = await db.execute<{ actor: string; after: unknown }>(sql`SELECT actor, after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'ebay_watcher_offer_sent'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "shop@example.com", after: { percent: 5, priceUsdCents: 9500, offers: 3 } });

    expect(await code(press({ percent: 5, priceUsdCents: 9500 }))).toBe("not_ready");
    expect(send).toHaveBeenCalledTimes(1);
    expect((await state()).lastSentAt).toBe(NOW.toISOString());
    rateReadAt = new Date(NOW.getTime() + 2 * 86_400_000 + 1000); // the rate is read again by then
    expect((await state(rateReadAt)).available).toBe(true);
  });

  it("does not send when the price moved, the choice is not offered, or the body is wrong", async () => {
    snapshot.mockResolvedValue({ listingId: "110", offerStatus: "PUBLISHED", price: { cents: 9000, currency: "USD" } });
    expect(await code(press({ percent: 5, priceUsdCents: 9500 }))).toBe("price_changed");
    expect(await code(press({ percent: 90, priceUsdCents: 900 }))).toBe("price_changed");
    expect(await code(press({}))).toBe("invalid_request");
    expect(await code(press(null))).toBe("invalid_request");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses when even 5% off would be a loss, or the floor cannot be worked out", async () => {
    const floor = (await state()).floorUsdCents!;
    snapshot.mockResolvedValue({ listingId: "110", offerStatus: "PUBLISHED", price: { cents: floor + 1, currency: "USD" } });
    expect(await state()).toMatchObject({ available: false, reason: expect.stringContaining("下限を下回ります") });

    await setProfitPolicy(db, tenantId, null);
    snapshot.mockClear();
    expect(await state()).toMatchObject({ available: false, reason: expect.stringContaining("利益設定") });
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("says why when nobody is interested, eBay cannot tell, or it is not listed", async () => {
    hasInterestedBuyers.mockResolvedValue(false);
    expect((await state()).reason).toContain("送れる買い手がいません");
    hasInterestedBuyers.mockResolvedValue(null);
    expect((await state()).reason).toContain("確かめられませんでした");
    await db.execute(sql`UPDATE channel_listings SET status = 'pending_approval' WHERE tenant_id = ${tenantId}`);
    expect((await state()).reason).toContain("出品中の商品だけ");
  });

  it("tells eBay's refusal apart from a lost reply, and records neither as sent", async () => {
    send.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409, body: JSON.stringify({ errors: [{ errorId: 150019 }] }) }));
    await expect(press({ percent: 5, priceUsdCents: 9500 })).rejects.toMatchObject({ code: "ebay_refused", message: expect.stringContaining("すでに送ったオファー") });
    send.mockRejectedValueOnce(new Error("timeout"));
    await expect(press({ percent: 5, priceUsdCents: 9500 })).rejects.toMatchObject({ code: "result_unknown", message: expect.stringContaining("送れたか分かりません") });
    const rows = await db.execute(sql`SELECT 1 FROM audit_log WHERE tenant_id = ${tenantId}`);
    expect(rows).toHaveLength(0);
    snapshot.mockRejectedValueOnce(new Error("secret detail"));
    expect(await code(state())).toBe("ebay_unavailable");
  });

  it("does not reach another shop's product", async () => {
    expect(await code(watcherOfferState(db, "00000000-0000-0000-0000-000000000001", productId, port, NOW))).toBe("product_not_found");
  });
});
