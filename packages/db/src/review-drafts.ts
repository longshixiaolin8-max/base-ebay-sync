import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { aiListingDraft, productMaster } from "./schema.js";
import { searchCondition } from "./search.js";

/** The most the 確認待ち list shows at once. `total` says how many there are. */
export const REVIEW_DRAFTS_MAX = 200;

export interface ReviewDraftFilter {
  needsReviewOnly?: boolean;
  /** Written at or after this moment. */
  from?: Date | null;
  /** Written before this moment. */
  before?: Date | null;
  /** Every word in the product's name, its number or the English title. */
  q?: string;
  oldestFirst?: boolean;
}

/**
 * The products waiting for approval, each with its newest English text (確認待ち). The filters
 * and the order are the database's, over everything the shop has: choosing from the newest 200
 * hid the rest from the search (decision 246).
 *
 * Only what the list shows is read. The Japanese text and all photos are needed to tell what
 * changed in BASE, so they come only for a text written from other content; else one photo.
 */
export async function listReviewDrafts(db: Database, tenantId: string, filter: ReviewDraftFilter = {}) {
  const waiting = and(eq(productMaster.tenantId, tenantId), eq(productMaster.status, "ai_generated"));
  const d = db
    .selectDistinctOn([aiListingDraft.productId], {
      id: aiListingDraft.id,
      productId: aiListingDraft.productId,
      titleEn: aiListingDraft.titleEn,
      categoryCandidates: aiListingDraft.categoryCandidates,
      confidenceFlags: aiListingDraft.confidenceFlags,
      needsHumanReview: aiListingDraft.needsHumanReview,
      sourceContentHash: aiListingDraft.sourceContentHash,
      sourcePriceJpy: aiListingDraft.sourcePriceJpy,
      generationSource: aiListingDraft.generationSource,
      createdAt: aiListingDraft.createdAt,
    })
    .from(aiListingDraft)
    .innerJoin(productMaster, eq(productMaster.id, aiListingDraft.productId))
    .where(and(waiting, eq(aiListingDraft.tenantId, tenantId)))
    .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt))
    .as("d");
  const same = sql`${d.sourceContentHash} = ${productMaster.contentHash}`;
  const rows = await db
    .select({
      draft: {
        id: d.id,
        categoryCandidates: d.categoryCandidates,
        confidenceFlags: d.confidenceFlags,
        needsHumanReview: d.needsHumanReview,
        sourceContentHash: d.sourceContentHash,
        sourcePriceJpy: d.sourcePriceJpy,
        generationSource: d.generationSource,
        createdAt: d.createdAt,
      },
      product: {
        id: productMaster.id,
        title: productMaster.title,
        sku: productMaster.sku,
        priceJpy: productMaster.priceJpy,
        contentHash: productMaster.contentHash,
        descriptionJa: sql<string>`CASE WHEN ${same} THEN '' ELSE ${productMaster.descriptionJa} END`,
        images: sql<string[]>`CASE WHEN ${same} THEN jsonb_path_query_array(${productMaster.images}, '$[0]') ELSE ${productMaster.images} END`.mapWith(productMaster.images),
      },
      total: sql<number>`(count(*) over ())::int`,
    })
    .from(productMaster)
    .innerJoin(d, eq(d.productId, productMaster.id))
    .where(
      and(
        waiting,
        filter.needsReviewOnly ? eq(d.needsHumanReview, true) : undefined,
        filter.from ? gte(d.createdAt, filter.from) : undefined,
        filter.before ? lt(d.createdAt, filter.before) : undefined,
        searchCondition([productMaster.title, productMaster.sku, d.titleEn], filter.q),
      ),
    )
    .orderBy(filter.oldestFirst ? asc(d.createdAt) : desc(d.createdAt), productMaster.id)
    .limit(REVIEW_DRAFTS_MAX);
  return { total: rows[0]?.total ?? 0, rows: rows.map(({ draft, product }) => ({ draft, product })) };
}
