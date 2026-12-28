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

export type PlanId = "free" | "standard" | "pro" | "business";

export interface PlanDefinition {
  id: PlanId;
  /** Japanese display name used across the admin UI. */
  label: string;
  /** Monthly price in yen, tax included (Stripe tax_behavior "inclusive"). */
  monthlyPriceJpy: number;
  taxBehavior: "inclusive";
  /**
   * Live-mode Stripe ids this plan is sold through. null = no Stripe Price exists (Free,
   * or Business until its Product/Price is created with the operator's approval).
   */
  stripe: { productId: string; priceId: string } | null;
  /** Whether new customers can sign up for it. */
  acceptsNewSignups: boolean;
  /**
   * Maximum number of products managed at the same time (not cumulative registrations).
   * One product master row counts once however many channels it is listed on; archived
   * products that are sold out do not count -- see packages/db countManagedProducts.
   */
  maxManagedProducts: number;
  /** AI product processings (translation, title, category, attributes, checks) per month. */
  maxAiGenerationsPerMonth: number;
  /** ...and per day (JST calendar day), so a month's allowance can't be burned in one burst. */
  maxAiGenerationsPerDay: number;
  /**
   * Monthly AI spend ceiling in yen. 0 = free AI tiers only (a call with a non-zero
   * estimated cost is refused). Design values from the V11 brief, to be validated against
   * measured cost before launch.
   */
  aiCostBudgetJpyPerMonth: number;
  /** eBay publish + revise calls per month (rate-limited external API, not free to spam). */
  maxEbaySyncsPerMonth: number;
  /**
   * Photos sent through this service per month (Japan time). Each one is stored once and read
   * about three times (BASE, eBay, the screen), and that traffic is what the platform pays for:
   * without a ceiling a seller re-registering every product costs more than the plan's price.
   * Photos a shop puts on BASE itself are not counted. Numbers approved by the operator 2026-12-28.
   */
  maxPhotoUploadsPerMonth: number;
  /** Relative scheduling weight; Standard is never starved (see Decisions in docs). */
  schedulingWeight: number;
  /** BASE shops one contract can connect; usage limits are shared across them. */
  maxStores: number;
  /** eBay seller accounts one contract can connect. */
  maxEbayAccounts: number;
  /** Login accounts (owner + staff) on one contract. */
  maxUsers: number;
  features: string[];
}

export const PLAN_CATALOG: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    label: "フリープラン",
    monthlyPriceJpy: 0,
    taxBehavior: "inclusive",
    stripe: null,
    // How a tenant lands on Free (after the 30-day trial? at signup?) is an open decision;
    // until it is made, Free is defined and enforced but not offered.
    acceptsNewSignups: false,
    maxManagedProducts: 20,
    maxAiGenerationsPerMonth: 20,
    maxAiGenerationsPerDay: 5,
    aiCostBudgetJpyPerMonth: 0,
    maxEbaySyncsPerMonth: 300,
    maxPhotoUploadsPerMonth: 400,
    schedulingWeight: 1,
    maxStores: 1,
    maxEbayAccounts: 1,
    maxUsers: 1,
    features: ["BASE・eBay連携", "商品登録", "在庫同期", "無料AI枠のみ"],
  },
  standard: {
    id: "standard",
    label: "スタンダードプラン",
    monthlyPriceJpy: 2980,
    taxBehavior: "inclusive",
    stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY" },
    acceptsNewSignups: true,
    maxManagedProducts: 1500,
    maxAiGenerationsPerMonth: 2000,
    maxAiGenerationsPerDay: 100,
    aiCostBudgetJpyPerMonth: 700,
    // eBay publish+revise calls: ~3-4 per managed product per month (provisional; V14 §2).
    maxEbaySyncsPerMonth: 6000,
    maxPhotoUploadsPerMonth: 3000,
    schedulingWeight: 1,
    maxStores: 1,
    maxEbayAccounts: 1,
    maxUsers: 1,
    features: ["BASE・eBay連携", "商品登録", "在庫同期", "注文管理", "基本分析"],
  },
  pro: {
    id: "pro",
    label: "プロプラン",
    monthlyPriceJpy: 7980,
    taxBehavior: "inclusive",
    stripe: { productId: "prod_VlpTUD4UgGEP8B", priceId: "price_1UkHp7B2xz6AKQNbhHaWHt2o" },
    acceptsNewSignups: true,
    maxManagedProducts: 10000,
    maxAiGenerationsPerMonth: 6000,
    maxAiGenerationsPerDay: 300,
    aiCostBudgetJpyPerMonth: 2200,
    maxEbaySyncsPerMonth: 30000,
    maxPhotoUploadsPerMonth: 10000,
    schedulingWeight: 2,
    maxStores: 2,
    maxEbayAccounts: 2,
    maxUsers: 3,
    features: ["スタンダードの全機能", "高度な自動化", "優先処理", "高度な利益分析", "為替・価格最適化支援"],
  },
  business: {
    id: "business",
    label: "ビジネスプラン",
    monthlyPriceJpy: 34800,
    taxBehavior: "inclusive",
    // No Stripe Product/Price yet: creating them changes the live Stripe account and needs
    // the operator's approval first. Not sellable until then.
    stripe: null,
    acceptsNewSignups: false,
    maxManagedProducts: 50000,
    maxAiGenerationsPerMonth: 30000,
    maxAiGenerationsPerDay: 1500,
    aiCostBudgetJpyPerMonth: 11000,
    maxEbaySyncsPerMonth: 150000,
    maxPhotoUploadsPerMonth: 40000,
    schedulingWeight: 4,
    // Shared across all of the contract's stores (V14 §2).
    maxStores: 5,
    maxEbayAccounts: 5,
    maxUsers: 10,
    features: [
      "プロの全機能",
      "複数店舗管理(利用枠は契約全体で共有)",
      "従業員アカウント",
      "ロール・権限管理",
      "大規模一括出品",
      "高度な利益分析",
      "優先処理",
      "法人向けレポート",
      "詳細監査ログ",
    ],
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
   * Which plan's entitlements a subscription on this price gets. The V12 brief settles it:
   * a legitimate legacy contract gets Pro-equivalent entitlements (it pays ¥7,000, close to
   * Pro's ¥7,980). As of 2026-12-08 no subscription exists on it, so nobody changes today.
   */
  entitlementPlan: PlanId;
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
    entitlementPlan: "pro",
  },
];

/** The plan a legacy Stripe price is honoured as, or undefined for a non-legacy price. */
export function legacyEntitlementPlan(priceId: string): PlanId | undefined {
  return LEGACY_PRICES.find((l) => l.priceId === priceId)?.entitlementPlan;
}

export function isPlanId(value: string): value is PlanId {
  return Object.prototype.hasOwnProperty.call(PLAN_CATALOG, value);
}

/** Plans that can actually be bought right now: a Stripe Price exists and signups are open. */
export function sellablePlanIds(): PlanId[] {
  return PLAN_IDS.filter((id) => PLAN_CATALOG[id].acceptsNewSignups && PLAN_CATALOG[id].stripe !== null);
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
