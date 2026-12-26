import { EbayApiError } from "@ai-ec/adapter-ebay";
import { toEbayTrackingNumber } from "@ai-ec/core";
import { insertSyncJob, markEbayTrackingSynced, markSyncJobCompleted, markSyncJobFailed, resolveTrackingErrors, type getOrderById } from "@ai-ec/db";
import {
  createEbayAdapter,
  enqueue,
  getAppCredentials,
  getQueueUrls,
  getValidAccessToken,
  listConnectedAccountIds,
  recordSyncError,
  type EbayAppCredentials,
  type getDb,
} from "@ai-ec/lambda-shared";

type Order = NonNullable<Awaited<ReturnType<typeof getOrderById>>>;

/** "retrying": eBay did not take it now, and it is sent again without the seller doing anything. */
export type TrackingSyncStatus = "synced" | "skipped" | "failed" | "retrying";

/**
 * Tells eBay a parcel is on its way, so the buyer can follow it. Best-effort: the seller's own
 * record of "this shipped" stands either way, and a failure lands in sync_errors with a job it
 * can be retried from (see ebay-sync-worker's processTrackingUploadRetry).
 *
 * A fault that is not about the number (no answer, eBay down, an expired login) is retried by
 * the queue. A refusal is not: it waits for the seller, who can correct the number.
 */
export async function pushTrackingToEbay(db: ReturnType<typeof getDb>, tenantId: string, order: Order): Promise<TrackingSyncStatus> {
  if (order.channel !== "ebay" || !order.ebayLineItemId || !order.trackingNumber || !order.shippingCarrierCode) return "skipped";
  // A second call would register a new fulfillment record rather than update the first.
  if (order.ebayTrackingSyncedAt) return "synced";

  const payload = { type: "ebay_tracking_upload", tenantId, orderId: order.id };
  const job = await insertSyncJob(db, {
    tenantId,
    type: "ebay_tracking_upload",
    idempotencyKey: `${tenantId}:ebay-tracking-upload:${order.id}`,
    productId: order.productId,
    payload,
  });
  try {
    if (!toEbayTrackingNumber(order.trackingNumber)) throw new TrackingNumberError();
    const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
    const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
    if (!accountId) throw new Error("no eBay account connected");
    const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
    // An earlier attempt may have reached eBay though its answer never came back.
    const known = job.attempts > 0 && (await adapter.hasShippingFulfillment(accessToken, order.externalOrderId, order.ebayLineItemId, order.trackingNumber));
    if (!known) {
      await adapter.createShippingFulfillment(accessToken, order.externalOrderId, order.ebayLineItemId, order.quantity, order.trackingNumber, order.shippingCarrierCode);
    }
    await markEbayTrackingSynced(db, tenantId, order.id);
    await markSyncJobCompleted(db, job.id);
    if (job.attempts > 0) await resolveTrackingErrors(db, tenantId, job.id);
    return "synced";
  } catch (err) {
    await markSyncJobFailed(db, job.id, job.attempts);
    await recordSyncError(db, {
      tenantId,
      jobId: job.id,
      channel: "ebay",
      productId: order.productId,
      errorCode: "ebay_tracking_sync_failed",
      errorMessage: (err as Error).message,
    });
    if (err instanceof TrackingNumberError || (err instanceof EbayApiError && err.isRefusal)) return "failed";
    await enqueue(getQueueUrls().ebaySync, { ...payload, productId: order.productId }, `${tenantId}:tracking:${order.id}:${job.attempts}`);
    return "retrying";
  }
}

class TrackingNumberError extends Error {
  constructor() {
    super("追跡番号に英数字がないため、eBay に送っていません。");
    this.name = "TrackingNumberError";
  }
}
