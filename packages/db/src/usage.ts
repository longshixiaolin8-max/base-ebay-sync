import { startOfJstDay, startOfJstMonth } from "@ai-ec/core";
import { and, eq, gt, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { inventoryMaster, productMaster, usageCounters } from "./schema.js";

const AI_GENERATION_METRIC = "ai_generation";
/** Commercial-launch metric: publish+update calls to eBay, the other metered, real-cost
 *  action besides AI generation -- see ebay-sync-worker's publish()/update(). */
const EBAY_SYNC_METRIC = "ebay_sync";

function startOfMonthUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

async function getMonthlyUsageCount(db: Database, tenantId: string, metric: string, now: Date): Promise<number> {
  const periodStart = startOfMonthUtc(now);
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.tenantId, tenantId), eq(usageCounters.metric, metric), eq(usageCounters.periodStart, periodStart)))
    .limit(1);
  return row?.count ?? 0;
}

/** Shared by every metered action (AI generation, eBay sync, ...): see
 *  tryReserveMonthlyAiGeneration's doc comment for the atomicity rationale -- one INSERT
 *  ... ON CONFLICT DO UPDATE ... WHERE statement, never a separate read-then-write pair. */
async function tryReserveMonthlyUsage(db: Database, tenantId: string, metric: string, limit: number, now: Date): Promise<boolean> {
  const periodStart = startOfMonthUtc(now);
  const rows = await db
    .insert(usageCounters)
    .values({ tenantId, metric, periodStart, count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.tenantId, usageCounters.metric, usageCounters.periodStart],
      set: { count: sql`${usageCounters.count} + 1` },
      where: sql`${usageCounters.count} < ${limit}`,
    })
    .returning({ count: usageCounters.count });
  return rows.length > 0;
}

async function releaseMonthlyUsageReservation(db: Database, tenantId: string, metric: string, now: Date): Promise<void> {
  const periodStart = startOfMonthUtc(now);
  await db
    .update(usageCounters)
    .set({ count: sql`greatest(${usageCounters.count} - 1, 0)` })
    .where(and(eq(usageCounters.tenantId, tenantId), eq(usageCounters.metric, metric), eq(usageCounters.periodStart, periodStart)));
}

/** Structural subset of Database that a Drizzle transaction callback's `tx` handle also
 *  satisfies -- lets read helpers like countProducts run against either a plain Database
 *  or an in-flight transaction, without a separate overload for each. */
export interface Queryable {
  select: Database["select"];
}

/** Live count, not a monthly counter -- product_master is cheap to count directly and
 *  the quota cares about "how many exist right now", not "how many this month". */
export async function countProducts(db: Queryable, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(productMaster)
    .where(eq(productMaster.tenantId, tenantId));
  return row?.count ?? 0;
}

/**
 * What the plan's product limit counts: products managed right now. A product counts once
 * however many channels it is listed on (one product_master row), and an archived product
 * counts only while it still has stock -- so archiving a sold-out product frees its slot,
 * but archiving (or restocking after archiving) something that can still be bought on a
 * marketplace cannot be used to slip past the limit.
 */
export const MANAGED_PRODUCT_CONDITION = or(ne(productMaster.status, "archived"), gt(inventoryMaster.quantity, 0));

export interface ManagedCountQueryable {
  select: Database["select"];
}

export function managedProductsCountQuery(db: ManagedCountQueryable, tenantId: string) {
  return db
    .select({ count: sql<number>`count(*)::int` })
    .from(productMaster)
    .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
    .where(and(eq(productMaster.tenantId, tenantId), MANAGED_PRODUCT_CONDITION));
}

export async function countManagedProducts(db: ManagedCountQueryable, tenantId: string): Promise<number> {
  const [row] = await managedProductsCountQuery(db, tenantId);
  return row?.count ?? 0;
}

/** Same real live count as countProducts, scoped to one product_master.status value -- used
 *  by the products list's KPI row (下書き/売り切れ counts), which needs the true count across
 *  the whole catalog, not just whatever page is currently loaded. */
export async function countProductsByStatus(db: Queryable, tenantId: string, status: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.status, status)));
  return row?.count ?? 0;
}

export async function getMonthlyAiGenerationCount(db: Database, tenantId: string, now: Date = new Date()): Promise<number> {
  return getMonthlyUsageCount(db, tenantId, AI_GENERATION_METRIC, now);
}

/**
 * Atomically reserves one unit of this tenant's monthly AI-generation quota, returning
 * true only if the reservation succeeded. A single INSERT ... ON CONFLICT DO UPDATE ...
 * WHERE statement, not a separate "read the count, then decide whether to write" pair --
 * the WHERE guard on the DO UPDATE means Postgres only performs (and RETURNs a row for)
 * the increment when the existing row's count is still under `limit`, so two concurrent
 * reservations for the same tenant can never both succeed past the limit the way a
 * get-count-then-increment pair could (that was a real TOCTOU bug this replaces).
 *
 * Call this BEFORE the slow/external generation call it's gating, and call
 * releaseMonthlyAiGenerationReservation() if that call then fails -- so a failed attempt
 * never permanently consumes quota (this repo's own commercial-readiness review confirmed
 * that "no charge on failure" behavior is required, and this preserves it).
 */
