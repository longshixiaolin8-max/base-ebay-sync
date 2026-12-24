/**
 * eBay の相場チェック (V3 A1, decision 99): what similar items are listed for on eBay right now,
 * from eBay's Browse API search (item_summary/search). Browse returns active listings only,
 * not sold ones, so this is "出品中の相場", never "売れた相場".
 */

/** One active eBay listing, as much as the range needs. */
export interface MarketListing {
  itemId: string;
  title: string;
  /** Item price in cents of `currency`. */
  priceCents: number;
  currency: string;
  /** Cheapest shipping option in cents of the same currency; null when eBay gave none. */
  shippingCents: number | null;
  condition: string | null;
  url: string | null;
  imageUrl: string | null;
  /** Item location country (ISO 3166-1 alpha-2), when eBay gave it. */
  country: string | null;
}

export interface MarketSummary {
  /** Listings found and used (USD only, the seller's own excluded). */
  count: number;
  /** Total eBay reported for the search, before the page limit. */
  totalFound: number;
  /** Item price, cents USD. Null when count is 0. */
  minCents: number | null;
  p25Cents: number | null;
  medianCents: number | null;
  p75Cents: number | null;
  maxCents: number | null;
  /** Same range for item price + shipping, over listings that have a shipping price. */
  medianWithShippingCents: number | null;
  /** Listings from Japan among `count`: the seller's direct competitors. */
  fromJapan: number;
  /** A few listings near the middle of the range, to look at. */
  examples: MarketListing[];
}

/** Below this many listings the range says little: the screen says so. */
export const MARKET_MIN_RELIABLE = 5;
/** Listings asked for in one search (one call). */
export const MARKET_SEARCH_LIMIT = 50;
/** How long one search answer is reused (shared by every shop asking the same). */
export const MARKET_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
}

/**
 * The search words from the English listing title: letters, digits and spaces only, at most
 * 8 words and 100 characters (eBay's q is a keyword list; words are ANDed).
 */
export function marketQuery(titleEn: string): string {
  const words = titleEn
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 || /\d/.test(w));
  const out: string[] = [];
  for (const w of words) {
    if (out.length >= 8 || [...out, w].join(" ").length > 100) break;
    out.push(w);
  }
  return out.join(" ");
}

export function summarizeMarket(listings: MarketListing[], totalFound: number, excludeItemIds: ReadonlySet<string> = new Set()): MarketSummary {
  const usable = listings.filter((l) => l.currency === "USD" && l.priceCents > 0 && !excludeItemIds.has(l.itemId));
  const prices = usable.map((l) => l.priceCents).sort((a, b) => a - b);
  const withShipping = usable
    .filter((l) => l.shippingCents !== null)
    .map((l) => l.priceCents + l.shippingCents!)
    .sort((a, b) => a - b);
  const median = prices.length ? quantile(prices, 0.5) : null;
  const examples =
    median === null
      ? []
      : [...usable].sort((a, b) => Math.abs(a.priceCents - median) - Math.abs(b.priceCents - median)).slice(0, 5).sort((a, b) => a.priceCents - b.priceCents);
  return {
    count: usable.length,
    totalFound,
    minCents: prices.length ? prices[0]! : null,
    p25Cents: prices.length ? quantile(prices, 0.25) : null,
    medianCents: median,
    p75Cents: prices.length ? quantile(prices, 0.75) : null,
    maxCents: prices.length ? prices[prices.length - 1]! : null,
    medianWithShippingCents: withShipping.length ? quantile(withShipping, 0.5) : null,
    fromJapan: usable.filter((l) => l.country === "JP").length,
    examples,
  };
}

/** Where the seller's own price sits in the range, in plain words. */
export function priceVerdict(ownCents: number | null, s: MarketSummary): { level: "none" | "low" | "middle" | "high"; text: string } {
  if (s.count < MARKET_MIN_RELIABLE || s.p25Cents === null || s.p75Cents === null) {
    return { level: "none", text: `似た出品が ${s.count}件しか見つからず、相場とは言えません。` };
  }
  if (ownCents === null) return { level: "none", text: "この商品の eBay の価格がまだ決まっていません。" };
  if (ownCents < s.p25Cents) return { level: "low", text: "似た出品の多くより安めです。利益が出ているか確かめてください。" };
  if (ownCents > s.p75Cents) return { level: "high", text: "似た出品の多くより高めです。写真や状態の説明で理由が伝わるか確かめてください。" };
  return { level: "middle", text: "似た出品の中ほどの価格です。" };
}
