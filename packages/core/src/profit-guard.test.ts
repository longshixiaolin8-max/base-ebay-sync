import { describe, expect, it } from "vitest";
import {
  baseFeesKnown,
  baseSaleProfit,
  computePriceBands,
  DEFAULT_REPRICING_POLICY,
  type FxQuote,
  guardPrice,
  type GuardProduct,
  isFxQuoteFresh,
  planReprice,
  profitAtPrice,
  ProfitPolicy,
  type PriceBands,
} from "./profit-guard.js";

const NOW = new Date("2026-12-15T03:00:00Z");
// Example values for the tests only -- not eBay's actual fees.
const policy: ProfitPolicy = ProfitPolicy.parse({
  ebayFees: [
    { label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 },
    { label: "海外取引手数料", rateBps: 135, fixedUsdCents: 0 },
  ],
  payoutFxSpreadBps: 200,
  costBasis: "product_cost",
  baseFeeRateBps: 0,
  baseFeeFixedJpy: 0,
  minimumProfitJpy: 1000,
  targetMarkupBps: 3000,
  repricing: { ...DEFAULT_REPRICING_POLICY, enabled: true, maxDecreaseBps: 1000 },
  confirmedAt: "2026-12-14T00:00:00.000Z",
});
const fx: FxQuote = { usdPerJpy: 1 / 150, rateDate: "2026-12-14", fetchedAt: new Date("2026-12-15T01:00:00Z") };
const product: GuardProduct = { priceJpy: 9800, costJpy: 5000, intlShipping: { jpy: 2000 }, domesticShippingJpy: 600 };

function bands(p = policy, prod = product, q: FxQuote | null = fx): PriceBands {
  const r = computePriceBands(p, prod, q, NOW);
  if (!r.ok) throw new Error(r.reasons.join(","));
  return r.bands;
}

describe("profit guard: price bands", () => {
  it("holds instead of guessing when anything that decides profit is unknown", () => {
    expect(computePriceBands(null, product, fx, NOW)).toEqual({ ok: false, reasons: ["profit_policy_missing"] });
    expect(computePriceBands(policy, { ...product, costJpy: null, intlShipping: null }, null, NOW)).toEqual({
      ok: false,
      reasons: ["fx_unavailable", "shipping_unknown", "cost_unknown"],
    });
    const stale = { ...fx, fetchedAt: new Date("2026-12-13T00:00:00Z") };
    expect(computePriceBands(policy, product, stale, NOW)).toEqual({ ok: false, reasons: ["fx_unavailable"] });
  });

  it("accepts a Friday ECB rate on Monday, not a week-old one", () => {
    const monday = new Date("2026-12-14T02:00:00Z");
    expect(isFxQuoteFresh({ usdPerJpy: 0.0067, rateDate: "2026-12-11", fetchedAt: monday }, monday)).toBe(true);
    expect(isFxQuoteFresh({ usdPerJpy: 0.0067, rateDate: "2026-12-07", fetchedAt: monday }, monday)).toBe(false);
    expect(isFxQuoteFresh({ usdPerJpy: 0, rateDate: "2026-12-11", fetchedAt: monday }, monday)).toBe(false);
  });

  it("the floor price still earns the minimum profit and the target earns the markup", () => {
    const b = bands();
    expect(b.basisJpy).toBe(5000);
    expect(b.floorNetJpy).toBe(6000);
    expect(b.targetNetJpy).toBe(6500);
    expect(profitAtPrice(b, b.floorUsdCents).profitJpy).toBeGreaterThanOrEqual(1000);
    expect(profitAtPrice(b, b.targetUsdCents).profitJpy).toBeGreaterThanOrEqual(1500);
    // A few cents below the floor no longer clears the minimum profit (rounding is conservative, not wasteful).
    expect(profitAtPrice(b, b.floorUsdCents - 5).profitJpy).toBeLessThan(1000);
    expect(b.targetUsdCents).toBeGreaterThan(b.floorUsdCents);
  });

  it("a weaker yen lowers the USD price needed; a fee rise raises it", () => {
    const weak = bands(policy, product, { ...fx, usdPerJpy: 1 / 160 });
    expect(weak.floorUsdCents).toBeLessThan(bands().floorUsdCents);
    const pricier = ProfitPolicy.parse({ ...policy, ebayFees: [{ label: "落札手数料", rateBps: 1500, fixedUsdCents: 40 }, policy.ebayFees[1]] });
    expect(bands(pricier).floorUsdCents).toBeGreaterThan(bands().floorUsdCents);
  });

  it("base_price basis: the floor is what a BASE sale would leave", () => {
    const p = ProfitPolicy.parse({ ...policy, costBasis: "base_price", baseFeeRateBps: 660, baseFeeFixedJpy: 40, minimumProfitJpy: 0 });
    const b = bands(p);
    expect(b.basisJpy).toBe(9800 - Math.ceil((9800 * 660) / 10_000) - 40 - 600);
    expect(profitAtPrice(b, b.floorUsdCents).netJpy).toBeGreaterThanOrEqual(b.basisJpy);
    expect(computePriceBands(p, { ...product, priceJpy: 500 }, fx, NOW)).toEqual({ ok: false, reasons: ["base_net_not_positive"] });
  });

  it("per-product USD shipping is used as is", () => {
    const b = bands(policy, { ...product, intlShipping: { usdCents: 1500 } });
    expect(b.intlShippingUsdCents).toBe(1500);
  });

  it("rejects fees of 100% or more and an unconfirmed policy", () => {
    expect(ProfitPolicy.safeParse({ ...policy, ebayFees: [{ label: "x", rateBps: 5000, fixedUsdCents: 0 }, { label: "y", rateBps: 5000, fixedUsdCents: 0 }] }).success).toBe(false);
    expect(ProfitPolicy.safeParse({ ...policy, confirmedAt: "yesterday" }).success).toBe(false);
    expect(ProfitPolicy.safeParse({ ...policy, ebayFees: [] }).success).toBe(false);
  });
});

