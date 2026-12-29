import { failsForAll, otherChannels, stableSlot, type ChannelAdapter, type ChannelType } from "@ai-ec/core";
import { calculateChannelAvailableQuantity, channelListings, inventoryMaster, listWorkerEligibleTenants, productMaster } from "@ai-ec/db";
import {
  baseQuotaScope,
  getDb,
  getValidAccessToken,
  hasSubrequestBudget,
  listConnectedAccountIds,
  loadImplementedChannelAdapters,
  recordRepeatedSyncError,
  refreshEbayBuyerShipping,
  resolveProductSyncErrors,
  resolveRecoveredSyncErrors,
  runResumableJob,
  runWithApiQuota,
} from "@ai-ec/lambda-shared";
import { and, asc, eq, gt, inArray, isNotNull, type SQL } from "drizzle-orm";
import { CHECK_FAILED, openCheckFailures } from "./check-failures.js";
import { markListingEnded } from "./ended-listing.js";
import { closeHold, reportHold, standingHolds } from "./listing-hold.js";
import { checkPrice, closePriceChange, toldPrices, type ToldPrices } from "./price-change.js";
import { closeMismatch, type OpenMismatches, openMismatches, reportMismatch } from "./stock-mismatch.js";

type Db = ReturnType<typeof getDb>;
type Adapters = Partial<Record<ChannelType, ChannelAdapter>>;

/**
 * Scheduled reconciliation job (every 6 hours): compares each published channel listing's
 * live quantity against the central inventory_master. Drift is surfaced as a sync_errors
 * row (errorCode "inventory_drift", see stock-mismatch.ts) for a human to review in the admin dashboard — it is
 * intentionally NOT auto-corrected, since silently overwriting either side could itself
 * cause a double-sell if the drift's root cause is a bug rather than an expected delay.
 *
 * Cost (V14.2). This used to read every listing's live quantity with one call each, all in
 * one invocation: BASE's quantity through its product detail, so N BASE calls per shop, and
 * past ~45 listings in total the invocation ran out of Workers Free's 50 fetches and the
 * rest were never checked. Now:
 * - BASE is read 100 products per call from its list (ceil(N / 100) calls per shop), under
 *   the shop's background API quota share;
 * - other channels are read per listing, in listing-id order;
 * - listings are joined with their stock and product in one query per page, not two
 *   queries per listing;
 * - the work is cut to the invocation's fetch budget: the handler returns `next`
 *   (tenant | channel | position) and is called again, and a round that does not finish in
 *   one tick resumes at the next tick (runResumableJob).
 */
export async function handler(opts: { after?: string } = {}): Promise<{ next?: string }> {
  const db = getDb();
  return runResumableJob(db, "inventory-diff-check", opts.after, (after) => checkAll(db, after));
}

