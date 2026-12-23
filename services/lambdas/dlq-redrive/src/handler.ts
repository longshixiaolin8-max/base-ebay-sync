import { getDb, isEbayProductSyncRetryable, recordAuditLog, redriveFailedJobs, resolveOutdatedPhotoErrors } from "@ai-ec/lambda-shared";

// eBay is handled separately below, via a selective per-job redrive, not this wholesale
// path -- see redriveEbaySyncJobs's own doc comment.
const WHOLESALE_REDRIVE_TYPES = ["ai_generate", "inventory_sync"] as const;

interface EbaySyncJobPayload {
  tenantId: string;
  productId?: string;
}

/**
 * Selective recovery for eBay sync's dead jobs (item #4, "API障害後の自動復旧", eBay's own
 * carve-out): ebay-sync-worker's handler already guarantees a seller-privilege failure
 * (SELLING_PRIVILEGE_REQUIRED) is acknowledged (completeJob, never failJob) so it can never
 * reach 'dead' status in the first place -- only a genuinely retryable failure that
 * exhausted maxAttempts (a prolonged eBay outage, a transient 5xx run) ever lands here.
 * That upstream guarantee is exactly what makes redriving this type at all safe:
 * isEbayProductSyncRetryable still re-checks each job's own sync_errors history before
 * resubmitting it, both as defense in depth and to catch any job that predates that
 * worker-side classification (recorded under an older, less specific errorCode or only a raw
 * errorMessage).
 *
 * Still gated behind EBAY_SYNC_AUTO_REDRIVE_ENABLED (unset/false by default) -- unlike the
 * old wholesale redrive this replaces, enabling this one is now actually safe to turn on,
 * but flipping that production switch is an operator decision this function deliberately
 * leaves alone.
 */
async function redriveEbaySyncJobs(db: ReturnType<typeof getDb>): Promise<void> {
  if (process.env.EBAY_SYNC_AUTO_REDRIVE_ENABLED !== "true") return;

  const result = await redriveFailedJobs<EbaySyncJobPayload>(
    "ebay_sync",
    async (payload) => isEbayProductSyncRetryable(db, payload.tenantId, payload.productId),
  );

  if (result.redriven > 0 || result.skipped > 0) {
    await recordAuditLog(db, {
      tenantId: null,
      actor: "system:dlq-redrive",
      action: "dlq_redrive_selective",
      entityType: "queue",
      entityId: "EBAY_SYNC",
      after: result,
    });
  }
}

/**
 * Scheduled recovery step (item #4, "API障害後の自動復旧"): every run, redrive any dead jobs
 * back to pending so a transient outage (BASE briefly down, a Bedrock quota hiccup)
 * recovers on its own instead of sitting dead until an operator notices and clicks retry.
 * Each redriven job still counts toward its own maxAttempts; operators must inspect any
 * repeating AI/inventory failures as well.
 */
export async function handler(): Promise<void> {
  const db = getDb();

  for (const type of WHOLESALE_REDRIVE_TYPES) {
    const result = await redriveFailedJobs(type);
    if (result.redriven > 0) {
      await recordAuditLog(db, {
        // Platform-level, not any one tenant's action -- a redrive moves whatever's dead
        // regardless of whose jobs they are (see auditLog's tenantId comment).
        tenantId: null,
        actor: "system:dlq-redrive",
        action: "dlq_redrive_started",
        entityType: "queue",
        entityId: type,
        after: result,
      });
    }
  }

  await redriveEbaySyncJobs(db);

  // Errors the products' photos no longer bear out are closed here too, so they go away on
  // their own and not only when someone opens the error list (decision 94).
  try {
    await resolveOutdatedPhotoErrors(db, null);
  } catch (err) {
    console.error("outdated photo errors", err);
  }
}
