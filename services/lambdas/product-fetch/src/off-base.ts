/**
 * An item the seller hid from the BASE shop, or deleted there, while it is on sale on eBay
 * (decision 212). Often it was sold somewhere else or given up, and eBay goes on selling it.
 * Some sellers keep an item on eBay only, so the eBay listing is not ended: the seller is told.
 *
 * Hidden is read from the list BASE already returned (`visible`, docs.thebase.in/api/items):
 * no extra call. Deleted is an item missing from the whole list, which BASE then says it does
 * not have (`no_item`): one call per item, and only once per deletion.
 */
import type { ExternalProduct } from "@ai-ec/core";
import { baseItemsNotListed, recordGoneFromBase, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { sql } from "drizzle-orm";
import { closeNotices, keepLiveNotice, liveOnEbay, standingNotices } from "./live-notice.js";

export const HIDDEN_LIVE_MESSAGE = "BASE で非公開にした商品が、eBay ではまだ売られています。";
export const DELETED_LIVE_MESSAGE = "BASE のお店に見つからない商品が、eBay ではまだ売られています。";
const DELETED = "base_item_deleted_live";

/** Items asked about per round, and notices standing at most: another shop connected in place of the old one "deletes" everything. */
const MAX_ASKED = 5;
const MAX_STANDING = 20;

/** Something is left to sell on eBay. */
const inStock = sql`AND EXISTS (SELECT 1 FROM inventory_master i WHERE i.product_id = b.product_id AND i.quantity > 0)`;

export async function reportHiddenOnBase(db: Database, tenantId: string, items: ExternalProduct[]): Promise<{ reported: number; closed: number }> {
  const hidden = items.filter((i) => i.hidden).map((i) => i.externalId);
  return keepLiveNotice(
    db,
    tenantId,
    { errorCode: "base_item_hidden_live", errorMessage: HIDDEN_LIVE_MESSAGE },
    items.map((i) => i.externalId),
    () => liveOnEbay(db, tenantId, hidden, inStock),
    hidden.length > 0,
  );
}

/**
 * Products whose BASE item is not in the shop's whole list: marked as gone once BASE itself says
 * it does not have the item, so the 商品 page does not call them 公開中. A few a round.
 */
export async function markGoneFromBase(
  db: Database,
  tenantId: string,
  listed: ReadonlySet<string>,
  ask: (externalId: string) => Promise<ExternalProduct | null | undefined>,
): Promise<number> {
  let marked = 0;
  for (const externalId of await baseItemsNotListed(db, tenantId, listed, MAX_ASKED)) {
    const item = await ask(externalId);
    if (item === undefined) break;
    if (item !== null) continue; // moved between two pages while they were read
    await recordGoneFromBase(db, tenantId, externalId);
    marked++;
  }
  return marked;
}

/**
 * `listed`: every item of the shop's whole list, read in one go. `ask`: what BASE says about one
 * item, null when it does not have it; undefined when no more calls may be made now. It throws
 * when BASE did not answer, and nothing is said then.
 */
export async function reportDeletedOnBase(
  db: Database,
  tenantId: string,
  listed: ReadonlySet<string>,
  ask: (externalId: string) => Promise<ExternalProduct | null | undefined>,
): Promise<{ reported: number; closed: number }> {
  // The ids go up as one text value; only the missing ones come back.
  const missing = await db.execute<{ product_id: string; external_id: string }>(sql`
    SELECT b.product_id, b.external_id
    FROM channel_listings b
    JOIN channel_listings e ON e.product_id = b.product_id AND e.tenant_id = b.tenant_id
    WHERE b.tenant_id = ${tenantId} AND b.channel = 'base' AND b.external_id IS NOT NULL
      AND b.external_id <> ALL (string_to_array(${[...listed].join(",")}, ','))
      AND e.channel = 'ebay' AND e.external_id IS NOT NULL AND e.status <> 'delisted' ${inStock}
    ORDER BY b.external_id`);
  const standing = await standingNotices(db, tenantId, DELETED);
  const over = standing.filter((s) => !missing.some((m) => m.product_id === s.productId));
  await closeNotices(db, over.map((o) => o.id));

  let room = Math.min(MAX_ASKED, MAX_STANDING - (standing.length - over.length));
  let reported = 0;
  for (const m of missing) {
    if (room <= 0) break;
    if (standing.some((s) => s.productId === m.product_id)) continue;
    room--;
    const item = await ask(m.external_id);
    if (item === undefined) break;
    if (item !== null) continue; // moved between two pages while they were read
    await recordSyncError(db, { tenantId, channel: "ebay", productId: m.product_id, errorCode: DELETED, errorMessage: DELETED_LIVE_MESSAGE });
    reported++;
  }
  return { reported, closed: over.filter((o) => !o.resolved).length };
}
