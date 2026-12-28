/** One way of sending in a seller's own eBay shipping setting (fulfillment policy). */
export interface EbayShippingService {
  international: boolean;
  service: string;
  free: boolean;
  cost: { value: string; currency: string } | null;
}

export interface BuyerShipping {
  /** What every buyer pays for shipping at the least, whichever way of sending they take. */
  usdCents: number;
  /** The dearest way of sending, for the seller to see. */
  dearestUsdCents: number;
  /** Some way of sending costs the buyer an amount only eBay knows, at the sale. */
  unknown: boolean;
}

/**
 * What a buyer pays besides the item's price under one shipping setting. Sellers set this up in
 * their own ways, so the price follows the setting. Only what every buyer pays counts: with one
 * free way of sending, or one whose cost is not known, taking more off could leave a loss.
 */
export function buyerShippingOf(services: readonly EbayShippingService[]): BuyerShipping {
  const costs = services.map((s) => {
    if (s.free) return 0;
    const cents = s.cost?.currency === "USD" && s.cost.value.trim() !== "" ? Math.round(Number(s.cost.value) * 100) : NaN;
    return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
  });
  const known = costs.filter((c): c is number => c !== null);
  const unknown = known.length < costs.length;
  return {
    usdCents: unknown || known.length === 0 ? 0 : Math.min(...known),
    dearestUsdCents: Math.max(0, ...known),
    unknown,
  };
}
