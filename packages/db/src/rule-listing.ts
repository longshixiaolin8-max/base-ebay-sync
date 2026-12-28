import { categoryKey, matchCategory, type RuleGap } from "@ai-ec/core";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { EASE_OFF_DAYS } from "./jobs.js";
import { aiListingDraft, channelListings, ebayTaxonomyCache, listingHolds, productMaster } from "./schema.js";

type Db = Database;

/** eBay's category tree changes a few times a year; a month-old answer is still current. */
export const TAXONOMY_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Cache key of eBay's aspect details (ItemAspectSpec[]) for one category. */
export const aspectSpecsCacheKey = (categoryId: string) => `aspectspec:v1:${categoryId}`;

/** Cache key of the conditions eBay takes in one category (CategoryCondition[]). */
export const categoryConditionsCacheKey = (categoryId: string) => `conditions:v1:${categoryId}`;

/** A cached eBay Taxonomy answer, or undefined when there is none younger than maxAgeMs. */
export async function readTaxonomyCache<T>(db: Db, key: string, now = new Date(), maxAgeMs = TAXONOMY_CACHE_MAX_AGE_MS): Promise<T | undefined> {
  const [row] = await db.select().from(ebayTaxonomyCache).where(eq(ebayTaxonomyCache.key, key)).limit(1);
  if (!row || now.getTime() - row.fetchedAt.getTime() > maxAgeMs) return undefined;
  return row.value as T;
}

export async function writeTaxonomyCache(db: Db, key: string, value: unknown, now = new Date()): Promise<void> {
  // The value is sent once (the update reuses the inserted row's), keeping the message small.
  await db
    .insert(ebayTaxonomyCache)
    .values({ key, value, fetchedAt: now })
    .onConflictDoUpdate({ target: ebayTaxonomyCache.key, set: { value: sql`excluded.value`, fetchedAt: sql`excluded.fetched_at` } });
}

/** The product already has a live eBay listing (published by this platform, or the merchant's own one linked). */
function liveOnEbay(productId: typeof listingHolds.productId) {
  return sql`exists (select 1 from ${channelListings} cl where cl.product_id = ${productId} and cl.channel = 'ebay' and cl.status = 'published')`;
}

/**
 * This hold waits for the merchant: the product is not on eBay, or it is with a text that no longer
 * says what BASE says (the latest draft is from other content than the one held). A linked listing
 * this platform never wrote for, or a live one that is up to date, waits for nothing.
 */
export function waitsForSeller() {
  const written = sql`(select d.source_content_hash from ${aiListingDraft} d where d.product_id = ${listingHolds.productId} order by d.created_at desc limit 1)`;
  // The seller's own listing, linked here, keeps the English it has whatever BASE says (decision 215).
  const ours = sql`exists (select 1 from ${channelListings} cl where cl.product_id = ${listingHolds.productId} and cl.channel = 'ebay' and cl.published_at is not null)`;
  return sql`(not ${liveOnEbay(listingHolds.productId)} or (${ours} and ${written} <> ${listingHolds.contentHash}))`;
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
      and(eq(channelListings.productId, aiListingDraft.productId), eq(channelListings.channel, "ebay"), isNotNull(channelListings.externalId), isNotNull(channelListings.publishedAt)),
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
  hold: {
    tenantId: string;
    productId: string;
    contentHash: string;
    gaps: RuleGap[];
    missingAspects: string[];
    reason: ListingHoldReason;
    ebayCategoryId?: string | null;
  },
  now = new Date(),
): Promise<void> {
  const values = {
    gaps: hold.gaps,
    missingAspects: hold.missingAspects,
    ebayCategoryId: hold.ebayCategoryId ?? null,
    reason: hold.reason,
    contentHash: hold.contentHash,
    updatedAt: now,
  };
  await db
    .insert(listingHolds)
    .values({ productId: hold.productId, tenantId: hold.tenantId, createdAt: now, ...values })
    .onConflictDoUpdate({ target: listingHolds.productId, set: values });
}

