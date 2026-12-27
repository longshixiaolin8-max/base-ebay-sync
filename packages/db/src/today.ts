import { PRICE_HOLD_MESSAGE_PREFIX, UNSHIPPED_ORDER_STATUSES } from "@ai-ec/core";
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, like, min, not, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { waitsForSeller } from "./rule-listing.js";
import { openErrorCount } from "./sync-error-list.js";
import { publishUnderWay } from "./waiting-approval.js";
import { channelListings, listingHolds, orders, productMaster, syncErrors, tenants } from "./schema.js";

/**
 * V18 「今日やること」: one read of everything waiting on the merchant across orders,
 * shipping, listings and pricing -- counts plus the oldest unshipped orders. DB only (seven
 * small indexed reads), nothing external, nothing written.
 */

/** Order states that still need to be shipped (paid or not yet; not cancelled/returned). */
export const UNSHIPPED_STATUSES = UNSHIPPED_ORDER_STATUSES;

export interface UnshippedOrder {
  orderId: string;
  productId: string;
  title: string;
  channel: string;
  externalOrderId: string;
  status: string;
  placedAt: Date;
  shipToCountryCode: string | null;
}

export interface TodaySummary {
  unshipped: { count: number; oldestPlacedAt: Date | null; overdueCount: number; oldest: UnshippedOrder[] };
  /** Shipped eBay orders whose tracking number has not reached eBay yet. */
  trackingNotSynced: number;
  /** Listings waiting for the merchant's input (no category rule, condition, aspects...). */
  listingHolds: number;
  /** Publishes held by the profit guard (fees/FX/shipping/cost unknown). */
  priceHolds: number;
  /** Live listings paused at quantity 0 because selling would be a loss. */
  pausedForLoss: number;
  /** Unresolved sync errors (all kinds, double sales included). */
  syncErrors: number;
  /** Unresolved sales that arrived after the stock had already reached 0 (one item, two buyers). */
  doubleSales: number;
  /** eBay orders whose buyer asked to cancel, waiting for the seller on eBay (part of syncErrors). */
  cancelRequests: number;
  /** Orders cancelled in the last CANCELLED_RESTOCK_DAYS whose stock was not put back yet. */
  cancelledNotRestocked: number;
  profitPolicySet: boolean;
}

/** sync_errors code of a buyer's cancellation request on eBay (lambda-shared order-cancellations). */
export const EBAY_CANCEL_REQUEST_ERROR_CODE = "ebay_cancel_requested";
/** How long a cancelled order keeps asking for its stock to be put back. */
export const CANCELLED_RESTOCK_DAYS = 14;

/** An order unshipped this long after it was placed is shown as overdue. */
export const UNSHIPPED_OVERDUE_DAYS = 3;

export async function getTodaySummary(db: Database, tenantId: string, now: Date = new Date(), listLimit = 10): Promise<TodaySummary> {
  const open = and(eq(orders.tenantId, tenantId), inArray(orders.status, [...UNSHIPPED_STATUSES]), isNull(orders.shippedAt));
  const overdueBefore = new Date(now.getTime() - UNSHIPPED_OVERDUE_DAYS * 86_400_000);

  const [agg, oldest, tracking, holds, priceHolds, paused, errors, doubleSales, tenant] = await Promise.all([
    db
      .select({
        n: count(),
        oldest: min(orders.placedAt),
        overdue: sql<number>`count(*) filter (where ${orders.placedAt} < ${overdueBefore.toISOString()}::timestamptz)`.mapWith(Number),
      })
      .from(orders)
      .where(open),
    db
      .select({
        orderId: orders.id,
        productId: orders.productId,
        title: productMaster.title,
        channel: orders.channel,
        externalOrderId: orders.externalOrderId,
        status: orders.status,
        placedAt: orders.placedAt,
        shipToCountryCode: orders.shipToCountryCode,
      })
      .from(orders)
      .innerJoin(productMaster, eq(productMaster.id, orders.productId))
      .where(open)
      .orderBy(asc(orders.placedAt))
      .limit(listLimit),
    db
      .select({ n: count() })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.channel, "ebay"),
          isNotNull(orders.trackingNumber),
          isNull(orders.ebayTrackingSyncedAt),
          inArray(orders.status, ["SHIPPED", "DELIVERED"]),
        ),
      ),
    db.select({ n: count() }).from(listingHolds).where(and(eq(listingHolds.tenantId, tenantId), waitsForSeller())),
    db
      .select({ n: count() })
      .from(channelListings)
      .where(
        and(
          eq(channelListings.tenantId, tenantId),
          eq(channelListings.status, "pending_approval"),
          like(channelListings.lastError, `${PRICE_HOLD_MESSAGE_PREFIX}%`),
          not(publishUnderWay(tenantId, channelListings.productId)),
        ),
      ),
    db
      .select({ n: count() })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), isNotNull(channelListings.pausedReason), eq(channelListings.status, "published"))),
    db.select({ n: openErrorCount() }).from(syncErrors).where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.resolved, false))),
    db
      .select({ n: openErrorCount() })
      .from(syncErrors)
      .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.resolved, false), eq(syncErrors.errorCode, "possible_double_sale"))),
    db.select({ p: tenants.profitPolicy }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
  ]);

  const restockSince = new Date(now.getTime() - CANCELLED_RESTOCK_DAYS * 86_400_000);
  const [cancelRequests, cancelledNotRestocked] = await Promise.all([
    db
      .select({ n: openErrorCount() })
      .from(syncErrors)
      .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.resolved, false), eq(syncErrors.errorCode, EBAY_CANCEL_REQUEST_ERROR_CODE))),
    db
      .select({ n: count() })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.status, "CANCELLED"),
          gte(orders.cancelledAt, restockSince),
          sql`NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.tenant_id = ${orders.tenantId} AND a.action = 'order_restocked' AND a.entity_type = 'order' AND a.entity_id = ${orders.id}::text)`,
        ),
      ),
  ]);

  return {
    cancelRequests: cancelRequests[0]?.n ?? 0,
    cancelledNotRestocked: cancelledNotRestocked[0]?.n ?? 0,
    unshipped: {
      count: agg[0]?.n ?? 0,
      oldestPlacedAt: agg[0]?.oldest ?? null,
      overdueCount: agg[0]?.overdue ?? 0,
      oldest,
    },
    trackingNotSynced: tracking[0]?.n ?? 0,
    listingHolds: holds[0]?.n ?? 0,
    priceHolds: priceHolds[0]?.n ?? 0,
    pausedForLoss: paused[0]?.n ?? 0,
    syncErrors: errors[0]?.n ?? 0,
    doubleSales: doubleSales[0]?.n ?? 0,
    profitPolicySet: tenant[0]?.p != null,
  };
}
