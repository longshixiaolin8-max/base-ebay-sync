import type { createStripeClient } from "@ai-ec/lambda-shared";

type Subscription = Awaited<ReturnType<ReturnType<typeof createStripeClient>["subscriptions"]["retrieve"]>>;

export interface DiscountedPrice {
  /** What the next charge comes to, in the currency's smallest unit; null = there is a discount, but how much is not certain. */
  priceAmount: number | null;
  /** The day it ends; null = no end. */
  until: string | null;
}

/** What `subscriptions.retrieve` has to expand for `discountedPrice` to read the discount. */
export const DISCOUNT_EXPAND = ["discounts.source.coupon.applies_to", "items.data.discounts"];

/** The discount on the next charge. A figure is given only when there is one plain discount that is sure to apply. */
export function discountedPrice(sub: Subscription): DiscountedPrice | null {
  const item = sub.items.data[0];
  const nextCharge = item?.current_period_end ?? null;
  const onItem = item?.discounts ?? [];
  // One that is over before the next charge takes nothing off it.
  const all = [...(sub.discounts ?? []), ...onItem].filter(
    (d) => typeof d === "string" || d.end === null || nextCharge === null || d.end >= nextCharge,
  );
  if (all.length === 0) return null;

  const unsure: DiscountedPrice = { priceAmount: null, until: null };
  const [only] = all;
  if (all.length > 1 || !only || typeof only === "string" || onItem.length > 0) return unsure;
  const until = only.end === null ? null : new Date(only.end * 1000).toISOString();
  const coupon = only.source?.coupon;
  const price = item?.price.unit_amount ?? null;
  if (!coupon || typeof coupon === "string" || coupon.applies_to || price === null || (item?.quantity ?? 1) !== 1) return unsure;
  // "once" may already have been used up by the free trial's own invoice of 0.
  if (coupon.duration === "once" || (only.end !== null && only.end === nextCharge)) return unsure;
  if (coupon.duration === "repeating" && only.end === null) return unsure;

  if (coupon.percent_off !== null) {
    const amount = (price * (100 - coupon.percent_off)) / 100;
    // How a fraction is rounded is Stripe's to decide.
    return { priceAmount: Number.isInteger(amount) ? amount : null, until };
  }
  if (coupon.amount_off !== null && coupon.currency === item?.price.currency) {
    return { priceAmount: Math.max(0, price - coupon.amount_off), until };
  }
  return unsure;
}
