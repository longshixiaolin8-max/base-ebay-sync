import { PLAN_CATALOG, PLAN_IDS, type PlanId } from "./pricing-registry.js";
import {
  AI_MODEL_PRICES,
  aiCallCostMilliJpy,
  DEFAULT_USD_JPY,
  PLATFORM_PAID_TIER,
  STRIPE_FEE,
  type TokenUsage,
} from "./provider-pricing.js";

/**
 * Unit Economics Engine (V12 §15): what each plan earns and costs when a customer uses
 * every limit to the maximum, and when the platform has to pay for infrastructure.
 *
 * Everything here is a MODEL. The token counts, model mix and prices are the V12 brief's
 * initial assumptions and the maintainer's unverified price estimates (provider-pricing.ts);
 * nothing is measured until real AI calls are settled (ai_cost_mjpy in usage_counters).
 *
 * Tax is kept apart on purpose: plan prices are tax-inclusive, so 10/110 of every charge is
 * consumption tax owed to the state, not revenue. "Contribution" below is after tax, the
 * Stripe fees, AI and photo traffic -- not profit, and never shown as such: servers are not in it.
 */

export const CONSUMPTION_TAX_RATE = 0.1;

/** What providers bill comes with the tax on top. */
const withTax = (jpy: number) => jpy * (1 + CONSUMPTION_TAX_RATE);

/** Stripe's card fee and its Billing fee on one charge, with tax. */
export function stripeFeeOnJpy(grossJpy: number): number {
  return withTax((grossJpy * (STRIPE_FEE.domesticCardPercent.value + STRIPE_FEE.billingPercent.value)) / 100);
}

/** The largest photo this service stores; storage refuses more, so its cost has a ceiling. */
export const LISTING_PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;

/** A photo is read about 3.3 times until it is on both sites, a fifth of them once more. */
const PHOTO_READS = 3.3 * 1.2;

/**
 * Traffic of one photo of this size at Supabase's price beyond what a plan includes. Counted even
 * while it is still inside the free part, so no figure is better than the bill can be.
 */
export function photoCostJpy(bytes: number, usdJpy: number = DEFAULT_USD_JPY.value): number {
  return withTax((bytes / 1e9) * PHOTO_READS * PLATFORM_PAID_TIER.supabaseEgressUsdPerGb.value * usdJpy);
}

export interface AiWorkloadAssumptions {
  /** Tokens of one AI product processing (V12 §14: 2,500 in / 1,200 out). */
  tokensPerProcessing: TokenUsage;
  /** Share of processings routed to the high-performance model (V12 §14: 35%). */
  highModelShare: number;
  /** Extra AI work on top of each processing (retries, re-checks; V12 §14: 20%). */
  extraProcessingShare: number;
  lowCostModel: string;
  highModel: string;
  usdJpy: number;
}

export const DEFAULT_AI_WORKLOAD: AiWorkloadAssumptions = {
  tokensPerProcessing: { inputTokens: 2_500, outputTokens: 1_200 },
  highModelShare: 0.35,
  extraProcessingShare: 0.2,
  lowCostModel: "gemini-3.1-flash-lite",
  highModel: "gemini-3.5-flash-lite",
  usdJpy: DEFAULT_USD_JPY.value,
};

/** Expected cost of one AI product processing in yen under the model mix. */
export function aiCostPerProcessingJpy(a: AiWorkloadAssumptions = DEFAULT_AI_WORKLOAD): number {
  for (const m of [a.lowCostModel, a.highModel]) {
    if (!AI_MODEL_PRICES[m]) throw new Error(`no price for model ${m}`);
  }
  const low = aiCallCostMilliJpy(a.lowCostModel, a.tokensPerProcessing, a.usdJpy) / 1000;
  const high = aiCallCostMilliJpy(a.highModel, a.tokensPerProcessing, a.usdJpy) / 1000;
  return ((1 - a.highModelShare) * low + a.highModelShare * high) * (1 + a.extraProcessingShare);
}

export interface PlanEconomics {
  plan: PlanId;
  grossJpy: number;
  consumptionTaxJpy: number;
  stripeFeeJpy: number;
  /** AI cost if every allowed processing is used, before the budget cap. */
  aiCostUncappedJpy: number;
  /** What the platform can actually spend: the uncapped cost, stopped at the plan's budget. */
  aiCostJpy: number;
  /** True when the budget pays for the full processing allowance under these assumptions. */
  budgetCoversAllowance: boolean;
  /** Processings the budget pays for (Infinity on a 0-cost assumption). */
  processingsWithinBudget: number;
  /** Traffic when every allowed photo is as large as storage takes. */
  photoCostJpy: number;
  /** After tax, Stripe fees, AI (with its tax) and photos; before infrastructure, support, and income tax. */
  contributionJpy: number;
  /** contribution / revenue excluding tax. */
  contributionMargin: number;
}

