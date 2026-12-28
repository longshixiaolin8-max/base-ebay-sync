/**
 * After a sale: orders cancelled or sent on BASE or eBay. Neither site tells this service (no
 * webhook), so open orders are looked up again every 15 minutes per shop:
 * - BASE (docs.thebase.in/api/orders/detail): the order's dispatch_status "cancelled", or an
 *   order item's status "cancelled" (part of the order).
 * - eBay (Fulfillment getOrders, up to 50 orderIds a call): cancelStatus.cancelledDate set
 *   means cancelled; a cancelState other than NONE_REQUESTED without it means the buyer asked
 *   to cancel and the seller must accept or decline on eBay.
 * An order the seller marked as sent there becomes SHIPPED here (decision 154), without a mail
 * to the buyer: the site told them.
 * A cancelled order becomes CANCELLED here, which offers "在庫を戻す" (order-restock) and puts
 * it on the home's やること. Stock is never put back on its own: only the seller knows the
 * item is really in hand.
 */
import { channelListings, orders, productMaster, syncErrors, transitionOrderStatus, auditLog, type Database } from "@ai-ec/db";
import { and, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { ebayLineItems, failsForAll, type ChannelAdapter } from "@ai-ec/core";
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
export const ORDER_SHIPPED_ACTION = "order_shipped_on_marketplace";
export const ORDER_REFUNDED_ACTION = "order_refunded_on_marketplace";

export interface MarketplaceOrderState {
  /** The whole order is cancelled. */
  cancelled: boolean;
  /** eBay: the buyer asked to cancel, not decided yet. */
  requested?: boolean;
  /** BASE: items cancelled out of an order that is not cancelled as a whole (BASE item ids). */
  cancelledItemIds?: string[];
  /** BASE: the whole order was sent, and when. */
  shipped?: boolean;
  shippedAt?: Date;
  /** Items sent out of an order: BASE item ids, or eBay line item ids. */
  shippedItemIds?: string[];
  /** eBay: what it takes off for each line item, in US cents (absent while not known). */
  feeUsdCentsByItem?: Record<string, number>;
  /** eBay: what the seller gave back on each line item so far, in US cents (absent when nothing). */
  refundUsdCentsByItem?: Record<string, number>;
}

export interface OrderCheckCounts {
  cancelled: number;
  requested: number;
  shipped: number;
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

/** An eBay order sent this lately is still looked up for its fees, when they are not known yet. */
export const EBAY_FEE_MAX_AGE_DAYS = 14;

/**
 * eBay orders already sent whose fees eBay has not told us: sent within minutes of the sale, before
 * the first check. A profit the seller confirmed without them stays as confirmed.
 */
export async function sentOrderIdsWithoutFee(db: Database, tenantId: string, limit: number): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: orders.externalOrderId, placedAt: orders.placedAt })
    .from(orders)
    .where(
      and(
        eq(orders.tenantId, tenantId),
        eq(orders.channel, "ebay"),
        inArray(orders.status, ["SHIPPED", "DELIVERED"]),
        isNull(orders.ebayFeeUsdCents),
        isNull(orders.profitFinalizedAt),
        isNotNull(orders.ebayLineItemId),
        gte(orders.placedAt, new Date(Date.now() - EBAY_FEE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000)),
      ),
    )
    .orderBy(sql`${orders.placedAt} DESC`)
    .limit(limit);
  return [...new Set(rows.map((r) => r.id))];
}

/** An eBay order sent this lately is looked up for money given back: returns and claims take weeks. */
export const EBAY_REFUND_MAX_AGE_DAYS = 90;
/** Looked at in turn, one call a check: every order at least each 2 hours up to 400 of them. */
const REFUND_TURNS = 8;

