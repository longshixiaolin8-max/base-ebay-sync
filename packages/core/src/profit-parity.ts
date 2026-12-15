/**
 * V14.4 foundation: deterministic BASE/eBay per-sale profit parity.
 * No AI, no network, no assumed marketplace fees. Callers must supply verified
 * fee schedules and effective payout FX; do not treat unknown costs as zero.
 * Assumes identical acquisition cost on both channels and a single-item sale.
 * Tiered rates and buyer taxes must be resolved by the caller; if the applicable
 * tier changes at the calculated price, recompute and validate before listing.
 */
export interface ProfitParityFee {
  /** Proportional fee, in basis points, on item price + buyer shipping. */
  rateBps: number;
  /** Fixed fee in USD cents. */
  fixedUsdCents: number;
  /** Additional fee base, e.g. buyer tax included in the fee base but not revenue. */
  additionalFeeBaseUsdCents: number;
}

export interface ProfitParityInput {
  baseItemPriceJpy: number;
  baseBuyerShippingJpy: number;
  baseFeesJpy: number;
  baseFulfillmentCostJpy: number;
  baseOtherCostJpy: number;
  ebayBuyerShippingUsdCents: number;
  ebayFulfillmentCostUsdCents: number;
  ebayOtherCostUsdCents: number;
  /** Effective payout JPY per USD (after any FX haircut), in millionths.
   * For example 150 JPY/USD is 150_000_000. Never a stale fallback rate. */
  payoutJpyPerUsdMicros: number;
  ebayFees: readonly ProfitParityFee[];
}

export interface ProfitParityResult {
  baseNetJpy: number;
  targetNetUsdCents: number;
  ebayItemPriceUsdCents: number;
  ebayFeeUsdCents: number;
  ebayNetUsdCents: number;
  estimatedEbayNetJpy: number;
}

const BPS = 10_000n;
const FX_SCALE = 100_000_000n; // cents to dollars, times one million

function money(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a nonnegative safe integer`);
  }
  return BigInt(value);
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < 0n) {
    throw new RangeError("profit parity result out of range");
  }
  return Number(value);
}

function ceilDiv(n: bigint, d: bigint): bigint {
  return (n + d - 1n) / d;
}

/** Conservative cent rounding ensures the modeled net is never below BASE.
 * Returns a safe price, not necessarily the lowest possible cent price. */
export function computeProfitParityPrice(input: ProfitParityInput): ProfitParityResult {
  const baseNet = money(input.baseItemPriceJpy, "baseItemPriceJpy")
    + money(input.baseBuyerShippingJpy, "baseBuyerShippingJpy")
    - money(input.baseFeesJpy, "baseFeesJpy")
    - money(input.baseFulfillmentCostJpy, "baseFulfillmentCostJpy")
    - money(input.baseOtherCostJpy, "baseOtherCostJpy");
  const fx = money(input.payoutJpyPerUsdMicros, "payoutJpyPerUsdMicros");
  if (baseNet < 0n || fx === 0n || input.ebayFees.length === 0) {
    throw new RangeError("negative BASE proceeds, missing fees or invalid FX");
  }
  const buyerShipping = money(input.ebayBuyerShippingUsdCents, "ebayBuyerShippingUsdCents");
  const fulfillment = money(input.ebayFulfillmentCostUsdCents, "ebayFulfillmentCostUsdCents");
  const other = money(input.ebayOtherCostUsdCents, "ebayOtherCostUsdCents");
  const fees = input.ebayFees.map((f) => ({
    rate: money(f.rateBps, "rateBps"),
    fixed: money(f.fixedUsdCents, "fixedUsdCents"),
    extra: money(f.additionalFeeBaseUsdCents, "additionalFeeBaseUsdCents"),
  }));
  const rate = fees.reduce((sum, f) => sum + f.rate, 0n);
  if (rate >= BPS) throw new RangeError("combined proportional fees must be below 100%");
  const target = ceilDiv(baseNet * FX_SCALE, fx);
  const fixed = fees.reduce((sum, f) => sum + f.fixed, 0n);
  const extraNumerator = fees.reduce((sum, f) => sum + f.extra * f.rate, 0n);
  // Each variable fee is conservatively rounded UP to a cent. Reserve at most
  // one extra cent per positive-rate component in the closed-form inequality.
  const roundingReserve = BigInt(fees.filter((f) => f.rate > 0n).length);
  const neededGross = ceilDiv(
    (target + fulfillment + other + fixed + roundingReserve) * BPS + extraNumerator,
    BPS - rate,
  );
  const itemPrice = neededGross > buyerShipping ? neededGross - buyerShipping : 1n;
  const gross = itemPrice + buyerShipping;
  const actualFees = fees.reduce((sum, f) => sum + f.fixed + ceilDiv((gross + f.extra) * f.rate, BPS), 0n);
  const net = gross - actualFees - fulfillment - other;
  const jpy = net * fx / FX_SCALE;
  if (net < target || jpy < baseNet) throw new Error("profit parity invariant failed");
  return {
    baseNetJpy: safeNumber(baseNet),
    targetNetUsdCents: safeNumber(target),
    ebayItemPriceUsdCents: safeNumber(itemPrice),
    ebayFeeUsdCents: safeNumber(actualFees),
    ebayNetUsdCents: safeNumber(net),
    estimatedEbayNetJpy: safeNumber(jpy),
  };
}
