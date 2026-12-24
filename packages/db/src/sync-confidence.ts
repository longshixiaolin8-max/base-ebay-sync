import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { EBAY_ACCOUNT_SWITCHED_ACTION } from "./ebay-account-switch.js";
import { auditLog, channelListings, inventoryEvents, syncErrors } from "./schema.js";

export interface SyncConfidence {
  channel: string;
  /** 0-100. 100 when there's no recent activity to judge either way (never starts a
   *  brand-new channel out at 0 for lack of evidence). */
  score: number;
  windowHours: number;
  successCount: number;
  failureCount: number;
  outOfOrderEventCount: number;
  totalEventCount: number;
}

/**
 * Scores how trustworthy a channel's recent sync activity has been, from two real signals
 * already recorded elsewhere in this platform — never a guessed/invented metric:
 *
 *  - error rate: sync_errors rows for this channel vs. channel_listings rows that synced
 *    successfully, both in the trailing window.
 *  - reversal rate: the fraction of this channel's inventory_events (see applyBaseStockReport
 *    / applySale) that were rejected as out-of-order rather than applied.
 *
 * The two are averaged into one 0-100 score. Used to gate new eBay publishes when eBay's
 * own sync pipeline currently looks unreliable — see ebay-sync-worker's publish() preflight.
 */
/** The counts the score is computed from -- aggregated in SQL by computeSyncConfidence. */
export interface SyncConfidenceCounts {
  /** channel_listings rows of this channel synced in the window. */
  successCount: number;
  /** Distinct failing products among the channel's genuine API errors in the window (a row
   *  with no product counts on its own). */
  failureCount: number;
  /** inventory_events in the window, excluding "nothing changed" reports. */
  totalEventCount: number;
  /** Of those, the ones rejected as out of order. */
  outOfOrderEventCount: number;
}

/**
 * Averages only the components that actually have samples this window -- a component with
 * zero samples means "no evidence either way", not "clean", so it must not dilute a bad
 * score from the component that does have evidence. All-empty is the only case that
 * legitimately defaults to 100 (nothing has gone wrong because nothing has run).
 */
export function scoreSyncConfidence(c: SyncConfidenceCounts): number {
  const totalAttempts = c.successCount + c.failureCount;
  const components: number[] = [];
  if (totalAttempts > 0) components.push(Math.round((100 * c.successCount) / totalAttempts));
  if (c.totalEventCount > 0) components.push(Math.round((100 * (c.totalEventCount - c.outOfOrderEventCount)) / c.totalEventCount));
  return components.length === 0 ? 100 : Math.round(components.reduce((a, b) => a + b, 0) / components.length);
}

/**
 * Postgres twin of rate-control.ts's API_ERROR_STATUS_PATTERN (/API error (\d{3}):/): only
 * rows shaped like the adapters' own "<Channel> API error <status>:" format are genuine
 * evidence of that channel's API health.
 */
const API_ERROR_STATUS_SQL_PATTERN = "API error [0-9]{3}:";

/**
 * Counts are aggregated in SQL (three indexed range scans, migration 0030) rather than
 * loading every row of the window into memory: ebay-sync-worker runs this before every
 * publish, and loading a busy tenant's whole day of synced listings per publish made
 * publishing slow down as the catalog grew (147 -> 92 publishes/s from 1,000 to 10,000
 * products in the pipeline E2E).
 */
export async function computeSyncConfidence(
  db: Database,
  tenantId: string,
  channel: string,
  windowHours = 24,
): Promise<SyncConfidence> {
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  // Confirmed live (Sept 2026): ai-generate-worker tags Bedrock/OpenAI quota errors with
  // channel:"ebay" too (since they block that channel's own listing), and an unfiltered count
  // let a same-day AI-provider outage alone crash this score to 0 and pause every new eBay
  // publish -- for a reason that says nothing about eBay's own API actually being unreliable.
  // Hence the API-error pattern filter.
  //
  // Confirmed live (Oct 2026): a single SKU stuck on one persistent, externally-caused error
  // (e.g. eBay requiring additional seller registration) gets retried many times, producing
  // many sync_errors rows for that one product within the window. Counting raw rows let that
  // one stuck listing alone crash the score to 0 and block every *other* product's publish
  // too. Hence counting distinct failing products; a row with no productId (e.g. an
  // OAuth/connection-level error) isn't tied to any one listing, so it counts on its own.
  //
  // Confirmed live (Dec 2026): moving from eBay's Sandbox to the real eBay, the six polls made
  // between changing the keys and reconnecting failed with 401, which would have paused every
  // new eBay listing for a day. Errors from before the switch say nothing about the account
  // connected now, so they are left out.
  const [failures] = await db
    .select({
      count: sql<number>`count(distinct coalesce('product:' || ${syncErrors.productId}::text, 'row:' || ${syncErrors.id}::text))::int`,
    })
    .from(syncErrors)
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.channel, channel),
        gte(syncErrors.createdAt, since),
        sql`${syncErrors.errorMessage} ~ ${API_ERROR_STATUS_SQL_PATTERN}`,
        channel === "ebay"
          ? sql`NOT EXISTS (SELECT 1 FROM ${auditLog} WHERE ${auditLog.tenantId} = ${tenantId} AND ${auditLog.action} = ${EBAY_ACCOUNT_SWITCHED_ACTION} AND ${auditLog.createdAt} > ${syncErrors.createdAt})`
          : undefined,
      ),
    );

  const [successes] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, channel), gte(channelListings.lastSyncedAt, since)));

  // A report equal to the current watermark just means "nothing changed since last poll" --
  // an ordinary, frequent outcome, not evidence of a sync problem. Only a genuine reversal
  // (skippedReason "out_of_order", strictly older than the watermark) counts against the score.
  const [events] = await db
    .select({
      total: sql<number>`count(*)::int`,
      outOfOrder: sql<number>`count(*) filter (where not ${inventoryEvents.applied})::int`,
    })
    .from(inventoryEvents)
    .where(
      and(
        eq(inventoryEvents.tenantId, tenantId),
        eq(inventoryEvents.channel, channel),
        gte(inventoryEvents.createdAt, since),
        sql`${inventoryEvents.skippedReason} is distinct from 'unchanged'`,
      ),
    );

  const counts: SyncConfidenceCounts = {
    successCount: successes?.count ?? 0,
    failureCount: failures?.count ?? 0,
    totalEventCount: events?.total ?? 0,
    outOfOrderEventCount: events?.outOfOrder ?? 0,
  };
  return { channel, score: scoreSyncConfidence(counts), windowHours, ...counts };
}
