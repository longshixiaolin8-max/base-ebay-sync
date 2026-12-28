import { describe, expect, it } from "vitest";
import { EBAY_ORDER_CALLS_PER_DAY, ebayCheckStretch, pollIntervalMinutes } from "./order-check-pace.js";

const shops = (paid: number, free = 0) => [...Array<string>(paid).fill("standard"), ...Array<string>(free).fill("free")];
const callsPerDay = (plans: string[]) => {
  const stretch = ebayCheckStretch(plans);
  return plans.reduce((sum, plan) => sum + 1440 / (pollIntervalMinutes(plan) * stretch) + 96, 0);
};

describe("ebayCheckStretch", () => {
  it.each([
    [shops(0), 1],
    [shops(1), 1],
    [shops(58), 1],
    [shops(59), 2],
    [shops(100), 2],
    [shops(300), 8],
    [shops(0, 200), 1],
    [shops(50, 60), 2],
  ])("%#: lengthens the interval only as far as needed", (plans, stretch) => {
    expect(ebayCheckStretch(plans)).toBe(stretch);
  });

  it("stays inside eBay's day for every number of shops up to 700", () => {
    for (let n = 1; n <= 700; n++) {
      for (const plans of [shops(n), shops(0, n), shops(Math.ceil(n / 2), Math.floor(n / 2))]) {
        expect(callsPerDay(plans)).toBeLessThanOrEqual(EBAY_ORDER_CALLS_PER_DAY * 0.9);
      }
    }
  });

  it("is never less than 1 or endless, however many shops there are", () => {
    for (const n of [900, 937, 938, 5000]) expect(ebayCheckStretch(shops(n))).toBeLessThanOrEqual(60);
    expect(ebayCheckStretch(shops(5000))).toBe(60);
  });
});
