import { describe, expect, it } from "vitest";
import { LEGACY_PRICES, PLAN_CATALOG, PLAN_IDS, isPlanId, monthlyRevenueJpy, productLimitNoticeLevel } from "./pricing-registry.js";
import { PLAN_LIMITS, getPlanLimits } from "./plan-limits.js";

describe("pricing registry", () => {
  it("matches the live Stripe prices confirmed on 2026-12-08", () => {
    expect(PLAN_CATALOG.standard).toMatchObject({
      monthlyPriceJpy: 2980,
      taxBehavior: "inclusive",
      maxManagedProducts: 500,
      stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY" },
    });
    expect(PLAN_CATALOG.pro).toMatchObject({
      monthlyPriceJpy: 7980,
      taxBehavior: "inclusive",
      maxManagedProducts: 1000,
      stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp7B2xz6AKQNbhHaWHt2o" },
    });
  });

  it("keeps the legacy ¥7,000 price registered but closed to new signups and unmapped", () => {
    expect(LEGACY_PRICES).toEqual([
      expect.objectContaining({ priceId: "price_1UOYeaB2xz6AKQNb4VqK6KnD", monthlyPriceJpy: 7000, acceptsNewSignups: false, entitlementPlan: null }),
    ]);
  });

  it("never reuses a Stripe price id across plans or legacy prices", () => {
    const ids = [...PLAN_IDS.map((p) => PLAN_CATALOG[p].stripe.priceId), ...LEGACY_PRICES.map((l) => l.priceId)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("derives PLAN_LIMITS from the registry instead of restating numbers", () => {
    for (const id of PLAN_IDS) expect(PLAN_LIMITS[id].maxProducts).toBe(PLAN_CATALOG[id].maxManagedProducts);
    expect(getPlanLimits("pro").maxProducts).toBe(1000);
    expect(getPlanLimits("starter").maxProducts).toBe(500); // retired/unknown tier -> Standard
  });

  it("only sells Standard and Pro", () => {
    expect(PLAN_IDS.sort()).toEqual(["pro", "standard"]);
    expect(isPlanId("starter")).toBe(false);
    expect(isPlanId("toString")).toBe(false);
  });

  it("computes tax-inclusive MRR from real prices", () => {
    expect(monthlyRevenueJpy({ standard: 1, pro: 1 })).toBe(10_960);
    expect(monthlyRevenueJpy({})).toBe(0);
  });

  it("notifies at 80%, 90% and 100% of the product limit", () => {
    expect(productLimitNoticeLevel(399, 500)).toBeNull();
    expect(productLimitNoticeLevel(400, 500)).toBe(0.8);
    expect(productLimitNoticeLevel(450, 500)).toBe(0.9);
    expect(productLimitNoticeLevel(500, 500)).toBe(1);
    expect(productLimitNoticeLevel(1000, 1000)).toBe(1);
  });
});
