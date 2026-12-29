import { BASE_API_QUOTA, buildIdempotencyKey, otherChannels, quotaErrorKind, withIdempotency, type ChannelAdapter, type ChannelType, type SaleEvent } from "@ai-ec/core";
import {
  addApiUsage,
  applySaleWithOutbox,
  calculateChannelAvailableQuantity,
  channelListings,
  closeJobErrors,
  closeOrderRecordErrors,
  inventoryMaster,
  isChannelIsolated,
  isLeftOutBaseProduct,
  markApiQuotaSpent,
  productMaster,
  syncJobs,
  upsertOrderReceived,
  writeSoldElsewhereToBase,
  type ApplySaleWithOutboxResult,
} from "@ai-ec/db";
import {
  alertDoubleSale,
  baseQuotaScope,
  claimJobs,
  completeJob,
  deferJob,
  failJob,
  getDb,
  getIdempotencyStore,
  getValidAccessToken,
  hasSubrequestBudget,
  listConnectedAccountIds,
  loadImplementedChannelAdapters,
  recordAuditLog,
  recordSitePause,
  recordSyncError,
} from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

interface SaleDetectedMessage {
  type: "sale_detected";
  tenantId: string;
  sale: SaleEvent;
}

/** The seller pressed 「もう一度試す」 on a stock notice (admin-api's retry-job.ts). */
interface StockNoticeMessage {
  type: "channel_inventory_push";
  tenantId: string;
  jobId?: string;
}

/** Where a stock notice comes from: the sale itself, or the record kept of it. */
interface NoticeSource {
  soldOn: ChannelType;
  externalOrderId: string;
  soldOut: boolean;
  /** The seller asked for it: never dropped in silence. */
  asked?: boolean;
}

/**
 * Sales handled per run. The old SQS source delivered one at a time; the per-minute run here
 * then capped inventory sync at 1,440 sales a day for all tenants together, and a burst of k
 * sales took k minutes to reach the other channels -- the window in which the same item can
 * sell twice. Now one run drains up to MAX_SALES_PER_RUN, one claim at a time (so ordering
 * and the fair share between tenants are unchanged), while the subrequest budget and the
 * time limit allow (docs/commerce-os/CAPACITY-WORKERS.md, "inventory-sync").
 */
export const MAX_SALES_PER_RUN = 20;
/** Worst case per sale: 2 other channels x (token refresh + stock push + one retry). */
export const FETCHES_PER_SALE = 6;
/** Stop claiming after this long, well inside the next tick. */
export const RUN_TIME_LIMIT_MS = 25_000;

/**
 * Marks a failure that already happened *inside* dispatchPhaseB, which has already recorded
 * its own sync_error (with a jobId the admin retry UI can act on) and updated the sync_jobs
 * row before rethrowing to get this SQS message retried. Rethrown so the handler's own
 * batchItemFailures bookkeeping still applies, but distinctly named so the outer catch (see
 * handler() below) doesn't record a second, jobId-less duplicate of the same error --
 * mirrors how IdempotencyInProgressError is already special-cased there.
 */
class PhaseBDispatchError extends Error {
  constructor(cause: Error) {
    super(cause.message);
    this.name = "PhaseBDispatchError";
  }
}

/** The sale's stock went out, but its order is not on record yet: the job comes back for it. */
class OrderRecordError extends Error {
  constructor(cause: Error) {
    super(cause.message);
    this.name = "OrderRecordError";
  }
}

/**
 * Wait before trying to record the order again: 1, 4, 16, then 64 minutes, so that a database
 * outage of an hour does not lose it. The stock is not waiting for this.
 */
export function orderRetrySeconds(attempts: number): number {
  return 60 * 4 ** Math.min(attempts, 3);
}

/** How long a sale waits before looking again whether the other site answers. */
export const PAUSED_RECHECK_MS = 5 * 60_000;

/**
 * The other site is failing or refusing our login, so it is left alone for a while
 * (isChannelIsolated). The sale still has to reach it: the job waits, spending no attempt.
 * It used to count as done here, and the item stayed for sale there.
 */
