import { z } from "zod";
import { computeProfitParityPrice, netProceedsAtPrice, type ProfitParityInput } from "./profit-parity.js";

/**
 * V15 profit guard: the eBay price is decided by formula, never below a profit floor.
 *
 * Built on profit-parity.ts (integer yen / cents / basis points, conservative rounding).
 * Every input that decides whether a sale makes money must be known: the merchant's own
 * confirmed eBay fees and payout FX spread, the item's cost (or the merchant's explicit
 * choice to treat the BASE price as the floor), the international shipping cost, and a live
 * FX rate. When any of them is missing the answer is "hold", with a reason -- never a
 * default fee, a static FX rate or an assumed cost.
 *
 *   floor  = the lowest price whose net proceeds (after eBay fees, shipping, FX spread)
 *            still cover the basis + the minimum profit
 *   target = the price that earns the target markup over the basis (the normal list price)
 *
 * Automatic repricing (planReprice) moves a live listing between the two: up when the floor
 * rises above it (FX, fees, shipping), down by markdown steps when it has not sold -- never
 * below the floor, and never by more than the merchant's per-change caps.
 */

const Fee = z.object({
  /** e.g. "落札手数料", "海外取引手数料". */
  label: z.string().trim().min(1).max(60),
  /** Proportional fee on the order total, basis points (1325 = 13.25%). */
  rateBps: z.number().int().min(0).max(5000),
  /** Fixed fee per order, USD cents. */
  fixedUsdCents: z.number().int().min(0).max(10_000),
});

export const RepricingPolicy = z.object({
  enabled: z.boolean(),
  /** Largest single automatic increase, bps of the current price. */
  maxIncreaseBps: z.number().int().min(0).max(5000),
  /** Largest single automatic decrease, bps. 0 = never lower a price automatically. */
  maxDecreaseBps: z.number().int().min(0).max(5000),
  /** Follow FX/fee/shipping drift only when the target moved more than this. */
  driftThresholdBps: z.number().int().min(50).max(5000),
  markdown: z.object({
    enabled: z.boolean(),
    /** Start marking down after this many days listed without a sale. */
    afterDays: z.number().int().min(7).max(365),
    stepBps: z.number().int().min(50).max(3000),
    /** At most one markdown step per this many days. */
    everyDays: z.number().int().min(1).max(90),
  }),
  /** Automatic price changes per tenant per JST day (each one is an eBay update). */
  maxChangesPerDay: z.number().int().min(1).max(1000),
  /** A live listing below the floor that the caps do not allow to fix:
   *  "hold" = alert only, "pause" = set its eBay quantity to 0 until fixed. */
  onLoss: z.enum(["hold", "pause"]),
});
export type RepricingPolicy = z.infer<typeof RepricingPolicy>;

export const ProfitPolicy = z
  .object({
    /** The merchant's own eBay fees, as confirmed on their eBay account. No defaults. */
    ebayFees: z.array(Fee).min(1).max(6),
    /** What converting the USD payout to JPY costs, bps. 0 is allowed only as a stated value. */
    payoutFxSpreadBps: z.number().int().min(0).max(2000),
    /**
     * The import duty the seller pays in advance on a sale to the United States (eBay's rule for
     * items shipped from Japan), bps of the price. Taken on the whole price: the shipping in it
     * may not be dutiable, so this is the safe side. Absent = never stated, and not in the price.
     */
    usDutyBps: z.number().int().min(0).max(5000).optional(),
    /**
     * product_cost: floor = the product's 仕入れ値 + minimum profit (a product without a cost is held).
     * base_price:   floor = what a sale on BASE would leave (price - BASE fees - domestic shipping);
     *               the merchant states that their BASE price is already profitable.
     */
    costBasis: z.enum(["product_cost", "base_price"]),
    /** BASE fees, used by base_price. Not entering them only raises the floor (safe side). */
    baseFeeRateBps: z.number().int().min(0).max(5000),
    baseFeeFixedJpy: z.number().int().min(0).max(100_000),
    /**
     * V2 9章: the merchant entered their BASE fees (also on the product_cost basis, where they
     * are used only to show what a BASE sale leaves). Absent or false: the two numbers above are
     * not a statement of fees, and no BASE profit is shown (never a guessed fee).
     */
    baseFeesSet: z.boolean().optional(),
    minimumProfitJpy: z.number().int().min(0).max(10_000_000),
    /** Normal markup over the basis for the list price (3000 = +30%). */
    targetMarkupBps: z.number().int().min(0).max(50_000),
    /**
     * What every buyer pays for shipping besides the price, under the eBay shipping setting the shop
     * uses (buyerShippingOf). Read from eBay, never typed in; it holds for that setting only.
     */
    ebayBuyerShipping: z.object({ policyId: z.string(), usdCents: z.number().int().min(0) }).optional(),
    repricing: RepricingPolicy,
    /** When the merchant last confirmed the fee values (ISO). */
    confirmedAt: z.string().datetime(),
  })
  .refine((p) => p.ebayFees.reduce((s, f) => s + f.rateBps, p.usDutyBps ?? 0) < 10_000, { message: "eBay fees and duty must total below 100%" });