export async function tryReserveMonthlyAiGeneration(
  db: Database,
  tenantId: string,
  limit: number,
  now: Date = new Date(),
): Promise<boolean> {
  return tryReserveMonthlyUsage(db, tenantId, AI_GENERATION_METRIC, limit, now);
}

/** Refunds one unit reserved by tryReserveMonthlyAiGeneration when the generation attempt
 *  that followed it failed. Never lets the count go below 0. */
export async function releaseMonthlyAiGenerationReservation(db: Database, tenantId: string, now: Date = new Date()): Promise<void> {
  return releaseMonthlyUsageReservation(db, tenantId, AI_GENERATION_METRIC, now);
}

/** Same atomic reserve/release pattern as AI generation, metered separately so a tenant's
 *  eBay-sync quota and AI-generation quota each run out independently. Call before the
 *  real eBay publish/update API call and release on failure -- see ebay-sync-worker's
 *  publish()/update(). */
export async function getMonthlyEbaySyncCount(db: Database, tenantId: string, now: Date = new Date()): Promise<number> {
  return getMonthlyUsageCount(db, tenantId, EBAY_SYNC_METRIC, now);
}

export async function tryReserveMonthlyEbaySync(db: Database, tenantId: string, limit: number, now: Date = new Date()): Promise<boolean> {
  return tryReserveMonthlyUsage(db, tenantId, EBAY_SYNC_METRIC, limit, now);
}

export async function releaseMonthlyEbaySyncReservation(db: Database, tenantId: string, now: Date = new Date()): Promise<void> {
  return releaseMonthlyUsageReservation(db, tenantId, EBAY_SYNC_METRIC, now);
}

const PHOTO_UPLOAD_METRIC = "photo_upload";

/** Photos sent through this service in the current month, Japan time. */
export async function getMonthlyPhotoUploadCount(db: Database, tenantId: string, now: Date = new Date()): Promise<number> {
  return getUsageCount(db, tenantId, PHOTO_UPLOAD_METRIC, startOfJstMonth(now));
}

/** Counts `photos` more photos this month, all of them or (over the limit) none. */
export async function tryReservePhotoUploads(db: Database, tenantId: string, photos: number, limit: number, now: Date = new Date()): Promise<boolean> {
  return tryAddWithin(db, tenantId, PHOTO_UPLOAD_METRIC, startOfJstMonth(now), photos, limit);
}

/** Gives back photos whose upload could not even be prepared. `now` is when they were counted. */
export async function releasePhotoUploads(db: Database, tenantId: string, photos: number, now: Date): Promise<void> {
  await adjustCounter(db, tenantId, PHOTO_UPLOAD_METRIC, startOfJstMonth(now), -photos);
}

// ---------------------------------------------------------------------------------------
// AI product processing admission (V12 §6/§8): monthly count, JST-day count and monthly
// spend in milli-yen, reserved together or not at all.
// ---------------------------------------------------------------------------------------

const AI_DAILY_METRIC = "ai_generation_daily";
const AI_COST_METRIC = "ai_cost_mjpy";
export { startOfJstDay };

/** When a refused reservation can next succeed: the next JST day for the daily limit, the
 *  next (UTC) month for the monthly count and budget -- the periods the counters reset on. */
