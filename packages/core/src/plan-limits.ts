import { PLAN_CATALOG, type PlanId } from "./pricing-registry.js";

/**
 * Per-plan quotas, derived from the Pricing Registry (pricing-registry.ts) -- that file is
 * the only place a limit is written down. A call site never hardcodes a number.
 * maxEbaySyncsPerMonth caps publish+update calls to eBay per month, the other metered
 * action besides AI generation -- see ebay-sync-worker's publish()/update().
 */
export interface PlanLimits {
  /** Products managed at the same time (see PlanDefinition.maxManagedProducts). */
  maxProducts: number;
  maxAiGenerationsPerMonth: number;
  maxAiGenerationsPerDay: number;
  /** Monthly AI spend ceiling in milli-yen (integer, so it fits usage_counters.count). */
  aiCostBudgetMilliJpyPerMonth: number;
  maxEbaySyncsPerMonth: number;
  /** Photos sent through this service per month (Japan time). */
  maxPhotoUploadsPerMonth: number;
}

export const PLAN_LIMITS: Record<PlanId, PlanLimits> = Object.fromEntries(
  Object.values(PLAN_CATALOG).map((plan) => [
    plan.id,
    {
      maxProducts: plan.maxManagedProducts,
      maxAiGenerationsPerMonth: plan.maxAiGenerationsPerMonth,
      maxAiGenerationsPerDay: plan.maxAiGenerationsPerDay,
      aiCostBudgetMilliJpyPerMonth: plan.aiCostBudgetJpyPerMonth * 1000,
      maxEbaySyncsPerMonth: plan.maxEbaySyncsPerMonth,
      maxPhotoUploadsPerMonth: plan.maxPhotoUploadsPerMonth,
    },
  ]),
) as Record<PlanId, PlanLimits>;

/** Unknown plan ids (e.g. a tenant row from before a tier was retired) get Standard's limits. */
export function getPlanLimits(plan: string): PlanLimits {
  return (PLAN_LIMITS as Record<string, PlanLimits>)[plan] ?? PLAN_LIMITS.standard;
}

/**
 * How many products auto-publish may send to eBay: as many as the plan manages. Kept as a
 * daily count (the same atomic counter as before) so a runaway loop still stops, but a
 * seller's own listings are never held back by a smaller number they would have to raise.
 */
export function autoPublishLimit(plan: string): number {
  return getPlanLimits(plan).maxProducts;
}
