import { createHash } from "node:crypto";
import { mergeSaleLines, type ChannelAdapter, type SaleEvent } from "@ai-ec/core";
import { findHandledSaleOrderIds, readJobCursor, saveJobCursor, type Database } from "@ai-ec/db";
import { runWithApiQuota } from "./api-quota.js";
import { enqueueTogether } from "./queue.js";
import { getValidAccessToken, listConnectedAccountIds } from "./secrets.js";
import { openUnreadOrders, saveUnreadOrders } from "./unread-orders.js";

/**
 * Polls a single channel for orders placed since `since` and forwards every product
 * sold in them as a "sale happened" event onto the inventory sync queue. Shared between the scheduled
 * sales-poller (broad lookback, all channels) and event-triggered pollers (narrow lookback,
 * a single channel reacting to a near-real-time signal like an eBay webhook) so both paths
 * dedupe and enqueue sales identically.
 */
export interface PollChannelSalesOptions {
  /** Asked before each per-order call (BASE order details); false leaves the remaining
   *  orders for the next run. */
  canFetchMore?: () => boolean;
  /** API quota counter scope of a connected account (runWithApiQuota), or null for none.
   *  Sales may use the whole quota (share 1): background work stops at its share, so the
   *  rest is always left for detecting sales. A spent quota skips the account until the
   *  window resets. */
  quotaScope?: (accountId: string) => string | null;
  /**
   * Remembers per account when its orders were last looked at in full, and looks back to then
   * (at most `maxMs`) when that is further than `since`. Without it, orders placed while a
   * channel was failing, left alone (isChannelIsolated) or logged out for longer than the
   * usual few minutes were never seen: no order in the list, and the item still for sale on
   * the other site.
   */
  catchUp?: { marginMs: number; maxMs: number; now?: Date };
}

/** The account id is hashed: these rows outlive the connection, and must not identify anyone. */
const accountHash = (accountId: string): string => createHash("sha256").update(accountId).digest("hex").slice(0, 16);
const seenCursor = (tenantId: string, channel: string, accountId: string): string => `sales-seen:${tenantId}:${channel}:${accountHash(accountId)}`;

/**
 * Sales already handled -- recorded as an order or waiting as an inventory_sync job -- are
 * neither fetched again (BASE: one detail call per order) nor enqueued again. The lookback
 * window overlaps between runs on purpose, so before this every sale was enqueued once per
 * run inside it (up to 5 times), and each copy held an inventory-sync slot.
 *
 * Returns whether every listed order was looked at; false when canFetchMore stopped it.
 */
export async function pollChannelSales(
  tenantId: string,
  adapter: ChannelAdapter,
  since: Date,
  db: Database,
  queueUrl: string,
  options: PollChannelSalesOptions = {},
): Promise<{ complete: boolean }> {
  let complete = true;
  const canFetchMore = options.canFetchMore
    ? () => {
        const ok = options.canFetchMore!();
        if (!ok) complete = false;
        return ok;
      }
    : undefined;
  const knownOrderIds = (ids: string[]) => findHandledSaleOrderIds(db, tenantId, adapter.channel, ids);

  const accountIds = await listConnectedAccountIds(db, tenantId, adapter.channel);
  for (const accountId of accountIds) {
    if (canFetchMore && !canFetchMore()) break;
    const { catchUp } = options;
    const pollStartedAt = catchUp?.now ?? new Date();
    const cursor = seenCursor(tenantId, adapter.channel, accountId);
    const lastSeen = catchUp ? Date.parse((await readJobCursor(db, cursor)) ?? "") : NaN;
    const from =
      catchUp && !Number.isNaN(lastSeen)
        ? new Date(Math.min(since.getTime(), Math.max(lastSeen - catchUp.marginMs, pollStartedAt.getTime() - catchUp.maxMs)))
        : since;
    // False once anything was left for a later run, the shop's quota included.
    let sawAll = true;
    const pollAccount = async (canCall?: () => boolean): Promise<void> => {
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const canFetch = canCall
        ? () => {
            // Out of quota: the rest waits for the window to reset (not "incomplete",
            // which would only re-run this account at once and be refused again).
            if (!canCall()) return (sawAll = false);
            return canFetchMore ? canFetchMore() : true;
          }
        : canFetchMore;
      // Only BASE is asked for each order by itself, and so can fail on one.
      const before = adapter.channel === "base" ? await openUnreadOrders(db, tenantId, accountHash(accountId), pollStartedAt) : null;
      const failed: string[] = [];
      const read: string[] = [];
      let stoppedBy: Error | null = null;
      const sales = await adapter.listRecentSales(accessToken, from, {
        knownOrderIds,
        canFetchMore: canFetch,
        ...(before && {
          unread: { known: before.all, again: before.now, onFailed: (id) => void failed.push(id), onRead: (id) => void read.push(id), onStopped: (err) => void (stoppedBy = err) },
        }),
      });
      // Channels whose list call already carries line items ignore knownOrderIds: filter here.
      const handled = await knownOrderIds([...new Set(sales.map((s) => s.externalOrderId))]);
      await enqueueSales(queueUrl, tenantId, sales.filter((s) => !handled.has(s.externalOrderId)));
      // After the sales are safe, and before the poll counts as a full look.
      if (before) await saveUnreadOrders(db, tenantId, accountHash(accountId), before, failed, read);
      if (stoppedBy) throw stoppedBy;
    };
    const scope = options.quotaScope?.(accountId) ?? null;
    if (scope) {
      const run = await runWithApiQuota(db, scope, (grant) => pollAccount(() => grant.remaining() > 0), { share: 1, minCalls: 2 });
      if (!run.ran) sawAll = false;
    } else {
      await pollAccount();
    }
    if (catchUp && complete && sawAll) await saveJobCursor(db, cursor, pollStartedAt.toISOString());
  }
  return { complete };
}

/** How many sales go into one write. An order larger than this still goes in whole. */
const SALES_PER_WRITE = 200;

/**
 * An order counts as handled as soon as one of its products is queued (findHandledSaleOrderIds),
 * so its products are queued together: written one by one, a failure between two of them left the
 * rest out for good.
 */
async function enqueueSales(queueUrl: string, tenantId: string, sales: SaleEvent[]): Promise<void> {
  const byOrder = new Map<string, SaleEvent[]>();
  for (const sale of mergeSaleLines(sales)) byOrder.set(sale.externalOrderId, [...(byOrder.get(sale.externalOrderId) ?? []), sale]);
  const write = (batch: SaleEvent[]) => enqueueTogether(queueUrl, batch.map((sale) => ({ type: "sale_detected", tenantId, sale })));
  let batch: SaleEvent[] = [];
  for (const order of byOrder.values()) {
    if (batch.length > 0 && batch.length + order.length > SALES_PER_WRITE) {
      await write(batch);
      batch = [];
    }
    batch.push(...order);
  }
  if (batch.length > 0) await write(batch);
}
