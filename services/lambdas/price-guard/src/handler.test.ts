import { computePriceBands, DEFAULT_REPRICING_POLICY, type FxQuote, type PriceBands, ProfitPolicy } from "@ai-ec/core";
import { getRepricesToday, setProfitPolicy, toGuardProduct } from "@ai-ec/db";
import { getDb } from "@ai-ec/lambda-shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "./handler.js";

// The job goes through every shop, and other packages' tests keep theirs in this database at the
// same time: without this, their stopped listings are changed and counted here. The stored
// exchange rate is one row for everyone too, and they write theirs into it.
const own = vi.hoisted(() => ({ tenantId: "", brokenId: "", fx: null as FxQuote | null }));
vi.mock("@ai-ec/lambda-shared", async (original) => ({ ...(await original<typeof import("@ai-ec/lambda-shared")>()), getFxQuote: async () => own.fx }));
vi.mock("@ai-ec/db", async (original) => {
  const actual = await original<typeof import("@ai-ec/db")>();
  return {
    ...actual,
    listWorkerEligibleTenants: async (db: Parameters<typeof actual.listWorkerEligibleTenants>[0]) => (await actual.listWorkerEligibleTenants(db)).filter((t) => t.id === own.tenantId || t.id === own.brokenId),
    getRepricesToday: async (...args: Parameters<typeof actual.getRepricesToday>) => {
      if (args[1] === own.brokenId) throw new Error("connection terminated");
      return actual.getRepricesToday(...args);
    },
  };
});

