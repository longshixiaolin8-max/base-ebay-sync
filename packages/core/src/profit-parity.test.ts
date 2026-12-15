import { describe, expect, it } from "vitest";
import { computeProfitParityPrice, planProtectedPrice, type ProfitParityInput } from "./profit-parity.js";

const baseline: ProfitParityInput = {
  baseItemPriceJpy: 10000,
  baseBuyerShippingJpy: 0,
  baseFeesJpy: 700,
  baseFulfillmentCostJpy: 500,
  baseOtherCostJpy: 0,
  ebayBuyerShippingUsdCents: 0,
  ebayFulfillmentCostUsdCents: 1500,
  ebayOtherCostUsdCents: 0,
  payoutJpyPerUsdMicros: 150_000_000,
  ebayFees: [{ rateBps: 1500, fixedUsdCents: 40, additionalFeeBaseUsdCents: 0 }],
};

describe("computeProfitParityPrice", () => {
  it("preserves modeled BASE net proceeds without a product cost or AI", () => {
    const r = computeProfitParityPrice(baseline);
    expect(r.baseNetJpy).toBe(8800);
    expect(r.targetNetUsdCents).toBe(5867);
    expect(r.ebayItemPriceUsdCents).toBe(8716);
    expect(r.ebayFeeUsdCents).toBe(1348);
    expect(r.estimatedEbayNetJpy).toBe(8802);
  });
  it("handles buyer-paid shipping without double counting revenue", () => {
    const original = computeProfitParityPrice(baseline);
    const r = computeProfitParityPrice({ ...baseline, ebayBuyerShippingUsdCents: 1000 });
    expect(r.ebayItemPriceUsdCents).toBe(original.ebayItemPriceUsdCents - 1000);
    expect(r.ebayNetUsdCents).toBe(original.ebayNetUsdCents);
  });
  it("raises prices for higher fees, shipping costs or worse payout FX", () => {
    const p = computeProfitParityPrice(baseline).ebayItemPriceUsdCents;
    expect(computeProfitParityPrice({ ...baseline, ebayOtherCostUsdCents: 300 }).ebayItemPriceUsdCents).toBeGreaterThan(p);
    expect(computeProfitParityPrice({ ...baseline, payoutJpyPerUsdMicros: 140_000_000 }).ebayItemPriceUsdCents).toBeGreaterThan(p);
    expect(computeProfitParityPrice({ ...baseline, ebayFees: [...baseline.ebayFees, { rateBps: 200, fixedUsdCents: 0, additionalFeeBaseUsdCents: 500 }] }).ebayItemPriceUsdCents).toBeGreaterThan(p);
  });
  it("fails closed for missing or invalid fee / FX inputs", () => {
    expect(() => computeProfitParityPrice({ ...baseline, ebayFees: [] })).toThrow();
    expect(() => computeProfitParityPrice({ ...baseline, payoutJpyPerUsdMicros: 0 })).toThrow();
    expect(() => computeProfitParityPrice({ ...baseline, baseFeesJpy: NaN })).toThrow();
    expect(() => computeProfitParityPrice({ ...baseline, ebayFees: [{ rateBps: 10000, fixedUsdCents: 0, additionalFeeBaseUsdCents: 0 }] })).toThrow();
    expect(() => computeProfitParityPrice({ ...baseline, baseFeesJpy: 11000 })).toThrow();
  });
  it("keeps the modeled net at or above target across varying costs, rates and rounding", () => {
    for (const price of [1000, 10000, 99999]) {
      for (const fx of [110_123_456, 150_000_000, 199_999_999]) {
        for (const rate of [0, 1000, 1775, 3000]) {
          const r = computeProfitParityPrice({
            ...baseline, baseItemPriceJpy: price, baseFeesJpy: 80, baseFulfillmentCostJpy: 100,
            payoutJpyPerUsdMicros: fx,
            ebayFees: [{ rateBps: rate, fixedUsdCents: 40, additionalFeeBaseUsdCents: 123 }, { rateBps: 150, fixedUsdCents: 0, additionalFeeBaseUsdCents: 123 }],
          });
          expect(r.estimatedEbayNetJpy).toBeGreaterThanOrEqual(r.baseNetJpy);
        }
      }
    }
  });
});

describe("planProtectedPrice", () => {
  const policy = { acquisitionCostJpy: 5000, minimumProfitJpy: 1000, currentItemPriceUsdCents: 8000, maximumItemPriceUsdCents: 15000, maximumIncreaseBps: 2000 };
  it("raises a below-parity price within merchant bounds", () => {
    const r = planProtectedPrice(baseline, policy);
    expect(r).toMatchObject({ action: "raise_candidate", reason: "below_floor", currentNetJpy: 7890, currentProfitJpy: 2890, requiredNetJpy: 8800, shortfallJpy: 910, suggestedItemPriceUsdCents: 8716, suggestedProfitJpy: 3802 });
  });
  it("never lowers a healthy price", () => {
    expect(planProtectedPrice(baseline, { ...policy, currentItemPriceUsdCents: 10000 })).toMatchObject({ action: "keep", suggestedItemPriceUsdCents: 10000, shortfallJpy: 0 });
  });
  it("honors a minimum profit above BASE parity", () => {
    const r = planProtectedPrice(baseline, { ...policy, minimumProfitJpy: 5000, maximumIncreaseBps: 5000 });
    expect(r.requiredNetJpy).toBe(10000);
    expect(r.suggestedProfitJpy).toBeGreaterThanOrEqual(5000);
    expect(r.action).toBe("raise_candidate");
  });
  it("stops automatic candidates above the ceiling or allowed increase", () => {
    expect(planProtectedPrice(baseline, { ...policy, maximumItemPriceUsdCents: 8500 })).toMatchObject({ action: "review", reason: "price_cap" });
    expect(planProtectedPrice(baseline, { ...policy, maximumIncreaseBps: 500 })).toMatchObject({ action: "review", reason: "increase_cap" });
    expect(planProtectedPrice(baseline, { ...policy, currentItemPriceUsdCents: 10000, maximumItemPriceUsdCents: 9500 })).toMatchObject({ action: "review", reason: "price_cap", suggestedItemPriceUsdCents: 10000 });
  });
  it("rounds losses down and never mistakes a loss for zero", () => {
    const r = planProtectedPrice({ ...baseline, payoutJpyPerUsdMicros: 149_123_456 }, { ...policy, currentItemPriceUsdCents: 1 });
    expect(r.currentNetJpy).toBe(-2297);
    expect(r.action).toBe("review");
  });
  it("rejects invalid or unknown policy inputs", () => {
    for (const patch of [{ acquisitionCostJpy: NaN }, { minimumProfitJpy: -1 }, { currentItemPriceUsdCents: 0 }, { maximumItemPriceUsdCents: 0 }, { maximumIncreaseBps: 10001 }]) {
      expect(() => planProtectedPrice(baseline, { ...policy, ...patch })).toThrow();
    }
  });
});