export class ChannelPausedError extends Error {
  constructor(channel: ChannelType, reasons: string[]) {
    super(`${channel} is paused (${reasons.join("; ")}); this sale's stock is sent when it answers again`);
    this.name = "ChannelPausedError";
  }
}

export async function handler(): Promise<{ processed: number; failed: number }> {
  const db = getDb();

  const adapters = await loadImplementedChannelAdapters();
  const startedAt = Date.now();

  let processed = 0;
  let failed = 0;
  let waiting = 0;

  while (processed + failed + waiting < MAX_SALES_PER_RUN && hasSubrequestBudget(FETCHES_PER_SALE) && Date.now() - startedAt < RUN_TIME_LIMIT_MS) {
    const [job] = await claimJobs<SaleDetectedMessage | StockNoticeMessage>("inventory_sync", 1);
    if (!job) break;
    const message = job.payload;
    if (message.type === "channel_inventory_push") {
      const result = await sendNoticeAgain(db, adapters, job.id, message);
      if (result === "sent") processed++;
      else if (result === "waiting") waiting++;
      else failed++;
      continue;
    }
    const { tenantId } = message;
    const sale = reviveSale(message.sale);
    const idempotencyStore = getIdempotencyStore(tenantId);

    try {
      // Scoping this lookup by tenantId (not just channel+externalId) is load-bearing, not
      // defense-in-depth: BASE/eBay item ids are only unique within one seller's own account,
      // so without tenantId here a second tenant's sale could resolve to -- and decrement --
      // the wrong tenant's inventory.
      // An eBay listing made without a SKU gives no product id at all: it matches nothing.
      const [listing] = sale.externalProductId
        ? await db
            .select()
            .from(channelListings)
            .where(
              and(
                eq(channelListings.tenantId, tenantId),
                eq(channelListings.channel, sale.channel),
                eq(channelListings.externalId, sale.externalProductId),
              ),
            )
            .limit(1)
        : [];
      if (!listing) {
        if (await letUnknownSaleGo(db, tenantId, sale, job)) processed++;
        else waiting++;
        continue;
      }

      // Phase A: the inventory decrement, its ledger entry, and (atomically
      // with the decrement, inside applySaleWithOutbox's own transaction) an outbox row
      // recording that the other channel still needs its quantity pushed. withIdempotency
      // wraps ONLY this -- it runs at most once per real sale event, full stop, regardless of
      // whether Phase B below ever succeeds. This is the actual fix for the double-decrement
      // bug: previously Phase B's own failure (a flaky external API call) made the *whole*
      // guarded closure throw, which made withIdempotency mark the key "failed" -- and a
      // failed key is exactly the one status this store's tryClaim will re-claim on the next
      // SQS redelivery, replaying the decrement a second time for the same real-world sale.
      const key = buildIdempotencyKey(tenantId, ["sale", sale.channel, sale.externalOrderId, sale.externalProductId]);
      const phaseA = await withIdempotency(idempotencyStore, key, () => runPhaseA(db, tenantId, listing.productId, sale));

      // Outside withIdempotency too (decision 151): inside it, an order that could not be
      // recorded was never tried again, because the finished Phase A was replayed instead.
      const orderError = await recordOrder(db, tenantId, listing.productId, sale);

      // Phase B: dispatch the outbox row, if any. Deliberately outside withIdempotency --
      // this must be free to run again on every redelivery (its own failure here never
      // re-triggers Phase A above, cached or not) until it succeeds. Naturally idempotent:
      // it recomputes the live quantity fresh each time rather than trusting a value computed
      // back whenever Phase A actually ran, so pushing the same already-correct number to
      // BASE/eBay twice is harmless.
      await dispatchPhaseB(db, tenantId, adapters, listing.productId, sale, phaseA);
      if (orderError) throw new OrderRecordError(orderError);
      await completeJob(db, job.id);
      if (job.attempts > 0) await closeRecovered(db, tenantId, job.id, "inventory_sync_failed");
      processed++;
    } catch (err) {
      const error = err as Error;
      if (error instanceof ChannelPausedError) {
        await deferJob(db, job.id, new Date(Date.now() + PAUSED_RECHECK_MS), error.message);
        waiting++;
        continue;
      }
      if (error instanceof OrderRecordError) {
        await failJob(db, job.id, error.message, orderRetrySeconds(job.attempts));
        failed++;
        continue;
      }
      if (error.name !== "IdempotencyInProgressError" && error.name !== "PhaseBDispatchError") {
        await recordSyncError(db, {
          tenantId,
          channel: sale.channel,
          productId: null,
          errorCode: "inventory_sync_failed",
          errorMessage: error.message,
          payload: { sale, jobId: job.id },
        });
      }
      await failJob(db, job.id, error.message);
      failed++;
    }
  }

  return { processed, failed };
}