/** The sent eBay orders whose turn it is to be looked up for a refund (`turn`: counts the checks). */
export async function sentOrderIdsForRefund(db: Database, tenantId: string, turn: number): Promise<string[]> {
  const rows = await db
    .select({ id: orders.externalOrderId, placedAt: sql<string>`max(${orders.placedAt})` })
    .from(orders)
    .where(
      and(
        eq(orders.tenantId, tenantId),
        eq(orders.channel, "ebay"),
        inArray(orders.status, ["SHIPPED", "DELIVERED", "RETURN_REQUESTED", "RETURNED", "REFUNDED"]),
        isNotNull(orders.ebayLineItemId),
        gte(orders.placedAt, new Date(Date.now() - EBAY_REFUND_MAX_AGE_DAYS * 24 * 60 * 60 * 1000)),
      ),
    )
    .groupBy(orders.externalOrderId)
    .orderBy(sql`max(${orders.placedAt}) DESC`, orders.externalOrderId);
  const turns = Math.max(REFUND_TURNS, Math.ceil(rows.length / EBAY_ORDER_IDS_PER_CALL));
  const from = (turn % turns) * EBAY_ORDER_IDS_PER_CALL;
  return rows.slice(from, from + EBAY_ORDER_IDS_PER_CALL).map((r) => r.id);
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
 * is decided. What was sent there becomes SHIPPED. Orders already shipped or closed are left alone,
 * but for the fees eBay takes, which are filled in once where nobody entered any, and for money
 * given back to the buyer, which comes off the profit. The state of a refunded order is not changed:
 * whether the item comes back is not known from it.
 */
export async function applyOrderStates(
  db: Database,
  tenantId: string,
  channel: "base" | "ebay",
  states: ReadonlyMap<string, MarketplaceOrderState>,
): Promise<OrderCheckCounts> {
  let cancelled = 0;
  let requested = 0;
  let shipped = 0;
  for (const [externalOrderId, state] of states) {
    const rows = await db
      .select({ id: orders.id, productId: orders.productId, status: orders.status, lineItemId: orders.ebayLineItemId, fee: orders.ebayFeeUsdCents, returned: orders.returnAmountUsdCents, sku: productMaster.sku })
      .from(orders)
      .innerJoin(productMaster, eq(productMaster.id, orders.productId))
      .where(and(eq(orders.tenantId, tenantId), eq(orders.channel, channel), eq(orders.externalOrderId, externalOrderId)));
    const open = rows.filter((r) => (OPEN_ORDER_STATUSES as readonly string[]).includes(r.status));

    // eBay's line items of a row: two when its product was on two lines of the order (sale-lines).
    const linesOf = (r: (typeof rows)[number]) => (r.lineItemId ? ebayLineItems(r.lineItemId, 1).map((l) => l.lineItemId) : []);
    // The site's own ids of each open row's items: eBay's line items, or BASE's item.
    let itemsOf = (r: (typeof open)[number]): string[] => linesOf(r);
    if (channel === "base" && open.length > 0 && (state.cancelledItemIds?.length || state.shippedItemIds?.length)) {
      const listed = await db
        .select({ productId: channelListings.productId, externalId: channelListings.externalId })
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "base"), inArray(channelListings.productId, open.map((r) => r.productId))));
      itemsOf = (r) => {
        const item = listed.find((l) => l.productId === r.productId)?.externalId ?? (r.sku.startsWith("base-") ? r.sku.slice(5) : null);
        return item === null ? [] : [item];
      };
    }
    const among = (ids: string[] | undefined) => (r: (typeof open)[number]) => {
      const items = itemsOf(r);
      return items.length > 0 && items.every((item) => (ids ?? []).includes(item));
    };
    const hit = state.cancelled ? open : open.filter(among(state.cancelledItemIds));
    const sent = open.filter((r) => !hit.includes(r) && (state.shipped || among(state.shippedItemIds)(r)));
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
    for (const row of sent) {
      await transitionOrderStatus(db, tenantId, row.id, "SHIPPED", { shippedOnMarketplace: { at: state.shippedAt } });
      await db.insert(auditLog).values({
        tenantId,
        actor: `system:${channel}`,
        action: ORDER_SHIPPED_ACTION,
        entityType: "order",
        entityId: row.id,
        after: { externalOrderId, productId: row.productId },
      });
      shipped++;
    }
    for (const row of state.cancelled ? [] : rows) {
      const fees = linesOf(row).map((line) => state.feeUsdCentsByItem?.[line]);
      // The fee of one line alone would look like the whole fee.
      if (fees.length === 0 || fees.includes(undefined) || row.fee !== null || row.status === "CANCELLED") continue;
      const fee = fees.reduce<number>((sum, f) => sum + (f ?? 0), 0);
      await db
        .update(orders)
        .set({ ebayFeeUsdCents: fee, updatedAt: new Date() })
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, row.id), isNull(orders.ebayFeeUsdCents), isNull(orders.profitFinalizedAt)));
    }
    for (const row of rows) {
      const refund = linesOf(row).reduce((sum, line) => sum + (state.refundUsdCentsByItem?.[line] ?? 0), 0);
      // Refunds only add up: a larger amount entered here was given back some other way too.
      if (refund <= (row.returned ?? 0) || row.status === "CANCELLED" || hit.includes(row)) continue;
      const changed = await db
        .update(orders)
        // A profit confirmed before the refund is no longer right.
        .set({ returnAmountUsdCents: refund, profitFinalizedAt: null, finalizedNetProfitUsdCents: null, updatedAt: new Date() })
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, row.id), sql`coalesce(${orders.returnAmountUsdCents}, 0) < ${refund}`))
        .returning({ id: orders.id });
      if (changed.length === 0) continue;
      await db.insert(auditLog).values({
        tenantId,
        actor: `system:${channel}`,
        action: ORDER_REFUNDED_ACTION,
        entityType: "order",
        entityId: row.id,
        before: { returnAmountUsdCents: row.returned },
        after: { externalOrderId, productId: row.productId, returnAmountUsdCents: refund },
      });
    }
    const waiting = open.filter((r) => !hit.includes(r) && !sent.includes(r));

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
    if (state.requested && waiting.length > 0) {
      if (openRequest.length === 0) {
        // No channel: a buyer's request is not a failure of the eBay connection, so it must
        // not count toward isolating eBay (isChannelIsolated reads errors per channel).
        await recordSyncError(db, {
          tenantId,
          channel: null,
          productId: waiting[0]!.productId,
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
  return { cancelled, requested, shipped };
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
): Promise<OrderCheckCounts> {
  const total: OrderCheckCounts = { cancelled: 0, requested: 0, shipped: 0 };
  const add = (r: OrderCheckCounts) => {
    total.cancelled += r.cancelled;
    total.requested += r.requested;
    total.shipped += r.shipped;
  };
  // One order at a time: one that cannot be recorded must not hold back the others' cancellations.
  const apply = async (channel: "base" | "ebay", states: ReadonlyMap<string, MarketplaceOrderState>) => {
    for (const state of states) {
      try {
        add(await applyOrderStates(db, tenantId, channel, new Map([state])));
      } catch (err) {
        console.error(`${channel} order state not recorded`, (err as Error).message);
      }
    }
  };

  if (sites.ebay) {
    const most = EBAY_ORDER_IDS_PER_CALL * 2;
    const open = await openOrderIds(db, tenantId, "ebay", most);
    const turn = Math.floor(Date.now() / (CANCEL_CHECK_INTERVAL_MINUTES * 60_000));
    const sent = open.length < most ? [...(await sentOrderIdsWithoutFee(db, tenantId, most)), ...(await sentOrderIdsForRefund(db, tenantId, turn))] : [];
    const ids = [...new Set([...open, ...sent])].slice(0, most + EBAY_ORDER_IDS_PER_CALL);
    const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
    if (ids.length > 0 && accountId && canFetch()) {
      try {
        const token = await getValidAccessToken(db, tenantId, sites.ebay.adapter, accountId);
        for (let i = 0; i < ids.length && canFetch(); i += EBAY_ORDER_IDS_PER_CALL) {
          await apply("ebay", await sites.ebay.adapter.getOrderCancelStates(token, ids.slice(i, i + EBAY_ORDER_IDS_PER_CALL)));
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
            for (const id of batch) {
              if (!grant.canCall() || !canFetch()) break;
              try {
                await apply("base", new Map([[id, await sites.base!.adapter.getOrderCancelState(token, id)]]));
              } catch (err) {
                if (failsForAll(err)) throw err;
                console.error("base order cancellation check: one order", (err as Error).message);
              }
            }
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