export type ProfitPolicy = z.infer<typeof ProfitPolicy>;

export const DEFAULT_REPRICING_POLICY: RepricingPolicy = {
  enabled: false,
  maxIncreaseBps: 1000,
  maxDecreaseBps: 0,
  driftThresholdBps: 300,
  markdown: { enabled: false, afterDays: 30, stepBps: 500, everyDays: 14 },
  maxChangesPerDay: 50,
  onLoss: "hold",
};

/** A live JPY->USD reference rate (ECB via Frankfurter) and when it was read. */
export interface FxQuote {
  usdPerJpy: number;
  /** The rate's own date (YYYY-MM-DD). */
  rateDate: string;
  fetchedAt: Date;
}

/** ECB publishes on working days: a Friday rate is still current on Monday. */
export const FX_MAX_RATE_AGE_DAYS = 4;
export const FX_MAX_FETCH_AGE_MS = 36 * 3_600_000;

export function isFxQuoteFresh(q: FxQuote | null, now: Date = new Date()): q is FxQuote {
  if (!q || !(q.usdPerJpy > 0) || !Number.isFinite(q.usdPerJpy)) return false;
  if (now.getTime() - q.fetchedAt.getTime() > FX_MAX_FETCH_AGE_MS) return false;
  const rateDay = Date.parse(`${q.rateDate}T00:00:00Z`);
  return Number.isFinite(rateDay) && now.getTime() - rateDay <= (FX_MAX_RATE_AGE_DAYS + 1) * 86_400_000;
}

export interface GuardProduct {
  priceJpy: number;
  costJpy: number | null;
  /** The seller's real international shipping cost: per product (USD cents) or the tenant default (JPY). */
  intlShipping: { usdCents: number } | { jpy: number } | null;
  /** Seller-paid domestic shipping for a BASE sale (base_price basis). Unknown = 0 (raises the floor). */
  domesticShippingJpy: number | null;
}

export type PriceHoldReason =
  | "profit_policy_missing"
  | "fx_unavailable"
  | "cost_unknown"
  | "shipping_unknown"
  | "base_net_not_positive"
  | "price_out_of_range";

/** Start of the merchant-facing message stored on a listing whose publish the guard held. */
export const PRICE_HOLD_MESSAGE_PREFIX = "赤字防止のため出品を保留しました";

export const PRICE_HOLD_LABELS: Record<PriceHoldReason, string> = {
  profit_policy_missing: "利益設定(eBay手数料・為替手数料・何をもとに利益を出すか)が未設定です",
  fx_unavailable: "最新の為替レートを取得できませんでした",
  cost_unknown: "仕入れ値が未入力です",
  shipping_unknown: "海外送料が未入力です",
  base_net_not_positive: "BASEの手数料・送料を引くと手取りが0円以下です",
  price_out_of_range: "価格を計算できませんでした(入力値の範囲外)",
};

