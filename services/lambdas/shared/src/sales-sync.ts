import { createHash } from "node:crypto";
import type { ChannelAdapter, SaleEvent } from "@ai-ec/core";
import { findHandledSaleOrderIds, readJobCursor, saveJobCursor, type Database } from "@ai-ec/db";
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
  /**
   * Remembers per account when its orders were last looked at in full, and looks back to then
   * (at most `maxMs`) when that is further than `since`. Without it, orders placed while a
   * channel was failing, left alone (isChannelIsolated) or logged out for longer than the
   * usual few minutes were never seen: no order in the list, and the item still for sale on
   * the other site.
   */
  catchUp?: { marginMs: number; maxMs: number; now?: Date };
}

/** The account id is hashed: this row outlives the connection, and must not identify anyone. */
function seenCursor(tenantId: string, channel: string, accountId: string): string {
  return `sales-seen:${tenantId}:${channel}:${createHash("sha256").update(accountId).digest("hex").slice(0, 16)}`;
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
      const sales = await adapter.listRecentSales(accessToken, from, { knownOrderIds, canFetchMore: canFetch });
      // Channels whose list call already carries line items ignore knownOrderIds: filter here.
      const handled = await knownOrderIds([...new Set(sales.map((s) => s.externalOrderId))]);
      for (const sale of sales) {
        if (handled.has(sale.externalOrderId)) continue;
        await enqueueSale(queueUrl, tenantId, sale);
      }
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

async function enqueueSale(queueUrl: string, tenantId: string, sale: SaleEvent): Promise<void> {
  // tenantId prefixed for the same reason buildIdempotencyKey requires it: channel-native
  // order/item ids are only unique within one tenant's own connected account, so two
  // independent tenants could otherwise collide on the same FIFO dedupe id.
  const dedupeId = `${tenantId}:${sale.channel}:${sale.externalOrderId}:${sale.externalProductId}`;
  await enqueue(queueUrl, { type: "sale_detected", tenantId, sale }, dedupeId);
}
