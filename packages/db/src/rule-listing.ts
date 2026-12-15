import { categoryKey, matchCategory, type RuleGap } from "@ai-ec/core";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { aiListingDraft, channelListings, ebayTaxonomyCache, listingHolds, productMaster } from "./schema.js";

type Db = Database;

/** eBay's category tree changes a few times a year; a month-old answer is still current. */
export const TAXONOMY_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A cached eBay Taxonomy answer, or undefined when there is none younger than maxAgeMs. */
export async function readTaxonomyCache<T>(db: Db, key: string, now = new Date(), maxAgeMs = TAXONOMY_CACHE_MAX_AGE_MS): Promise<T | undefined> {
  const [row] = await db.select().from(ebayTaxonomyCache).where(eq(ebayTaxonomyCache.key, key)).limit(1);
  if (!row || now.getTime() - row.fetchedAt.getTime() > maxAgeMs) return undefined;
  return row.value as T;
}

export async function writeTaxonomyCache(db: Db, key: string, value: unknown, now = new Date()): Promise<void> {
  await db
    .insert(ebayTaxonomyCache)
    .values({ key, value, fetchedAt: now })
    .onConflictDoUpdate({ target: ebayTaxonomyCache.key, set: { value, fetchedAt: now } });
}

/**
 * eBay categories the merchant has already published under, by item type (categoryKey):
 * "過去の承認済みデータ". A draft counts once its product is live on eBay -- the merchant
 * approved it, or it passed their pre-approved auto-publish conditions, and eBay accepted
 * it. The most recent publish of each type wins.
 */
export async function learnedCategories(db: Db, tenantId: string, limit = 500): Promise<Map<string, { ebayCategoryId: string; label: string }>> {
  const rows = await db
    .select({ titleEn: aiListingDraft.titleEn, categoryCandidates: aiListingDraft.categoryCandidates })
    .from(aiListingDraft)
    .innerJoin(
      channelListings,
      and(eq(channelListings.productId, aiListingDraft.productId), eq(channelListings.channel, "ebay"), isNotNull(channelListings.externalId)),
    )
    .where(and(eq(aiListingDraft.tenantId, tenantId), sql`${channelListings.status} <> 'delisted'`))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(limit);
  const learned = new Map<string, { ebayCategoryId: string; label: string }>();
  for (const row of rows) {
    const category = row.categoryCandidates[0];
    const match = matchCategory(row.titleEn);
    if (!category || !match.ok) continue;
    const key = categoryKey(match);
    if (!learned.has(key)) learned.set(key, { ebayCategoryId: category.ebayCategoryId, label: category.label });
  }
  return learned;
}

export type ListingHoldReason = "needs_merchant" | "ai_unavailable" | "ai_failed";

export async function upsertListingHold(
  db: Db,
  hold: { tenantId: string; productId: string; contentHash: string; gaps: RuleGap[]; missingAspects: string[]; reason: ListingHoldReason },
  now = new Date(),
): Promise<void> {
  const values = { gaps: hold.gaps, missingAspects: hold.missingAspects, reason: hold.reason, contentHash: hold.contentHash, updatedAt: now };
  await db
    .insert(listingHolds)
    .values({ productId: hold.productId, tenantId: hold.tenantId, createdAt: now, ...values })
    .onConflictDoUpdate({ target: listingHolds.productId, set: values });
}

export async function clearListingHold(db: Db, productId: string): Promise<void> {
  await db.delete(listingHolds).where(eq(listingHolds.productId, productId));
}

/** The merchant's review queue, newest first, with each product's title. */
export async function listListingHolds(db: Db, tenantId: string, limit = 200) {
  return db
    .select({
      productId: listingHolds.productId,
      sku: productMaster.sku,
      title: productMaster.title,
      gaps: listingHolds.gaps,
      missingAspects: listingHolds.missingAspects,
      reason: listingHolds.reason,
      updatedAt: listingHolds.updatedAt,
    })
    .from(listingHolds)
    .innerJoin(productMaster, eq(productMaster.id, listingHolds.productId))
    .where(eq(listingHolds.tenantId, tenantId))
    .orderBy(desc(listingHolds.updatedAt))
    .limit(limit);
}
