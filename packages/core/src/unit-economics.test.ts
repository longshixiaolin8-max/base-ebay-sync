import { describe, expect, it } from "vitest";
import { PLAN_IDS } from "./pricing-registry.js";
import { aiCallCostMilliJpy, aiReservationMilliJpy, aiSettledMilliJpy, unverifiedProviderValues } from "./provider-pricing.js";
import {
  aiCostPerProcessingJpy,
  breakEvenSubscriptions,
  DEFAULT_AI_WORKLOAD,
  paidInfraBaseJpyPerMonth,
  planEconomicsAtMaxUse,
  portfolioAtMaxUse,
} from "./unit-economics.js";

describe("provider pricing", () => {
  it("prices a call in milli-yen, rounding up", () => {
    // (2500*0.30 + 1200*2.50) / 1e6 USD = 0.00375 USD * 160 = 0.6 JPY
    expect(aiCallCostMilliJpy("gemini-2.5-flash", { inputTokens: 2500, outputTokens: 1200 }, 160)).toBe(600);
  });

  it("prices an unknown model at the most expensive known rate, never cheaper", () => {
    const usage = { inputTokens: 1000, outputTokens: 1000 };
    expect(aiCallCostMilliJpy("some-new-model", usage)).toBeGreaterThanOrEqual(aiCallCostMilliJpy("gemini-2.5-flash", usage));
  });

  it("charges nothing on a free tier, and keeps the full reservation when usage is unknown", () => {
    expect(aiReservationMilliJpy("gemini-2.5-flash", "free")).toBe(0);
    expect(aiSettledMilliJpy("gemini-2.5-flash", "paid", null)).toBe(aiReservationMilliJpy("gemini-2.5-flash", "paid"));
  });

  it("lists every value still to be verified (all of them, as of 2026-12-08)", () => {
    const pending = unverifiedProviderValues();
    expect(pending).toContain("PLATFORM_FREE_TIER.supabaseDbBytes");
    expect(pending).toContain("AI_MODEL_PRICES.gemini-2.5-flash.inputUsdPerMTok");
    expect(pending).toContain("COMMERCIAL_USE_CONDITIONS.vercelHobby");
  });
});

describe("unit economics at maximum use", () => {
  it("computes the V12 §14 per-processing AI cost from the model mix", () => {
    // low: (2500*.10+1200*.40)/1e6*160 = 0.1168 -> 117 milli-yen; high: 600 milli-yen
    // (0.65*0.117 + 0.35*0.600) * 1.2 = 0.34326
    expect(aiCostPerProcessingJpy()).toBeCloseTo(0.34326, 5);
  });

  it("keeps every paid plan's full AI allowance inside its AI budget under the brief's assumptions", () => {
    for (const plan of ["standard", "pro", "business"] as const) {
      expect(planEconomicsAtMaxUse(plan).budgetCoversAllowance).toBe(true);
    }
  });

  it("caps AI spend at the budget when prices rise (e.g. a weak yen)", () => {
    const e = planEconomicsAtMaxUse("standard", { ...DEFAULT_AI_WORKLOAD, usdJpy: 400 });
    expect(e.budgetCoversAllowance).toBe(false);
    expect(e.aiCostJpy).toBe(700);
    expect(e.processingsWithinBudget).toBeLessThan(2000);
  });

  it("separates consumption tax from revenue and stays profitable per plan at max use", () => {
    const s = planEconomicsAtMaxUse("standard");
    expect(s.consumptionTaxJpy).toBeCloseTo(2980 / 11, 6);
    for (const plan of PLAN_IDS.filter((p) => p !== "free")) {
      expect(planEconomicsAtMaxUse(plan).contributionJpy).toBeGreaterThan(0);
    }
  });

  it("costs nothing for Free (free AI only, budget 0)", () => {
    expect(planEconomicsAtMaxUse("free")).toMatchObject({ grossJpy: 0, aiCostJpy: 0, contributionJpy: 0 });
  });

  it("puts the paid-tier base fee and break-even in yen", () => {
    expect(paidInfraBaseJpyPerMonth(160)).toBe(4800);
    expect(breakEvenSubscriptions("standard")).toBe(3);
    expect(breakEvenSubscriptions("pro")).toBe(1);
  });

  it("aggregates a portfolio and subtracts infrastructure only once paid tiers are in use", () => {
    const free = portfolioAtMaxUse({ standard: 1, pro: 1 }, false);
    const paid = portfolioAtMaxUse({ standard: 1, pro: 1 }, true);
    expect(free.grossJpy).toBe(10_960);
    expect(free.infraJpy).toBe(0);
    expect(free.operatingContributionJpy - paid.operatingContributionJpy).toBe(4800);
  });
});
