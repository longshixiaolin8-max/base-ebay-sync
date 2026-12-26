/**
 * A listing that ended on eBay itself (decision 111): the seller ended it on eBay's own site,
 * or eBay did. This service only knew about endings it caused, so it went on calling the
 * product 出品中 and sending it stock nobody could buy.
 *
 * Only this service's record is changed; eBay is not written to. Nothing is listed again until
 * the seller asks for it.
 */
import type { Database } from "@ai-ec/db";
import { channelListings } from "@ai-ec/db";
import { recordAuditLog, recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

export type ListingEnd = "ended_by_seller" | "ended_by_ebay";

export const ENDED_MESSAGES: Record<ListingEnd, string> = {
  ended_by_seller: "eBay で、この商品の出品が終了しています。",
  ended_by_ebay: "eBay が、この商品の出品を終了させました。eBay からのお知らせで理由を確かめてください。",
};

/** Returns false when the record changed meanwhile (listed again, or already marked): nothing is said then. */
export async function markListingEnded(
  db: Database,
  tenantId: string,
  listing: { listingId: string; productId: string; externalId: string },
  end: ListingEnd,
): Promise<boolean> {
  const marked = await db
    .update(channelListings)
    .set({
      status: "delisted",
      // As when the eBay account is switched: with no external id every other part of this
      // service treats the product as not on eBay. published_at stays, so that listing it
      // again is not taken for the first listing repeated (ebay-sync-worker's idempotency key).
      externalId: null,
      lastError: ENDED_MESSAGES[end],
      lastSyncedAt: null,
      lastSyncedPriceJpy: null,
      lastSyncedPriceUsdCents: null,
      repricedUsdCents: null,
      repricedForPriceJpy: null,
      repricedAt: null,
      repriceReason: null,
      priceCheckedAt: null,
      pausedReason: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(channelListings.id, listing.listingId),
        eq(channelListings.tenantId, tenantId),
        eq(channelListings.status, "published"),
        eq(channelListings.externalId, listing.externalId),
      ),
    )
    .returning({ id: channelListings.id });
  if (marked.length === 0) return false;
  await recordSyncError(db, {
    tenantId,
    channel: "ebay",
    productId: listing.productId,
    errorCode: "ebay_listing_ended",
    errorMessage: ENDED_MESSAGES[end],
    payload: { externalId: listing.externalId, end },
  });
  await recordAuditLog(db, {
    tenantId,
    actor: "system:inventory-diff-check",
    action: "ebay_listing_found_ended",
    entityType: "product",
    entityId: listing.productId,
    before: { status: "published", externalId: listing.externalId },
    after: { status: "delisted", end },
  });
  return true;
}
