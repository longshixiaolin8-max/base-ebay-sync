/**
 * Whether 「もう一度試す」 can do anything for a recorded failure (decision 158): the list says so
 * to the screens and the API acts on it by this one rule. The button used to need a job number, which
 * a failed English draft never had, while its guidance told the seller to press it.
 */

/**
 * Failures with no job of their own, started afresh for their product. Never a first listing on
 * eBay (ebay_publish_failed): what is listed there is approved by the seller each time.
 */
export const RETRY_BY_PRODUCT: Readonly<Record<string, "ai_generate" | "ebay_update">> = {
  ai_generate_failed: "ai_generate",
  ebay_update_failed: "ebay_update",
};

/** Failures recorded with the number of the job to send again. */
export const RETRY_BY_JOB: readonly string[] = ["product_fetch_dispatch_failed", "channel_inventory_push_failed", "ebay_tracking_sync_failed"];

export function canRetrySyncError(e: { errorCode: string; jobId: string | null; productId: string | null; resolved: boolean }): boolean {
  if (e.resolved) return false;
  return RETRY_BY_JOB.includes(e.errorCode) ? e.jobId !== null : Object.hasOwn(RETRY_BY_PRODUCT, e.errorCode) && e.productId !== null;
}
