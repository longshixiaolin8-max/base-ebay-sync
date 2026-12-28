/**
 * A notice about products on sale on eBay, for as long as something about their BASE item holds
 * (variations added, hidden from the shop, deleted). Said once; closed by itself when it is over;
 * one the seller closed is not repeated while nothing changes, because this service cannot see
 * at once that a listing was ended on eBay's own site: the seller may well have dealt with it.
 */
import { channelListings, syncErrors, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";

/** `about`: the BASE items this call knows about. Others' notices are left as they are. */
export async function keepLiveNotice(
  db: Database,
  tenantId: string,
  notice: { errorCode: string; errorMessage: string },
  about: string[],
  holdsFor: () => Promise<string[]>,
  anyAffected: boolean,
): Promise<{ reported: number; closed: number }> {
  if (about.length === 0) return { reported: 0, closed: 0 };
  const earlier = await standingNotices(db, tenantId, notice.errorCode, inArray(channelListings.externalId, about));
  if (!anyAffected && earlier.length === 0) return { reported: 0, closed: 0 };
  const products = anyAffected ? await holdsFor() : [];
  const over = earlier.filter((e) => !products.includes(e.productId));
  await closeNotices(db, over.map((e) => e.id));
  let reported = 0;
  for (const productId of products) {
    if (earlier.some((e) => e.productId === productId)) continue;
    await recordSyncError(db, { tenantId, channel: "ebay", productId, ...notice });
    reported++;
  }
  return { reported, closed: over.filter((e) => !e.resolved).length };
}

/** Notices not known to be over, open or closed by the seller. */
export async function standingNotices(
  db: Database,
  tenantId: string,
  errorCode: string,
  which?: SQL,
): Promise<{ id: string; productId: string; resolved: boolean }[]> {
  const rows = await db
    .select({ id: syncErrors.id, productId: syncErrors.productId, resolved: syncErrors.resolved })
    .from(syncErrors)
    .innerJoin(channelListings, and(eq(channelListings.productId, syncErrors.productId), eq(channelListings.channel, "base")))
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.channel, "ebay"),
        eq(syncErrors.errorCode, errorCode),
        sql`coalesce(${syncErrors.payload} ->> 'over', '') <> 'true'`,
        eq(channelListings.tenantId, tenantId),
        which,
      ),
    );
  return rows.map((r) => ({ ...r, productId: r.productId! }));
}

/** Marked as over, so that the same thing happening again later is reported at once. */
export async function closeNotices(db: Database, ids: string[]): Promise<void> {
  if (ids.length > 0) await db.update(syncErrors).set({ resolved: true, payload: { over: "true" } }).where(inArray(syncErrors.id, ids));
}

/**
 * Products whose BASE item is one of `baseItemIds` and whose eBay listing is on sale: also while
 * a change to it waits (another status), or the notice would close and open again each time.
 */
export async function liveOnEbay(db: Database, tenantId: string, baseItemIds: string[], more: SQL = sql``): Promise<string[]> {
  if (baseItemIds.length === 0) return [];
  const rows = await db.execute<{ product_id: string }>(sql`
    SELECT DISTINCT b.product_id
    FROM channel_listings b
    JOIN channel_listings e ON e.product_id = b.product_id AND e.tenant_id = b.tenant_id
    WHERE b.tenant_id = ${tenantId} AND b.channel = 'base'
      AND b.external_id IN (${sql.join(
        baseItemIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      AND e.channel = 'ebay' AND e.external_id IS NOT NULL AND e.status <> 'delisted' ${more}`);
  return rows.map((r) => r.product_id);
}
