import type { ChannelType } from "@ai-ec/core";
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { NotFoundError } from "./not-found.js";
import { channelListings, inventoryEvents, inventoryMaster, productMaster, syncJobs } from "./schema.js";

/** Structural subset of Database (mirrors @ai-ec/db's usage.ts Queryable, extended with
 *  update/insert) that a Drizzle transaction callback's `tx` handle also satisfies -- lets
 *  applySale run against either a plain Database or an in-flight transaction, since
 *  applySaleWithOutbox below calls it as the first write inside its own db.transaction(). */
export interface InventoryWriteDb {
  select: Database["select"];
  update: Database["update"];
  insert: Database["insert"];
}

export class ConcurrentInventoryUpdateError extends Error {
  constructor(productId: string) {
    super(`Exceeded retries updating inventory for product ${productId} (concurrent writers)`);
    this.name = "ConcurrentInventoryUpdateError";
  }
}

export interface ApplySaleResult {
  quantity: number;
  soldOut: boolean;
  /** True if the product was already sold out before this call — the other channel's
   *  "sold" event arrived second and this call is a no-op (this IS the double-sell guard). */
  alreadyZero: boolean;
  /** Units of this sale there was no stock for: 0 for an ordinary sale, for BASE, only units that sold elsewhere
   *  as well. Missing on a result kept (idempotency store) from before this was worked out. */
  short?: number;
}

/**
 * Applies a sale to the central inventory using optimistic concurrency control
 * (compare-and-swap on `version`). This is the mechanism that prevents double-selling:
 * whichever channel's "sold" event is processed first wins the race and drives quantity
 * to 0 / soldOut; the second arrival (from the other channel, or a duplicate delivery of
 * the same event) sees soldOut already true and returns alreadyZero without going
 * negative. Callers MUST also wrap this in packages/core's withIdempotency() guard keyed
 * on the channel's order id, since CAS alone doesn't dedupe the *same* sale processed twice.
 *
 * Every sale is also appended to inventory_events (for reconstructInventory()), and a sale
 * made anywhere but BASE bumps ebaySoldSinceBaseSync (sold elsewhere, not yet written to
 * BASE) so a BASE stock report does not put the unit back — see applyBaseStockReport and
 * writeSoldElsewhereToBase, which is the only place that lowers it again.
 */
export interface ApplySaleOptions {
  channel: ChannelType;
  sequenceAt?: Date;
  externalEventId?: string;
  maxRetries?: number;
}

export async function applySale(
  db: InventoryWriteDb,
  tenantId: string,
  productId: string,
  quantitySold: number,
  options: ApplySaleOptions,
): Promise<ApplySaleResult> {
  const { channel, sequenceAt = new Date(), externalEventId, maxRetries = 5 } = options;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const [current] = await db
      .select()
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .limit(1);

    if (!current) {
      throw new Error(`inventory_master row missing for product ${productId}`);
    }

    // A BASE sale at or before the last BASE stock report already applied is counted in that
    // report: BASE lowers its own stock when the order is placed and stamps the item's
    // `modified` with the same second, so product-fetch can read the post-sale stock before
    // sales-poller hands this sale over. Subtracting it again sold the unit twice (found by
    // the V14.2 load test: 3 of 26 sold items ended one short on both channels). Recorded,
    // not applied; the other channel is still told the current stock.
    if (channel === "base" && current.lastBaseSeq && sequenceAt.getTime() <= current.lastBaseSeq.getTime()) {
      const short = Math.min(quantitySold, await unitsMissingAtReport(db, tenantId, productId));
      await db.insert(inventoryEvents).values({
        tenantId,
        productId,
        channel,
        eventType: "sale",
        sequenceAt,
        quantityDelta: quantitySold,
        externalEventId: externalEventId ?? null,
        applied: false,
        skippedReason: COVERED_BY_REPORT,
        createdAt: new Date(),
      });
      return { quantity: current.quantity, soldOut: current.soldOut || current.quantity <= 0, alreadyZero: false, short };
    }

    // BASE sells only what BASE has: its order can lack stock only through units sold elsewhere.
    // Otherwise the shop put more in on BASE, and the next report brings the number here.
    const reallyShort = async (units: number) =>
      units <= 0 ? 0 : channel === "base" ? Math.min(units, await unitsSoldElsewhere(db, tenantId, productId, current.ebaySoldSinceBaseSync)) : units;

    if (current.soldOut || current.quantity <= 0) {
      return { quantity: 0, soldOut: true, alreadyZero: true, short: await reallyShort(quantitySold) };
    }

    const newQuantity = Math.max(0, current.quantity - quantitySold);
    const updated = await db
      .update(inventoryMaster)
      .set({
        quantity: newQuantity,
        soldOut: newQuantity === 0,
        version: current.version + 1,
        ebaySoldSinceBaseSync: channel !== "base" ? current.ebaySoldSinceBaseSync + quantitySold : current.ebaySoldSinceBaseSync,
        updatedAt: new Date(),
      })
      .where(and(eq(inventoryMaster.productId, productId), eq(inventoryMaster.version, current.version)))
      .returning();

    if (updated.length > 0) {
      await db.insert(inventoryEvents).values({
        tenantId,
        productId,
        channel,
        eventType: "sale",
        sequenceAt,
        quantityDelta: quantitySold,
        externalEventId: externalEventId ?? null,
        applied: true,
        createdAt: new Date(), // when it was applied, not when the transaction began
      });
      return { quantity: newQuantity, soldOut: newQuantity === 0, alreadyZero: false, short: await reallyShort(quantitySold - current.quantity) };
    }
    // version mismatch — another worker updated concurrently; loop and retry the CAS.
  }

  throw new ConcurrentInventoryUpdateError(productId);
}

