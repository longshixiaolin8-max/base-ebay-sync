import { syncJobs, type Database } from "@ai-ec/db";
import { enqueue, getQueueUrls } from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

type SyncJob = Pick<typeof syncJobs.$inferSelect, "id" | "type" | "productId" | "payload">;

/** The worker that can do this kind of work, or null when there is none. */
function queueFor(type: string): string | null {
  const queues = getQueueUrls();
  if (type === "ai_generate") return queues.aiGenerate;
  if (type === "shopify_update") return queues.shopifySync;
  if (type === "channel_inventory_push") return queues.inventorySync;
  return type.startsWith("ebay_") ? queues.ebaySync : null;
}

/** Hands a recorded job to its worker once more. False when no worker takes this kind. */
export async function sendSyncJobAgain(tenantId: string, job: SyncJob, dedupeId: string): Promise<boolean> {
  const queue = queueFor(job.type);
  if (!queue) return false;
  // The caller's own shop and the record's product win over whatever its payload says.
  const message = { ...(job.payload as object), type: job.type, tenantId, productId: job.productId };
  await enqueue(queue, job.type === "channel_inventory_push" ? { ...message, jobId: job.id } : message, dedupeId);
  return true;
}

/** What product-fetch's 15-minute check sends by itself once the record says "pending". */
const SENT_BY_THE_NEXT_CHECK = /^(ai_generate|ebay_update|shopify_update)$/;

/**
 * 「もう一度試す」 on a failed job (decision 157). Marking it "pending" was all this did, which
 * is enough only for the kinds above: a stock notice or a tracking number then waited for ever.
 */
export async function retryFailedSyncJob(db: Database, tenantId: string, job: SyncJob): Promise<void> {
  if (!SENT_BY_THE_NEXT_CHECK.test(job.type)) await sendSyncJobAgain(tenantId, job, `${tenantId}:job-retry:${job.id}:${Date.now()}`);
  // Only while it still says "failed": the worker may have finished it already.
  await db
    .update(syncJobs)
    .set({ status: "pending", updatedAt: new Date() })
    .where(and(eq(syncJobs.tenantId, tenantId), eq(syncJobs.id, job.id), eq(syncJobs.status, "failed")));
}