describe("profit guard: guardPrice", () => {
  it("never returns a price below the floor", () => {
    const b = bands();
    const low = guardPrice(policy, product, fx, 100, NOW);
    expect(low).toMatchObject({ ok: true, priceUsdCents: b.floorUsdCents, adjusted: "raised_to_floor" });
    const high = guardPrice(policy, product, fx, b.targetUsdCents + 1000, NOW);
    expect(high).toMatchObject({ ok: true, priceUsdCents: b.targetUsdCents + 1000, adjusted: "none" });
    const none = guardPrice(policy, product, fx, null, NOW);
    expect(none).toMatchObject({ ok: true, priceUsdCents: b.targetUsdCents, adjusted: "target" });
  });

  it("passes the hold reasons through", () => {
    expect(guardPrice(policy, { ...product, costJpy: null }, fx, 9999, NOW)).toEqual({ ok: false, reasons: ["cost_unknown"] });
  });
});

describe("profit guard: planReprice", () => {
  const b = bands();
  const state = { daysListed: 3, daysSinceLastSale: null, daysSinceLastChange: null, lastChangeReason: null } as const;

  it("does nothing unless enabled", () => {
    expect(planReprice({ ...policy.repricing, enabled: false }, b, { ...state, currentUsdCents: 1 })).toEqual({ action: "keep", reason: "disabled" });
  });

  it("raises a listing that fell below the floor, within the increase cap", () => {
    const current = Math.floor(b.floorUsdCents * 0.97);
    expect(planReprice(policy.repricing, b, { ...state, currentUsdCents: current })).toEqual({
      action: "change",
      reason: "below_floor",
      newUsdCents: b.floorUsdCents,
    });
  });

  it("reports a loss risk instead of jumping past the increase cap", () => {
    const current = Math.floor(b.floorUsdCents * 0.8);
    expect(planReprice(policy.repricing, b, { ...state, currentUsdCents: current })).toEqual({ action: "loss_risk", requiredUsdCents: b.floorUsdCents });
  });

  it("marks down an unsold listing step by step, never below the floor", () => {
    const md = { ...policy.repricing, markdown: { enabled: true, afterDays: 30, stepBps: 500, everyDays: 14 } };
    const at = b.targetUsdCents;
    const first = planReprice(md, b, { ...state, currentUsdCents: at, daysListed: 31 });
    expect(first).toEqual({ action: "change", reason: "markdown", newUsdCents: Math.ceil((at * 9500) / 10_000) });
    // Too soon after the previous step.
    expect(planReprice(md, b, { ...state, currentUsdCents: at, daysListed: 40, daysSinceLastChange: 5, lastChangeReason: "markdown" }).action).toBe("keep");
    // Sold recently: no markdown.
    expect(planReprice(md, b, { ...state, currentUsdCents: at, daysListed: 90, daysSinceLastSale: 3 }).action).toBe("keep");
    // At the floor: nothing left to mark down.
    expect(planReprice(md, b, { ...state, currentUsdCents: b.floorUsdCents, daysListed: 90, lastChangeReason: "markdown" })).toEqual({
      action: "keep",
      reason: "within_band",
    });
    // Just above the floor: stops at the floor.
    expect(planReprice(md, b, { ...state, currentUsdCents: b.floorUsdCents + 3, daysListed: 90, lastChangeReason: "markdown" })).toEqual({
      action: "change",
      reason: "markdown",
      newUsdCents: b.floorUsdCents,
    });
  });

  it("follows the target when FX/fees move it past the threshold, within the caps", () => {
    const between = Math.floor(b.targetUsdCents * 0.96); // above the floor, >3% under the target
    expect(between).toBeGreaterThan(b.floorUsdCents);
    expect(planReprice(policy.repricing, b, { ...state, currentUsdCents: between })).toEqual({ action: "change", reason: "fx_drift", newUsdCents: b.targetUsdCents });
    // Not back up over a markdown.
    expect(planReprice(policy.repricing, b, { ...state, currentUsdCents: between, lastChangeReason: "markdown" }).action).toBe("keep");
    const down = planReprice(policy.repricing, b, { ...state, currentUsdCents: Math.floor(b.targetUsdCents * 1.5) });
    expect(down).toEqual({ action: "change", reason: "fx_drift", newUsdCents: Math.ceil((Math.floor(b.targetUsdCents * 1.5) * 9000) / 10_000) });
    // Decreases off: an expensive listing stays.
    expect(planReprice({ ...policy.repricing, maxDecreaseBps: 0 }, b, { ...state, currentUsdCents: b.targetUsdCents * 2 }).action).toBe("keep");
    // Inside the threshold: no churn.
    expect(planReprice(policy.repricing, b, { ...state, currentUsdCents: b.targetUsdCents + 1 })).toEqual({ action: "keep", reason: "within_band" });
  });
});