const COVERED_BY_REPORT = "covered_by_stock_report";

const eventsOf = (tenantId: string, productId: string) => and(eq(inventoryEvents.tenantId, tenantId), eq(inventoryEvents.productId, productId));

async function lastReport(db: InventoryWriteDb, tenantId: string, productId: string) {
  const [report] = await db
    .select({ absolute: inventoryEvents.absoluteQuantity, consumed: inventoryEvents.ebaySoldConsumed, at: inventoryEvents.createdAt })
    .from(inventoryEvents)
    .where(and(eventsOf(tenantId, productId), eq(inventoryEvents.eventType, "base_stock_report"), eq(inventoryEvents.applied, true)))
    .orderBy(desc(inventoryEvents.createdAt))
    .limit(1);
  return report;
}

/** Units sold elsewhere that BASE may not have known of when it took an order: not told yet, or since its last report. */
async function unitsSoldElsewhere(db: InventoryWriteDb, tenantId: string, productId: string, notToldYet: number): Promise<number> {
  const report = await lastReport(db, tenantId, productId);
  const [since] = await db
    .select({ units: sql<number>`coalesce(sum(${inventoryEvents.quantityDelta}), 0)::int` })
    .from(inventoryEvents)
    .where(
      and(
        eventsOf(tenantId, productId),
        eq(inventoryEvents.eventType, "sale"),
        eq(inventoryEvents.applied, true),
        ne(inventoryEvents.channel, "base"),
        report ? gte(inventoryEvents.createdAt, report.at) : undefined,
      ),
    );
  return Math.max(notToldYet, (report?.consumed ?? 0) + (since?.units ?? 0));
}

/**
 * A BASE order counted in BASE's own report took no stock here, so nothing showed that its item
 * had sold on eBay as well. The report did: BASE had fewer left than eBay had sold. Those missing
 * units belong to the first BASE orders handled after it, each unit once.
 */
async function unitsMissingAtReport(db: InventoryWriteDb, tenantId: string, productId: string): Promise<number> {
  const mine = eventsOf(tenantId, productId);
  const report = await lastReport(db, tenantId, productId);
  const missing = (report?.consumed ?? 0) - (report?.absolute ?? 0);
  if (!report || missing <= 0) return 0;
  const [told] = await db
    .select({ units: sql<number>`coalesce(sum(${inventoryEvents.quantityDelta}), 0)::int` })
    .from(inventoryEvents)
    .where(and(mine, eq(inventoryEvents.skippedReason, COVERED_BY_REPORT), gte(inventoryEvents.createdAt, report.at)));
  return Math.max(0, missing - (told?.units ?? 0));
}

