/**
 * After a sale: orders cancelled on BASE or eBay. Neither site tells this service (no
 * webhook), so open orders are looked up again every 15 minutes per shop:
 * - BASE (docs.thebase.in/api/orders/detail): the order's dispatch_status "cancelled", or an
 *   order item's status "cancelled" (part of the order).
 * - eBay (Fulfillment getOrders, up to 50 orderIds a call): cancelStatus.cancelledDate set
 *   means cancelled; a cancelState other than NONE_REQUESTED without it means the buyer asked
 *   to cancel and the seller must accept or decline on eBay.
 * A cancelled order becomes CANCELLED here, which offers "在庫を戻す" (order-restock) and puts
 * it on the home's やること. Stock is never put back on its own: only the seller knows the
 * item is really in hand.
 */
import { channelListings, orders, productMaster, syncErrors, transitionOrderStatus, auditLog, type Database } from "@ai-ec/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { ChannelAdapter } from "@ai-ec/core";
import { baseQuotaScope, runWithApiQuota } from "./api-quota.js";
import { recordSyncError } from "./observability.js";
import { getValidAccessToken, listConnectedAccountIds } from "./secrets.js";

/** Orders not shipped yet: the ones a cancellation can still reach. */
export const OPEN_ORDER_STATUSES = ["ORDER_RECEIVED", "PAID", "ALLOCATED"] as const;
/** How often each shop's open orders are looked up again. */
export const CANCEL_CHECK_INTERVAL_MINUTES = 15;
/** Orders older than this are not looked up again. */
export const CANCEL_CHECK_MAX_AGE_DAYS = 60;
/** eBay takes up to 50 order ids in one getOrders call. */
export const EBAY_ORDER_IDS_PER_CALL = 50;
/** A buyer asked eBay to cancel: shown on やること until it is accepted or withdrawn. */
export const EBAY_CANCEL_REQUEST_CODE = "ebay_cancel_requested";
export const ORDER_CANCELLED_ACTION = "order_cancelled_on_marketplace";

export interface MarketplaceOrderState {
  /** The whole order is cancelled. */
  cancelled: boolean;
  /** eBay: the buyer asked to cancel, not decided yet. */
  requested?: boolean;
  /** BASE: items cancelled out of an order that is not cancelled as a whole (BASE item ids). */
  cancelledItemIds?: string[];
}

/** Open orders of this shop on one site, newest first, as the site's order ids. */
export async function openOrderIds(db: Database, tenantId: string, channel: "base" | "ebay", limit: number): Promise<string[]> {
  const since = new Date(Date.now() - CANCEL_CHECK_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .selectDistinct({ id: orders.externalOrderId, placedAt: orders.placedAt })
    .from(orders)
    .where(
      and(
        eq(orders.tenantId, tenantId),
        eq(orders.channel, channel),
        inArray(orders.status, [...OPEN_ORDER_STATUSES]),
        gte(orders.placedAt, since),
      ),
    )
    .orderBy(sql`${orders.placedAt} DESC`)
    .limit(limit);
  return [...new Set(rows.map((r) => r.id))];
}

/** Whether this shop's open orders are due for a look this minute (each shop at its own minute). */
export function cancelCheckDue(tenantId: string, minuteIndex: number): boolean {
  let h = 0x811c9dc5;
  for (let i = 0; i < tenantId.length; i++) {
    h ^= tenantId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return minuteIndex % CANCEL_CHECK_INTERVAL_MINUTES === h % CANCEL_CHECK_INTERVAL_MINUTES;
}

function cancelRequestMessage(externalOrderId: string): string {
  return (
    `eBay の注文 ${externalOrderId} に、買い手からキャンセルの申し出があります。` +
    "eBay のセラーハブ(注文 → キャンセル)で、受けるか断ってください。受けると、ここでもキャンセルになります。"
  );
}

/**
 * Records what BASE or eBay said about this shop's orders: cancelled orders (or BASE items)
 * become CANCELLED; an eBay cancellation request is put on やること once, and taken off when it
 * is decided. Orders already shipped or closed are left alone.
 */
export async function applyOrderStates(
  db: Database,
  tenantId: string,
  channel: "base" | "ebay",
  states: ReadonlyMap<string, MarketplaceOrderState>,
): Promise<{ cancelled: number; requested: number }> {
  let cancelled = 0;
  let requested = 0;
  for (const [externalOrderId, state] of states) {
    const rows = await db
      .select({ id: orders.id, productId: orders.productId, status: orders.status, sku: productMaster.sku })
      .from(orders)
      .innerJoin(productMaster, eq(productMaster.id, orders.productId))
      .where(and(eq(orders.tenantId, tenantId), eq(orders.channel, channel), eq(orders.externalOrderId, externalOrderId)));
    const open = rows.filter((r) => (OPEN_ORDER_STATUSES as readonly string[]).includes(r.status));

    let hit = state.cancelled ? open : [];
    if (!state.cancelled && channel === "base" && state.cancelledItemIds?.length && open.length > 0) {
      const items = new Set(state.cancelledItemIds);
      const listed = await db
        .select({ productId: channelListings.productId, externalId: channelListings.externalId })
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "base"), inArray(channelListings.productId, open.map((r) => r.productId))));
      const itemOf = (r: (typeof open)[number]) => listed.find((l) => l.productId === r.productId)?.externalId ?? (r.sku.startsWith("base-") ? r.sku.slice(5) : null);
      hit = open.filter((r) => {
        const item = itemOf(r);
        return item !== null && items.has(item);
      });
    }
    for (const row of hit) {
      await transitionOrderStatus(db, tenantId, row.id, "CANCELLED");
      await db.insert(auditLog).values({
        tenantId,
        actor: `system:${channel}`,
        action: ORDER_CANCELLED_ACTION,
        entityType: "order",
        entityId: row.id,
        after: { externalOrderId, productId: row.productId, wholeOrder: state.cancelled },
      });
      cancelled++;
    }

    if (channel !== "ebay") continue;
    const openRequest = await db
      .select({ id: syncErrors.id })
      .from(syncErrors)
      .where(
        and(
          eq(syncErrors.tenantId, tenantId),
          eq(syncErrors.errorCode, EBAY_CANCEL_REQUEST_CODE),
          eq(syncErrors.resolved, false),
          sql`${syncErrors.payload}->>'orderId' = ${externalOrderId}`,
        ),
      );
    if (state.requested && !state.cancelled && open.length > 0) {
      if (openRequest.length === 0) {
        // No channel: a buyer's request is not a failure of the eBay connection, so it must
        // not count toward isolating eBay (isChannelIsolated reads errors per channel).
        await recordSyncError(db, {
          tenantId,
          channel: null,
          productId: open[0]!.productId,
          errorCode: EBAY_CANCEL_REQUEST_CODE,
          errorMessage: cancelRequestMessage(externalOrderId),
          payload: { orderId: externalOrderId },
        });
        requested++;
      }
    } else if (openRequest.length > 0) {
      await db.update(syncErrors).set({ resolved: true }).where(inArray(syncErrors.id, openRequest.map((r) => r.id)));
    }
  }
  return { cancelled, requested };
}

