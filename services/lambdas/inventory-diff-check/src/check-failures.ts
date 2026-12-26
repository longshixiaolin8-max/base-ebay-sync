/**
 * The report that a site's stock could not be read (errorCode "inventory_diff_check_failed",
 * decision 160): over once a later check of the same thing gets an answer. It never closed, so
 * one timeout stayed on the seller's list for good.
 */
import { syncErrors, type Database } from "@ai-ec/db";
import { and, eq, isNotNull } from "drizzle-orm";

export const CHECK_FAILED = "inventory_diff_check_failed";

/** The products whose last check of this site is reported as failed: read once, so that a check with nothing open writes nothing. */
export async function openCheckFailures(db: Database, tenantId: string, channel: string): Promise<Set<string>> {
  const rows = await db
    .select({ productId: syncErrors.productId })
    .from(syncErrors)
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.channel, channel),
        eq(syncErrors.errorCode, CHECK_FAILED),
        eq(syncErrors.resolved, false),
        isNotNull(syncErrors.productId),
      ),
    );
  return new Set(rows.map((r) => r.productId!));
}
