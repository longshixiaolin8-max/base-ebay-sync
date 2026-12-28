import { describe, expect, it } from "vitest";
import { orderDeductions } from "./order-deductions";

const order = (over: object = {}) => ({
  status: "SHIPPED" as const, quantity: 1, costJpy: null, shippingCostJpy: null, ebayFeeUsdCents: null, paymentFeeUsdCents: null, adSpendUsdCents: null, fxCostUsdCents: null, returnAmountUsdCents: null,
  profit: { costMissing: false }, ...over,
});

describe("what was taken from a sale", () => {
  it("lists what was entered, the cost for every piece", () => {
    expect(orderDeductions(order({ quantity: 2, costJpy: 3000, shippingCostJpy: 2400, ebayFeeUsdCents: 1200, paymentFeeUsdCents: 100 }), 0.01)).toEqual(["仕入れ値 ¥6,000", "手数料 ¥1,300", "送料 ¥2,400"]);
  });
  it("keeps an entered 0 apart from nothing entered", () => {
    expect(orderDeductions(order({ costJpy: 0, shippingCostJpy: 0 }), 0.01)).toEqual(["仕入れ値 ¥0", "送料 ¥0"]);
    expect(orderDeductions(order(), 0.01)).toEqual([]);
    expect(orderDeductions(order({ profit: { costMissing: true } }), 0.01)).toEqual(["仕入れを引く前"]);
  });
  it("names the money given back, and adds up the rest", () => {
    expect(orderDeductions(order({ adSpendUsdCents: 100, fxCostUsdCents: 50, returnAmountUsdCents: 200 }), 0.01)).toEqual(["返金 ¥200", "ほか ¥150"]);
    expect(orderDeductions(order({ returnAmountUsdCents: 0 }), 0.01)).toEqual([]);
  });
  it("takes nothing from a price nobody knows", () => {
    expect(orderDeductions(order({ costJpy: 3000, ebayFeeUsdCents: 1200, profit: { costMissing: false, priceMissing: true } }), 0.01)).toEqual([]);
  });
  it("says nothing it cannot work out: no rate, or no sale", () => {
    expect(orderDeductions(order({ ebayFeeUsdCents: 1200, fxCostUsdCents: 10, shippingCostJpy: 500 }), null)).toEqual(["送料 ¥500"]);
    expect(orderDeductions(order({ status: "CANCELLED", costJpy: 3000 }), 0.01)).toEqual([]);
  });
});
