import { claimPendingJobs, completeJob, countJobs, deferJob, deferTenantJobs, enqueueJob, enqueueJobs, failJob, redriveDeadJobs, type Job } from "@ai-ec/db";
import { getDb } from "./db.js";

export type { Job };

/**
 * The 5 old SQS queues' logical identities, now just string tags distinguishing rows in
 * the shared `jobs` table (see packages/db/src/jobs.ts) rather than separate queue URLs.
 * Kept as a function (not a plain constant) purely so every call site that used to read
 * `getQueueUrls().aiGenerate` etc. needed zero changes beyond this file.
 */
export function getQueueUrls() {
  return {
    aiGenerate: "ai_generate",
    ebaySync: "ebay_sync",
    shopifySync: "shopify_sync",
    inventorySync: "inventory_sync",
    ebayPlatformNotificationPoll: "ebay_platform_notification_poll",
  } as const;
}

/**
 * `dedupeId` is accepted but intentionally never used: SQS message deduplication only ever
 * applied to FIFO queues, and none of the 5 queues this replaces were FIFO -- so every
 * dedupeId this platform has ever passed here was already a no-op in production. Real
 * duplicate-processing protection has always come from each worker's own
 * withIdempotency/idempotency_keys usage, not the transport, and that's unchanged.
 */
export async function enqueue(jobType: string, payload: unknown, _dedupeId?: string): Promise<void> {
  await enqueueJob(getDb(), jobType, payload);
}

/** Queues all of these at once, or none of them if it fails. */
export async function enqueueTogether(jobType: string, payloads: readonly unknown[]): Promise<void> {
  await enqueueJobs(getDb(), jobType, payloads);
}

/** Pending-job depth for a queue (job type) -- same meaning `getApproximateMessageCount`
 *  had for a live SQS queue. */
export async function getApproximateMessageCount(jobType: string): Promise<number> {
  return countJobs(getDb(), jobType, "pending");
}

/** Dead-letter depth for a queue (job type) -- rows whose attempts reached maxAttempts,
 *  the equivalent of messages that moved to the old SQS DLQ. */
export async function getDeadJobCount(jobType: string): Promise<number> {
  return countJobs(getDb(), jobType, "dead");
}

/**
 * Claims up to `limit` pending jobs of this type for processing -- what used to arrive as
 * an SQSEvent's `Records` for a batch-sized Lambda invocation -- shared fairly between
 * tenants by plan weight (packages/db claimPendingJobs). Each claimed job must be resolved
 * with completeJob, failJob or deferJob below. A job left unresolved (the worker was
 * stopped mid-batch) is handed back only after STALE_PROCESSING_MINUTES and loses an
 * attempt, so every caller's processing loop must still settle each job it claims, the
 * same discipline SQS's own ack-or-batchItemFailures contract required.
 */
export async function claimJobs<T = unknown>(jobType: string, limit: number): Promise<Job<T>[]> {
  return claimPendingJobs<T>(getDb(), jobType, limit);
}

export { completeJob, deferJob, deferTenantJobs, failJob };

/**
 * Redrives dead jobs of this type back to 'pending' -- the recovery step dlq-redrive used
 * to perform through SQS's StartMessageMoveTask (wholesale) or its own per-message
 * receive/classify/forward loop (selective, via the now-removed redriveDlqSelectively).
 * `isRetryable`, when given, skips a job that can never succeed (e.g. an eBay
 * seller-privilege block) -- see redriveDeadJobs's own doc comment.
 */
export async function redriveFailedJobs<T = unknown>(
  jobType: string,
  isRetryable?: (payload: T) => Promise<boolean>,
): Promise<{ redriven: number; skipped: number }> {
  return redriveDeadJobs<T>(getDb(), jobType, isRetryable);
}
