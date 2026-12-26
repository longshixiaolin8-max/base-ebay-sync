import { and, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { channelListings, jobs } from "./schema.js";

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