/**
 * Where the writing of a product's English stands: a job for it is waiting, or failed and will be
 * tried again ("queued"); or it was tried on this very content and waits for the seller, or failed
 * until it was given up ("held"). Null: nobody is on it. A job being run now is not counted: it may
 * have read the product before its latest change.
 */
export async function englishRewriteState(db: Db, tenantId: string, productId: string, contentHash: string): Promise<"queued" | "held" | null> {
  const [job] = await db.execute<{ coming: boolean | null }>(sql`
    SELECT bool_or(status = 'pending' OR created_at > now() - make_interval(days => ${EASE_OFF_DAYS})) AS coming FROM jobs
    WHERE type = 'ai_generate' AND status IN ('pending', 'dead') AND coalesce(payload ->> 'tenantId', '') = ${tenantId} AND payload ->> 'productId' = ${productId}
  `);
  if (typeof job?.coming === "boolean") return job.coming ? "queued" : "held";
  const [hold] = await db
    .select({ contentHash: listingHolds.contentHash })
    .from(listingHolds)
    .where(and(eq(listingHolds.tenantId, tenantId), eq(listingHolds.productId, productId)))
    .limit(1);
  return hold?.contentHash === contentHash ? "held" : null;
}

/**
 * This product's English was just worked out: earlier tries that failed are over. Tried again
 * later, one would write another text over the one the seller has seen or approved.
 */
export async function closeFailedRewrites(db: Db, tenantId: string, productId: string): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET status = 'completed', updated_at = now()
    WHERE type = 'ai_generate' AND status = 'dead' AND coalesce(payload ->> 'tenantId', '') = ${tenantId} AND payload ->> 'productId' = ${productId}
  `);
}

export async function clearListingHold(db: Db, productId: string): Promise<void> {
  await db.delete(listingHolds).where(eq(listingHolds.productId, productId));
}

/** The merchant's review queue, newest first, with each product's title. */
export async function listListingHolds(db: Db, tenantId: string, limit = 200) {
  return db
    .select({
      productId: listingHolds.productId,
      /** On sale on eBay: what waits is a change, not the listing. */
      live: sql<boolean>`${liveOnEbay(listingHolds.productId)}`,
      sku: productMaster.sku,
      title: productMaster.title,
      images: productMaster.images,
      gaps: listingHolds.gaps,
      missingAspects: listingHolds.missingAspects,
      ebayCategoryId: listingHolds.ebayCategoryId,
      merchantAspects: productMaster.merchantAspects,
      reason: listingHolds.reason,
      updatedAt: listingHolds.updatedAt,
    })
    .from(listingHolds)
    .innerJoin(productMaster, eq(productMaster.id, listingHolds.productId))
    .where(and(eq(listingHolds.tenantId, tenantId), waitsForSeller()))
    .orderBy(desc(listingHolds.updatedAt))
    .limit(limit);
}

/**
 * Saves the merchant's item specifics for one product (merged with earlier entries; an empty
 * value removes that aspect). Returns the stored map, or null when the product is not this
 * tenant's. Never touches anything the BASE import writes.
 */
export async function setMerchantAspects(
  db: Db,
  tenantId: string,
  productId: string,
  aspects: Readonly<Record<string, string>>,
  now = new Date(),
): Promise<Record<string, string> | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ merchantAspects: productMaster.merchantAspects })
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
      .for("update")
      .limit(1);
    if (!row) return null;
    const next: Record<string, string> = { ...(row.merchantAspects ?? {}) };
    for (const [name, value] of Object.entries(aspects)) {
      if (value) next[name] = value;
      else delete next[name];
    }
    await tx.update(productMaster).set({ merchantAspects: next, updatedAt: now }).where(eq(productMaster.id, productId));
    return next;
  });
}