/**
 * Sends one stock notice again (decision 157). The sale was counted when it came in, so only the
 * other site is told. This message used to be read as a sale: the missing sale stopped the whole
 * run, and with it every real sale waiting behind it, while the screen said it had been retried.
 */
async function sendNoticeAgain(
  db: ReturnType<typeof getDb>,
  adapters: Partial<Record<ChannelType, ChannelAdapter>>,
  queuedId: string,
  { tenantId, jobId }: StockNoticeMessage,
): Promise<"sent" | "waiting" | "failed"> {
  try {
    const [notice] = jobId
      ? await db
          .select()
          .from(syncJobs)
          .where(and(eq(syncJobs.id, jobId), eq(syncJobs.tenantId, tenantId), eq(syncJobs.type, "channel_inventory_push")))
          .limit(1)
      : [];
    const { soldChannel, otherChannel, soldOut } = (notice?.payload ?? {}) as { soldChannel?: ChannelType; otherChannel?: ChannelType; soldOut?: boolean };
    if (notice?.productId && soldChannel && otherChannel) {
      // The order's number is kept only in the key (see applySaleWithOutbox).
      const externalOrderId = notice.idempotencyKey.slice(`channel_inventory_push:${soldChannel}:`.length, -`:${notice.productId}:${otherChannel}`.length);
      await dispatchToChannel(db, tenantId, adapters, notice.productId, { soldOn: soldChannel, externalOrderId, soldOut: soldOut === true, asked: true }, otherChannel, notice.id);
    } else {
      console.error(`inventory-sync-worker: no stock notice to send again for queued job ${queuedId}`);
    }
    await completeJob(db, queuedId);
    return "sent";
  } catch (err) {
    const { message } = err as Error;
    if (err instanceof ChannelPausedError) {
      await deferJob(db, queuedId, new Date(Date.now() + PAUSED_RECHECK_MS), message);
      return "waiting";
    }
    await failJob(db, queuedId, message);
    return "failed";
  }
}

/** A new BASE product is read in every 15 minutes: the retries have to outlast that. */
const UNKNOWN_PRODUCT_RETRY_SECONDS: Partial<Record<ChannelType, number>> = { base: 5 * 60 };

/**
 * A sale of something this service does not have (decision 153). There is no stock here to
 * lower, so it is not a failure. It used to be recorded as one, five times a sale, telling the
 * seller that the item might sell twice. Returns false while the product may still turn up: one
 * just added to BASE, or an eBay listing whose id is being saved at this moment.
 */
async function letUnknownSaleGo(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  sale: SaleEvent,
  job: { id: string; attempts: number; maxAttempts: number },
): Promise<boolean> {
  const leftOut = sale.channel === "base" && (await isLeftOutBaseProduct(db, tenantId, sale.externalProductId));
  if (!leftOut && job.attempts + 1 < job.maxAttempts) {
    await failJob(db, job.id, "this sale's product is not in this service (yet)", UNKNOWN_PRODUCT_RETRY_SECONDS[sale.channel] ?? 60);
    return false;
  }
  if (sale.channel !== "base") {
    // Worth knowing: the same item may still be for sale on BASE, and nothing here will lower it.
    const order = `eBay の注文 ${sale.externalOrderId}`;
    await recordSyncError(db, {
      tenantId,
      channel: sale.channel,
      productId: null,
      errorCode: "ebay_sale_not_linked",
      errorMessage: `売れた商品: ${sale.title ? `${sale.title}(${order})` : order}`,
      payload: { externalOrderId: sale.externalOrderId, externalProductId: sale.externalProductId ?? null },
    });
  }
  await completeJob(db, job.id);
  return true;
}