export interface PriceBands {
  floorUsdCents: number;
  targetUsdCents: number;
  basisJpy: number;
  floorNetJpy: number;
  targetNetJpy: number;
  payoutJpyPerUsdMicros: number;
  intlShippingUsdCents: number;
  /** The parity input, for profitAtPrice. */
  model: ProfitParityInput;
}

export type BaseSaleReason = "profit_policy_missing" | "base_fees_unknown" | "cost_unknown" | "domestic_shipping_unknown";

export const BASE_SALE_REASON_LABELS: Record<BaseSaleReason, string> = {
  profit_policy_missing: "利益の設定がありません",
  base_fees_unknown: "BASEの手数料が未入力です",
  cost_unknown: "仕入れ値が未入力です",
  domestic_shipping_unknown: "国内送料が未入力です",
};

export type BaseSaleProfit =
  | { ok: true; priceJpy: number; costJpy: number; feesJpy: number; shippingJpy: number; profitJpy: number; marginBps: number }
  | { ok: false; reasons: BaseSaleReason[] };

/**
 * Whether the policy states the merchant's BASE fees. The flag decides when present. A policy
 * saved before the flag counts only on the base_price basis with a non-zero fee: setup screens
 * stored a blank BASE fee as 0 (safe for the eBay floor), and that 0 is not a statement of fees.
 */
export function baseFeesKnown(policy: ProfitPolicy | null): boolean {
  if (policy === null) return false;
  if (policy.baseFeesSet !== undefined) return policy.baseFeesSet;
  return policy.costBasis === "base_price" && (policy.baseFeeRateBps > 0 || policy.baseFeeFixedJpy > 0);
}

/**
 * V2 9章: what one sale of the product on BASE leaves, from the merchant's own numbers only:
 * BASE price − 仕入れ値 − BASE fees (rate rounded up, plus the fixed fee) − the domestic
 * shipping the merchant pays. Any unknown value is reported, never filled in.
 */
export function baseSaleProfit(policy: ProfitPolicy | null, product: Pick<GuardProduct, "priceJpy" | "costJpy" | "domesticShippingJpy">): BaseSaleProfit {
  const reasons: BaseSaleReason[] = [];
  if (!policy) reasons.push("profit_policy_missing");
  else if (!baseFeesKnown(policy)) reasons.push("base_fees_unknown");
  if (product.costJpy === null) reasons.push("cost_unknown");
  if (product.domesticShippingJpy === null) reasons.push("domestic_shipping_unknown");
  if (reasons.length > 0) return { ok: false, reasons };
  const feesJpy = ceilDiv(product.priceJpy * policy!.baseFeeRateBps, 10_000) + policy!.baseFeeFixedJpy;
  const shippingJpy = product.domesticShippingJpy!;
  const profitJpy = product.priceJpy - product.costJpy! - feesJpy - shippingJpy;
  const marginBps = product.priceJpy > 0 ? Math.trunc((profitJpy * 10_000) / product.priceJpy) : 0;
  return { ok: true, priceJpy: product.priceJpy, costJpy: product.costJpy!, feesJpy, shippingJpy, profitJpy, marginBps };
}

export type BandsResult = { ok: true; bands: PriceBands } | { ok: false; reasons: PriceHoldReason[] };

const ceilDiv = (n: number, d: number) => Math.ceil(n / d);

export function payoutJpyPerUsdMicros(usdPerJpy: number, spreadBps: number): number {
  // Floor: fewer yen per dollar than reality is the safe side.
  return Math.floor(((1 / usdPerJpy) * (10_000 - spreadBps) * 1_000_000) / 10_000);
}

const LEAST_PRICE_USD_CENTS = 99;

