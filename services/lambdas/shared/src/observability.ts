import { ebayImagePlan, type ImageSizeMap } from "@ai-ec/core";
import { auditLog, channelListings, productMaster, SITE_PAUSE_ACTIONS, syncErrors, type Database } from "@ai-ec/db";
import { and, eq, gt, inArray, isNull, like } from "drizzle-orm";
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
 * That a site is left alone for now (SITE_PAUSE_ACTIONS): said once a day for the same thing. It
 * is decided again at every look, once a minute, and four hours of a lost login filled all that
 * 「操作の記録」 shows, over everything the shop had done itself.
 */
export async function recordSitePause(
  db: Database,
  entry: { tenantId: string; actor: string; action: (typeof SITE_PAUSE_ACTIONS)[number]; entityType: string; entityId: string; after: unknown },
): Promise<void> {
  const [said] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, entry.tenantId),
        eq(auditLog.action, entry.action),
        eq(auditLog.entityId, entry.entityId),
        gt(auditLog.createdAt, new Date(Date.now() - 24 * 3600_000)),
      ),
    )
    .limit(1);
  if (!said) await recordAuditLog(db, entry);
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
 * recordSyncError for work on one product, or on a whole site (no product), that is tried again and again by itself: the notice the
 * seller has not dealt with yet gets the latest reason, instead of one more like it each time.
 */
export async function recordRepeatedSyncError(
  db: Database,
  entry: { tenantId: string; channel: string; productId: string | null; errorCode: string; errorMessage: string; payload?: Record<string, unknown> },
): Promise<void> {
  const open = await db
    .update(syncErrors)
    .set({ errorMessage: entry.errorMessage, payload: entry.payload ?? null })
    .where(
      and(
        eq(syncErrors.tenantId, entry.tenantId),
        entry.productId === null ? isNull(syncErrors.productId) : eq(syncErrors.productId, entry.productId),
        eq(syncErrors.channel, entry.channel),
        eq(syncErrors.errorCode, entry.errorCode),
        eq(syncErrors.resolved, false),
      ),
    )
    .returning({ id: syncErrors.id });
  if (open.length === 0) await recordSyncError(db, entry);
  else emitSyncErrorMetric(entry.channel, entry.errorCode);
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

/** How the "every photo is too small for eBay" message starts (ebay-sync-worker's NoUsableImagesError). */
export const NO_USABLE_IMAGES_PREFIX = "eBayに載せられる写真がありません";

/**
 * Closes "every photo is too small for eBay" errors that are no longer true: the product's
 * photos as they are now include at least one whose size is known and big enough for eBay.
 * That happens when the seller replaced the photos, or when the size was mismeasured: photos
 * on eBay's picture server were once measured from the 400px thumbnail eBay serves (fixed in
 * decision 89), and those errors stayed open telling the seller to replace good photos.
 * The same message left on the product's eBay listing (shown on the product page) is cleared
 * with it. A photo whose size is not known yet does not count: nothing is closed on a guess
 * (the eBay sync measures it on the next send and says again if it is too small).
 * `tenantId` null: every shop (the scheduled clean-up). Returns how many errors were closed.
 */
export async function resolveOutdatedPhotoErrors(db: Database, tenantId: string | null): Promise<number> {
  const open = await db
    .select({ id: syncErrors.id, tenantId: syncErrors.tenantId, productId: productMaster.id, images: productMaster.images, imageSizes: productMaster.imageSizes })
    .from(syncErrors)
    .innerJoin(productMaster, eq(productMaster.id, syncErrors.productId))
    .where(
      and(
        ...(tenantId ? [eq(syncErrors.tenantId, tenantId)] : []),
        eq(syncErrors.errorCode, "ebay_images_too_small"),
        eq(syncErrors.resolved, false),
      ),
    )
    .limit(100);
  const outdated = open.filter((row) => photosNowFitEbay(row.images ?? [], row.imageSizes));
  if (outdated.length === 0) return 0;
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(and(inArray(syncErrors.id, outdated.map((row) => row.id)), eq(syncErrors.resolved, false)))
    .returning({ id: syncErrors.id });
  for (const productId of new Set(outdated.map((row) => row.productId))) {
    const owner = outdated.find((row) => row.productId === productId)!.tenantId;
    await db
      .update(channelListings)
      .set({ lastError: null })
      .where(
        and(
          eq(channelListings.tenantId, owner),
          eq(channelListings.productId, productId),
          eq(channelListings.channel, "ebay"),
          like(channelListings.lastError, `${NO_USABLE_IMAGES_PREFIX}%`),
        ),
      );
  }
  return closed.length;
}

/** At least one photo eBay will take whose size is known (not merely unmeasured). */
export function photosNowFitEbay(images: readonly string[], sizes: ImageSizeMap | null | undefined): boolean {
  const plan = ebayImagePlan(images, sizes);
  return plan.use.some((url) => !plan.unmeasured.includes(url));
}
