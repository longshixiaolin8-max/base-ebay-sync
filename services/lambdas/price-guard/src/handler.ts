import {
  computePriceBands,
  type FxQuote,
  planReprice,
  type ProfitPolicy,
  type RepriceDecision,
  type RepriceReason,
} from "@ai-ec/core";
import {
  channelListings,
  getProfitPolicy,
  getRepricesToday,
  listWorkerEligibleTenants,
  priceSwingToAsk,
  productMaster,
  syncErrors,
  tenants,
  toGuardProduct,
  tryReserveDailyReprice,
} from "@ai-ec/db";
import { enqueue, getDb, getFxQuote, getQueueUrls, recordAuditLog, recordSyncError, resolveProductSyncErrors, runResumableJob } from "@ai-ec/lambda-shared";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";

type Db = ReturnType<typeof getDb>;

/**
 * V15 automatic repricing ("為替・送料・手数料変動による価格自動調整", "利益下限を守る自動値下げ",
 * "赤字販売の自動防止"). Runs every hour; each live eBay listing of a tenant who turned
 * automatic repricing on is evaluated once a day:
 *
 * - its profit floor and target are recomputed with today's FX rate, the merchant's fees and
 *   shipping (computePriceBands) -- an unknown input leaves the price untouched;
 * - planReprice decides: lift it to the floor (within the increase cap), follow the target
 *   when FX/fees moved it past the threshold, or mark an unsold listing down a step -- never
 *   below the floor;
 * - a listing below the floor that the cap does not allow to fix is a loss risk: alerted, or
 *   (onLoss "pause") shown as 0 stock on eBay until it is fixed;
 * - a change is a price stored on the listing plus an ebay_update job; ebay-sync-worker sends
 *   it through the same profit guard, so the floor is checked again at send time.
 *
 * Bounded: at most maxChangesPerDay changes per tenant (each one is an eBay update, counted
 * against the plan's monthly eBay sync quota too), at most MAX_LISTINGS_PER_RUN listings per
 * invocation (DB only; the only external call is the shared FX refresh, at most once per run
 * and normally a cache hit).
 */
export async function handler(opts: { after?: string; now?: Date } = {}): Promise<{ next?: string; stats: RepriceStats }> {
  const db = getDb();
  const stats = newStats();
  const now = opts.now ?? new Date();
  const result = await runResumableJob(db, "price-guard", opts.after, (after) => runAll(db, after, now, stats));
  console.log(JSON.stringify({ event: "price_guard", ...stats }));
  return { ...result, stats };
}

export interface RepriceStats {
  checked: number;
  changed: Record<RepriceReason | "baseline", number>;
  lossRisk: number;
  paused: number;
  unpaused: number;
  /** Inputs missing (policy, FX, cost, shipping): price left as it is. */
  held: number;
  capReached: number;
  /** Shops left out because reading or writing theirs failed; looked at again at the next run. */
  failed: number;
}

function newStats(): RepriceStats {
  return { checked: 0, changed: { below_floor: 0, fx_drift: 0, markdown: 0, baseline: 0 }, lossRisk: 0, paused: 0, unpaused: 0, held: 0, capReached: 0, failed: 0 };
}

/** Each listing is evaluated about once a day. */
export const CHECK_INTERVAL_MS = 20 * 3_600_000;
export const PAGE = 100;
/** Per invocation: keeps each run's CPU in line with the other cron routes (load test). */
export const MAX_LISTINGS_PER_RUN = 200;
const DAY_MS = 86_400_000;

