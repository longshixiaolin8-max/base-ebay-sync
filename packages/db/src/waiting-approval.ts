import { PRICE_HOLD_MESSAGE_PREFIX } from "@ai-ec/core";
import { and, eq, not, sql, type AnyColumn } from "drizzle-orm";
import type { Database } from "./client.js";
import { channelListings, jobs, listingHolds, productMaster } from "./schema.js";

/** True for a product the seller approved that is on its way to eBay, or reserved for later. */
export const publishUnderWay = (tenantId: string, productId: AnyColumn) => sql`EXISTS (
  SELECT 1 FROM ${jobs}
  WHERE ${jobs.type} = 'ebay_sync' AND ${jobs.status} IN ('pending', 'processing') AND ${jobs.payload} ->> 'type' = 'ebay_publish'
    AND coalesce(${jobs.payload} ->> 'tenantId', '') = ${tenantId} AND ${jobs.payload} ->> 'productId' = ${productId}::text)`;

/**
 * Products whose English is ready and that nobody approved yet. Left out: what the seller
 * already approved (on its way, or reserved for later), and what waits for something else and is
 * counted there (a price hold, a missing category or condition).
 */
export async function countWaitingForApproval(db: Pick<Database, "select">, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(productMaster)
    .where(
      and(
        eq(productMaster.tenantId, tenantId),
        eq(productMaster.status, "ai_generated"),
        sql`NOT EXISTS (SELECT 1 FROM ${channelListings} WHERE ${channelListings.productId} = ${productMaster.id} AND ${channelListings.status} = 'pending_approval' AND ${channelListings.lastError} LIKE ${`${PRICE_HOLD_MESSAGE_PREFIX}%`})`,
        sql`NOT EXISTS (SELECT 1 FROM ${listingHolds} WHERE ${listingHolds.productId} = ${productMaster.id})`,
        not(publishUnderWay(tenantId, productMaster.id)),
      ),
    );
  return row?.n ?? 0;
}
