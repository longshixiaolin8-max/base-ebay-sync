/**
 * How often each shop's new orders are looked up.
 *
 * eBay counts Fulfillment API order calls for this service as a whole: 100,000 a day by default,
 * every shop together (raised only by eBay, on request). At one look a minute that is gone at
 * about 65 shops, and past it eBay answers nobody: a piece sold there would stay on sale on BASE.
 * So with more shops, all of them are looked up a little less often, never past the limit.
 * BASE counts per shop, so its looks stay as they are.
 */
export const EBAY_ORDER_CALLS_PER_DAY = 100_000;
/** Shares the day's calls among looks for new orders and for cancellations; the rest is for more than one page, more than 50 open orders, addresses and tracking numbers. */
const EBAY_ORDER_CALLS_TO_PLAN = EBAY_ORDER_CALLS_PER_DAY * 0.9;
const MINUTES_PER_DAY = 1440;
/** One look a shop every 15 minutes at its open orders (CANCEL_CHECK_INTERVAL_MINUTES in lambda-shared). */
const CANCEL_LOOKS_PER_DAY = 96;
/** The widest it gets, in times the plan's own interval. */
const MAX_STRETCH = 60;

/** Paid plans every minute, Free every 5 (docs/commerce-os/CAPACITY-WORKERS.md, "sales-poller"). */
export function pollIntervalMinutes(plan: string): number {
  return plan === "free" ? 5 : 1;
}

/** Times each plan's interval has to be lengthened on eBay, for the plans of the shops connected to it. 1 = not at all. */
export function ebayCheckStretch(plans: readonly string[]): number {
  const looks = plans.reduce((sum, plan) => sum + MINUTES_PER_DAY / pollIntervalMinutes(plan), 0);
  if (looks === 0) return 1;
  const left = EBAY_ORDER_CALLS_TO_PLAN - plans.length * CANCEL_LOOKS_PER_DAY;
  if (left <= 0) return MAX_STRETCH;
  return Math.min(MAX_STRETCH, Math.max(1, Math.ceil(looks / left)));
}