describe("baseSaleProfit (V2 9章)", () => {
  // Example fee values for the test only -- not BASE's actual fees.
  const withBaseFees = ProfitPolicy.parse({ ...policy, baseFeeRateBps: 660, baseFeeFixedJpy: 40, baseFeesSet: true });

  it("is what a BASE sale leaves: price - cost - fees (rate rounded up) - domestic shipping", () => {
    // 9800 * 6.6% = 646.8 -> 647, + 40 fixed = 687; 9800 - 5000 - 687 - 600 = 3513
    expect(baseSaleProfit(withBaseFees, product)).toEqual({
      ok: true,
      priceJpy: 9800,
      costJpy: 5000,
      feesJpy: 687,
      shippingJpy: 600,
      profitJpy: 3513,
      marginBps: 3584,
    });
  });

  it("never treats unentered fees as zero: the product_cost basis without baseFeesSet has no BASE profit", () => {
    expect(baseFeesKnown(policy)).toBe(false);
    expect(baseSaleProfit(policy, product)).toEqual({ ok: false, reasons: ["base_fees_unknown"] });
    // The flag decides; without it (older saves) only a non-zero base_price fee counts, because
    // setup screens stored a blank BASE fee as 0.
    expect(baseFeesKnown(ProfitPolicy.parse({ ...policy, costBasis: "base_price", baseFeeRateBps: 0, baseFeeFixedJpy: 0 }))).toBe(false);
    expect(baseFeesKnown(ProfitPolicy.parse({ ...policy, costBasis: "base_price", baseFeeRateBps: 360, baseFeeFixedJpy: 40 }))).toBe(true);
    expect(baseFeesKnown(ProfitPolicy.parse({ ...policy, costBasis: "base_price", baseFeeRateBps: 360, baseFeesSet: false }))).toBe(false);
    expect(baseFeesKnown(ProfitPolicy.parse({ ...policy, baseFeeRateBps: 0, baseFeeFixedJpy: 0, baseFeesSet: true }))).toBe(true);
  });

  it("names every missing input, including an absent policy", () => {
    expect(baseSaleProfit(null, { priceJpy: 1000, costJpy: null, domesticShippingJpy: null })).toEqual({
      ok: false,
      reasons: ["profit_policy_missing", "cost_unknown", "domestic_shipping_unknown"],
    });
  });

  it("shows a loss as a negative profit rather than hiding it", () => {
    const r = baseSaleProfit(withBaseFees, { priceJpy: 1000, costJpy: 900, domesticShippingJpy: 300 });
    expect(r).toMatchObject({ ok: true, feesJpy: 106, profitJpy: -306, marginBps: -3060 });
  });
});

describe("profit guard: the seller's own eBay shipping setting", () => {
  const paying = (usdCents: number) => ({ ...policy, ebayBuyerShipping: { policyId: "f", usdCents } });

  it("takes what the buyer pays for shipping off the price: the same total, the same profit", () => {
    const [free, paid] = [bands(), bands(paying(1500))];
    expect(paid.floorUsdCents).toBe(free.floorUsdCents - 1500);
    expect(paid.targetUsdCents).toBe(free.targetUsdCents - 1500);
    expect(profitAtPrice(paid, paid.targetUsdCents).profitJpy).toBe(profitAtPrice(free, free.targetUsdCents).profitJpy);
    // Free shipping, read as such, is the price of before.
    expect(bands(paying(0))).toEqual(free);
  });

  it("leaves no price of a few cents when the shipping is dearer than the item", () => {
    const b = bands(paying(50_000));
    expect([b.floorUsdCents, b.targetUsdCents]).toEqual([99, 99]);
    expect(profitAtPrice(b, 99).profitJpy).toBeGreaterThan(policy.minimumProfitJpy);
  });
});
