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

function prepareParity(input: ProfitParityInput) {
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
  return { baseNet, fx, buyerShipping, fulfillment, other, fees, rate };
}

type PreparedParity = ReturnType<typeof prepareParity>;

function netAtPrice(model: PreparedParity, itemPrice: bigint) {
  const gross = itemPrice + model.buyerShipping;
  const actualFees = model.fees.reduce((sum, f) => sum + f.fixed + ceilDiv((gross + f.extra) * f.rate, BPS), 0n);
  const net = gross - actualFees - model.fulfillment - model.other;
  // BigInt division truncates toward zero: for losses round down instead.
  const numerator = net * model.fx;
  const jpy = numerator >= 0n ? numerator / FX_SCALE : -ceilDiv(-numerator, FX_SCALE);
  return { actualFees, net, jpy };
}

function signedNumber(value: bigint): number {
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (value < -limit || value > limit) throw new RangeError("profit parity result out of range");
  return Number(value);
}

/** Conservative cent rounding; returns a safe price, not necessarily the lowest cent price.
 * Optional floor is net proceeds before acquisition cost, not profit. */
export function computeProfitParityPrice(input: ProfitParityInput, minimumNetJpy = 0): ProfitParityResult {
  const model = prepareParity(input);
  const { baseNet, fx, buyerShipping, fulfillment, other, fees, rate } = model;
  const floor = money(minimumNetJpy, "minimumNetJpy");
  const targetJpy = floor > baseNet ? floor : baseNet;
  const target = ceilDiv(targetJpy * FX_SCALE, fx);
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
  const { actualFees, net, jpy } = netAtPrice(model, itemPrice);
  if (net < target || jpy < targetJpy) throw new Error("profit parity invariant failed");
  return {
    baseNetJpy: safeNumber(baseNet),
    targetNetUsdCents: safeNumber(target),
    ebayItemPriceUsdCents: safeNumber(itemPrice),
    ebayFeeUsdCents: safeNumber(actualFees),
    ebayNetUsdCents: safeNumber(net),
    estimatedEbayNetJpy: safeNumber(jpy),
  };
}

export interface PriceProtectionPolicy {
  acquisitionCostJpy: number;
  minimumProfitJpy: number;
  currentItemPriceUsdCents: number;
  maximumItemPriceUsdCents: number;
  maximumIncreaseBps: number;
}

export interface PriceProtectionResult {
  action: "keep" | "raise_candidate" | "review";
  reason: "floor_met" | "below_floor" | "price_cap" | "increase_cap";
  currentNetJpy: number;
  currentProfitJpy: number;
  requiredNetJpy: number;
  shortfallJpy: number;
  suggestedItemPriceUsdCents: number;
  suggestedProfitJpy: number;
}

/** Pure decision only. No price writes. Caller must verify fee/FX freshness,
 * applicable fee tiers, destination costs, listing identity and consent before
 * executing a candidate. Never lower a price automatically. */
export function planProtectedPrice(input: ProfitParityInput, policy: PriceProtectionPolicy): PriceProtectionResult {
  const model = prepareParity(input);
  const cost = money(policy.acquisitionCostJpy, "acquisitionCostJpy");
  const minProfit = money(policy.minimumProfitJpy, "minimumProfitJpy");
  const currentPrice = money(policy.currentItemPriceUsdCents, "currentItemPriceUsdCents");
  const maximumPrice = money(policy.maximumItemPriceUsdCents, "maximumItemPriceUsdCents");
  const increaseBps = money(policy.maximumIncreaseBps, "maximumIncreaseBps");
  if (currentPrice === 0n || maximumPrice === 0n || increaseBps > BPS) throw new RangeError("invalid price protection bounds");
  const floor = cost + minProfit;
  const required = floor > model.baseNet ? floor : model.baseNet;
  const current = netAtPrice(model, currentPrice);
  const shortfall = required > current.jpy ? required - current.jpy : 0n;
  const candidate = shortfall === 0n ? currentPrice : BigInt(computeProfitParityPrice(input, safeNumber(required)).ebayItemPriceUsdCents);
  // A conservative candidate above either explicit limit requires review.
  let action: PriceProtectionResult["action"] = "keep";
  let reason: PriceProtectionResult["reason"] = "floor_met";
  if (candidate > maximumPrice) { action = "review"; reason = "price_cap"; }
  else if (candidate > currentPrice && (candidate - currentPrice) * BPS > currentPrice * increaseBps) {
    action = "review"; reason = "increase_cap";
  } else if (shortfall > 0n) { action = "raise_candidate"; reason = "below_floor"; }
  return {
    action, reason,
    currentNetJpy: signedNumber(current.jpy),
    currentProfitJpy: signedNumber(current.jpy - cost),
    requiredNetJpy: safeNumber(required),
    shortfallJpy: safeNumber(shortfall),
    suggestedItemPriceUsdCents: safeNumber(candidate),
    suggestedProfitJpy: signedNumber(netAtPrice(model, candidate).jpy - cost),
  };
}

/** Net proceeds of one sale at a given eBay item price (same conservative rounding as
 *  computeProfitParityPrice). netJpy may be negative: a loss. */
export function netProceedsAtPrice(
  input: ProfitParityInput,
  itemPriceUsdCents: number,
): { ebayFeeUsdCents: number; ebayNetUsdCents: number; estimatedEbayNetJpy: number } {
  const model = prepareParity(input);
  const { actualFees, net, jpy } = netAtPrice(model, money(itemPriceUsdCents, "itemPriceUsdCents"));
  return { ebayFeeUsdCents: safeNumber(actualFees), ebayNetUsdCents: signedNumber(net), estimatedEbayNetJpy: signedNumber(jpy) };
}