export function nextAiAdmissionTime(reason: AiAdmissionRefusal, now: Date): Date {
  if (reason === "daily_limit") return new Date(startOfJstDay(now).getTime() + 24 * 60 * 60 * 1000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export type AiAdmissionRefusal = "monthly_limit" | "daily_limit" | "cost_budget";

export interface AiAdmissionLimits {
  monthlyLimit: number;
  dailyLimit: number;
  /** Monthly AI spend ceiling, milli-yen. */
  budgetMilliJpy: number;
  /** Worst-case cost of this one processing, milli-yen (0 on a free tier). */
  reserveMilliJpy: number;
}

/** What a successful reservation holds, so it can be settled or released against the same
 *  periods it was taken in even if the call finishes after midnight or month end. */
export interface AiReservation {
  tenantId: string;
  reservedAt: Date;
  reservedMilliJpy: number;
}

export type AiAdmissionResult = { ok: true; reservation: AiReservation } | { ok: false; reason: AiAdmissionRefusal };

class AdmissionRefused extends Error {
  constructor(readonly reason: AiAdmissionRefusal) {
    super(reason);
  }
}

/** Conditional upsert: add `amount` only if the result stays within `limit`. Returns false
 *  (and writes nothing) otherwise. Same single-statement pattern as tryReserveMonthlyUsage. */
async function tryAddWithin(
  tx: Pick<Database, "insert">,
  tenantId: string,
  metric: string,
  periodStart: Date,
  amount: number,
  limit: number,
): Promise<boolean> {
  if (amount > limit) return false;
  const rows = await tx
    .insert(usageCounters)
    .values({ tenantId, metric, periodStart, count: amount })
    .onConflictDoUpdate({
      target: [usageCounters.tenantId, usageCounters.metric, usageCounters.periodStart],
      set: { count: sql`${usageCounters.count} + ${amount}` },
      where: sql`${usageCounters.count} + ${amount} <= ${limit}`,
    })
    .returning({ count: usageCounters.count });
  return rows.length > 0;
}

/**
 * Reserves one AI product processing: +1 on the monthly count, +1 on the JST-day count and
 * the worst-case cost on the monthly spend, in one transaction. If any of the three would
 * go over its limit the transaction rolls back, so a refusal never leaves a partial
 * reservation behind. Each step is the same guarded upsert the monthly quota already uses,
 * so concurrent reservations for one tenant cannot overshoot (proven against real Postgres
 * in usage.pg.test.ts).
 *
 * A zero budget with a non-zero reservation is refused: that is the Free plan's "free AI
 * only" rule -- it can use the AI only while the configured provider is a free tier.
 */
export async function tryReserveAiProcessing(
  db: Database,
  tenantId: string,
  limits: AiAdmissionLimits,
  now: Date = new Date(),
): Promise<AiAdmissionResult> {
  try {
    await db.transaction(async (tx) => {
      if (!(await tryAddWithin(tx, tenantId, AI_GENERATION_METRIC, startOfMonthUtc(now), 1, limits.monthlyLimit))) {
        throw new AdmissionRefused("monthly_limit");
      }
      if (!(await tryAddWithin(tx, tenantId, AI_DAILY_METRIC, startOfJstDay(now), 1, limits.dailyLimit))) {
        throw new AdmissionRefused("daily_limit");
      }
      if (limits.reserveMilliJpy > 0) {
        const ok = await tryAddWithin(tx, tenantId, AI_COST_METRIC, startOfMonthUtc(now), limits.reserveMilliJpy, limits.budgetMilliJpy);
        if (!ok) throw new AdmissionRefused("cost_budget");
      }
    });
  } catch (err) {
    if (err instanceof AdmissionRefused) return { ok: false, reason: err.reason };
    throw err;
  }
  return { ok: true, reservation: { tenantId, reservedAt: now, reservedMilliJpy: limits.reserveMilliJpy } };
}

async function adjustCounter(db: Pick<Database, "update">, tenantId: string, metric: string, periodStart: Date, delta: number): Promise<void> {
  if (delta === 0) return;
  await db
    .update(usageCounters)
    .set({ count: sql`greatest(${usageCounters.count} + ${delta}, 0)` })
    .where(and(eq(usageCounters.tenantId, tenantId), eq(usageCounters.metric, metric), eq(usageCounters.periodStart, periodStart)));
}

/** The processing failed: give back everything the reservation took. */
export async function releaseAiProcessing(db: Database, r: AiReservation): Promise<void> {
  await db.transaction(async (tx) => {
    await adjustCounter(tx, r.tenantId, AI_GENERATION_METRIC, startOfMonthUtc(r.reservedAt), -1);
    await adjustCounter(tx, r.tenantId, AI_DAILY_METRIC, startOfJstDay(r.reservedAt), -1);
    await adjustCounter(tx, r.tenantId, AI_COST_METRIC, startOfMonthUtc(r.reservedAt), -r.reservedMilliJpy);
  });
}

/** The processing succeeded: replace the worst-case cost with the measured one. Measured
 *  cost above the reservation is recorded too (spend is never hidden), which can put the
 *  month slightly over budget; the next reservation is then refused. */
export async function settleAiProcessing(db: Database, r: AiReservation, actualMilliJpy: number): Promise<void> {
  await adjustCounter(db, r.tenantId, AI_COST_METRIC, startOfMonthUtc(r.reservedAt), actualMilliJpy - r.reservedMilliJpy);
}

export interface AiUsageSnapshot {
  monthCount: number;
  dayCount: number;
  monthCostMilliJpy: number;
}

export async function getAiUsage(db: Database, tenantId: string, now: Date = new Date()): Promise<AiUsageSnapshot> {
  const [monthCount, dayCount, monthCostMilliJpy] = await Promise.all([
    getMonthlyUsageCount(db, tenantId, AI_GENERATION_METRIC, now),
    getUsageCount(db, tenantId, AI_DAILY_METRIC, startOfJstDay(now)),
    getMonthlyUsageCount(db, tenantId, AI_COST_METRIC, now),
  ]);
  return { monthCount, dayCount, monthCostMilliJpy };
}

async function getUsageCount(db: Database, tenantId: string, metric: string, periodStart: Date): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.tenantId, tenantId), eq(usageCounters.metric, metric), eq(usageCounters.periodStart, periodStart)))
    .limit(1);
  return row?.count ?? 0;
}
