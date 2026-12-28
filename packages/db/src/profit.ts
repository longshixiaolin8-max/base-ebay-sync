import { type FxQuote, type GuardProduct, ProfitPolicy } from "@ai-ec/core";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { startOfJstDay } from "./usage.js";
import type { Database } from "./client.js";
import { channelListings, fxRateCache, tenants, usageCounters } from "./schema.js";

/**
 * V15 profit guard storage: the tenant's profit policy, the shared FX quote, and the daily
 * automatic-repricing counter.
 */

export const FX_PAIR = "JPY-USD";
const REPRICE_DAILY_METRIC = "reprice_daily";

/** The tenant's confirmed profit policy, or null when unset (or no longer valid). */
export async function getProfitPolicy(db: Database, tenantId: string): Promise<ProfitPolicy | null> {
  const [row] = await db
    .select({ p: tenants.profitPolicy, shippingPolicyId: tenants.ebayFulfillmentPolicyId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!row?.p) return null;
  const parsed = ProfitPolicy.safeParse(row.p);
  if (!parsed.success) return null;
  const { ebayBuyerShipping, ...policy } = parsed.data;
  // Read for a setting the shop no longer uses (another one chosen, another eBay account): not known.
  return ebayBuyerShipping && ebayBuyerShipping.policyId === row.shippingPolicyId ? { ...policy, ebayBuyerShipping } : policy;
}

/** The eBay shipping setting the prices depend on; null while there is no price formula or no setting chosen. */
export async function shippingPolicyForPrices(db: Database, tenantId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: tenants.ebayFulfillmentPolicyId })
    .from(tenants)
    .where(and(eq(tenants.id, tenantId), isNotNull(tenants.profitPolicy)))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Keeps what buyers pay for shipping under the shop's eBay setting, as just read from eBay. When it
 * changed, the shop's live listings are due for a price check again: eBay applies a changed setting
 * to them at once.
 */
export async function saveEbayBuyerShipping(db: Database, tenantId: string, policyId: string, usdCents: number): Promise<boolean> {
  const value = sql`jsonb_build_object('policyId', ${policyId}::text, 'usdCents', ${usdCents}::int)`;
  const changed = await db
    .update(tenants)
    .set({ profitPolicy: sql`jsonb_set(${tenants.profitPolicy}, '{ebayBuyerShipping}', ${value})` })
    .where(
      and(
        eq(tenants.id, tenantId),
        eq(tenants.ebayFulfillmentPolicyId, policyId),
        isNotNull(tenants.profitPolicy),
        sql`${tenants.profitPolicy}->'ebayBuyerShipping' IS DISTINCT FROM ${value}`,
      ),
    )
    .returning({ id: tenants.id });
  if (changed.length === 0) return false;
  await db
    .update(channelListings)
    .set({ priceCheckedAt: null })
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "ebay"), eq(channelListings.status, "published")));
  return true;
}

export async function setProfitPolicy(db: Database, tenantId: string, policy: ProfitPolicy | null): Promise<void> {
  await db
    .update(tenants)
    .set({ profitPolicy: policy as unknown as Record<string, unknown> | null })
    .where(eq(tenants.id, tenantId));
}

export async function readFxQuote(db: Database): Promise<FxQuote | null> {
  const [row] = await db.select().from(fxRateCache).where(eq(fxRateCache.pair, FX_PAIR)).limit(1);
  return row ? { usdPerJpy: row.usdPerJpy, rateDate: row.rateDate, fetchedAt: row.fetchedAt } : null;
}

export async function writeFxQuote(db: Database, q: FxQuote, source: string): Promise<void> {
  const values = { usdPerJpy: q.usdPerJpy, rateDate: q.rateDate, source, fetchedAt: q.fetchedAt };
  await db
    .insert(fxRateCache)
    .values({ pair: FX_PAIR, ...values })
    .onConflictDoUpdate({ target: fxRateCache.pair, set: values });
}

/** What the shop saved for products without a value of their own; null where it saved nothing. */
export async function getPricingDefaults(db: Database, tenantId: string): Promise<{ intlShippingJpy: number | null; markupBps: number | null }> {
  const [t] = await db
    .select({ intlShippingJpy: tenants.defaultShippingCostJpyIntl, markupBps: tenants.defaultTargetMarginBasisPoints })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return t ?? { intlShippingJpy: null, markupBps: null };
}

/** The guard's per-product inputs: product overrides first, then the tenant's defaults. */
export async function loadGuardProduct(
  db: Database,
  tenantId: string,
  product: { priceJpy: number; costJpy: number | null; shippingCostUsdCents: number | null },
): Promise<GuardProduct> {
  const [t] = await db
    .select({ intl: tenants.defaultShippingCostJpyIntl, domestic: tenants.defaultShippingCostJpyDomestic })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return toGuardProduct(product, t ?? { intl: null, domestic: null });
}

export function toGuardProduct(
  product: { priceJpy: number; costJpy: number | null; shippingCostUsdCents: number | null },
  tenantDefaults: { intl: number | null; domestic: number | null },
): GuardProduct {
  return {
    priceJpy: product.priceJpy,
    costJpy: product.costJpy,
    intlShipping:
      product.shippingCostUsdCents !== null
        ? { usdCents: product.shippingCostUsdCents }
        : tenantDefaults.intl !== null
          ? { jpy: tenantDefaults.intl }
          : null,
    domesticShippingJpy: tenantDefaults.domestic,
  };
}

/** One automatic price change for today, atomically, within the tenant's daily cap. */
export async function tryReserveDailyReprice(db: Database, tenantId: string, maxPerDay: number, now: Date = new Date()): Promise<boolean> {
  const rows = await db
    .insert(usageCounters)
    .values({ tenantId, metric: REPRICE_DAILY_METRIC, periodStart: startOfJstDay(now), count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.tenantId, usageCounters.metric, usageCounters.periodStart],
      set: { count: sql`${usageCounters.count} + 1` },
      where: sql`${usageCounters.count} < ${maxPerDay}`,
    })
    .returning({ count: usageCounters.count });
  return rows.length > 0;
}

export async function getRepricesToday(db: Database, tenantId: string, now: Date = new Date()): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(
      and(eq(usageCounters.tenantId, tenantId), eq(usageCounters.metric, REPRICE_DAILY_METRIC), eq(usageCounters.periodStart, startOfJstDay(now))),
    )
    .limit(1);
  return row?.count ?? 0;
}

/**
 * Drops any automatic reprice of this product's eBay listing so a price the merchant just
 * set takes precedence at the next sync (the guard still lifts it to the profit floor).
 */
export async function clearAutoReprice(db: Database, tenantId: string, productId: string): Promise<void> {
  await db
    .update(channelListings)
    .set({ repricedUsdCents: null, repricedForPriceJpy: null, repriceReason: null, updatedAt: new Date() })
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")));
}
