import { PLAN_CATALOG, PLAN_IDS, type PlanId, isPlanId } from "./pricing-registry.js";
import { DEFAULT_USD_JPY, STRIPE_FEE } from "./provider-pricing.js";
import { CONSUMPTION_TAX_RATE } from "./unit-economics.js";

/**
 * What each customer uses, costs and leaves this month, for the operator's screen.
 *
 * AI cost is what was recorded after each call. The rest is worked out: fees from the plan's
 * price, photos from how many were added. Servers are the base fee of the paid tiers in use, once
 * for the whole service, because they are not billed per customer.
 */

/** Stripe Billing's own fee on top of the card fee, and the tax both carry. */
const STRIPE_BILLING_PERCENT = 0.7;

/**
 * One photo sent out until it is on both sites: about 0.7 MB, 3.3 times, a fifth of them again,
 * at Supabase's price for traffic past what a plan includes ($0.09/GB, with tax). Counted even
 * while the traffic is still inside the free part, so the screen never shows too good a figure.
 */
export const PHOTO_COST_JPY = 0.0007 * 3.3 * 1.2 * 0.09 * DEFAULT_USD_JPY.value * (1 + CONSUMPTION_TAX_RATE);

/** The whole service should keep at least this part of its sales without tax. */
export const TARGET_MARGIN = 0.56;

export interface CustomerUse {
  id: string;
  name: string;
  plan: string;
  status: string;
  /** Has a Stripe contract (a trial or a hand-made shop has none). */
  contracted: boolean;
  trialEndsAt: string | null;
  products: number;
  aiGenerations: number;
  aiCostMilliJpy: number;
  ebaySyncs: number;
  photos: number;
  /** Names of other contracts that hold the same BASE items: one shop signed up more than once. */
  sameShopAs: string[];
}

export type CustomerSign = "loss" | "ai_budget" | "allowance" | "pace" | "same_shop" | "past_due";

export interface AllowanceUse {
  used: number;
  limit: number;
  /** used / limit; 1 for any use of an allowance of 0. */
  share: number;
}

export interface CustomerEconomics {
  id: string;
  name: string;
  plan: string;
  status: string;
  /** Pays now: counted as income. */
  paying: boolean;
  trialEndsAt: string | null;
  incomeJpy: number;
  costJpy: number;
  aiCostJpy: number;
  profitJpy: number;
  allowances: Record<"products" | "ai" | "aiCost" | "ebay" | "photos", AllowanceUse>;
  signs: CustomerSign[];
  sameShopAs: string[];
}

export interface EconomicsTotal {
  customers: number;
  /** Sales with tax, and without. */
  salesJpy: number;
  incomeJpy: number;
  costJpy: number;
  profitJpy: number;
  /** profit / income; null without income (a loss has no margin to show). */
  margin: number | null;
}

export interface ServiceEconomics {
  customers: CustomerEconomics[];
  plans: Array<EconomicsTotal & { plan: PlanId }>;
  /** Shops that pay nothing: trials, free members, ended contracts. */
  unpaid: { customers: number; costJpy: number };
  serversJpy: number;
  total: EconomicsTotal;
  targetMargin: number;
}

const allowance = (used: number, limit: number): AllowanceUse => ({ used, limit, share: limit > 0 ? used / limit : used > 0 ? 1 : 0 });

/** `monthElapsed`: how far the month of the counters has gone, 0 to 1. */
export function customerEconomics(use: CustomerUse, monthElapsed: number): CustomerEconomics {
  const plan = PLAN_CATALOG[isPlanId(use.plan) ? use.plan : "standard"];
  const paying = use.contracted && use.status === "active";
  const price = paying ? plan.monthlyPriceJpy : 0;
  const incomeJpy = price / (1 + CONSUMPTION_TAX_RATE);
  const feeJpy = price * ((STRIPE_FEE.domesticCardPercent.value + STRIPE_BILLING_PERCENT) / 100) * (1 + CONSUMPTION_TAX_RATE);
  const aiCostJpy = (use.aiCostMilliJpy / 1000) * (1 + CONSUMPTION_TAX_RATE);
  const costJpy = feeJpy + aiCostJpy + use.photos * PHOTO_COST_JPY;
  const profitJpy = incomeJpy - costJpy;
  const allowances = {
    products: allowance(use.products, plan.maxManagedProducts),
    ai: allowance(use.aiGenerations, plan.maxAiGenerationsPerMonth),
    aiCost: allowance(use.aiCostMilliJpy / 1000, plan.aiCostBudgetJpyPerMonth),
    ebay: allowance(use.ebaySyncs, plan.maxEbaySyncsPerMonth),
    photos: allowance(use.photos, plan.maxPhotoUploadsPerMonth),
  };
  const monthly = [allowances.ai, allowances.ebay, allowances.photos];
  const signs: CustomerSign[] = [];
  if (paying && profitJpy < 0) signs.push("loss");
  if (allowances.aiCost.share >= 0.9) signs.push("ai_budget");
  if (allowances.products.share >= 0.9 || monthly.some((a) => a.share >= 0.9)) signs.push("allowance");
  // Half of a month's allowance gone in less than half of that share of the month.
  else if (monthly.some((a) => a.share >= 0.5 && a.share > 2 * monthElapsed)) signs.push("pace");
  if (use.sameShopAs.length > 0) signs.push("same_shop");
  if (use.status === "past_due") signs.push("past_due");
  return {
    id: use.id,
    name: use.name,
    plan: use.plan,
    status: use.status,
    paying,
    trialEndsAt: use.trialEndsAt,
    incomeJpy,
    costJpy,
    aiCostJpy,
    profitJpy,
    allowances,
    signs,
    sameShopAs: use.sameShopAs,
  };
}

function totalOf(rows: CustomerEconomics[], extraCostJpy = 0): EconomicsTotal {
  const incomeJpy = rows.reduce((s, r) => s + r.incomeJpy, 0);
  const costJpy = rows.reduce((s, r) => s + r.costJpy, 0) + extraCostJpy;
  const profitJpy = incomeJpy - costJpy;
  return {
    customers: rows.length,
    salesJpy: Math.round(incomeJpy * (1 + CONSUMPTION_TAX_RATE)),
    incomeJpy,
    costJpy,
    profitJpy,
    margin: incomeJpy > 0 ? profitJpy / incomeJpy : null,
  };
}

/** Every customer, each plan, and the whole service with its servers and non-paying shops. */
export function serviceEconomics(uses: CustomerUse[], serversJpy: number, monthElapsed: number): ServiceEconomics {
  const customers = uses.map((u) => customerEconomics(u, monthElapsed));
  const paying = customers.filter((c) => c.paying);
  const unpaid = customers.filter((c) => !c.paying);
  const unpaidCostJpy = unpaid.reduce((s, c) => s + c.costJpy, 0);
  return {
    // What needs a look first, then what costs the most.
    customers: customers.sort((a, b) => b.signs.length - a.signs.length || b.costJpy - a.costJpy || a.name.localeCompare(b.name)),
    plans: PLAN_IDS.map((plan) => ({ plan, ...totalOf(paying.filter((c) => c.plan === plan)) })).filter((p) => p.customers > 0),
    unpaid: { customers: unpaid.length, costJpy: unpaidCostJpy },
    serversJpy,
    total: totalOf(paying, unpaidCostJpy + serversJpy),
    targetMargin: TARGET_MARGIN,
  };
}
