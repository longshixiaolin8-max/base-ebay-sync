import { describe, expect, it } from "vitest";
import { buyerShippingOf, type EbayShippingService } from "./buyer-shipping.js";

const way = (over: Partial<EbayShippingService>): EbayShippingService => ({ international: false, service: "x", free: false, cost: null, ...over });
const usd = (value: string, over: Partial<EbayShippingService> = {}) => way({ cost: { value, currency: "USD" }, ...over });

describe("what buyers pay for shipping under a seller's own eBay setting", () => {
  it("is the amount no buyer gets around", () => {
    expect(buyerShippingOf([usd("15.0")])).toEqual({ usdCents: 1500, dearestUsdCents: 1500, unknown: false });
    expect(buyerShippingOf([usd("15.0"), usd("29.99"), usd("40", { international: true })])).toEqual({ usdCents: 1500, dearestUsdCents: 4000, unknown: false });
  });

  it("is nothing while one buyer may pay nothing", () => {
    expect(buyerShippingOf([way({ free: true }), usd("25.00", { international: true })])).toEqual({ usdCents: 0, dearestUsdCents: 2500, unknown: false });
    expect(buyerShippingOf([usd("0.0"), usd("25.00")]).usdCents).toBe(0);
    expect(buyerShippingOf([])).toEqual({ usdCents: 0, dearestUsdCents: 0, unknown: false });
  });

  it("is never guessed: worked out at the sale, another currency, no number", () => {
    for (const unclear of [way({}), way({ cost: { value: "1500", currency: "JPY" } }), usd(""), usd("abc"), usd("-3")]) {
      expect(buyerShippingOf([usd("15.0"), unclear])).toEqual({ usdCents: 0, dearestUsdCents: 1500, unknown: true });
    }
  });
});
