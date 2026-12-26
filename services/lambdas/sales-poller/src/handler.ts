import { BaseAdapter } from "@ai-ec/adapter-base";
import { isChannelIsolated, listWorkerEligibleTenants } from "@ai-ec/db";
import {
  type CancelCheckSites,
  cancelCheckDue,
  checkOrderCancellations,
  baseQuotaScope,
  createEbayAdapter,
  emitChannelIsolatedMetric,
  getAppCredentials,
  listConnectedAccountIds,
  getDb,
  getQueueUrls,
  hasSubrequestBudget,
  pollChannelSales,
  recordAuditLog,
  recordSyncError,
  resolveRecoveredSyncErrors,
  type EbayAppCredentials,
} from "@ai-ec/lambda-shared";

// EventBridge rate() expressions can't go below 1 minute, so that's the schedule
// (SalesPollerSchedule in infra/lib/lambda-stack.ts) and the real polling interval.
//
// This function used to loop 3-4 times per invocation (sleeping ~15s between passes) to
// approximate a sub-minute effective interval without new infra. Confirmed live: Lambda
// bills for wall-clock time including those sleeps, so each invocation ran ~45-50s instead
// of the few seconds a single pass takes -- about a 10x cost multiplier for cutting the
// worst-case "item sells on one channel, other channel's stock not yet zeroed" window from
// ~60s to ~15s, which blew through the AWS Lambda free tier's 400,000 GB-second/month
// allowance in the first week of the month (SalesPoller alone was 97% of all Lambda usage).
// A single pass per invocation, relying on the 1-minute EventBridge schedule alone for
// cadence, is the right tradeoff: double-sell risk within a <75s window is already rare
// regardless of 15s vs 60s granularity, and the cost difference is not.
/**
 * Poll interval per plan, in minutes. Paid plans are polled every minute. The Free plan is
 * polled every 5 minutes, each Free tenant at its own minute (staggerMinute), so the load
 * is spread evenly: Free tenants cost a fifth of the poll requests of paid ones
 * (docs/commerce-os/CAPACITY-WORKERS.md, "sales-poller").
 */
export function pollIntervalMinutes(plan: string): number {
  return plan === "free" ? 5 : 1;
}

/** Lookback = interval + this margin, so consecutive polls overlap: an order BASE or eBay
 *  lists a little late is still seen. 1 + 4 = the 5 minutes paid tenants always had. */
export const LOOKBACK_MARGIN_MS = 4 * 60 * 1000;

/**
 * After a gap (the site was down, the login had expired), orders are looked up from the last
 * full look on, a week at most: older ones the seller has long dealt with on the site itself.
 */
const CATCH_UP = { marginMs: LOOKBACK_MARGIN_MS, maxMs: 7 * 24 * 60 * 60 * 1000 };

/** Stable 0..n-1 offset of a tenant within its interval (FNV-1a over the id). */
export function staggerMinute(tenantId: string, interval: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < tenantId.length; i++) {
    h ^= tenantId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % interval;
}

export function isPollDue(tenantId: string, plan: string, minuteIndex: number): boolean {
  const interval = pollIntervalMinutes(plan);
  return interval === 1 || minuteIndex % interval === staggerMinute(tenantId, interval);
}

/**
 * The tick's tenant order: sorted by id, starting at a different tenant each minute. If a
 * tick cannot poll every due tenant (its continuations run out), the ones it misses are
 * not always the same: each tenant is first in turn.
 */
