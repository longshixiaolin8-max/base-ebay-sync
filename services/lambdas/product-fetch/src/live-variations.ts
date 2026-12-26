/**
 * A BASE item that is already on eBay as one item, and then gets variations (サイズ・色) on
 * BASE (decision 109). Its eBay listing now sells the sum of every size's stock, and the buyer
 * cannot choose one. A first listing of such an item is stopped (decision 108); a live one is
 * the seller's to decide, so it is reported, not ended.
 *
 * Read from the list BASE already returned to the poll: no extra API call.
 */
import type { ExternalProduct } from "@ai-ec/core";
import { channelListings, syncErrors, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq, inArray, sql } from "drizzle-orm";

export const LIVE_VARIATIONS_MESSAGE =
  "BASE でサイズや色などの種類が付いた商品が、eBay では1つの商品のまま出ています。買い手は種類を選べず、売り切れた種類が売れてしまうおそれがあります。";

/**
 * Reports each item of `items` that has variations while live on eBay, once, and closes the
 * reports that are over (the variations or the eBay listing are gone). One the seller closed
 * is not repeated while nothing changes: this service cannot see a listing ended on eBay's own
 * site, so the seller may well have dealt with it. Returns the counts.
 */
export async function reportLiveVariations(
  db: Database,
  tenantId: string,
  items: ExternalProduct[],
): Promise<{ reported: number; closed: number }> {
  if (items.length === 0) return { reported: 0, closed: 0 };
  // This page's products whose report still stands, open or closed by the seller.
  const earlier = await db
    .select({
      id: syncErrors.id,
      productId: syncErrors.productId,
      resolved: syncErrors.resolved,
    })
    .from(syncErrors)
    .innerJoin(channelListings, and(eq(channelListings.productId, syncErrors.productId), eq(channelListings.channel, "base")))
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.channel, "ebay"),
        eq(syncErrors.errorCode, "base_variations_live"),
        sql`coalesce(${syncErrors.payload} ->> 'over', '') <> 'true'`,
        eq(channelListings.tenantId, tenantId),
        inArray(
          channelListings.externalId,
          items.map((i) => i.externalId),
        ),
      ),
    );
  const varied = items.filter((i) => i.hasVariations).map((i) => i.externalId);
  if (varied.length === 0 && earlier.length === 0) return { reported: 0, closed: 0 };

  const live = varied.length > 0 ? await liveOnEbay(db, tenantId, varied) : [];
  const over = earlier.filter((e) => !live.includes(e.productId!));
  if (over.length > 0) {
    await db
      .update(syncErrors)
      // Marked, so that variations added again later are reported at once.
      .set({ resolved: true, payload: { over: "true" } })
      .where(
        inArray(
          syncErrors.id,
          over.map((e) => e.id),
        ),
      );
  }
  let reported = 0;
  for (const productId of live) {
    if (earlier.some((e) => e.productId === productId)) continue;
    await recordSyncError(db, {
      tenantId,
      channel: "ebay",
      productId,
      errorCode: "base_variations_live",
      errorMessage: LIVE_VARIATIONS_MESSAGE,
    });
    reported++;
  }
  return { reported, closed: over.filter((e) => !e.resolved).length };
}

/**
 * Products whose BASE item is one of `baseItemIds` and whose eBay listing is on sale: also while
 * a change to it waits (another status), or the report would close and open again each time.
 */
async function liveOnEbay(db: Database, tenantId: string, baseItemIds: string[]): Promise<string[]> {
  const rows = await db.execute<{ product_id: string }>(sql`
    SELECT DISTINCT b.product_id
    FROM channel_listings b
    JOIN channel_listings e ON e.product_id = b.product_id AND e.tenant_id = b.tenant_id
    WHERE b.tenant_id = ${tenantId} AND b.channel = 'base'
      AND b.external_id IN (${sql.join(
        baseItemIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      AND e.channel = 'ebay' AND e.external_id IS NOT NULL AND e.status <> 'delisted'`);
  return rows.map((r) => r.product_id);
}
