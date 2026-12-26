import { sql, type SQL } from "drizzle-orm";
import { channelListings } from "./schema.js";

/**
 * The status to write when a send to a site failed. A listing that is on the site stays
 * "published": a refused edit does not take it down, and every stock update (a sale on the
 * other shop, a restock) goes to "published" listings only -- marked "error", it kept selling
 * stock that was already gone. What went wrong is in last_error. "error" is for a product that
 * never got there.
 */
export function statusAfterFailedSend(): SQL<string> {
  return sql<string>`CASE
    WHEN ${channelListings.externalId} IS NULL OR ${channelListings.status} = 'delisted' THEN 'error'
    WHEN ${channelListings.status} = 'error' THEN 'published'
    ELSE ${channelListings.status} END`;
}