/**
 * A queued sale comes back from the jobs table's JSON payload with its dates as ISO strings.
 * Found by the V14.2 load test: passed on as-is, the database driver rejected them
 * ("value.toISOString is not a function"), so every queued sale failed -- the stock was never
 * decremented, and the other channel never zeroed -- since the queue moved to Postgres (#63).
 */
export function reviveSale(sale: SaleEvent): SaleEvent {
  const occurredAt = sale.occurredAt instanceof Date ? sale.occurredAt : new Date(sale.occurredAt as unknown as string);
  return { ...sale, occurredAt };
}

/**
 * Phase A -- see handler()'s own comment on why withIdempotency wraps exactly this and
 * nothing more: the stock is taken once per real sale.
 */
export async function runPhaseA(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  productId: string,
  sale: SaleEvent,
): Promise<ApplySaleWithOutboxResult> {
  return applySaleWithOutbox(db, tenantId, productId, sale.quantitySold, {
    channel: sale.channel,
    sequenceAt: sale.occurredAt,
    externalEventId: sale.externalOrderId,
    otherChannels: otherChannels(sale.channel),
  });
}

/**
 * Puts the sale in the seller's order list. Safe to run on every delivery of the same sale
 * (one row per site, order and product). A failure never holds back the stock: it is recorded
 * and returned, and the caller has the job run again once the other sites have been told.
 */
async function recordOrder(db: ReturnType<typeof getDb>, tenantId: string, productId: string, sale: SaleEvent): Promise<Error | null> {
  // A price the site did not give stays null rather than guessed. Recorded even when the stock
  // was already 0: the buyer really paid, so it belongs in the list whatever the stock showed.
  try {
    const [productForOrder] = await db.select().from(productMaster).where(eq(productMaster.id, productId)).limit(1);
    await upsertOrderReceived(db, {
      tenantId,
      productId,
      channel: sale.channel,
      externalOrderId: sale.externalOrderId,
      quantity: sale.quantitySold,
      placedAt: sale.occurredAt,
      costJpy: productForOrder?.costJpy ?? null,
      salePriceJpy: sale.salePriceJpy ?? null,
      salePriceUsdCents: sale.salePriceUsdCents ?? null,
      ebayLineItemId: sale.externalLineItemId ?? null,
      buyerEmail: sale.buyerEmail ?? null,
      buyerName: sale.buyerName ?? null,
      shipToCountryCode: sale.shipToCountryCode ?? null,
    });
  } catch (err) {
    await recordSyncError(db, {
      tenantId,
      channel: sale.channel,
      productId,
      errorCode: "order_record_failed",
      errorMessage: (err as Error).message,
      payload: { externalOrderId: sale.externalOrderId },
    });
    return err as Error;
  }
  // The order is in the list; a leftover notice is not worth running the sale again.
  await closeOrderRecordErrors(db, { tenantId, channel: sale.channel, externalOrderId: sale.externalOrderId, productId }).catch((err) =>
    console.error("order record errors", (err as Error).message),
  );
  return null;
}

/**
 * Phase B: dispatch every outbox row applySaleWithOutbox left behind (one per other channel
 * with a published listing) by actually pushing the freshly-reduced quantity to that channel.
 * Dispatches each channel's job independently -- one channel's failure (a flaky external API
 * call) must never block another channel's successful push, so every job in the list is
 * attempted before this function decides whether to throw. Re-throws (via PhaseBDispatchError)
 * only if at least one channel's dispatch failed, to get this SQS message retried; a retry
 * naturally skips whichever channels already succeeded, since dispatchToChannel re-reads each
 * job's own status first and skips an already-"completed" one.
 */