export interface ApplySaleWithOutboxResult {
  sale: ApplySaleResult;
  /** One entry per other channel that has a published listing needing its quantity pushed.
   *  Empty when there's nothing to sync (no other channel published, or this sale lost the
   *  double-sell race and alreadyZero is true) -- never partial: every published other
   *  channel gets its own outbox row in the same transaction as the decrement, or none do. */
  outboxJobs: { channel: ChannelType; jobId: string }[];
}

/**
 * Item #4 of the commercial-features hardening round ("在庫同期の二重減算をTransactional
 * Outboxで修正"). This is the ONLY place inventory-sync-worker calls applySale from --
 * previously it called applySale directly, then separately called the other channel's
 * setInventory() in the very same withIdempotency()-guarded closure. That meant a failure
 * in setInventory() (a flaky external API call) made the whole closure throw, which made
 * withIdempotency mark the key "failed" -- and a failed key is exactly the one status
 * createDbIdempotencyStore's tryClaim will re-claim on the next SQS redelivery, replaying
 * applySale a second time for the same real-world sale. Confirmed: this is a genuine,
 * reproducible double-decrement, not a hypothetical.
 *
 * The fix is a strict phase split:
 *  - Phase A (this function): the inventory decrement, its ledger entry, and -- atomically,
 *    in the same DB transaction, so this platform can never decrement without also
 *    durably remembering that the other channel still needs to hear about it -- an outbox
 *    row (sync_jobs) recording that intent. This is the only phase withIdempotency wraps,
 *    so it runs at MOST once per real sale event, full stop, regardless of what happens
 *    to the other channel afterward.
 *  - Phase B (the caller, outside withIdempotency): dispatches the outbox row by actually
 *    calling the other channel's setInventory(), recomputing the live quantity fresh
 *    rather than trusting a value computed back in Phase A. Retryable indefinitely (SQS
 *    redelivery naturally retries it) because it's naturally idempotent -- pushing the same
 *    already-correct quantity to BASE/eBay repeatedly is harmless, unlike re-running Phase A.
 *
 * sync_jobs' own (tenantId, idempotencyKey) unique constraint is a second, DB-level backstop
 * against ever inserting two outbox rows for the same sale, on top of withIdempotency's own
 * app-level guard -- belt and suspenders, not a substitute for it (see applySale's own
 * docstring on why CAS alone was never enough).
 *
 * N-channel fan-out (docs/adding-a-channel.md's "Step 4", resolved once a 3rd channel
 * existed): `otherChannels` is a list, not a single channel, and gets one outbox row per
 * published listing among them, each with the target channel folded into its own
 * idempotency key -- never one shared row that only the first channel inserted would win.
 */
export async function applySaleWithOutbox(
  db: Database,
  tenantId: string,
  productId: string,
  quantitySold: number,
  options: ApplySaleOptions & { otherChannels: ChannelType[] },
): Promise<ApplySaleWithOutboxResult> {
  return db.transaction(async (tx) => {
    const sale = await applySale(tx, tenantId, productId, quantitySold, options);

    // Moved into this same transaction (was a separate post-hoc update in the caller): the
    // "sold_out" status flag on the product must never be lost even if Phase B (dispatching
    // the outbox below) never runs at all -- e.g. no other channel is connected to push to.
    if (sale.soldOut) {
      await tx.update(productMaster).set({ status: "sold_out", updatedAt: new Date() }).where(eq(productMaster.id, productId));
    }

    if (sale.alreadyZero || options.otherChannels.length === 0) {
      return { sale, outboxJobs: [] };
    }

    const otherListings = await tx
      .select()
      .from(channelListings)
      .where(and(eq(channelListings.productId, productId), inArray(channelListings.channel, options.otherChannels)));
    const publishedOtherChannels = otherListings
      .filter((l) => l.status === "published" && l.externalId)
      .map((l) => l.channel as ChannelType);

    const outboxJobs: { channel: ChannelType; jobId: string }[] = [];
    for (const otherChannel of publishedOtherChannels) {
      // Target channel is folded into the key (not just channel/externalEventId/productId) --
      // otherwise a sale with 2+ other published channels would insert its 2nd+ row under the
      // exact same key as the 1st, silently dropping every other channel's outbox row via
      // onConflictDoNothing below.
      const idempotencyKey = `channel_inventory_push:${options.channel}:${options.externalEventId ?? "unknown"}:${productId}:${otherChannel}`;
      const [inserted] = await tx
        .insert(syncJobs)
        .values({
          tenantId,
          type: "channel_inventory_push",
          idempotencyKey,
          productId,
          payload: { soldChannel: options.channel, otherChannel, soldOut: sale.soldOut },
          status: "pending",
        })
        .onConflictDoNothing({ target: [syncJobs.tenantId, syncJobs.idempotencyKey] })
        .returning({ id: syncJobs.id });

      let jobId = inserted?.id;
      if (!jobId) {
        // onConflictDoNothing means a row for this exact (sale, target channel) already
        // existed -- shouldn't happen given withIdempotency's own gate around this whole
        // function, but cheap insurance costs one extra read rather than dropping this
        // channel's dispatch entirely.
        const [existing] = await tx
          .select({ id: syncJobs.id })
          .from(syncJobs)
          .where(and(eq(syncJobs.tenantId, tenantId), eq(syncJobs.idempotencyKey, idempotencyKey)))
          .limit(1);
        jobId = existing?.id;
      }
      if (jobId) outboxJobs.push({ channel: otherChannel, jobId });
    }

    return { sale, outboxJobs };
  });
}

