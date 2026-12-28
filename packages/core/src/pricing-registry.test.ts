import { describe, expect, it } from "vitest";
import { LEGACY_PRICES, PLAN_CATALOG, PLAN_IDS, isPlanId, legacyEntitlementPlan, monthlyRevenueJpy, productLimitNoticeLevel, sellablePlanIds } from "./pricing-registry.js";
import { PLAN_LIMITS, getPlanLimits } from "./plan-limits.js";

describe("pricing registry", () => {
  it("matches the live Stripe prices confirmed on 2026-12-08", () => {
    expect(PLAN_CATALOG.standard).toMatchObject({
      monthlyPriceJpy: 2980,
      taxBehavior: "inclusive",
      stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY" },
    });
    expect(PLAN_CATALOG.pro).toMatchObject({
      monthlyPriceJpy: 7980,
      taxBehavior: "inclusive",
      stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp7B2xz6AKQNbhHaWHt2o" },
    });
  });

  it("keeps the legacy ¥7,000 price closed to new signups and honoured as Pro (V12 §5)", () => {
    expect(LEGACY_PRICES).toEqual([
      expect.objectContaining({ priceId: "price_1UOYeaB2xz6AKQNb4VqK6KnD", monthlyPriceJpy: 7000, acceptsNewSignups: false, entitlementPlan: "pro" }),
    ]);
    expect(legacyEntitlementPlan("price_1UOYeaB2xz6AKQNb4VqK6KnD")).toBe("pro");
    expect(legacyEntitlementPlan("price_1UkHp5B2xz6AKQNbFRDo4vGY")).toBeUndefined();
  });

  it("defines the four V14 plans with their exact limits", () => {
    const pick = (id: keyof typeof PLAN_CATALOG) => {
      const p = PLAN_CATALOG[id];
      return [p.monthlyPriceJpy, p.maxManagedProducts, p.maxAiGenerationsPerMonth, p.maxAiGenerationsPerDay, p.aiCostBudgetJpyPerMonth, p.maxStores, p.maxEbayAccounts, p.maxUsers];
    };
    expect(pick("free")).toEqual([0, 20, 20, 5, 0, 1, 1, 1]);
    expect(pick("standard")).toEqual([2980, 1500, 2000, 100, 700, 1, 1, 1]);
    expect(pick("pro")).toEqual([7980, 10000, 6000, 300, 2200, 2, 2, 3]);
    expect(pick("business")).toEqual([34800, 50000, 30000, 1500, 11000, 5, 5, 10]);
    expect(PLAN_IDS.map((id) => [id, PLAN_CATALOG[id].maxPhotoUploadsPerMonth])).toEqual([["free", 400], ["standard", 3000], ["pro", 10000], ["business", 40000]]);
  });

  it("never lets a daily AI limit exceed the monthly one, or a month of days fall short of it", () => {
    for (const id of PLAN_IDS) {
      const p = PLAN_CATALOG[id];
      expect(p.maxAiGenerationsPerDay).toBeLessThanOrEqual(p.maxAiGenerationsPerMonth);
      expect(p.maxAiGenerationsPerDay * 31).toBeGreaterThanOrEqual(p.maxAiGenerationsPerMonth);
    }
  });

  it("sells only plans that have an approved Stripe price (Business waits for approval)", () => {
    expect(PLAN_CATALOG.business.stripe).toBeNull();
    expect(PLAN_CATALOG.free.stripe).toBeNull();
    expect(sellablePlanIds()).toEqual(["standard", "pro"]);
  });

  it("never reuses a Stripe price id across plans or legacy prices", () => {
    const ids = [...PLAN_IDS.flatMap((p) => PLAN_CATALOG[p].stripe?.priceId ?? []), ...LEGACY_PRICES.map((l) => l.priceId)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("derives PLAN_LIMITS from the registry instead of restating numbers", () => {
    for (const id of PLAN_IDS) expect(PLAN_LIMITS[id].maxProducts).toBe(PLAN_CATALOG[id].maxManagedProducts);
    expect(getPlanLimits("pro").maxProducts).toBe(10_000);
    expect(getPlanLimits("starter").maxProducts).toBe(1_500); // retired/unknown tier -> Standard
  });

  it("knows exactly the four plans", () => {
    expect([...PLAN_IDS].sort()).toEqual(["business", "free", "pro", "standard"]);
    expect(isPlanId("starter")).toBe(false);
    expect(isPlanId("toString")).toBe(false);
  });

  it("computes tax-inclusive MRR from real prices", () => {
    expect(monthlyRevenueJpy({ standard: 1, pro: 1 })).toBe(10_960);
    expect(monthlyRevenueJpy({ free: 100, standard: 1, pro: 1, business: 1 })).toBe(45_760);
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
