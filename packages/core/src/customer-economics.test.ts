import { describe, expect, it } from "vitest";
import { customerEconomics, type CustomerUse, serviceEconomics } from "./customer-economics.js";
import { PLAN_CATALOG } from "./pricing-registry.js";

const use = (over: Partial<CustomerUse> = {}): CustomerUse => ({
  id: "t1", name: "見本店", plan: "standard", status: "active", contracted: true, trialEndsAt: null,
  products: 10, aiGenerations: 0, aiCostMilliJpy: 0, ebaySyncs: 0, photos: 0, sameShopAs: [], ...over,
});
const atLimit = (plan: "standard" | "pro"): CustomerUse => {
  const p = PLAN_CATALOG[plan];
  return use({
    plan, products: p.maxManagedProducts, aiGenerations: p.maxAiGenerationsPerMonth, aiCostMilliJpy: p.aiCostBudgetJpyPerMonth * 1000,
    ebaySyncs: p.maxEbaySyncsPerMonth, photos: p.maxPhotoUploadsPerMonth,
  });
};

describe("customerEconomics", () => {
  it("takes the tax, Stripe's fee, AI and photos off the price", () => {
    const r = customerEconomics(use({ aiCostMilliJpy: 100_000, photos: 1000 }), 0.5);
    expect(r.incomeJpy).toBeCloseTo(2709.09, 1);
    // 4.3% + tax = 140.95, AI 110, photos 43.9
    expect(r.costJpy).toBeCloseTo(294.9, 0);
    expect(r.profitJpy).toBeCloseTo(r.incomeJpy - r.costJpy, 6);
    expect(r.signs).toEqual([]);
  });

  it.each(["standard", "pro"] as const)("a %s customer who uses everything still leaves the target", (plan) => {
    const r = customerEconomics(atLimit(plan), 1);
    expect(r.profitJpy / r.incomeJpy).toBeGreaterThan(0.56);
    expect(r.signs).toEqual(["ai_budget", "allowance"]);
  });

  it.each([
    ["trialing", false], ["past_due", true], ["canceled_grace", true], ["active", false],
  ])("counts no income for %s (contract: %s)", (status, contracted) => {
    const r = customerEconomics(use({ status, contracted, aiCostMilliJpy: 50_000 }), 0.5);
    expect(r).toMatchObject({ paying: false, incomeJpy: 0 });
    expect(r.profitJpy).toBeCloseTo(-55, 6);
    expect(r.signs.includes("loss")).toBe(false);
  });

  it("says which customer needs a look", () => {
    expect(customerEconomics(use({ aiCostMilliJpy: 4_000_000 }), 1).signs).toEqual(["loss", "ai_budget"]);
    expect(customerEconomics(use({ photos: 1100 }), 0.2).signs).toEqual(["pace"]);
    expect(customerEconomics(use({ photos: 1100 }), 0.6).signs).toEqual([]);
    expect(customerEconomics(use({ photos: 1100 }), 0).signs).toEqual(["pace"]);
    expect(customerEconomics(use({ sameShopAs: ["別の契約"] }), 0.5).signs).toEqual(["same_shop"]);
    expect(customerEconomics(use({ status: "past_due" }), 0.5).signs).toEqual(["past_due"]);
    // A Free member has no AI yen at all: any spending is over it.
    expect(customerEconomics(use({ plan: "free", contracted: false, aiCostMilliJpy: 1 }), 0.5).signs).toEqual(["ai_budget"]);
  });
});

describe("serviceEconomics", () => {
  it("puts servers and non-paying shops on the whole service, not on a plan", () => {
    const s = serviceEconomics([use(), use({ id: "t2", plan: "pro" }), use({ id: "t3", status: "trialing", contracted: false, aiCostMilliJpy: 100_000 })], 4800, 0.5);
    expect(s.plans.map((p) => [p.plan, p.customers, p.salesJpy])).toEqual([["standard", 1, 2980], ["pro", 1, 7980]]);
    expect(s.unpaid.customers).toBe(1);
    expect(s.unpaid.costJpy).toBeCloseTo(110, 6);
    expect(s.total.costJpy).toBeCloseTo(s.plans[0]!.costJpy + s.plans[1]!.costJpy + 110 + 4800, 6);
    expect(s.total.margin).toBeCloseTo(s.total.profitJpy / s.total.incomeJpy, 6);
  });

  it("has no margin while nobody pays, and lists shops to look at first", () => {
    const s = serviceEconomics([use({ contracted: false, status: "trialing" }), use({ id: "t2", contracted: false, status: "trialing", photos: 1900 })], 0, 0.5);
    expect(s.total.margin).toBeNull();
    expect(s.plans).toEqual([]);
    expect(s.customers.map((c) => c.id)).toEqual(["t2", "t1"]);
  });
});
