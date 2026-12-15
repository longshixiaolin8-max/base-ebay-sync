import type { ChannelAdapter, SaleEvent } from "@ai-ec/core";
import { findHandledSaleOrderIds, type Database } from "@ai-ec/db";
import { runWithApiQuota } from "./api-quota.js";
import { enqueue } from "./queue.js";
import { getValidAccessToken, listConnectedAccountIds } from "./secrets.js";

/**
 * Polls a single channel for orders placed since `since` and forwards every line item
 * as a "sale happened" event onto the inventory sync queue. Shared between the scheduled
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
}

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
    const pollAccount = async (canCall?: () => boolean): Promise<void> => {
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const canFetch = canCall
        ? () => {
            // Out of quota: the rest waits for the window to reset (not "incomplete",
            // which would only re-run this account at once and be refused again).
            if (!canCall()) return false;
            return canFetchMore ? canFetchMore() : true;
          }
        : canFetchMore;
      const sales = await adapter.listRecentSales(accessToken, since, { knownOrderIds, canFetchMore: canFetch });
      // Channels whose list call already carries line items ignore knownOrderIds: filter here.
      const handled = await knownOrderIds([...new Set(sales.map((s) => s.externalOrderId))]);
      for (const sale of sales) {
        if (handled.has(sale.externalOrderId)) continue;
        await enqueueSale(queueUrl, tenantId, sale);
      }
    };
    const scope = options.quotaScope?.(accountId) ?? null;
    if (scope) {
      await runWithApiQuota(db, scope, (grant) => pollAccount(() => grant.remaining() > 0), { share: 1, minCalls: 2 });
    } else {
      await pollAccount();
    }
  }
  return { complete };
}

async function enqueueSale(queueUrl: string, tenantId: string, sale: SaleEvent): Promise<void> {
  // tenantId prefixed for the same reason buildIdempotencyKey requires it: channel-native
  // order/item ids are only unique within one tenant's own connected account, so two
  // independent tenants could otherwise collide on the same FIFO dedupe id.
  const dedupeId = `${tenantId}:${sale.channel}:${sale.externalOrderId}:${sale.externalProductId}`;
  await enqueue(queueUrl, { type: "sale_detected", tenantId, sale }, dedupeId);
}