async function checkAll(db: Db, after: string | undefined): Promise<{ next?: string }> {
  const resume = parseDiffCheckCursor(after);
  const tenants = [...(await listWorkerEligibleTenants(db))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const adapters = await loadImplementedChannelAdapters();

  for (const tenant of tenants) {
    if (resume && tenant.id < resume.tenantId) continue;
    const start = resume && tenant.id === resume.tenantId ? resume : undefined;
    if (!hasSubrequestBudget(MIN_FETCHES_TO_START)) {
      return { next: formatDiffCheckCursor({ tenantId: tenant.id, channel: start?.channel ?? CHANNEL_ORDER[0]!, position: start?.position ?? "" }) };
    }
    const stopped = await checkTenant(db, tenant.id, adapters, start, currentRound(new Date()));
    if (stopped) return { next: formatDiffCheckCursor({ tenantId: tenant.id, ...stopped }) };
  }
  return {};
}

/**
 * Rounds a day (one every 6 hours). BASE stock is cheap to read (100 per call) and is read
 * every round; a per-listing channel is read for each listing once a day, in the round its
 * listing id hashes to -- a quarter of the listings per round. Its own stock is set by this
 * platform on every change (inventory-sync, ebay-sync), so this check is a safety net, not
 * the sync path.
 */
export const ROUNDS_PER_DAY = 4;

export function currentRound(now: Date): number {
  return Math.floor(now.getTime() / (6 * 3_600_000)) % ROUNDS_PER_DAY;
}

/** Token refresh + one read: the least that makes progress. */
const MIN_FETCHES_TO_START = 2;
/** Listings read from the database per query on the per-listing path. */
export const ITEM_PAGE = 50;
const CHANNEL_ORDER: ChannelType[] = ["base", ...otherChannels("base")];

export interface DiffCheckCursor {
  tenantId: string;
  channel: ChannelType;
  /** BASE: list offset. Other channels: the last listing id checked. "" = from the start. */
  position: string;
}

export function formatDiffCheckCursor(c: DiffCheckCursor): string {
  return `${c.tenantId}|${c.channel}|${c.position}`;
}

export function parseDiffCheckCursor(raw: string | undefined): DiffCheckCursor | undefined {
  if (!raw) return undefined;
  const [tenantId, channel, position = ""] = raw.split("|");
  if (!tenantId || !CHANNEL_ORDER.includes(channel as ChannelType)) return undefined;
  return { tenantId, channel: channel as ChannelType, position };
}

type Stopped = { channel: ChannelType; position: string } | undefined;

/**
 * Checks one tenant's published listings, channel by channel, from `start`. Returns where it
 * stopped when the invocation's fetch budget ran out, or undefined when done. `round` limits
 * per-listing channels to that round's share of listings; null checks them all.
 */
export async function checkTenant(
  db: Db,
  tenantId: string,
  adapters: Adapters,
  start?: { channel: ChannelType; position: string },
  round: number | null = null,
): Promise<Stopped> {
  const first = start ? Math.max(0, CHANNEL_ORDER.indexOf(start.channel)) : 0;
  for (let i = first; i < CHANNEL_ORDER.length; i++) {
    const channel = CHANNEL_ORDER[i]!;
    const adapter = adapters[channel];
    if (!adapter) continue;
    const position = i === first && start ? start.position : "";
    try {
      const [accountId] = await listConnectedAccountIds(db, tenantId, channel);
      if (!accountId) continue;
      const stoppedAt =
        channel === "base"
          ? await checkBaseByList(db, tenantId, adapter, accountId, position)
          : await checkByListing(db, tenantId, channel, adapter, accountId, position, round);
      if (stoppedAt !== undefined) return { channel, position: stoppedAt };
      await resolveRecoveredSyncErrors(db, { tenantId, channel, errorCode: CHECK_FAILED });
    } catch (err) {
      await recordRepeatedSyncError(db, {
        tenantId,
        channel,
        productId: null,
        errorCode: CHECK_FAILED,
        errorMessage: (err as Error).message,
      });
    }
  }
  return undefined;
}

/** BASE: 100 products per list call. A shop whose quota share is spent waits for the next round. */
async function checkBaseByList(db: Db, tenantId: string, adapter: ChannelAdapter, accountId: string, position: string): Promise<string | undefined> {
  const run = await runWithApiQuota(
    db,
    baseQuotaScope(accountId),
    async (grant) => {
      if (!hasSubrequestBudget(MIN_FETCHES_TO_START)) return position;
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      let offset = Number(position) || 0;
      let cursor: string | undefined = offset > 0 ? String(offset) : undefined;
      const open = await openMismatches(db, tenantId, "base");
      do {
        if (grant.remaining() < 1) return undefined;
        if (!hasSubrequestBudget(1)) return String(offset);
        const { items, nextCursor } = await adapter.listProducts(accessToken, { cursor });
        const live = new Map(items.map((item) => [item.externalId, item]));
        if (live.size > 0) {
          const rows = await loadListings(db, tenantId, "base", inArray(channelListings.externalId, [...live.keys()]), live.size * 2);
          for (const row of rows) {
            const item = live.get(row.externalId!);
            // Changed on BASE since the import last read it: the import brings it in, nothing is wrong.
            if (!item || (row.sourceChannel === "base" && row.lastBaseSeq && item.updatedAt > row.lastBaseSeq)) continue;
            await compare(db, tenantId, row, item.quantity, open);
          }
        }
        cursor = nextCursor;
        offset = nextCursor ? Number(nextCursor) : offset;
      } while (cursor);
      return undefined;
    },
    { minCalls: MIN_FETCHES_TO_START },
  );
  return run.ran ? run.value : undefined;
}

/** Other channels: one call per listing, in listing-id order, resumable at the last id checked. */
async function checkByListing(
  db: Db,
  tenantId: string,
  channel: ChannelType,
  adapter: ChannelAdapter,
  accountId: string,
  position: string,
  round: number | null,
): Promise<string | undefined> {
  if (!hasSubrequestBudget(MIN_FETCHES_TO_START)) return position;
  const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
  if (channel === "ebay" && position === "" && hasSubrequestBudget(2)) await refreshEbayBuyerShipping(db, tenantId, adapter, accessToken);
  const held = adapter.getListingState ? await standingHolds(db, tenantId) : new Set<string>();
  const told: ToldPrices = adapter.getListingState ? await toldPrices(db, tenantId) : new Map();
  const open = await openMismatches(db, tenantId, channel);
  const failing = await openCheckFailures(db, tenantId, channel);
  const answered = async (productId: string) => {
    if (failing.delete(productId)) await resolveProductSyncErrors(db, { tenantId, productId, channel, errorCodes: [CHECK_FAILED] });
  };
  let afterId = position;
  for (;;) {
    const rows = await loadListings(db, tenantId, channel, afterId ? gt(channelListings.id, afterId) : undefined, ITEM_PAGE);
    for (const row of rows) {
      if (round !== null && stableSlot(row.listingId, ROUNDS_PER_DAY) !== round) {
        afterId = row.listingId;
        continue;
      }
      // A listing the channel can end by itself is asked about first; not a sold-out one,
      // whose listing ending is no news. One that has ended has no live stock to compare.
      const asks = adapter.getListingState !== undefined && row.quantity > 0;
      if (!hasSubrequestBudget(asks ? 2 : 1)) return afterId;
      try {
        const { state, priceUsdCents } = asks ? await adapter.getListingState!(accessToken, row.externalId!) : { state: "live" as const, priceUsdCents: null };
        if (state === "on_hold" && !held.has(row.productId)) await reportHold(db, tenantId, row.productId);
        if (state !== "on_hold" && state !== "unknown" && asks && held.has(row.productId)) await closeHold(db, tenantId, row.productId);
        if (state === "ended_by_seller" || state === "ended_by_ebay") {
          await markListingEnded(db, tenantId, { listingId: row.listingId, productId: row.productId, externalId: row.externalId! }, state);
          if (told.has(row.productId)) await closePriceChange(db, tenantId, row.productId);
          await answered(row.productId);
          afterId = row.listingId;
          continue;
        }
        await checkPrice(db, tenantId, row, priceUsdCents, told);
        await compare(db, tenantId, row, await adapter.getInventory(accessToken, row.externalId!), open);
        await answered(row.productId);
      } catch (err) {
        // Signed out, or no calls left: said once for the shop, not once per listing.
        if (failsForAll(err)) throw err;
        await recordRepeatedSyncError(db, {
          tenantId,
          channel,
          productId: row.productId,
          errorCode: CHECK_FAILED,
          errorMessage: (err as Error).message,
        });
      }
      afterId = row.listingId;
    }
    if (rows.length < ITEM_PAGE) return undefined;
  }
}

interface ListingRow {
  listingId: string;
  productId: string;
  channel: string;
  externalId: string | null;
  quantity: number;
  safetyStockBuffer: number;
  sourceChannel: string;
  pausedReason: string | null;
  lastBaseSeq: Date | null;
}

async function loadListings(db: Db, tenantId: string, channel: ChannelType, filter: SQL | undefined, limit: number): Promise<ListingRow[]> {
  return db
    .select({
      listingId: channelListings.id,
      productId: channelListings.productId,
      channel: channelListings.channel,
      externalId: channelListings.externalId,
      quantity: inventoryMaster.quantity,
      safetyStockBuffer: inventoryMaster.safetyStockBuffer,
      sourceChannel: productMaster.sourceChannel,
      pausedReason: channelListings.pausedReason,
      lastBaseSeq: inventoryMaster.lastBaseSeq,
    })
    .from(channelListings)
    .innerJoin(inventoryMaster, eq(inventoryMaster.productId, channelListings.productId))
    .innerJoin(productMaster, eq(productMaster.id, channelListings.productId))
    .where(
      and(
        eq(channelListings.tenantId, tenantId),
        eq(channelListings.channel, channel),
        eq(channelListings.status, "published"),
        isNotNull(channelListings.externalId),
        filter,
      ),
    )
    .orderBy(asc(channelListings.id))
    .limit(limit);
}

async function compare(db: Db, tenantId: string, row: ListingRow, liveQuantity: number | null, open: OpenMismatches): Promise<void> {
  if (liveQuantity === null) return;
  // eBay (or any secondary channel) deliberately publishes central quantity minus the
  // safety stock buffer, not the raw central quantity -- comparing liveQuantity straight
  // against master.quantity flagged every buffered secondary-channel listing as drifted
  // even when it was exactly the intended, correctly-synced value. The source channel
  // itself has no buffer withheld (calculateChannelAvailableQuantity returns the true
  // quantity unbuffered when channel === sourceChannel), matching what
  // ebay-sync-worker/inventory-sync-worker actually push to each channel.
  // V15: a listing paused by the profit guard is intentionally held at quantity 0.
  const expectedQuantity = row.pausedReason
    ? 0
    : calculateChannelAvailableQuantity(row.quantity, row.safetyStockBuffer, row.channel, row.sourceChannel);
  if (liveQuantity === expectedQuantity) return closeMismatch(db, open, row.productId);
  await reportMismatch(db, open, {
    tenantId,
    channel: row.channel,
    productId: row.productId,
    errorMessage: `${row.channel} reports quantity=${liveQuantity} but expected ${expectedQuantity} (central=${row.quantity}, buffer=${row.safetyStockBuffer})`,
    payload: {
      liveQuantity,
      expectedQuantity,
      centralQuantity: row.quantity,
      safetyStockBuffer: row.safetyStockBuffer,
      sourceChannel: row.sourceChannel,
      channel: row.channel,
      externalId: row.externalId,
    },
  });
}