/** At most this many BASE orders are looked up per shop and check (one call each). */
export const BASE_ORDERS_PER_CHECK = 10;

export interface CancelCheckSites {
  base?: { adapter: ChannelAdapter & { getOrderCancelState(token: string, key: string): Promise<MarketplaceOrderState> } };
  ebay?: { adapter: ChannelAdapter & { getOrderCancelStates(token: string, ids: readonly string[]): Promise<Map<string, MarketplaceOrderState>> } };
}

/**
 * One shop's check: looks up its open orders on each connected site and records the answer
 * (applyOrderStates). `canFetch` is the invocation's subrequest budget; BASE calls also count
 * against the shop's BASE quota (runWithApiQuota). A site that fails is skipped this time.
 */
export async function checkOrderCancellations(
  db: Database,
  tenantId: string,
  sites: CancelCheckSites,
  canFetch: () => boolean,
): Promise<{ cancelled: number; requested: number }> {
  const total = { cancelled: 0, requested: 0 };
  const add = (r: { cancelled: number; requested: number }) => {
    total.cancelled += r.cancelled;
    total.requested += r.requested;
  };

  if (sites.ebay) {
    const ids = await openOrderIds(db, tenantId, "ebay", EBAY_ORDER_IDS_PER_CALL * 2);
    const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
    if (ids.length > 0 && accountId && canFetch()) {
      try {
        const token = await getValidAccessToken(db, tenantId, sites.ebay.adapter, accountId);
        for (let i = 0; i < ids.length && canFetch(); i += EBAY_ORDER_IDS_PER_CALL) {
          add(await applyOrderStates(db, tenantId, "ebay", await sites.ebay.adapter.getOrderCancelStates(token, ids.slice(i, i + EBAY_ORDER_IDS_PER_CALL))));
        }
      } catch (err) {
        console.error("ebay order cancellation check", (err as Error).message);
      }
    }
  }

  if (sites.base) {
    const ids = await openOrderIds(db, tenantId, "base", 100);
    const [accountId] = await listConnectedAccountIds(db, tenantId, "base");
    if (ids.length > 0 && accountId && canFetch()) {
      // Oldest looked up last: newest first, and a different window each time so every open
      // order is reached when a shop has more than BASE_ORDERS_PER_CHECK.
      const start = Math.floor(Date.now() / (CANCEL_CHECK_INTERVAL_MINUTES * 60_000)) % Math.max(1, Math.ceil(ids.length / BASE_ORDERS_PER_CHECK));
      const batch = ids.slice(start * BASE_ORDERS_PER_CHECK, start * BASE_ORDERS_PER_CHECK + BASE_ORDERS_PER_CHECK);
      try {
        await runWithApiQuota(
          db,
          baseQuotaScope(accountId),
          async (grant) => {
            const token = await getValidAccessToken(db, tenantId, sites.base!.adapter, accountId);
            const states = new Map<string, MarketplaceOrderState>();
            for (const id of batch) {
              if (!grant.canCall() || !canFetch()) break;
              states.set(id, await sites.base!.adapter.getOrderCancelState(token, id));
            }
            add(await applyOrderStates(db, tenantId, "base", states));
          },
          { share: 1, minCalls: 2 },
        );
      } catch (err) {
        console.error("base order cancellation check", (err as Error).message);
      }
    }
  }
  return total;
}