/**
 * V15 automatic repricing on a real Postgres: one tenant with repricing on, one listing per
 * case. Skipped without DATABASE_URL. Fee values below are test inputs, not eBay's fees.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NOW = new Date("2026-12-15T03:00:00Z");
const DAY = 86_400_000;
const TENANT_NAME = "price-guard-test";

function policyWith(repricing: Partial<ProfitPolicy["repricing"]> = {}): ProfitPolicy {
  return ProfitPolicy.parse({
    ebayFees: [{ label: "test fee", rateBps: 1325, fixedUsdCents: 40 }],
    payoutFxSpreadBps: 200,
    costBasis: "product_cost",
    baseFeeRateBps: 0,
    baseFeeFixedJpy: 0,
    minimumProfitJpy: 1000,
    targetMarkupBps: 3000,
    repricing: {
      ...DEFAULT_REPRICING_POLICY,
      enabled: true,
      onLoss: "pause",
      markdown: { enabled: true, afterDays: 30, stepBps: 500, everyDays: 14 },
      ...repricing,
    },
    confirmedAt: "2026-12-14T00:00:00.000Z",
  });
}

describe.skipIf(!DATABASE_URL)("price-guard (real Postgres)", () => {
  const db = DATABASE_URL ? getDb() : (undefined as never);
  const fx: FxQuote = { usdPerJpy: 1 / 150, rateDate: "2026-12-14", fetchedAt: NOW };
  let tenantId: string;
  let bands: PriceBands;

  beforeAll(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline in tests")));
  });

  async function cleanup() {
    const t = sql`(SELECT id FROM tenants WHERE name = ${TENANT_NAME})`;
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${TENANT_NAME})`);
    for (const table of ["audit_log", "sync_errors", "usage_counters", "inventory_events", "product_changes", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN ${t}`);
    }
    await db.execute(sql`DELETE FROM job_cursors WHERE job = 'price-guard'`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${TENANT_NAME}`);
  }

  async function listing(sku: string, o: { costJpy?: number | null; lastUsdCents: number | null; publishedDaysAgo: number }) {
    const [p] = await db.execute<{ id: string }>(sql`
      INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, cost_jpy, content_hash, status)
      VALUES (${tenantId}, ${sku}, 'base', ${sku}, 9800, ${o.costJpy === undefined ? 5000 : o.costJpy}, ${sku}, 'active')
      RETURNING id`);
    const publishedAt = new Date(NOW.getTime() - o.publishedDaysAgo * DAY).toISOString();
    await db.execute(sql`
      INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, last_synced_price_usd_cents, published_at, created_at)
      VALUES (${tenantId}, ${p!.id}, 'ebay', ${`ext-${sku}`}, 'published', ${o.lastUsdCents}, ${publishedAt}, ${publishedAt})`);
    return p!.id;
  }

  const row = async (productId: string) =>
    (
      await db.execute<{ repriced_usd_cents: number | null; reprice_reason: string | null; paused_reason: string | null; price_checked_at: Date | null }>(
        sql`SELECT repriced_usd_cents, reprice_reason, paused_reason, price_checked_at FROM channel_listings WHERE product_id = ${productId}`,
      )
    )[0]!;
  const updateJobs = async () =>
    Number(
      (
        await db.execute<{ n: string }>(
          sql`SELECT count(*)::text AS n FROM jobs WHERE type = 'ebay_sync' AND payload->>'tenantId' = ${tenantId} AND payload->>'type' = 'ebay_update'`,
        )
      )[0]!.n,
    );

  beforeEach(async () => {
    await cleanup();
    const [t] = await db.execute<{ id: string }>(
      sql`INSERT INTO tenants (name, default_shipping_cost_jpy_intl, default_shipping_cost_jpy_domestic) VALUES (${TENANT_NAME}, 2000, 600) RETURNING id`,
    );
    tenantId = t!.id;
    own.tenantId = tenantId;
    own.brokenId = "";
    await setProfitPolicy(db, tenantId, policyWith());
    own.fx = fx;
    const r = computePriceBands(policyWith(), toGuardProduct({ priceJpy: 9800, costJpy: 5000, shippingCostUsdCents: null }, { intl: 2000, domestic: 600 }), fx, NOW);
    if (!r.ok) throw new Error(r.reasons.join(","));
    bands = r.bands;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (DATABASE_URL) await cleanup();
  });

  it("lifts a loss-making price, marks an unsold one down, pauses an unfixable loss, sets a baseline, holds unknown cost", async () => {
    const belowFloor = await listing("pg-below", { lastUsdCents: bands.floorUsdCents - 100, publishedDaysAgo: 3 });
    const unsold = await listing("pg-unsold", { lastUsdCents: bands.targetUsdCents, publishedDaysAgo: 40 });
    const loss = await listing("pg-loss", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 });
    const legacy = await listing("pg-legacy", { lastUsdCents: null, publishedDaysAgo: 3 });
    const fine = await listing("pg-fine", { lastUsdCents: bands.targetUsdCents, publishedDaysAgo: 1 });
    const noCost = await listing("pg-nocost", { costJpy: null, lastUsdCents: 5000, publishedDaysAgo: 3 });

    const { stats } = await handler({ now: NOW });
    expect(stats).toMatchObject({ checked: 6, held: 1, lossRisk: 1, paused: 1, capReached: 0 });
    expect(stats.changed).toEqual({ below_floor: 1, fx_drift: 0, markdown: 1, baseline: 1 });

    expect(await row(belowFloor)).toMatchObject({ repriced_usd_cents: bands.floorUsdCents, reprice_reason: "below_floor" });
    const markdown = Math.max(bands.floorUsdCents, Math.ceil((bands.targetUsdCents * 9500) / 10_000));
    expect(await row(unsold)).toMatchObject({ repriced_usd_cents: markdown, reprice_reason: "markdown" });
    expect((await row(unsold)).repriced_usd_cents!).toBeGreaterThanOrEqual(bands.floorUsdCents);
    expect(await row(loss)).toMatchObject({ repriced_usd_cents: null, paused_reason: "loss_risk" });
    expect(await row(legacy)).toMatchObject({ repriced_usd_cents: bands.targetUsdCents, reprice_reason: "baseline" });
    expect(await row(fine)).toMatchObject({ repriced_usd_cents: null, paused_reason: null });
    expect(await row(noCost)).toMatchObject({ repriced_usd_cents: null });
    for (const id of [belowFloor, unsold, loss, legacy, fine, noCost]) expect((await row(id)).price_checked_at).not.toBeNull();

    // 3 price changes + 1 pause, each one eBay update; the daily counter holds the 3 changes.
    expect(await updateJobs()).toBe(4);
    expect(await getRepricesToday(db, tenantId, NOW)).toBe(3);
    // Every change on record, in one audit row for the page.
    const audits = await db.execute<{ after: { changes: Array<{ productId: string; reason: string; toUsdCents: number }> } }>(sql`
      SELECT "after" FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'prices_auto_changed'`);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after.changes.map((c) => [c.productId, c.reason]).sort()).toEqual(
      [[belowFloor, "below_floor"], [unsold, "markdown"], [legacy, "baseline"]].sort(),
    );

    // Checked once a day: a second run the same hour touches nothing.
    const again = await handler({ now: new Date(NOW.getTime() + 3_600_000) });
    expect(again.stats.checked).toBe(0);
    expect(await updateJobs()).toBe(4);
  });

  it("reopens a paused listing once its price clears the floor again", async () => {
    const loss = await listing("pg-loss", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 });
    await handler({ now: NOW });
    expect((await row(loss)).paused_reason).toBe("loss_risk");

    // The merchant raised the eBay price by hand (the next sync recorded it).
    await db.execute(sql`UPDATE channel_listings SET last_synced_price_usd_cents = ${bands.targetUsdCents} WHERE product_id = ${loss}`);
    const later = new Date(NOW.getTime() + DAY);
    const { stats } = await handler({ now: later });
    expect(stats.unpaused).toBe(1);
    expect((await row(loss)).paused_reason).toBeNull();
    expect(await updateJobs()).toBe(2);
  });

  it("only alerts (no pause) when onLoss is hold, and records the alert once per check", async () => {
    await setProfitPolicy(db, tenantId, policyWith({ onLoss: "hold" }));
    const loss = await listing("pg-loss", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 });
    const { stats } = await handler({ now: NOW });
    expect(stats).toMatchObject({ lossRisk: 1, paused: 0 });
    expect((await row(loss)).paused_reason).toBeNull();
    const [e] = await db.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = 'price_below_floor'`,
    );
    expect(Number(e!.n)).toBe(1);
    expect(await updateJobs()).toBe(0);
  });

  it("takes the alert off the list once the price clears the floor, and not before", async () => {
    await setProfitPolicy(db, tenantId, policyWith({ onLoss: "hold" }));
    const [fixed, still] = [
      await listing("pg-fixed", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 }),
      await listing("pg-still", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 }),
    ];
    await handler({ now: NOW });
    const open = async () =>
      [...(await db.execute<{ product_id: string }>(sql`SELECT DISTINCT product_id FROM sync_errors WHERE tenant_id = ${tenantId} AND NOT resolved`))].map((r) => r.product_id).sort();
    expect(await open()).toEqual([fixed, still].sort());
    // The seller raised one price by hand; the other's cost is no longer known, so nothing is proven about it.
    await db.execute(sql`UPDATE channel_listings SET last_synced_price_usd_cents = ${bands.targetUsdCents} WHERE product_id = ${fixed}`);
    await db.execute(sql`UPDATE product_master SET cost_jpy = NULL WHERE id = ${still}`);
    await handler({ now: new Date(NOW.getTime() + DAY) });
    expect(await open()).toEqual([still]);
  });

  it("says it once while it stays true, not once a day", async () => {
    await setProfitPolicy(db, tenantId, policyWith({ onLoss: "hold" }));
    await listing("pg-loss", { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 });
    await handler({ now: NOW });
    await handler({ now: new Date(NOW.getTime() + DAY) });
    const notices = await db.execute<{ m: string }>(sql`SELECT error_message AS m FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = 'price_below_floor'`);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.m).toContain("下回っています");
  });

  it("puts back on sale what it stopped, once the shop no longer wants that", async () => {
    const stopped = async () => {
      const id = await listing(`pg-loss-${Math.random()}`, { lastUsdCents: Math.floor(bands.floorUsdCents / 2), publishedDaysAgo: 3 });
      await setProfitPolicy(db, tenantId, policyWith());
      await handler({ now: NOW });
      expect((await row(id)).paused_reason).toBe("loss_risk");
      return id;
    };
    for (const next of [policyWith({ enabled: false }), policyWith({ onLoss: "hold" }), null]) {
      const id = await stopped();
      const before = await updateJobs();
      await setProfitPolicy(db, tenantId, next);
      const { stats } = await handler({ now: NOW });
      expect(stats.unpaused).toBe(1);
      expect((await row(id)).paused_reason).toBeNull();
      expect(await updateJobs()).toBe(before + 1);
      await handler({ now: NOW }); // and only once
      expect(await updateJobs()).toBe(before + 1);
      await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId}`);
      await db.execute(sql`DELETE FROM channel_listings WHERE tenant_id = ${tenantId}`);
    }
  });

  it("changes no price that waits for the seller after a big change on BASE, but still stops a loss", async () => {
    const swung = async (sku: string, lastUsdCents: number) => {
      const id = await listing(sku, { lastUsdCents, publishedDaysAgo: 40 });
      await db.execute(sql`UPDATE channel_listings SET last_synced_price_jpy = 4000 WHERE product_id = ${id}`); // BASE has 9,800 now
      return id;
    };
    const waiting = await swung("pg-waiting", bands.targetUsdCents * 2);
    const loss = await swung("pg-waiting-loss", bands.floorUsdCents - 100);
    const own = await swung("pg-own", bands.floorUsdCents - 100);
    await db.execute(sql`INSERT INTO product_changes (tenant_id, product_id, source, actor, fields) VALUES (${tenantId}, ${own}, 'admin', 'u', '{"priceJpy":{"before":4000,"after":9800}}'::jsonb)`);
    await handler({ now: NOW });
    expect(await row(waiting)).toMatchObject({ repriced_usd_cents: null, paused_reason: null });
    expect(await row(loss)).toMatchObject({ repriced_usd_cents: null, paused_reason: "loss_risk" });
    expect(await row(own)).toMatchObject({ repriced_usd_cents: bands.floorUsdCents });
    expect(await getRepricesToday(db, tenantId, NOW)).toBe(1);
  });

  it("stops at the daily change cap and leaves the rest for tomorrow", async () => {
    await setProfitPolicy(db, tenantId, policyWith({ maxChangesPerDay: 2 }));
    for (const sku of ["pg-a", "pg-b", "pg-c"]) await listing(sku, { lastUsdCents: bands.floorUsdCents - 100, publishedDaysAgo: 3 });
    const { stats } = await handler({ now: NOW });
    expect(stats.changed.below_floor).toBe(2);
    expect(stats.capReached).toBe(1);
    expect(await getRepricesToday(db, tenantId, NOW)).toBe(2);
    expect(await updateJobs()).toBe(2);
  });

  it("does nothing for a tenant without automatic repricing, or without a fresh FX rate", async () => {
    await setProfitPolicy(db, tenantId, policyWith({ enabled: false }));
    await listing("pg-below", { lastUsdCents: bands.floorUsdCents - 100, publishedDaysAgo: 3 });
    expect((await handler({ now: NOW })).stats.checked).toBe(0);

    await setProfitPolicy(db, tenantId, policyWith());
    // FX cache 5 days old and the live refresh unreachable in tests -> hold, never guess.
    own.fx = { ...fx, rateDate: "2026-12-01", fetchedAt: new Date(NOW.getTime() - 5 * DAY) };
    const { stats } = await handler({ now: NOW });
    expect(stats).toMatchObject({ checked: 1, held: 1 });
    expect(await updateJobs()).toBe(0);
  });

  it("watches the prices of the shops after one whose own fails", async () => {
    // Before this shop in the order the shops are gone through.
    own.brokenId = "00000000-0000-4000-8000-000000000000";
    await db.execute(sql`INSERT INTO tenants (id, name) VALUES (${own.brokenId}, ${TENANT_NAME})`);
    await setProfitPolicy(db, own.brokenId, policyWith());
    const below = await listing("pg-below", { lastUsdCents: bands.floorUsdCents - 100, publishedDaysAgo: 3 });
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { stats } = await handler({ now: NOW });
    expect(stats).toMatchObject({ failed: 1, checked: 1 });
    expect((await row(below)).repriced_usd_cents).toBe(bands.floorUsdCents);
    expect(said).toHaveBeenCalledWith(expect.stringContaining(own.brokenId));
    said.mockRestore();
  });
});
