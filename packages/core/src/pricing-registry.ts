/**
 * Pricing Registry -- the one place that says what this platform sells, for how much, and
 * what each plan is entitled to. Everything else derives from it: PLAN_LIMITS
 * (plan-limits.ts), the admin UI's plan labels and plan picker, signup's plan validation,
 * and the consistency checks in pricing-registry.test.ts / scripts/check-stripe-pricing.
 *
 * Prices and Stripe ids were read from the live Stripe account (acct_1ULfr6B2xz6AKQNb) on
 * 2026-12-08: Standard and Pro are two monthly Prices on product prod_VlpTUD4UgGEP8B, both
 * tax-inclusive JPY. Editing a price here does NOT change Stripe -- the Stripe Price is the
 * real charge, and a mismatch is what the consistency check exists to catch.
 */

export type PlanId = "standard" | "pro";

export interface PlanDefinition {
  id: PlanId;
  /** Japanese display name used across the admin UI. */
  label: string;
  /** Monthly price in yen, tax included (Stripe tax_behavior "inclusive"). */
  monthlyPriceJpy: number;
  taxBehavior: "inclusive";
  /** Live-mode Stripe ids this plan is sold through. */
  stripe: { productId: string; priceId: string };
  /** Whether new customers can sign up for it. */
  acceptsNewSignups: boolean;
  /**
   * Maximum number of products managed at the same time (not cumulative registrations).
   * One product master row counts once however many channels it is listed on; archived
   * products that are sold out do not count -- see packages/db countManagedProducts.
   */
  maxManagedProducts: number;
  maxAiGenerationsPerMonth: number;
  /** eBay publish + revise calls per month (rate-limited external API, not free to spam). */
  maxEbaySyncsPerMonth: number;
  /** Relative scheduling weight; Standard is never starved (see Decisions in docs). */
  schedulingWeight: number;
  features: string[];
}

export const PLAN_CATALOG: Record<PlanId, PlanDefinition> = {
  standard: {
    id: "standard",
    label: "スタンダードプラン",
    monthlyPriceJpy: 2980,
    taxBehavior: "inclusive",
    stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY" },
    acceptsNewSignups: true,
    maxManagedProducts: 500,
    maxAiGenerationsPerMonth: 100,
    // 50 new listings/day + 20 revisions/day for a 31-day month = 2,170, with headroom.
    maxEbaySyncsPerMonth: 2500,
    schedulingWeight: 1,
    features: ["BASE・eBay連携", "商品登録", "在庫同期", "注文管理", "基本分析"],
  },
  pro: {
    id: "pro",
    label: "プロプラン",
    monthlyPriceJpy: 7980,
    taxBehavior: "inclusive",
    stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp7B2xz6AKQNbhHaWHt2o" },
    acceptsNewSignups: true,
    maxManagedProducts: 1000,
    maxAiGenerationsPerMonth: 1000,
    maxEbaySyncsPerMonth: 5000,
    schedulingWeight: 2,
    features: ["スタンダードの全機能", "高度な自動化", "優先処理", "高度な利益分析", "為替・価格最適化支援"],
  },
};

export const PLAN_IDS = Object.keys(PLAN_CATALOG) as PlanId[];

export interface LegacyPrice {
  priceId: string;
  productId: string;
  monthlyPriceJpy: number;
  taxBehavior: "unspecified";
  /** Never offered to new customers. */
  acceptsNewSignups: false;
  /**
   * Which plan's entitlements a subscription on this price gets. null = not decided yet
   * (Open Question in docs/commerce-os/STATE.md). Until then the existing fallback in
   * resolvePlanFromPriceId applies (unknown price -> standard). As of 2026-12-08 no
   * subscription exists on it, so no customer is affected either way.
   */
  entitlementPlan: PlanId | null;
}

/**
 * The older ¥7,000/month price. Still active in Stripe and deliberately left untouched:
 * not deleted, not archived, not migrated, not repriced.
 */
export const LEGACY_PRICES: LegacyPrice[] = [
  {
    priceId: "price_1UOYeaB2xz6AKQNb4VqK6KnD",
    productId: "prod_VPNPZ8JUzdYfkC",
    monthlyPriceJpy: 7000,
    taxBehavior: "unspecified",
    acceptsNewSignups: false,
    entitlementPlan: null,
  },
];

export function isPlanId(value: string): value is PlanId {
  return Object.prototype.hasOwnProperty.call(PLAN_CATALOG, value);
}

/** Monthly recurring revenue in yen (tax included) for a given mix of active subscriptions. */
export function monthlyRevenueJpy(subscriptions: Partial<Record<PlanId, number>>): number {
  return PLAN_IDS.reduce((sum, id) => sum + (subscriptions[id] ?? 0) * PLAN_CATALOG[id].monthlyPriceJpy, 0);
}

/** Usage thresholds (fraction of the managed-product limit) at which the tenant is notified. */
export const PRODUCT_LIMIT_NOTICE_THRESHOLDS = [0.8, 0.9, 1] as const;

/** The highest threshold a usage level has reached, or null below the first one. */
export function productLimitNoticeLevel(used: number, limit: number): (typeof PRODUCT_LIMIT_NOTICE_THRESHOLDS)[number] | null {
  if (limit <= 0) return 1;
  let level: (typeof PRODUCT_LIMIT_NOTICE_THRESHOLDS)[number] | null = null;
  for (const threshold of PRODUCT_LIMIT_NOTICE_THRESHOLDS) if (used / limit >= threshold) level = threshold;
  return level;
}