export interface ApplyBaseStockReportResult {
  applied: boolean;
  quantity: number;
  /** Set when applied=false, e.g. "out_of_order" — a report whose sequenceAt isn't newer
   *  than the last one actually applied for this product. */
  reason?: string;
}

/**
 * Reconciles BASE's own reported absolute stock number into inventory_master. BASE is the
 * source of truth for its own stock, but naively overwriting `quantity` with it would erase
 * any sale made elsewhere (eBay) that has not been written to BASE yet — so the true value is
 * `reported - ebaySoldSinceBaseSync`.
 *
 * The accumulator is NOT reset here: a report does not tell BASE anything, so those units are
 * still missing from BASE's number and the next report must subtract them again. It goes down
 * only when the units are written to BASE (writeSoldElsewhereToBase). Resetting it here, as
 * this used to, both lost the sale when a report came before the write (the next report put
 * the unit back) and subtracted it twice when the write came first (BASE's number already
 * had it).
 *
 * `sequenceAt` (BASE's own `modified` timestamp) is this channel's logical clock: a report
 * whose sequenceAt is not strictly newer than inventory_master.lastBaseSeq is a stale or
 * out-of-order delivery (e.g. a retried/delayed poll) and is recorded but not applied,
 * rather than silently trusted — this is the reversal-detection product-fetch relies on.
 */