/** Economics of one subscription on `plan` at maximum use. */
export function planEconomicsAtMaxUse(plan: PlanId, a: AiWorkloadAssumptions = DEFAULT_AI_WORKLOAD): PlanEconomics {
  const p = PLAN_CATALOG[plan];
  const gross = p.monthlyPriceJpy;
  const tax = (gross * CONSUMPTION_TAX_RATE) / (1 + CONSUMPTION_TAX_RATE);
  const stripeFee = stripeFeeOnJpy(gross);
  const photos = p.maxPhotoUploadsPerMonth * photoCostJpy(LISTING_PHOTO_MAX_BYTES, a.usdJpy);
  const perProcessing = aiCostPerProcessingJpy(a);
  const uncapped = p.maxAiGenerationsPerMonth * perProcessing;
  const aiCost = Math.min(uncapped, p.aiCostBudgetJpyPerMonth);
  const net = gross - tax;
  const contribution = net - stripeFee - withTax(aiCost) - photos;
  return {
    plan,
    grossJpy: gross,
    consumptionTaxJpy: tax,
    stripeFeeJpy: stripeFee,
    aiCostUncappedJpy: uncapped,
    aiCostJpy: aiCost,
    budgetCoversAllowance: uncapped <= p.aiCostBudgetJpyPerMonth,
    processingsWithinBudget: perProcessing > 0 ? Math.floor(p.aiCostBudgetJpyPerMonth / perProcessing) : Number.POSITIVE_INFINITY,
    photoCostJpy: photos,
    contributionJpy: contribution,
    contributionMargin: net > 0 ? contribution / net : 0,
  };
}

/** Monthly fixed infrastructure once the platform leaves the free tiers (Stage 3, §12). */
export function paidInfraBaseJpyPerMonth(usdJpy: number = DEFAULT_USD_JPY.value): number {
  return (PLATFORM_PAID_TIER.cloudflareWorkersPaidUsdPerMonth.value + PLATFORM_PAID_TIER.supabaseProUsdPerMonth.value) * usdJpy;
}

export interface PortfolioEconomics {
  grossJpy: number;
  consumptionTaxJpy: number;
  stripeFeeJpy: number;
  aiCostJpy: number;
  photoCostJpy: number;
  infraJpy: number;
  /** After tax, Stripe, AI, photos and infrastructure; before support, income tax and reserves. */
  operatingContributionJpy: number;
}

/**
 * A whole customer mix at maximum use. `paidInfra` false = Stage 0-2 (free tiers),
 * true = Stage 3 (Cloudflare Workers Paid + Supabase Pro base fees).
 */
export function portfolioAtMaxUse(
  subscriptions: Partial<Record<PlanId, number>>,
  paidInfra: boolean,
  a: AiWorkloadAssumptions = DEFAULT_AI_WORKLOAD,
): PortfolioEconomics {
  const out = { grossJpy: 0, consumptionTaxJpy: 0, stripeFeeJpy: 0, aiCostJpy: 0, photoCostJpy: 0 };
  for (const plan of PLAN_IDS) {
    const n = subscriptions[plan] ?? 0;
    if (n === 0) continue;
    const e = planEconomicsAtMaxUse(plan, a);
    out.grossJpy += n * e.grossJpy;
    out.consumptionTaxJpy += n * e.consumptionTaxJpy;
    out.stripeFeeJpy += n * e.stripeFeeJpy;
    out.aiCostJpy += n * e.aiCostJpy;
    out.photoCostJpy += n * e.photoCostJpy;
  }
  const infra = paidInfra ? paidInfraBaseJpyPerMonth(a.usdJpy) : 0;
  return {
    ...out,
    infraJpy: infra,
    operatingContributionJpy: out.grossJpy - out.consumptionTaxJpy - out.stripeFeeJpy - withTax(out.aiCostJpy) - out.photoCostJpy - infra,
  };
}

/** Smallest number of `plan` subscriptions (at maximum use) that pays the paid-tier base fees. */
export function breakEvenSubscriptions(plan: PlanId, a: AiWorkloadAssumptions = DEFAULT_AI_WORKLOAD): number {
  const c = planEconomicsAtMaxUse(plan, a).contributionJpy;
  if (c <= 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(paidInfraBaseJpyPerMonth(a.usdJpy) / c);
}
