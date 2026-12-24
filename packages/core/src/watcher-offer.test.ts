import { describe, expect, it } from "vitest";
import { maxWatcherDiscount, watcherDiscountChoices, watcherOfferPriceCents } from "./watcher-offer.js";

describe("watcher offer", () => {
  it("rounds down, so the discount is never under what was chosen", () => {
    expect(watcherOfferPriceCents(10000, 10)).toBe(9000);
    expect(watcherOfferPriceCents(999, 5)).toBe(949);
  });
  it("stops at the no-loss floor", () => {
    expect(maxWatcherDiscount(10000, 8500)).toBe(15);
    expect(maxWatcherDiscount(10000, 8501)).toBe(14);
    expect(maxWatcherDiscount(10000, 9500)).toBe(5);
    expect(maxWatcherDiscount(10000, 9501)).toBeNull();
    expect(maxWatcherDiscount(10000, 100)).toBe(50);
  });
  it("offers every 5% up to the largest allowed", () => {
    expect(watcherDiscountChoices(17)).toEqual([5, 10, 15, 17]);
    expect(watcherDiscountChoices(10)).toEqual([5, 10]);
    expect(watcherDiscountChoices(null)).toEqual([]);
  });
});