export async function applyBaseStockReport(
  db: Database,
  tenantId: string,
  productId: string,
  reportedQuantity: number,
  sequenceAt: Date,
  maxRetries = 5,
): Promise<ApplyBaseStockReportResult> {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const [current] = await db
      .select()
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .limit(1);

    if (!current) {
      throw new Error(`inventory_master row missing for product ${productId}`);
    }

    if (current.lastBaseSeq && sequenceAt.getTime() <= current.lastBaseSeq.getTime()) {
      // Equal timestamp just means "BASE hasn't changed since we last synced" -- a normal,
      // frequent outcome of polling, not a problem. Only a strictly older sequence is an
      // actual reversal (a delayed/retried delivery arriving after a newer one already
      // applied). Distinguishing the two matters for computeSyncConfidence, which must not
      // let ordinary no-op polls masquerade as sync-quality problems.
      const isGenuineReversal = sequenceAt.getTime() < current.lastBaseSeq.getTime();
      const reason = isGenuineReversal ? "out_of_order" : "unchanged";
      // An unchanged report is not recorded. It used to be, once per product per poll: every
      // 15 minutes, for every product of every tenant, ~96 rows a day each, which no reader
      // uses (sync-confidence filters them out, the trace only lists them). That is about
      // 7 MB a year per product, so 20 products filled the free 500 MB database in ~3.5
      // years per tenant and one 1,500-product tenant in weeks. A reversal is still recorded.
      if (!isGenuineReversal) return { applied: false, quantity: current.quantity, reason };
      await db.insert(inventoryEvents).values({
        tenantId,
        productId,
        channel: "base",
        eventType: "base_stock_report",
        sequenceAt,
        absoluteQuantity: reportedQuantity,
        applied: false,
        skippedReason: reason,
      });
      return { applied: false, quantity: current.quantity, reason };
    }

    const reconciledQuantity = Math.max(0, reportedQuantity - current.ebaySoldSinceBaseSync);
    const updated = await db
      .update(inventoryMaster)
      .set({
        quantity: reconciledQuantity,
        soldOut: reconciledQuantity === 0,
        version: current.version + 1,
        lastBaseSeq: sequenceAt,
        updatedAt: new Date(),
      })
      .where(and(eq(inventoryMaster.productId, productId), eq(inventoryMaster.version, current.version)))
      .returning();

    if (updated.length > 0) {
      await db.insert(inventoryEvents).values({
        tenantId,
        productId,
        channel: "base",
        eventType: "base_stock_report",
        sequenceAt,
        absoluteQuantity: reportedQuantity,
        // The actual post-reconciliation value this report drove inventory_master to --
        // reconstructInventory() replays from this, not absoluteQuantity (see that column's
        // own comment for why: BASE's raw reported number omits eBay sales it doesn't know
        // about, which is exactly what ebaySoldSinceBaseSync/this subtraction accounts for).
        reconciledQuantity,
        ebaySoldConsumed: current.ebaySoldSinceBaseSync,
        applied: true,
        createdAt: new Date(),
      });
      return { applied: true, quantity: reconciledQuantity };
    }
    // version mismatch — another worker updated concurrently; loop and retry the CAS.
  }

  throw new ConcurrentInventoryUpdateError(productId);
}

/**
 * V2 一元管理: the seller set the stock from this service, and BASE has just taken it (BASE is
 * the source of truth for stock). The seller saw `seenQuantity`; a sale applied since (an
 * eBay sale processed in the meantime) is kept: it comes off the new number rather than
 * being overwritten. `baseSeq` is BASE's `modified` as read just before the edit: reports
 * read before the edit are then stale and never put the old number back. Recorded as a
 * stock report (an absolute value reconstructInventory() replays from). A product with no
 * BASE item (listed from this service to eBay alone) has no baseSeq: its stock lives here,
 * and the report is recorded under `channel` (eBay).
 */
export async function applySellerStockEdit(
  db: Database,
  tenantId: string,
  productId: string,
  input: { seenQuantity: number; newQuantity: number; baseSeq?: Date; channel?: ChannelType },
  maxRetries = 5,
): Promise<{ quantity: number }> {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const [current] = await db
      .select()
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .limit(1);
    if (!current) throw new Error(`inventory_master row missing for product ${productId}`);

    const soldMeanwhile = Math.max(0, input.seenQuantity - current.quantity);
    const quantity = Math.max(0, input.newQuantity - soldMeanwhile);
    // Without baseSeq (a product with no BASE item: its stock lives here) BASE's mark is untouched.
    const baseSeq = input.baseSeq ?? null;
    const lastBaseSeq = !baseSeq || (current.lastBaseSeq && current.lastBaseSeq.getTime() > baseSeq.getTime()) ? current.lastBaseSeq : baseSeq;
    const updated = await db
      .update(inventoryMaster)
      .set({ quantity, soldOut: quantity === 0, version: current.version + 1, lastBaseSeq, updatedAt: new Date() })
      .where(and(eq(inventoryMaster.productId, productId), eq(inventoryMaster.version, current.version)))
      .returning({ id: inventoryMaster.productId });
    if (updated.length > 0) {
      await db.insert(inventoryEvents).values({
        tenantId,
        productId,
        channel: input.channel ?? "base",
        eventType: "base_stock_report",
        sequenceAt: new Date(),
        absoluteQuantity: input.newQuantity,
        reconciledQuantity: quantity,
        ebaySoldConsumed: 0,
        externalEventId: "seller-stock-edit",
        applied: true,
        createdAt: new Date(),
      });
      return { quantity };
    }
  }
  throw new ConcurrentInventoryUpdateError(productId);
}