export function computePriceBands(
  policy: ProfitPolicy | null,
  product: GuardProduct,
  fx: FxQuote | null,
  now: Date = new Date(),
): BandsResult {
  if (!policy) return { ok: false, reasons: ["profit_policy_missing"] };
  const reasons: PriceHoldReason[] = [];
  if (!isFxQuoteFresh(fx, now)) reasons.push("fx_unavailable");
  if (!product.intlShipping) reasons.push("shipping_unknown");

  let basisJpy = 0;
  if (policy.costBasis === "product_cost") {
    if (product.costJpy === null) reasons.push("cost_unknown");
    else basisJpy = product.costJpy;
  } else {
    basisJpy =
      product.priceJpy -
      ceilDiv(product.priceJpy * policy.baseFeeRateBps, 10_000) -
      policy.baseFeeFixedJpy -
      (product.domesticShippingJpy ?? 0);
    if (basisJpy <= 0) reasons.push("base_net_not_positive");
  }
  if (reasons.length > 0) return { ok: false, reasons };

  const micros = payoutJpyPerUsdMicros(fx!.usdPerJpy, policy.payoutFxSpreadBps);
  const ship = product.intlShipping!;
  const intlShippingUsdCents = "usdCents" in ship ? ship.usdCents : ceilDiv(ship.jpy * 100 * 1_000_000, micros);
  const buyerShippingUsdCents = policy.ebayBuyerShipping?.usdCents ?? 0;
  const floorNetJpy = basisJpy + policy.minimumProfitJpy;
  const targetNetJpy = basisJpy + Math.max(policy.minimumProfitJpy, ceilDiv(basisJpy * policy.targetMarkupBps, 10_000));
  const model: ProfitParityInput = {
    baseItemPriceJpy: 0,
    baseBuyerShippingJpy: 0,
    baseFeesJpy: 0,
    baseFulfillmentCostJpy: 0,
    baseOtherCostJpy: 0,
    ebayBuyerShippingUsdCents: buyerShippingUsdCents,
    ebayFulfillmentCostUsdCents: intlShippingUsdCents,
    ebayOtherCostUsdCents: 0,
    payoutJpyPerUsdMicros: micros,
    ebayFees: [
      ...policy.ebayFees.map((f) => ({ rateBps: f.rateBps, fixedUsdCents: f.fixedUsdCents, additionalFeeBaseUsdCents: 0 })),
      // Paid by the seller and in proportion to the price, like a fee.
      ...(policy.usDutyBps ? [{ rateBps: policy.usDutyBps, fixedUsdCents: 0, additionalFeeBaseUsdCents: 0 }] : []),
    ],
  };
  try {
    // Dear shipping on a cheap item must not leave a price of a few cents.
    const least = buyerShippingUsdCents > 0 ? LEAST_PRICE_USD_CENTS : 0;
    const floorUsdCents = Math.max(least, computeProfitParityPrice(model, floorNetJpy).ebayItemPriceUsdCents);
    const targetUsdCents = Math.max(floorUsdCents, computeProfitParityPrice(model, targetNetJpy).ebayItemPriceUsdCents);
    return {
      ok: true,
      bands: { floorUsdCents, targetUsdCents, basisJpy, floorNetJpy, targetNetJpy, payoutJpyPerUsdMicros: micros, intlShippingUsdCents, model },
    };
  } catch {
    return { ok: false, reasons: ["price_out_of_range"] };
  }
}

export interface ProfitAtPrice {
  priceUsdCents: number;
  ebayFeeUsdCents: number;
  netJpy: number;
  /** Net proceeds minus the basis (cost, or the BASE net). Negative = a loss. */
  profitJpy: number;
}

export function profitAtPrice(bands: PriceBands, priceUsdCents: number): ProfitAtPrice {
  const r = netProceedsAtPrice(bands.model, priceUsdCents);
  return { priceUsdCents, ebayFeeUsdCents: r.ebayFeeUsdCents, netJpy: r.estimatedEbayNetJpy, profitJpy: r.estimatedEbayNetJpy - bands.basisJpy };
}

export type GuardedPrice =
  | {
      ok: true;
      priceUsdCents: number;
      /** none: the candidate already clears the floor; floor: raised to it; target: no candidate given. */
      adjusted: "none" | "raised_to_floor" | "target";
      bands: PriceBands;
      atPrice: ProfitAtPrice;
    }
  | { ok: false; reasons: PriceHoldReason[] };

