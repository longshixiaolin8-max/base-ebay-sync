/**
 * A BASE item that is already on eBay as one item, and then gets variations (サイズ・色) on
 * BASE (decision 109). Its eBay listing now sells the sum of every size's stock, and the buyer
 * cannot choose one. A first listing of such an item is stopped (decision 108); a live one is
 * the seller's to decide, so it is reported, not ended.
 *
 * Read from the list BASE already returned to the poll: no extra API call.
 */
import type { ExternalProduct } from "@ai-ec/core";
import type { Database } from "@ai-ec/db";
import { keepLiveNotice, liveOnEbay } from "./live-notice.js";

export const LIVE_VARIATIONS_MESSAGE =
  "BASE でサイズや色などの種類が付いた商品が、eBay では1つの商品のまま出ています。買い手は種類を選べず、売り切れた種類が売れてしまうおそれがあります。";

/**
 * Reports each item of `items` that has variations while live on eBay, once, and closes the
 * reports that are over (see keepLiveNotice). Returns the counts.
 */
export async function reportLiveVariations(db: Database, tenantId: string, items: ExternalProduct[]): Promise<{ reported: number; closed: number }> {
  const varied = items.filter((i) => i.hasVariations).map((i) => i.externalId);
  return keepLiveNotice(
    db,
    tenantId,
    { errorCode: "base_variations_live", errorMessage: LIVE_VARIATIONS_MESSAGE },
    items.map((i) => i.externalId),
    () => liveOnEbay(db, tenantId, varied),
    varied.length > 0,
  );
}