export interface BaseStockIo {
  /** BASE's stock for the item now (it includes BASE's own sales, polled or not). */
  readBaseStock(): Promise<{ quantity: number; hasVariations?: boolean } | null>;
  writeBaseStock(quantity: number): Promise<void>;
}

export interface WriteSoldElsewhereResult {
  /** The number written to BASE; null when there was nothing to write. */
  written: number | null;
  /** Units sold elsewhere that BASE now has. */
  covered: number;
  /** The BASE item was deleted: nobody to tell, and nothing to try again (decision 213). */
  gone?: boolean;
}

/**
 * Tells BASE about units sold elsewhere (eBay) that it does not have yet, and only then
 * lowers ebaySoldSinceBaseSync by them. What is written is BASE's own current number minus
 * those units, not this platform's quantity: BASE may hold a sale of its own that sales-poller
 * has not handed over yet, and writing an absolute number from here would put that unit back
 * on sale (a double sale). An item with variations keeps the old behaviour (its stock is the
 * sum of the variations', which this platform does not hold): the true quantity is written.
 *
 * The inventory row is locked for the whole read-write, so two pushes for the same product
 * (two eBay sales handled at once) cannot both read BASE's old number and write over each
 * other. A sale applied meanwhile waits for the lock, then its CAS retries. What this cannot
 * close is a BASE sale placed in the instant between BASE's read and its write (BASE has no
 * conditional write); the daily reconciliation is what catches that.
 *
 * With the item deleted on BASE nothing is written, and the units stay owed: should BASE have
 * the item after all (the shop's earlier BASE account connected again), its report must not put
 * them back on sale.
 */
export async function writeSoldElsewhereToBase(
  db: Database,
  tenantId: string,
  productId: string,
  io: BaseStockIo,
): Promise<WriteSoldElsewhereResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .for("update")
      .limit(1);
    if (!row) throw new Error(`inventory_master row missing for product ${productId}`);
    const pending = row.ebaySoldSinceBaseSync;
    if (pending <= 0) return { written: null, covered: 0 };
    const remote = await io.readBaseStock();
    if (!remote) return { written: null, covered: 0, gone: true };
    const target = remote.hasVariations ? row.quantity : Math.max(0, remote.quantity - pending);
    await io.writeBaseStock(target);
    await tx
      .update(inventoryMaster)
      .set({
        ebaySoldSinceBaseSync: Math.max(0, row.ebaySoldSinceBaseSync - pending),
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)));
    return { written: target, covered: pending };
  });
}

/**
 * Recomputes what inventory_master.quantity *should* be by replaying every applied
 * inventory_events row in the order it was applied, starting from the most recent stock
 * report (BASE's, or the seller's own edit) and taking off every sale after it. This is the
 * recovery path for item #3 ("状態再構築"): if the counter is ever suspected of having moved
 * away from reality (a bug, a manual DB edit), this works it out from the durable history
 * instead of trusting the counter itself. It does not write anything.
 *
 * The order is createdAt, not sequenceAt: an eBay sale placed before a BASE report but handled
 * after it did come off the counter, and ordered by when it was placed it would be left out,
 * putting a sold unit back on sale.
 */
export interface ReconstructInventoryResult {
  /** False when no stock report was ever recorded (a product just imported, or listed from
   *  this service): its starting number is not in the history, so nothing can be worked out. */
  known: boolean;
  /** The current quantity when !known. */
  reconstructedQuantity: number;
  currentQuantity: number;
  /** Never true when !known. */
  drifted: boolean;
  eventsReplayed: number;
}