export function rotateForMinute<T>(sorted: T[], minuteIndex: number): T[] {
  if (sorted.length === 0) return sorted;
  const start = minuteIndex % sorted.length;
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/** Two channels x (token refresh + list call): what one tenant needs to start. */
const MIN_FETCHES_TO_START_TENANT = 4;

/** Continuation cursor: the tick's minute (so a follow-up call judges "due" for the same
 *  minute even after the clock moved on) and the tenant to resume at. */
export function formatSalesPollCursor(minuteIndex: number, tenantId: string): string {
  return `${minuteIndex}|${tenantId}`;
}

export function parseSalesPollCursor(raw: string | undefined): { minuteIndex: number; tenantId: string } | undefined {
  if (!raw) return undefined;
  const [minute, tenantId] = raw.split("|");
  const minuteIndex = Number(minute);
  if (!tenantId || !Number.isInteger(minuteIndex) || minuteIndex < 0) return undefined;
  return { minuteIndex, tenantId };
}

/**
 * Scheduled poller: asks each connected channel for orders placed recently and forwards
 * every new line item as a "sale happened" event onto the inventory sync queue. The lookback
 * window intentionally overlaps between runs; sales already recorded or queued are skipped
 * (pollChannelSales), and inventory-sync-worker dedupes on (channel, orderId, sku) anyway.
 *
 * Neither channel offers a real "item sold" push signal: BASE has no webhook feature at
 * all (confirmed against BASE's own help center), and eBay's Notification API has no
 * direct "item sold" topic (verified live via getTopics) -- the closest signal, LISTING,
 * needs a sell.listing[.read] scope this app's Sandbox keyset doesn't have access to yet
 * (ebay-webhook is built and deployed for when that scope becomes available, but is
 * currently dormant/unregistered). Until then, this poll is the practical substitute for
 * real-time sync on both channels.
 *
 * Fetches grow with tenants (about 2 per tenant and run, plus one per new BASE order), and
 * Workers Free allows 50 per invocation. When the budget runs out the handler returns
 * `next` and is called again in a new invocation (apps/admin/worker.ts); a tenant stopped
 * half-way is resumed, and its already-queued orders are not fetched again.
 */
export async function handler(opts: { after?: string } = {}): Promise<{ next?: string }> {
  const db = getDb();
  const queues = getQueueUrls();
  const resume = parseSalesPollCursor(opts.after);
  const minuteIndex = resume?.minuteIndex ?? Math.floor(Date.now() / 60_000);
  const sorted = [...(await listWorkerEligibleTenants(db))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tenants = rotateForMinute(sorted, minuteIndex);
  const resumeAt = resume ? tenants.findIndex((t) => t.id === resume.tenantId) : 0;

  for (const tenant of tenants.slice(Math.max(0, resumeAt))) {
    if (!isPollDue(tenant.id, tenant.plan, minuteIndex)) continue;
    if (!hasSubrequestBudget(MIN_FETCHES_TO_START_TENANT)) return { next: formatSalesPollCursor(minuteIndex, tenant.id) };

    const since = new Date(Date.now() - pollIntervalMinutes(tenant.plan) * 60_000 - LOOKBACK_MARGIN_MS);
    const canFetchMore = () => hasSubrequestBudget(1);
    let complete = true;

    if (await hasConnectedAccount(db, tenant.id, "base")) {
      await pollChannelIfHealthy(db, tenant.id, "base", async () => {
        const baseCreds = await getAppCredentials<{ clientId: string; clientSecret: string }>("base");
        const result = await pollChannelSales(tenant.id, new BaseAdapter(baseCreds), since, db, queues.inventorySync, {
          canFetchMore,
          catchUp: CATCH_UP,
          quotaScope: baseQuotaScope,
        });
        if (!result.complete) complete = false;
      });
    }

    if (await hasConnectedAccount(db, tenant.id, "ebay")) {
      await pollChannelIfHealthy(db, tenant.id, "ebay", async () => {
        const ebayCreds = await getAppCredentials<EbayAppCredentials>("ebay");
        const result = await pollChannelSales(tenant.id, createEbayAdapter(ebayCreds), since, db, queues.inventorySync, { canFetchMore, catchUp: CATCH_UP });
        if (!result.complete) complete = false;
      });
    }

    if (!complete) return { next: formatSalesPollCursor(minuteIndex, tenant.id) };

    // After a sale: every 15 minutes (each shop at its own minute), look up this shop's
    // unshipped orders again for cancellations on BASE or eBay. Skipped, not continued, when
    // the invocation's budget is short: the next check comes 15 minutes later.
    if (cancelCheckDue(tenant.id, minuteIndex) && hasSubrequestBudget(MIN_FETCHES_TO_START_TENANT)) {
      try {
        const sites: CancelCheckSites = {};
        if (await hasConnectedAccount(db, tenant.id, "base")) {
          sites.base = { adapter: new BaseAdapter(await getAppCredentials<{ clientId: string; clientSecret: string }>("base")) };
        }
        if (await hasConnectedAccount(db, tenant.id, "ebay")) {
          sites.ebay = { adapter: createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay")) };
        }
        await checkOrderCancellations(db, tenant.id, sites, () => hasSubrequestBudget(1));
      } catch (err) {
        console.error("order cancellation check", (err as Error).message);
      }
    }
  }
  return {};
}

/**
 * A tenant that has not connected a channel has no sales to poll there -- skip it before
 * anything else. Without this, every run read that channel's app credentials, and while
 * they were not configured yet (production on 2026-12-09) wrote one sync_errors row per
 * tenant and channel every minute: about 2,900 rows a day of noise in a database whose
 * size is the free tier's tightest limit, and false failures in the channel-isolation check.
 */
export async function hasConnectedAccount(db: ReturnType<typeof getDb>, tenantId: string, channel: "base" | "ebay"): Promise<boolean> {
  return (await listConnectedAccountIds(db, tenantId, channel)).length > 0;
}

/**
 * Item A of the third hardening round ("チャネル障害時の隔離モード -- eBay障害中は
 * eBayだけ自動隔離し、BASEは正常運用を継続"). Checks isChannelIsolated() before polling a
 * channel at all, and -- just as important -- never lets one channel's poll failure escape
 * uncaught. Confirmed live: previously an unhandled rejection here aborted the whole Lambda
 * invocation instead of being recorded per-channel, showing up only as an opaque top-level
 * "Invoke Error" that computeSyncConfidence/isChannelIsolated couldn't see at all (they only
 * read sync_errors) -- eBay's OAuth token expiring with no refresh token stored was doing
 * exactly this on every 1-minute cycle. BASE's poll happened to still run because it's
 * called first in handler() above, but that was incidental to call order, never a guarantee.
 */
export async function pollChannelIfHealthy(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  channel: "base" | "ebay",
  poll: () => Promise<void>,
): Promise<void> {
  const isolation = await isChannelIsolated(db, tenantId, channel);
  if (isolation.isolated) {
    emitChannelIsolatedMetric(channel);
    await recordAuditLog(db, {
      tenantId,
      actor: "system:sales-poller",
      action: "channel_isolated_skip",
      entityType: "channel",
      entityId: channel,
      after: { reasons: isolation.reasons },
    });
    return;
  }

  try {
    await poll();
  } catch (err) {
    await recordSyncError(db, {
      tenantId,
      channel,
      productId: null,
      errorCode: "sales_poll_failed",
      errorMessage: (err as Error).message,
    });
    return;
  }
  // This poll went through: earlier whole-poll failures (a timeout, a setting since fixed) are over.
  await resolveRecoveredSyncErrors(db, { tenantId, channel, errorCode: "sales_poll_failed" });
}
