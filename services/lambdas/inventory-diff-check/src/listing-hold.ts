/**
 * A listing eBay has put on hold for a possible policy violation (decision 113). From eBay's
 * reference: buyers cannot see or buy it, the seller can fix it, and "a listing will be ended if
 * a seller does not address a violation". It still counts as active there, so nothing else in
 * this service would notice that it has stopped selling.
 */
import { syncErrors, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq, sql } from "drizzle-orm";

export const ON_HOLD_MESSAGE =
  "eBay が、規約に合わないところがあるとして、この商品の出品を一時的に止めています。直さないと、eBay が出品を終了させます。";

/** The products already reported whose hold is not known to be over, also when the seller closed the report. */
export async function standingHolds(db: Database, tenantId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ productId: syncErrors.productId })
    .from(syncErrors)
    .where(and(...holdOf(tenantId)));
  return new Set(rows.map((r) => r.productId).filter((id): id is string => id !== null));
}

/** Once per hold: a seller who closed the report is waiting for eBay's review, not in need of another. */
export async function reportHold(db: Database, tenantId: string, productId: string): Promise<void> {
  await recordSyncError(db, { tenantId, channel: "ebay", productId, errorCode: "ebay_listing_on_hold", errorMessage: ON_HOLD_MESSAGE });
}

/** Back on sale, or ended: closed, and marked so that a later hold is reported again. */
export async function closeHold(db: Database, tenantId: string, productId: string): Promise<void> {
  await db
    .update(syncErrors)
    .set({ resolved: true, payload: { over: "true" } })
    .where(and(...holdOf(tenantId), eq(syncErrors.productId, productId)));
}

function holdOf(tenantId: string) {
  return [
    eq(syncErrors.tenantId, tenantId),
    eq(syncErrors.channel, "ebay"),
    eq(syncErrors.errorCode, "ebay_listing_on_hold"),
    sql`coalesce(${syncErrors.payload} ->> 'over', '') <> 'true'`,
  ];
}