async function runAll(db: Db, after: string | undefined, now: Date, stats: RepriceStats): Promise<{ next?: string }> {
  const all = [...(await listWorkerEligibleTenants(db))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let fx: FxQuote | null | undefined;
  let budget = MAX_LISTINGS_PER_RUN;
  await resumeUnwantedStops(db, new Set(all.map((t) => t.id)), stats);
  for (const tenant of all) {
    if (after && tenant.id < after) continue;
    try {
      const policy = await getProfitPolicy(db, tenant.id);
      if (!policy?.repricing.enabled) continue;
      fx ??= await getFxQuote(db, now);
      const used = await repriceTenant(db, tenant.id, policy, fx, now, budget, stats);
      budget -= used.checked;
      if (used.more) return { next: tenant.id };
    } catch (err) {
      // One shop's failure must not leave the others' prices unwatched.
      shopFailed(tenant.id, err, stats);
    }
  }
  return {};
}

function shopFailed(tenantId: string, err: unknown, stats: RepriceStats): void {
  stats.failed++;
  console.error(JSON.stringify({ event: "price_guard_shop_failed", tenantId, error: (err as Error).message }));
}

/**
 * Listings stopped as a loss in a shop that has since turned that off (or automatic repricing, or
 * its price settings altogether): the daily check no longer looks at them, so they would show 0
 * for good. They go back on sale.
 */
async function resumeUnwantedStops(db: Db, eligible: Set<string>, stats: RepriceStats): Promise<void> {
  const stopped = and(eq(channelListings.channel, "ebay"), eq(channelListings.status, "published"), isNotNull(channelListings.pausedReason));
  const shops = await db.selectDistinct({ tenantId: channelListings.tenantId }).from(channelListings).where(stopped);
  let budget = MAX_LISTINGS_PER_RUN;
  for (const { tenantId } of shops) {
    if (budget <= 0) return; // the rest at the next run: these are no longer stopped by then
    if (!eligible.has(tenantId)) continue;
    try {
      const policy = await getProfitPolicy(db, tenantId);
      if (policy?.repricing.enabled && policy.repricing.onLoss === "pause") continue;
      const listings = await db
        .select({ id: channelListings.id, productId: channelListings.productId })
        .from(channelListings)
        .where(and(stopped, eq(channelListings.tenantId, tenantId)))
        .limit(budget);
      budget -= listings.length;
      for (const l of listings) {
        await db.update(channelListings).set({ pausedReason: null, updatedAt: new Date() }).where(eq(channelListings.id, l.id));
        await enqueueUpdate(tenantId, l.productId, new Date());
        stats.unpaused++;
        await recordAuditLog(db, {
          tenantId,
          actor: "system:price-guard",
          action: "listing_unpaused_setting_off",
          entityType: "product",
          entityId: l.productId,
        });
      }
    } catch (err) {
      shopFailed(tenantId, err, stats);
    }
  }
}

async function repriceTenant(
  db: Db,
  tenantId: string,
  policy: ProfitPolicy,
  fx: FxQuote | null,
  now: Date,
  budget: number,
  stats: RepriceStats,
): Promise<{ checked: number; more: boolean }> {
  const [defaults] = await db
    .select({ intl: tenants.defaultShippingCostJpyIntl, domestic: tenants.defaultShippingCostJpyDomestic })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  let capLeft = Math.max(0, policy.repricing.maxChangesPerDay - (await getRepricesToday(db, tenantId, now)));
  // Products reported as sold below the profit floor: over once a check finds the price is not.
  const reported = await openLossReports(db, tenantId);
  const clearsFloor = async (productId: string) => {
    if (reported.delete(productId)) await resolveProductSyncErrors(db, { tenantId, productId, channel: "ebay", errorCodes: [PRICE_BELOW_FLOOR] });
  };
  let checked = 0;
  const dueBefore = new Date(now.getTime() - CHECK_INTERVAL_MS);
  const changes: Array<{ productId: string; fromUsdCents: number | null; toUsdCents: number; reason: RepriceReason | "baseline"; floorUsdCents: number }> = [];

  for (;;) {
    if (checked >= budget) return { checked, more: true };
    const rows = await db
      .select({
        listingId: channelListings.id,
        productId: channelListings.productId,
        lastSyncedPriceUsdCents: channelListings.lastSyncedPriceUsdCents,
        lastSyncedPriceJpy: channelListings.lastSyncedPriceJpy,
        repricedUsdCents: channelListings.repricedUsdCents,
        repricedForPriceJpy: channelListings.repricedForPriceJpy,
        repricedAt: channelListings.repricedAt,
        repriceReason: channelListings.repriceReason,
        pausedReason: channelListings.pausedReason,
        publishedAt: channelListings.publishedAt,
        createdAt: channelListings.createdAt,
        priceJpy: productMaster.priceJpy,
        costJpy: productMaster.costJpy,
        shippingCostUsdCents: productMaster.shippingCostUsdCents,
      })
      .from(channelListings)
      .innerJoin(productMaster, eq(productMaster.id, channelListings.productId))
      .where(
        and(
          eq(channelListings.tenantId, tenantId),
          eq(channelListings.channel, "ebay"),
          eq(channelListings.status, "published"),
          isNotNull(channelListings.externalId),
          or(isNull(channelListings.priceCheckedAt), lt(channelListings.priceCheckedAt, dueBefore)),
        ),
      )
      .orderBy(asc(channelListings.id))
      .limit(Math.min(PAGE, budget - checked));
    if (rows.length === 0) return { checked, more: false };

    const lastSale = await lastSaleByProduct(db, tenantId, rows.map((r) => r.productId));
    for (const r of rows) {
      checked++;
      stats.checked++;
      const bands = computePriceBands(policy, toGuardProduct(r, defaults ?? { intl: null, domestic: null }), fx, now);
      if (!bands.ok) {
        stats.held++;
        continue;
      }
      // eBay's price stays until the seller decides one: a new one made here would not be sent.
      const waits = (await priceSwingToAsk(db, tenantId, { id: r.productId, priceJpy: r.priceJpy }, r.lastSyncedPriceJpy)) !== null;
      const pendingReprice = !waits && r.repricedUsdCents !== null && r.repricedForPriceJpy === r.priceJpy;
      const current = pendingReprice ? r.repricedUsdCents : r.lastSyncedPriceUsdCents;
      const listed = r.publishedAt ?? r.createdAt;
      const sold = lastSale.get(r.productId);

      let decision: RepriceDecision | { action: "change"; reason: "baseline"; newUsdCents: number };
      if (waits) {
        decision = current !== null && current < bands.bands.floorUsdCents ? { action: "loss_risk", requiredUsdCents: bands.bands.floorUsdCents } : { action: "keep", reason: "within_band" };
      } else if (current === null) {
        // Published before V15: the price on eBay is not on record. The merchant turned
        // automatic repricing on, so it is set to the formula's target once.
        decision = { action: "change", reason: "baseline", newUsdCents: bands.bands.targetUsdCents };
      } else {
        decision = planReprice(policy.repricing, bands.bands, {
          currentUsdCents: current,
          daysListed: Math.floor((now.getTime() - listed.getTime()) / DAY_MS),
          daysSinceLastSale: sold ? Math.floor((now.getTime() - sold.getTime()) / DAY_MS) : null,
          daysSinceLastChange: r.repricedAt ? Math.floor((now.getTime() - r.repricedAt.getTime()) / DAY_MS) : null,
          lastChangeReason: isRepriceReason(r.repriceReason) ? r.repriceReason : null,
        });
      }

      if (decision.action === "loss_risk") {
        stats.lossRisk++;
        await handleLossRisk(db, tenantId, policy, r, current!, decision.requiredUsdCents, stats, reported.has(r.productId));
        continue;
      }

      if (decision.action === "change") {
        if (capLeft <= 0 || !(await tryReserveDailyReprice(db, tenantId, policy.repricing.maxChangesPerDay, now))) {
          capLeft = 0;
          stats.capReached++;
          continue;
        }
        capLeft--;
        await db
          .update(channelListings)
          .set({
            repricedUsdCents: decision.newUsdCents,
            repricedForPriceJpy: r.priceJpy,
            repricedAt: now,
            repriceReason: decision.reason,
            pausedReason: null,
            updatedAt: now,
          })
          .where(eq(channelListings.id, r.listingId));
        await enqueueUpdate(tenantId, r.productId, now);
        await clearsFloor(r.productId);
        stats.changed[decision.reason]++;
        if (r.pausedReason) stats.unpaused++;
        changes.push({
          productId: r.productId,
          fromUsdCents: current,
          toUsdCents: decision.newUsdCents,
          reason: decision.reason,
          floorUsdCents: bands.bands.floorUsdCents,
        });
        continue;
      }

      // Keep. A listing paused for a loss whose price now clears the floor (FX or costs moved
      // back) is reopened.
      await clearsFloor(r.productId);
      if (r.pausedReason) {
        await db.update(channelListings).set({ pausedReason: null, updatedAt: now }).where(eq(channelListings.id, r.listingId));
        await enqueueUpdate(tenantId, r.productId, now);
        stats.unpaused++;
        await recordAuditLog(db, {
          tenantId,
          actor: "system:price-guard",
          action: "listing_unpaused_profit_restored",
          entityType: "product",
          entityId: r.productId,
          after: { priceUsdCents: current, floorUsdCents: bands.bands.floorUsdCents },
        });
      }
    }

    await db
      .update(channelListings)
      .set({ priceCheckedAt: now })
      .where(inArray(channelListings.id, rows.map((r) => r.listingId)));
    // One audit row per page of changes (at most PAGE), not one per listing: every change
    // stays on record at a fraction of the rows. The listing row itself also holds its
    // latest automatic price, reason and time.
    if (changes.length > 0) {
      await recordAuditLog(db, {
        tenantId,
        actor: "system:price-guard",
        action: "prices_auto_changed",
        entityType: "tenant",
        entityId: tenantId,
        after: { fxRateDate: fx?.rateDate ?? null, changes },
      });
      changes.length = 0;
    }
  }
}

async function handleLossRisk(
  db: Db,
  tenantId: string,
  policy: ProfitPolicy,
  r: { listingId: string; productId: string; pausedReason: string | null },
  currentUsdCents: number,
  requiredUsdCents: number,
  stats: RepriceStats,
  alreadySaid: boolean,
): Promise<void> {
  if (policy.repricing.onLoss === "pause" && !r.pausedReason) {
    await db.update(channelListings).set({ pausedReason: "loss_risk", updatedAt: new Date() }).where(eq(channelListings.id, r.listingId));
    await enqueueUpdate(tenantId, r.productId, new Date());
    stats.paused++;
    await recordAuditLog(db, {
      tenantId,
      actor: "system:price-guard",
      action: "listing_paused_for_loss",
      entityType: "product",
      entityId: r.productId,
      after: { priceUsdCents: currentUsdCents, requiredUsdCents },
    });
    return;
  }
  if (r.pausedReason || alreadySaid) return; // already paused, or on the error list: nothing new to say
  await recordSyncError(db, {
    tenantId,
    channel: "ebay",
    productId: r.productId,
    errorCode: PRICE_BELOW_FLOOR,
    errorMessage: `eBay の価格 $${(currentUsdCents / 100).toFixed(2)} が、利益の出る一番低い価格 $${(requiredUsdCents / 100).toFixed(2)} を下回っています。`,
    payload: { currentUsdCents, requiredUsdCents },
  });
}

const PRICE_BELOW_FLOOR = "price_below_floor";

async function openLossReports(db: Db, tenantId: string): Promise<Set<string>> {
  const rows = await db
    .select({ productId: syncErrors.productId })
    .from(syncErrors)
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, PRICE_BELOW_FLOOR), eq(syncErrors.resolved, false), isNotNull(syncErrors.productId)));
  return new Set(rows.map((r) => r.productId!));
}

async function enqueueUpdate(tenantId: string, productId: string, now: Date): Promise<void> {
  await enqueue(getQueueUrls().ebaySync, { type: "ebay_update", tenantId, productId }, `${tenantId}:ebay-update:${productId}:price:${now.toISOString()}`);
}

function isRepriceReason(v: string | null): v is RepriceReason {
  return v === "below_floor" || v === "fx_drift" || v === "markdown";
}

async function lastSaleByProduct(db: Db, tenantId: string, productIds: string[]): Promise<Map<string, Date>> {
  if (productIds.length === 0) return new Map();
  const rows = await db.execute<{ product_id: string; last_sale: Date | string }>(sql`
    SELECT product_id, max(sequence_at) AS last_sale FROM inventory_events
    WHERE tenant_id = ${tenantId} AND event_type = 'sale' AND product_id IN ${sql`(${sql.join(productIds.map((id) => sql`${id}`), sql`, `)})`}
    GROUP BY product_id`);
  return new Map(rows.map((r) => [r.product_id, new Date(r.last_sale)]));
}
