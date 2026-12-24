/**
 * eBay の相場チェック (V3 A1, decision 99): GET /admin/products/{id}/market-prices.
 * Searches eBay's active fixed-price listings (Browse API, application token) with the product's
 * English title, and places the product's own eBay price in that range. Read only: nothing is
 * written to eBay or BASE. One search answer is cached for a day and shared by every shop
 * (it is public data), and uncached searches are capped per shop and for the whole service
 * (this service's own caps, kept far below eBay's call limits).
 */
import {
  type ApiQuota,
  MARKET_CACHE_MAX_AGE_MS,
  MARKET_SEARCH_LIMIT,
  type MarketListing,
  marketQuery,
  priceVerdict,
  summarizeMarket,
} from "@ai-ec/core";
import { addApiUsage, aiListingDraft, channelListings, type Database, productMaster, readApiUsage, readTaxonomyCache, writeTaxonomyCache } from "@ai-ec/db";
import { and, desc, eq } from "drizzle-orm";

/** Uncached searches one shop may start. */
export const MARKET_TENANT_QUOTA: ApiQuota = { perHour: 30, perDay: 100 };
/** Uncached searches the whole service may start. */
export const MARKET_PLATFORM_QUOTA: ApiQuota = { perHour: 300, perDay: 2_000 };
const PLATFORM_SCOPE = "ebay-browse:all";

export interface MarketSearchPort {
  search(params: { q: string; categoryId?: string; limit: number }): Promise<{ total: number; listings: MarketListing[] }>;
}

interface CachedSearch {
  total: number;
  listings: MarketListing[];
}

export class MarketPriceError extends Error {
  constructor(
    readonly code: "not_found" | "no_english_title" | "busy" | "ebay_failed",
    message: string,
  ) {
    super(message);
  }
}

export const marketCacheKey = (q: string, categoryId: string | null) => `market:v1:EBAY_US:${categoryId ?? "-"}:${q.toLowerCase()}`;

export async function marketPrices(db: Database, tenantId: string, productId: string, port: MarketSearchPort, now = new Date()) {
  const [product] = await db
    .select({ id: productMaster.id })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new MarketPriceError("not_found", "この商品が見つかりません。");

  const [draft] = await db
    .select({ titleEn: aiListingDraft.titleEn, categories: aiListingDraft.categoryCandidates, suggested: aiListingDraft.suggestedPriceUsd })
    .from(aiListingDraft)
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId)))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);
  const q = draft ? marketQuery(draft.titleEn) : "";
  if (!q) throw new MarketPriceError("no_english_title", "英語のタイトルができてから相場を調べられます。");
  const categoryId = draft!.categories[0]?.ebayCategoryId ?? null;

  const [listing] = await db
    .select({ last: channelListings.lastSyncedPriceUsdCents, repriced: channelListings.repricedUsdCents })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  const ownCents = listing?.repriced ?? listing?.last ?? draft!.suggested ?? null;

  const key = marketCacheKey(q, categoryId);
  let found = await readTaxonomyCache<CachedSearch & { at: string }>(db, key, now, MARKET_CACHE_MAX_AGE_MS);
  const cached = Boolean(found);
  if (!found) {
    const tenantScope = `ebay-browse:${tenantId}`;
    const [mine, all] = await Promise.all([readApiUsage(db, tenantScope, now), readApiUsage(db, PLATFORM_SCOPE, now)]);
    if (mine.hour >= MARKET_TENANT_QUOTA.perHour || mine.day >= MARKET_TENANT_QUOTA.perDay) {
      throw new MarketPriceError("busy", "相場の確認はこのお店の上限に達しました。時間をおいてもう一度お試しください。");
    }
    if (all.hour >= MARKET_PLATFORM_QUOTA.perHour || all.day >= MARKET_PLATFORM_QUOTA.perDay) {
      throw new MarketPriceError("busy", "相場の確認が混み合っています。時間をおいてもう一度お試しください。");
    }
    await Promise.all([addApiUsage(db, tenantScope, 1, now), addApiUsage(db, PLATFORM_SCOPE, 1, now)]);
    let res: Awaited<ReturnType<MarketSearchPort["search"]>>;
    try {
      res = await port.search({ q, categoryId: categoryId ?? undefined, limit: MARKET_SEARCH_LIMIT });
    } catch {
      throw new MarketPriceError("ebay_failed", "eBay から相場を読めませんでした。時間をおいてもう一度お試しください。");
    }
    found = { total: res.total, listings: res.listings, at: now.toISOString() };
    await writeTaxonomyCache(db, key, found, now);
  }

  // The seller's own listing: this service keeps the SKU, not eBay's listing number, so it is
  // recognized by carrying exactly the title this service sent.
  const ownTitle = draft!.titleEn.trim().toLowerCase();
  const own = new Set(found.listings.filter((l) => l.title.trim().toLowerCase() === ownTitle).map((l) => l.itemId));
  const summary = summarizeMarket(found.listings, found.total, own);
  return {
    query: q,
    categoryId,
    ownCents,
    summary,
    verdict: priceVerdict(ownCents, summary),
    checkedAt: found.at,
    cached,
  };
}
