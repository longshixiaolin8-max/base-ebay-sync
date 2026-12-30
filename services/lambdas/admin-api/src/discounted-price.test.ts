import { describe, expect, it } from "vitest";
import { discountedPrice } from "./discounted-price.js";

type Subscription = Parameters<typeof discountedPrice>[0];

const DAY = 86_400;
const NEXT = 1_800_000_000;
const coupon = (c: object = {}) => ({ duration: "forever", percent_off: 100, amount_off: null, currency: null, ...c });
const discount = (c: object = {}, d: object = {}) => ({ id: "di_1", end: null, source: { type: "coupon", coupon: coupon(c) }, ...d });
const sub = (discounts: unknown[], item: object = {}) =>
  ({
    discounts,
    items: { data: [{ current_period_end: NEXT, quantity: 1, discounts: [], price: { unit_amount: 2980, currency: "jpy" }, ...item }] },
  }) as unknown as Subscription;
const UNSURE = { priceAmount: null, until: null };

describe("the price after a discount", () => {
  it("is 0 for one that takes everything off for good", () => {
    expect(discountedPrice(sub([discount()]))).toEqual({ priceAmount: 0, until: null });
  });
  it("is nothing without a discount, also when Stripe leaves the list out", () => {
    expect(discountedPrice(sub([]))).toBeNull();
    expect(discountedPrice({ items: { data: [{ price: { unit_amount: 2980 } }] } } as unknown as Subscription)).toBeNull();
  });
  it("takes a share or an amount off, never under 0", () => {
    expect(discountedPrice(sub([discount({ percent_off: 50 })]))?.priceAmount).toBe(1490);
    expect(discountedPrice(sub([discount({ percent_off: null, amount_off: 980, currency: "jpy" })]))?.priceAmount).toBe(2000);
    expect(discountedPrice(sub([discount({ percent_off: null, amount_off: 5000, currency: "jpy" })]))?.priceAmount).toBe(0);
  });
  it("names the last day of one that ends after the next charge, and leaves out one that ends before it", () => {
    const months = { duration: "repeating" };
    expect(discountedPrice(sub([discount(months, { end: NEXT + 40 * DAY })]))).toEqual({
      priceAmount: 0,
      until: new Date((NEXT + 40 * DAY) * 1000).toISOString(),
    });
    expect(discountedPrice(sub([discount(months, { end: NEXT - DAY })]))).toBeNull();
    expect(discountedPrice(sub([discount(months, { end: NEXT })]))).toEqual(UNSURE);
  });
  it("gives no figure it cannot be sure of", () => {
    expect(discountedPrice(sub([discount(), discount()]))).toEqual(UNSURE);
    expect(discountedPrice(sub(["di_1"]))).toEqual(UNSURE);
    expect(discountedPrice(sub([discount({}, { source: { type: "coupon", coupon: "c" } })]))).toEqual(UNSURE);
    expect(discountedPrice(sub([discount({ duration: "once" })]))).toEqual(UNSURE);
    expect(discountedPrice(sub([discount({ applies_to: { products: ["prod_other"] } })]))).toEqual(UNSURE);
    expect(discountedPrice(sub([discount({ percent_off: null, amount_off: 10, currency: "usd" })]))).toEqual(UNSURE);
    expect(discountedPrice(sub([], { discounts: [discount()] }))).toEqual(UNSURE);
    expect(discountedPrice(sub([discount({ percent_off: 33.3 })]))?.priceAmount).toBeNull();
  });
});
