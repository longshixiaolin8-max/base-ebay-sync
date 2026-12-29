import { describe, expect, it } from "vitest";
import { PLAN_CATALOG, PLAN_IDS } from "./pricing-registry.js";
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
    // low (3.1 Flash-Lite): (2500*.25+1200*1.5)/1e6*160 = 0.388 -> 388 milli-yen
    // high (3.5 Flash-Lite): (2500*.30+1200*2.5)/1e6*160 = 0.600 -> 600 milli-yen
    // (0.65*0.388 + 0.35*0.600) * 1.2 = 0.55464
    expect(aiCostPerProcessingJpy()).toBeCloseTo(0.55464, 5);
  });

  it("never lets AI spend pass a paid plan's AI budget, even when the full allowance would cost more", () => {
    // Since the move to the 3.x models (2.5 is closed to new keys), the brief's conservative
    // 2,500-in/1,200-out assumption no longer fits the whole allowance in the budget: the
    // budget then stops AI early (STATE decision 61 records this as an open question).
    for (const plan of ["standard", "pro", "business"] as const) {
      const e = planEconomicsAtMaxUse(plan);
      expect(e.budgetCoversAllowance).toBe(false);
      expect(e.aiCostJpy).toBe(PLAN_CATALOG[plan].aiCostBudgetJpyPerMonth);
      expect(e.contributionJpy).toBeGreaterThan(0);
    }
  });

  it("fits the full allowance at the token use measured for a photo draft, but not with 20% retries on top", () => {
    // gemini-3.1-flash-lite, 2026-12-19: 2,766 input / 373-473 output tokens per photo draft
    // (one run on synthetic photos; to be re-measured on real product photos).
    const measured = { ...DEFAULT_AI_WORKLOAD, highModelShare: 0, tokensPerProcessing: { inputTokens: 2766, outputTokens: 473 } };
    for (const plan of ["standard", "pro", "business"] as const) {
      expect(planEconomicsAtMaxUse(plan, { ...measured, extraProcessingShare: 0 }).budgetCoversAllowance).toBe(true);
      // The screens say the month can end sooner than the count (decision 269).
      const retried = planEconomicsAtMaxUse(plan, measured);
      expect(retried.processingsWithinBudget / PLAN_CATALOG[plan].maxAiGenerationsPerMonth).toBeCloseTo(0.927, 2);
    }
  });

  it("caps AI spend at the budget when prices rise (e.g. a weak yen)", () => {
    const e = planEconomicsAtMaxUse("standard", { ...DEFAULT_AI_WORKLOAD, usdJpy: 400 });
    expect(e.budgetCoversAllowance).toBe(false);
    expect(e.aiCostJpy).toBe(500);
    expect(e.processingsWithinBudget).toBeLessThan(2000);
  });

  it("separates consumption tax from revenue and stays profitable per plan at max use", () => {
    const s = planEconomicsAtMaxUse("standard");
    expect(s.consumptionTaxJpy).toBeCloseTo(2980 / 11, 6);
    for (const plan of PLAN_IDS.filter((p) => p !== "free")) {
      expect(planEconomicsAtMaxUse(plan).contributionJpy).toBeGreaterThan(0);
    }
  });

  it("keeps the target of 56% on every plan with every photo as large as storage takes", () => {
    // Before servers, and with the whole AI budget spent. Business is the closest.
    const margins = (["standard", "pro", "business"] as const).map((p) => Math.round(planEconomicsAtMaxUse(p).contributionMargin * 1000) / 10);
    expect(margins).toEqual([67.2, 62.5, 59.4]);
  });

  it("costs only the photos for Free (free AI only, budget 0)", () => {
    const free = planEconomicsAtMaxUse("free");
    expect(free).toMatchObject({ grossJpy: 0, stripeFeeJpy: 0, aiCostJpy: 0 });
    expect(free.contributionJpy).toBeCloseTo(-free.photoCostJpy, 9);
    expect(free.photoCostJpy).toBeLessThan(20);
  });

  it("puts the paid-tier base fee and break-even in yen", () => {
    expect(paidInfraBaseJpyPerMonth(160)).toBe(4800);
    expect(breakEvenSubscriptions("standard")).toBe(3);
    // Not 1 any more: with photos, the Billing fee and the tax on them, one Pro leaves less than the servers cost.
    expect(breakEvenSubscriptions("pro")).toBe(2);
  });

  it("aggregates a portfolio and subtracts infrastructure only once paid tiers are in use", () => {
    const free = portfolioAtMaxUse({ standard: 1, pro: 1 }, false);
    const paid = portfolioAtMaxUse({ standard: 1, pro: 1 }, true);
    expect(free.grossJpy).toBe(10_960);
    expect(free.infraJpy).toBe(0);
    expect(free.operatingContributionJpy - paid.operatingContributionJpy).toBe(4800);
  });
});
