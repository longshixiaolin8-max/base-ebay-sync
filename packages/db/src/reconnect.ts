import { and, desc, eq, isNotNull, like, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { auditLog, channelListings, jobs } from "./schema.js";

/**
 * Work that gave up while the shop's login to a site was broken, put back in the queue once
 * the seller connects again. A job has five attempts a minute apart, so a login that expired
 * overnight left every stock change and tracking number of that night unsent for good.
 *
 * - Sales whose stock did not reach the other site ("inventory_sync"): after any reconnect.
 *   Each takes its units off once, however often it runs, and sends the stock there is now.
 * - eBay: updates of listings that are on eBay (they send the product as it is now, not as it
 *   was), and tracking numbers (an order already told is skipped).
 *
 * Never a first listing: a product that did not get onto eBay waits for the seller, who sees
 * the reason and decides again. Returns how many jobs were put back.
 */
export async function resumeJobsAfterReconnect(db: Database, tenantId: string, channel: "base" | "ebay"): Promise<number> {
  const ofTenant = sql`${jobs.payload}->>'tenantId' = ${tenantId}`;
  const kind = sql`${jobs.payload}->>'type'`;
  const onEbay = db
    .select({ one: sql`1` })
    .from(channelListings)
    .where(
      and(
        eq(channelListings.tenantId, tenantId),
        eq(channelListings.channel, "ebay"),
        isNotNull(channelListings.externalId),
        ne(channelListings.status, "delisted"),
        sql`${channelListings.productId}::text = ${jobs.payload}->>'productId'`,
      ),
    );
  const sales = eq(jobs.type, "inventory_sync");
  const ebayWork = and(eq(jobs.type, "ebay_sync"), or(sql`${kind} = 'ebay_tracking_upload'`, and(sql`${kind} = 'ebay_update'`, sql`EXISTS ${onEbay}`)));
  const resumed = await db
    .update(jobs)
    .set({ status: "pending", attempts: 0, availableAt: new Date(), updatedAt: new Date() })
    .where(and(eq(jobs.status, "dead"), ofTenant, channel === "ebay" ? or(sales, ebayWork) : sales))
    .returning({ id: jobs.id });
  return resumed.length;
}

/**
 * Whether products of another BASE shop are here: the seller disconnected that shop, and has now
 * connected `shopId`. Read it before the new connection is written to the audit log, which is
 * the only place a disconnected shop's id is kept.
 */
export async function otherBaseShopsProducts(db: Database, tenantId: string, shopId: string): Promise<boolean> {
  const [last] = await db
    .select({ entityId: auditLog.entityId })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "oauth_connected"), like(auditLog.entityId, "base/%")))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  if (!last || last.entityId === `base/${shopId}`) return false;
  const [product] = await db
    .select({ id: channelListings.id })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "base"), isNotNull(channelListings.externalId)))
    .limit(1);
  return product !== undefined;
}

/**
 * Products of the shop with something left to sell on eBay now, by the site that would be disconnected: without
 * BASE, a sale there no longer takes the unit off eBay; without eBay, nothing here reaches the
 * listings any more, and they go on selling.
 */
export async function onEbayNow(db: Database, tenantId: string): Promise<{ base: number; ebay: number }> {
  const [row] = await db.execute<{ base: number; ebay: number }>(sql`
    SELECT count(*)::int AS ebay,
      (count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM channel_listings b
        WHERE b.product_id = e.product_id AND b.tenant_id = e.tenant_id AND b.channel = 'base' AND b.external_id IS NOT NULL)))::int AS base
    FROM channel_listings e
    WHERE e.tenant_id = ${tenantId} AND e.channel = 'ebay' AND e.external_id IS NOT NULL AND e.status <> 'delisted'
      AND EXISTS (SELECT 1 FROM inventory_master i WHERE i.product_id = e.product_id AND i.quantity > 0)`);
  return { base: row?.base ?? 0, ebay: row?.ebay ?? 0 };
}