/**
 * withIdempotency's own store never reclaims a "completed" record just because its TTL
 * elapsed (see createDbIdempotencyStore's own tryClaim doc comment) -- a sale processed by
 * the pre-N-channel-fan-out code this file used to have, any time before this change
 * deployed, stays cached under its sale key forever. If that exact message is redelivered
 * after deploy (SQS's at-least-once delivery makes this a real, expected case -- not
 * hypothetical, see this file's own existing redelivery tests), withIdempotency replays that
 * OLD cached result verbatim: `{sale, outboxJobId}`, not today's `{sale, outboxJobs}`. Phase
 * A's decrement already happened and must never be re-run -- that is the entire point of
 * withIdempotency -- so this only reshapes the cached result for Phase B, never touches
 * Phase A. The legacy row's own `payload.otherChannel` field (unchanged by this migration,
 * see applySaleWithOutbox's insert) is how the one pre-migration target channel is recovered.
 */
async function resolveOutboxJobs(
  db: ReturnType<typeof getDb>,
  phaseA: ApplySaleWithOutboxResult,
): Promise<{ channel: ChannelType; jobId: string }[]> {
  if (Array.isArray(phaseA.outboxJobs)) return phaseA.outboxJobs;

  const legacy = phaseA as unknown as { outboxJobId?: string | null };
  if (!legacy.outboxJobId) return [];
  const [job] = await db.select().from(syncJobs).where(eq(syncJobs.id, legacy.outboxJobId)).limit(1);
  const otherChannel = (job?.payload as { otherChannel?: ChannelType } | undefined)?.otherChannel;
  if (!job || !otherChannel) return [];
  return [{ channel: otherChannel, jobId: legacy.outboxJobId }];
}

export async function dispatchPhaseB(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  adapters: Partial<Record<ChannelType, ChannelAdapter>>,
  productId: string,
  sale: SaleEvent,
  phaseA: ApplySaleWithOutboxResult,
): Promise<void> {
  // A result kept from before `short` existed only says alreadyZero.
  const short = phaseA.sale.short ?? (phaseA.sale.alreadyZero ? sale.quantitySold : 0);
  if (short > 0) {
    // A real, already-paid order this product can't (fully) fulfill: another sale took the stock
    // first. The one useful thing is that a human notices fast: the record (shown at the top of
    // the home page's to-do list) and an email, once per order and product.
    await alertDoubleSale(db, {
      tenantId,
      productId,
      channel: sale.channel,
      externalOrderId: sale.externalOrderId,
      quantitySold: sale.quantitySold,
      short,
      occurredAt: sale.occurredAt,
    });
  }
  // Nothing was taken, so nothing is left to lower: every other channel already reads 0.
  if (phaseA.sale.alreadyZero) return;

  const outboxJobs = await resolveOutboxJobs(db, phaseA);
  if (outboxJobs.length === 0) return; // no other channel published — nothing to dispatch

  let firstError: Error | null = null;
  let paused: ChannelPausedError | null = null;
  for (const { channel: otherChannel, jobId } of outboxJobs) {
    try {
      await dispatchToChannel(
        db,
        tenantId,
        adapters,
        productId,
        { soldOn: sale.channel, externalOrderId: sale.externalOrderId, soldOut: phaseA.sale.soldOut },
        otherChannel,
        jobId,
      );
    } catch (err) {
      // Keep going -- a 2nd/3rd channel's push must still be attempted even if an earlier
      // one in this same loop just failed. Each dispatchToChannel call has already recorded
      // its own sync_error and marked its own job "failed" before this catch runs.
      if (err instanceof ChannelPausedError) paused ??= err;
      else firstError ??= err as Error;
    }
  }
  if (firstError) throw new PhaseBDispatchError(firstError);
  if (paused) throw paused;
}

