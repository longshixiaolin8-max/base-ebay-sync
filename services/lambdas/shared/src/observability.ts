import { ebayImagePlan, type ImageSizeMap } from "@ai-ec/core";
import { auditLog, productMaster, syncErrors, type Database } from "@ai-ec/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { emitSyncErrorMetric } from "./metrics.js";

/**
 * `tenantId` is required, not optional -- so every call site across admin-api and every
 * worker fails to compile until it's threaded through, rather than silently omitting tenant
 * scoping on a new call site. It's typed `string | null` (not just `string`) specifically for
 * the small number of genuine platform/system-level events (e.g. dlq-redrive's queue-wide
 * redrive, which describes shared infrastructure, not any one tenant's action) -- callers
 * pass `null` for those consciously, rather than a real tenant id being accidentally omitted.
 */
export async function recordAuditLog(
  db: Database,
  entry: {
    tenantId: string | null;
    actor: string;
    action: string;
    entityType: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await db.insert(auditLog).values({
    tenantId: entry.tenantId,
    actor: entry.actor,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}

/**
 * Every caught sync failure is written here so it shows up in the admin error dashboard,
 * in addition to (not instead of) letting the exception propagate so SQS/Lambda's own
 * retry + DLQ mechanics still apply.
 */
export async function recordSyncError(
  db: Database,
  entry: {
    tenantId: string;
    jobId?: string | null;
    channel?: string | null;
    productId?: string | null;
    errorCode: string;
    errorMessage: string;
    payload?: Record<string, unknown> | null;
  },
): Promise<void> {
  await db.insert(syncErrors).values({
    tenantId: entry.tenantId,
    jobId: entry.jobId ?? null,
    channel: entry.channel ?? null,
    productId: entry.productId ?? null,
    errorCode: entry.errorCode,
    errorMessage: entry.errorMessage,
    payload: entry.payload ?? null,
  });
  // A repeated failure (e.g. the Bedrock daily-token-quota outage) can complete every retry
  // "successfully" from Lambda's own point of view -- caught, logged here, no exception
  // escapes -- so it never trips CloudWatch's per-function Errors alarm. This metric is the
  // only thing that lets MonitoringStack notice and email the user about it.
  emitSyncErrorMetric(entry.channel, entry.errorCode);
}

/**
 * A background run of `errorCode` on `channel` just went through: earlier failures of the same
 * whole-channel run (no product) are over -- a timeout or a missing setting that has since been
 * fixed -- so they stop showing as open on the home screen and in the error list, and stop
 * counting toward the channel-isolation check. Product-level errors are left for the merchant.
 * Returns how many were closed. One UPDATE; nothing is written when there is nothing open.
 */
export async function resolveRecoveredSyncErrors(
  db: Database,
  entry: { tenantId: string; channel: string; errorCode: string },
): Promise<number> {
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(
      and(
        eq(syncErrors.tenantId, entry.tenantId),
        eq(syncErrors.channel, entry.channel),
        eq(syncErrors.errorCode, entry.errorCode),
        eq(syncErrors.resolved, false),
        isNull(syncErrors.productId),
      ),
    )
    .returning({ id: syncErrors.id });
  return closed.length;
}

/**
 * One product's send to a channel just went through: its earlier failures of the given kinds
 * on that channel are over (the photos, the price, the seller setup were fixed, or a passing
 * failure cleared), so they leave the error list. Other products and other channels are left
 * alone. Returns how many were closed; nothing is written when there is nothing open.
 */
export async function resolveProductSyncErrors(
  db: Database,
  entry: { tenantId: string; productId: string; channel: string; errorCodes: readonly string[] },
): Promise<number> {
  if (entry.errorCodes.length === 0) return 0;
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(
      and(
        eq(syncErrors.tenantId, entry.tenantId),
        eq(syncErrors.productId, entry.productId),
        eq(syncErrors.channel, entry.channel),
        inArray(syncErrors.errorCode, [...entry.errorCodes]),
        eq(syncErrors.resolved, false),
      ),
    )
    .returning({ id: syncErrors.id });
  return closed.length;
}

/**
 * Closes "every photo is too small for eBay" errors that are no longer true: the product's
 * photos as they are now include at least one whose size is known and big enough for eBay.
 * That happens when the seller replaced the photos, or when the size was mismeasured: photos
 * on eBay's picture server were once measured from the 400px thumbnail eBay serves (fixed in
 * decision 89), and those errors stayed open telling the seller to replace good photos.
 * A photo whose size is not known yet does not count: nothing is closed on a guess (the eBay
 * sync measures it on the next send and says again if it is too small). Returns how many.
 */
export async function resolveOutdatedPhotoErrors(db: Database, tenantId: string): Promise<number> {
  const open = await db
    .select({ id: syncErrors.id, images: productMaster.images, imageSizes: productMaster.imageSizes })
    .from(syncErrors)
    .innerJoin(productMaster, eq(productMaster.id, syncErrors.productId))
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, "ebay_images_too_small"), eq(syncErrors.resolved, false)))
    .limit(100);
  const outdated = open.filter((row) => photosNowFitEbay(row.images ?? [], row.imageSizes)).map((row) => row.id);
  if (outdated.length === 0) return 0;
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(and(eq(syncErrors.tenantId, tenantId), inArray(syncErrors.id, outdated), eq(syncErrors.resolved, false)))
    .returning({ id: syncErrors.id });
  return closed.length;
}

/** At least one photo eBay will take whose size is known (not merely unmeasured). */
export function photosNowFitEbay(images: readonly string[], sizes: ImageSizeMap | null | undefined): boolean {
  const plan = ebayImagePlan(images, sizes);
  return plan.use.some((url) => !plan.unmeasured.includes(url));
}
