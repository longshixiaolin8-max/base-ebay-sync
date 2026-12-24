/**
 * ウォッチしている人への値下げオファー (V3 A2, decision 101): the numbers of a seller-initiated
 * offer (eBay Negotiation API). eBay's rules used here, from its OpenAPI: at least 5% off the
 * listed price, valid for 2 days (it cannot be set), one listing at a time, no counter-offers.
 */

/** eBay's minimum discount. */
export const WATCHER_OFFER_MIN_PERCENT = 5;
/** This service's own ceiling, so a slip of the finger cannot give the item away. */
export const WATCHER_OFFER_MAX_PERCENT = 50;
/** How long eBay keeps the offer open. */
export const WATCHER_OFFER_DAYS = 2;

/** The offer price in cents, rounded down so it is never less than `percent` off. */
export function watcherOfferPriceCents(listedCents: number, percent: number): number {
  return Math.floor((listedCents * (100 - percent)) / 100);
}

/**
 * The largest whole-percent discount that keeps the price at or above the no-loss floor, or
 * null when even eBay's minimum would go below it.
 */
export function maxWatcherDiscount(listedCents: number, floorCents: number): number | null {
  for (let p = WATCHER_OFFER_MAX_PERCENT; p >= WATCHER_OFFER_MIN_PERCENT; p--) {
    if (watcherOfferPriceCents(listedCents, p) >= floorCents) return p;
  }
  return null;
}

/** The discounts offered on screen: every 5%, plus the largest allowed one when it is between. */
export function watcherDiscountChoices(max: number | null): number[] {
  if (max === null) return [];
  const out: number[] = [];
  for (let p = WATCHER_OFFER_MIN_PERCENT; p <= max; p += 5) out.push(p);
  if (out[out.length - 1] !== max) out.push(max);
  return out;
}

/** Sent with the offer. States nothing about the item, so it is true for every listing. */
export const WATCHER_OFFER_MESSAGE =
  "Hello, thank you for your interest in this item. I would like to offer you a special price for a limited time. Please feel free to ask if you have any questions. Thank you!";
export const WATCHER_OFFER_MESSAGE_JA =
  "この商品に興味を持っていただき、ありがとうございます。期間限定の特別価格をご案内します。ご質問があればお気軽にどうぞ。";
