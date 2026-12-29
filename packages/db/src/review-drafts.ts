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
  // For a shop just imported Postgres expects one row, and `tenant_id = ` here made it read all of
  // the shop's products again for every text: 10,000 products took 18 seconds. Written this way it
  // can only look each product up by its id.
  const sameShop = sql`${productMaster.tenantId} IS NOT DISTINCT FROM ${aiListingDraft.tenantId}`;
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
      title: productMaster.title,
      sku: productMaster.sku,
      priceJpy: productMaster.priceJpy,
      contentHash: productMaster.contentHash,
      descriptionJa: productMaster.descriptionJa,
      images: productMaster.images,
    })
    .from(aiListingDraft)
    .innerJoin(productMaster, and(eq(productMaster.id, aiListingDraft.productId), sameShop))
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(productMaster.status, "ai_generated")))
    .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt))
    .as("d");
  const same = sql`${d.sourceContentHash} = ${d.contentHash}`;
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
        id: d.productId,
        title: d.title,
        sku: d.sku,
        priceJpy: d.priceJpy,
        contentHash: d.contentHash,
        descriptionJa: sql<string>`CASE WHEN ${same} THEN '' ELSE ${d.descriptionJa} END`,
        images: sql<string[]>`CASE WHEN ${same} THEN jsonb_path_query_array(${d.images}, '$[0]') ELSE ${d.images} END`.mapWith(productMaster.images),
      },
      total: sql<number>`(count(*) over ())::int`,
    })
    // Not joined to the products again, for the same reason.
    .from(d)
    .where(
      and(
        filter.needsReviewOnly ? eq(d.needsHumanReview, true) : undefined,
        filter.from ? gte(d.createdAt, filter.from) : undefined,
        filter.before ? lt(d.createdAt, filter.before) : undefined,
        searchCondition([d.title, d.sku, d.titleEn], filter.q),
      ),
    )
    .orderBy(filter.oldestFirst ? asc(d.createdAt) : desc(d.createdAt), d.productId)
    .limit(REVIEW_DRAFTS_MAX);
  return { total: rows[0]?.total ?? 0, rows: rows.map(({ draft, product }) => ({ draft, product })) };
}