/**
 * The price to send to eBay. candidate = an already-decided price (merchant-set, repriced,
 * or a draft price); null = use the target. Never returns a price below the floor.
 */
export function guardPrice(
  policy: ProfitPolicy | null,
  product: GuardProduct,
  fx: FxQuote | null,
  candidateUsdCents: number | null,
  now: Date = new Date(),
): GuardedPrice {
  const b = computePriceBands(policy, product, fx, now);
  if (!b.ok) return b;
  const { bands } = b;
  let priceUsdCents: number;
  let adjusted: "none" | "raised_to_floor" | "target";
  if (candidateUsdCents === null || !(candidateUsdCents > 0)) {
    priceUsdCents = bands.targetUsdCents;
    adjusted = "target";
  } else if (candidateUsdCents < bands.floorUsdCents) {
    priceUsdCents = bands.floorUsdCents;
    adjusted = "raised_to_floor";
  } else {
    priceUsdCents = Math.round(candidateUsdCents);
    adjusted = "none";
  }
  return { ok: true, priceUsdCents, adjusted, bands, atPrice: profitAtPrice(bands, priceUsdCents) };
}

export interface RepriceState {
  currentUsdCents: number;
  daysListed: number;
  /** null = never sold since listed. */
  daysSinceLastSale: number | null;
  /** null = never changed automatically. */
  daysSinceLastChange: number | null;
  lastChangeReason: RepriceReason | null;
}

export type RepriceReason = "below_floor" | "fx_drift" | "markdown";

export type RepriceDecision =
  | { action: "keep"; reason: "disabled" | "within_band" }
  | { action: "change"; reason: RepriceReason; newUsdCents: number }
  /** Below the floor and the increase cap does not allow fixing it. */
  | { action: "loss_risk"; requiredUsdCents: number };

/** Automatic repricing of one live listing. Pure: the caller writes and counts the change. */
export function planReprice(policy: RepricingPolicy, bands: PriceBands, s: RepriceState): RepriceDecision {
  if (!policy.enabled) return { action: "keep", reason: "disabled" };
  const c = s.currentUsdCents;
  const maxUp = Math.floor((c * (10_000 + policy.maxIncreaseBps)) / 10_000);
  const maxDown = Math.ceil((c * (10_000 - policy.maxDecreaseBps)) / 10_000);

  if (c < bands.floorUsdCents) {
    return bands.floorUsdCents <= maxUp
      ? { action: "change", reason: "below_floor", newUsdCents: bands.floorUsdCents }
      : { action: "loss_risk", requiredUsdCents: bands.floorUsdCents };
  }

  const md = policy.markdown;
  const unsold = s.daysSinceLastSale === null ? s.daysListed : Math.min(s.daysListed, s.daysSinceLastSale);
  if (md.enabled && unsold >= md.afterDays && (s.daysSinceLastChange === null || s.daysSinceLastChange >= md.everyDays)) {
    const stepped = Math.ceil((c * (10_000 - md.stepBps)) / 10_000);
    const next = Math.max(bands.floorUsdCents, stepped, policy.maxDecreaseBps > 0 ? maxDown : stepped);
    if (next < c) return { action: "change", reason: "markdown", newUsdCents: next };
  }

  const t = bands.targetUsdCents;
  const drift = Math.abs(t - c) * 10_000 > c * policy.driftThresholdBps;
  if (drift && t > c && s.lastChangeReason !== "markdown") {
    const next = Math.min(t, maxUp);
    if (next > c) return { action: "change", reason: "fx_drift", newUsdCents: next };
  }
  if (drift && t < c && policy.maxDecreaseBps > 0) {
    const next = Math.max(t, maxDown, bands.floorUsdCents);
    if (next < c) return { action: "change", reason: "fx_drift", newUsdCents: next };
  }
  return { action: "keep", reason: "within_band" };
}