export async function reconstructInventory(db: Database, tenantId: string, productId: string): Promise<ReconstructInventoryResult> {
  const [current] = await db
    .select()
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
    .limit(1);
  if (!current) throw new NotFoundError("product", productId);

  const events = await db
    .select()
    .from(inventoryEvents)
    .where(and(eq(inventoryEvents.tenantId, tenantId), eq(inventoryEvents.productId, productId), eq(inventoryEvents.applied, true)));

  const sorted = [...events].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.sequenceAt.getTime() - b.sequenceAt.getTime());

  const lastBaseReportIndex = (() => {
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      if (sorted[i]!.eventType === "base_stock_report") return i;
    }
    return -1;
  })();

  // Counting from 0 here once meant that rebuilding a freshly imported product sold it out.
  if (lastBaseReportIndex < 0) {
    return { known: false, reconstructedQuantity: current.quantity, currentQuantity: current.quantity, drifted: false, eventsReplayed: 0 };
  }

  // Prefer reconciledQuantity (the real post-reconciliation value this report actually drove
  // inventory_master to) over absoluteQuantity (BASE's raw reported number, which omits any
  // eBay sale BASE doesn't know about) -- falling back to absoluteQuantity only for a legacy
  // row written before reconciledQuantity existed, so an old event history still replays
  // (imperfectly, the same way it always did) rather than throwing.
  let quantity = sorted[lastBaseReportIndex]!.reconciledQuantity ?? sorted[lastBaseReportIndex]!.absoluteQuantity ?? 0;
  let eventsReplayed = 1;

  for (let i = lastBaseReportIndex + 1; i < sorted.length; i += 1) {
    const event = sorted[i]!;
    if (event.eventType === "sale") {
      quantity = Math.max(0, quantity - (event.quantityDelta ?? 0));
      eventsReplayed += 1;
    }
  }

  return {
    known: true,
    reconstructedQuantity: quantity,
    currentQuantity: current.quantity,
    drifted: quantity !== current.quantity,
    eventsReplayed,
  };
}

export interface ApplyReconstructedInventoryResult extends ReconstructInventoryResult {
  applied: boolean;
}

/**
 * The recovery half of item #3 ("状態再構築"): calls reconstructInventory() and, only if it
 * found real drift, writes the recomputed quantity back via the same CAS pattern as
 * applySale/applyBaseStockReport (so it can't clobber a sale that lands mid-repair). This
 * is always human-triggered (an admin action), never automatic — matching this platform's
 * existing "never silently auto-correct inventory drift" stance (see inventory-diff-check),
 * since drift can also mean an undiscovered bug, not just an expected delay.
 */
export async function applyReconstructedInventory(
  db: Database,
  tenantId: string,
  productId: string,
  maxRetries = 5,
): Promise<ApplyReconstructedInventoryResult> {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const result = await reconstructInventory(db, tenantId, productId);
    if (!result.drifted) {
      return { ...result, applied: false };
    }

    const [current] = await db
      .select()
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .limit(1);
    if (!current) throw new Error(`inventory_master row missing for product ${productId}`);

    const updated = await db
      .update(inventoryMaster)
      .set({
        quantity: result.reconstructedQuantity,
        soldOut: result.reconstructedQuantity === 0,
        version: current.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(inventoryMaster.productId, productId), eq(inventoryMaster.version, current.version)))
      .returning();

    if (updated.length > 0) {
      return { ...result, applied: true };
    }
    // version mismatch — a sale (or another repair) landed between our read and our write;
    // loop and recompute from scratch rather than blindly retrying the stale write.
  }

  throw new ConcurrentInventoryUpdateError(productId);
}

/**
 * The number a site should show: the stock less the units held back. Holding some back
 * narrows the window where the same unit sells on two sites during sync lag: with 3 left and
 * a buffer of 1, eBay shows 2.
 *
 * The last unit is never held back (decision 146). The buffer is at least 1 for a week after
 * any sale, so an item down to its last unit, or put back after a cancelled order, went to 0
 * on eBay -- and stayed there, as nothing sends the number again once the week is over.
 * One-of-a-kind items were always for sale on both sites with 1 left; polling covers those.
 *
 * Nothing is held back on the source channel, nor on BASE: BASE is only ever told "less what
 * sold elsewhere" (writeSoldElsewhereToBase), so a buffer that changes later never reaches it.
 */
export function calculateChannelAvailableQuantity(
  trueQuantity: number,
  safetyStockBuffer: number,
  channel: string,
  sourceChannel: string,
): number {
  if (channel === sourceChannel || channel === "base") return trueQuantity;
  return Math.max(Math.min(1, Math.max(0, trueQuantity)), trueQuantity - safetyStockBuffer);
}