async function dispatchToChannel(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  adapters: Partial<Record<ChannelType, ChannelAdapter>>,
  productId: string,
  source: NoticeSource,
  otherChannel: ChannelType,
  outboxJobId: string,
): Promise<void> {
  const [job] = await db.select().from(syncJobs).where(eq(syncJobs.id, outboxJobId)).limit(1);
  if (!job || job.status === "completed") return; // already dispatched by a concurrent/earlier attempt

  const [otherListing] = await db
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, otherChannel)))
    .limit(1);
  if (otherListing?.status !== "published" || !otherListing.externalId) {
    // Not for sale there any more: nothing to lower, so the notice must not stay "waiting".
    await db.update(syncJobs).set({ status: "completed", updatedAt: new Date() }).where(eq(syncJobs.id, job.id));
    if (job.attempts > 0) await closeRecovered(db, tenantId, job.id, "channel_inventory_push_failed");
    return;
  }

  try {
    // Item A of the third hardening round ("チャネル障害時の隔離モード"). This is exactly
    // the scenario a plain "is an account connected?" check can't catch: eBay's
    // oauth_connections row can be present (accountId found) while its stored access token
    // is expired with no refresh token to fall back on -- confirmed live, that failure
    // happens down in getValidAccessToken below, past the connected-account check. Catching
    // it here instead, before spending an attempt on a call already known likely to fail
    // the same way, and treating it as a known, tracked condition rather than a fresh
    // failure to throw and retry-spam on.
    const isolation = await isChannelIsolated(db, tenantId, otherChannel);
    if (isolation.isolated) {
      await recordSitePause(db, {
        tenantId,
        actor: "system:inventory-sync-worker",
        action: "other_channel_isolated_skip",
        entityType: "product",
        entityId: productId,
        after: { isolatedChannel: otherChannel, reasons: isolation.reasons },
      });
      throw new ChannelPausedError(otherChannel, isolation.reasons);
    }

    const [accountId] = await listConnectedAccountIds(db, tenantId, otherChannel);
    if (!accountId) {
      if (source.soldOut || source.asked) {
        throw new Error(`Sold on ${source.soldOn} but no ${otherChannel} account is connected to tell it`);
      }
      // Not sold out — the other channel's own next scheduled/triggered sync will catch
      // this up once it's reconnected; nothing urgent enough to fail the whole sale event.
      return;
    }
    const adapter = adapters[otherChannel];
    if (!adapter) {
      // loadImplementedChannelAdapters() leaves out a channel whose app credentials aren't
      // configured. Reaching here means this tenant has that channel connected anyway, so
      // its stock can't be pushed: fail loudly so the job is retried and the error recorded.
      throw new Error(`No app credentials configured for "${otherChannel}" -- cannot push this sale's stock to it`);
    }
    const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);

    // Recomputed fresh, live, right before pushing -- never trusted from whenever Phase A
    // actually ran, since this call may be a retry happening well after that.
    let pushedQuantity: number | null;
    const relativeToBase = otherChannel === "base" && !otherListing.pausedReason;
    if (relativeToBase) {
      // BASE holds the stock: it is told "your number minus what sold elsewhere", read and
      // written under the inventory row's lock, and only then forgets those units (see
      // writeSoldElsewhereToBase). Nothing pending (another push already covered this sale)
      // writes nothing.
      const itemId = otherListing.externalId;
      const written = await writeSoldElsewhereToBase(db, tenantId, productId, {
        readBaseStock: async () => {
          const item = await pushStock(db, "base", accountId, () => adapter.getProduct(accessToken, itemId));
          return item ? { quantity: item.quantity, hasVariations: item.hasVariations } : null;
        },
        writeBaseStock: (quantity) => pushStock(db, "base", accountId, () => adapter.setInventory(accessToken, itemId, quantity)),
      });
      if (written.gone) {
        await db.update(syncJobs).set({ status: "completed", updatedAt: new Date() }).where(eq(syncJobs.id, job.id));
        if (job.attempts > 0) await closeRecovered(db, tenantId, job.id, "channel_inventory_push_failed");
        return;
      }
      pushedQuantity = written.written;
    } else if (otherListing.pausedReason) {
      // V15: a listing paused by the profit guard (selling would be a loss) is held at 0
      // until price-guard restores it -- never re-opened by an unrelated stock push.
      pushedQuantity = 0;
    } else {
      const [product] = await db.select().from(productMaster).where(eq(productMaster.id, productId)).limit(1);
      const [inventory] = await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)).limit(1);
      if (product && inventory) {
        // Also for a sale that sold the item out: it may have been restocked while this waited.
        pushedQuantity = calculateChannelAvailableQuantity(
          inventory.quantity,
          inventory.safetyStockBuffer,
          otherChannel,
          product.sourceChannel,
        );
      } else if (source.soldOut) {
        pushedQuantity = 0;
      } else {
        return; // nothing to push without both rows
      }
    }
    if (!relativeToBase && pushedQuantity !== null) {
      const quantity = pushedQuantity;
      await pushStock(db, otherChannel, accountId, () => adapter.setInventory(accessToken, otherListing.externalId!, quantity));
    }

    await db
      .update(channelListings)
      .set({ lastSyncedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, otherChannel)));
    await db.update(syncJobs).set({ status: "completed", updatedAt: new Date() }).where(eq(syncJobs.id, job.id));

    await recordAuditLog(db, {
      tenantId,
      actor: "system:inventory-sync-worker",
      action: source.soldOut && !pushedQuantity ? "inventory_zeroed_due_to_sale" : "inventory_immediate_sync_after_sale",
      entityType: "product",
      entityId: productId,
      after: { soldOnChannel: source.soldOn, orderId: source.externalOrderId, syncedChannel: otherChannel, pushedQuantity },
    });
  } catch (err) {
    if (err instanceof ChannelPausedError) throw err;
    const error = err as Error;
    await db
      .update(syncJobs)
      .set({ status: "failed", attempts: job.attempts + 1, updatedAt: new Date() })
      .where(eq(syncJobs.id, job.id));
    await recordSyncError(db, {
      tenantId,
      // The site that did not take the stock, not the one that sold: these errors decide which
      // site is left alone, and an eBay outage was pausing the check for BASE sales instead.
      channel: otherChannel,
      productId,
      jobId: job.id,
      errorCode: "channel_inventory_push_failed",
      errorMessage: error.message,
      payload: { externalOrderId: source.externalOrderId },
    });
    // Plain rethrow, not PhaseBDispatchError -- dispatchPhaseB's own loop (the only place that
    // needs to distinguish "a Phase B dispatch already recorded its own sync_error" from a
    // fresh Phase A failure) is what wraps this into PhaseBDispatchError, once, after every
    // other channel in the same sale has also had its own chance to dispatch.
    throw error;
  }
  if (job.attempts > 0) await closeRecovered(db, tenantId, job.id, "channel_inventory_push_failed");
}

/** It went through this time: the warning goes. A leftover warning is no reason to do the work again. */
async function closeRecovered(db: ReturnType<typeof getDb>, tenantId: string, jobId: string, errorCode: string): Promise<void> {
  await closeJobErrors(db, tenantId, jobId, errorCode).catch((err: unknown) => console.error("recovered errors", (err as Error).message));
}

/**
 * A stock push after a sale is never held back by the BASE quota (it prevents a double
 * sale), but it is counted, so background work sees the shop's real usage. A quota error
 * marks the window spent and fails the push as before: the job is retried later.
 */
export async function pushStock<T>(
  db: ReturnType<typeof getDb>,
  channel: ChannelType,
  accountId: string,
  push: () => Promise<T>,
): Promise<T> {
  if (channel !== "base") return push();
  const scope = baseQuotaScope(accountId);
  try {
    return await push();
  } catch (err) {
    const kind = quotaErrorKind((err as Error).message ?? "");
    if (kind) await markApiQuotaSpent(db, scope, kind, BASE_API_QUOTA);
    throw err;
  } finally {
    await addApiUsage(db, scope, 1);
  }
}
