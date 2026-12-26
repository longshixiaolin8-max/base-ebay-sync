import { getPlanLimits } from "./plan-limits.js";

/**
 * Admission control from remaining capacity (V14.2).
 *
 * New contracts are not admitted by a fixed head count. Instead, each signup asks: with every
 * current tenant's actual load, plus the newcomer at its plan's full limits, does the
 * platform stay within ADMISSION_FRACTION of the free tiers it runs on? The load model is the
 * one in docs/commerce-os/CAPACITY-WORKERS.md (§5), with the fixed load F measured in
 * production; per-tenant terms are estimates until measured under customer load.
 *
 * Resources:
 * - Workers Free: 100,000 requests a day (every cron call and continuation is one request).
 * - Supabase Free: 500 MB database. The current size is measured; growth is projected for
 *   GROWTH_HORIZON_DAYS from each tenant's history rate (finished jobs capped at 31 days).
 */

export const WORKERS_FREE_REQUESTS_PER_DAY = 100_000;
/** Requests a day independent of tenants: crons and their fixed work. Measured in production
 *  over 24 h to 2026-12-15 08:40 UTC (1,440 scheduled + 8,813 route calls). */
export const MEASURED_FIXED_REQUESTS_PER_DAY = 10_253;
/** Admit while projected use stays within this fraction of each limit. */
export const ADMISSION_FRACTION = 0.7;
/** External fetches one invocation may use (50 minus a reserve of 4). */
export const FETCHES_PER_INVOCATION = 46;
/** Database bytes per product (row, stock, listing, indexes; measured average). */
export const DB_BYTES_PER_PRODUCT = 6_300;
/** History bytes a tenant adds per year at its plan's typical activity (jobs, orders, audit). */
export const HISTORY_BYTES_PER_YEAR: Record<string, number> = {
  free: 1_670_000,
  standard: 25_500_000,
  pro: 122_000_000,
  business: 122_000_000,
};
/** How far ahead database growth is reserved for current tenants and the newcomer. */
export const GROWTH_HORIZON_DAYS = 90;
/**
 * The part of HISTORY_BYTES_PER_YEAR that is finished jobs (300 B each; about 12 a day on
 * Free, 200 on Standard, 1,000 on Pro and Business -- CAPACITY-WORKERS.md §5). Those are
 * deleted 30 days after they finish, once a day (pruneCompletedJobs in @ai-ec/db, run by
 * capacity-governor), so at most JOB_RECORD_DAYS of them exist at any time.
 */
export const JOB_BYTES_PER_DAY: Record<string, number> = {
  free: 3_600,
  standard: 60_000,
  pro: 300_000,
  business: 300_000,
};
/** 30 days of retention plus up to one day until the next daily prune. */
export const JOB_RECORD_DAYS = 31;

export interface TenantLoad {
  plan: string;
  /** Products the tenant manages. */
  products: number;
  /** Listings published on channels read per listing by the reconciliation (eBay, Shopify). */
  perItemListings: number;
}

/** Screen requests a day assumed per tenant (not measured yet). */
function uiRequestsPerDay(plan: string): number {
  return plan === "free" ? 30 : 100;
}

/**
 * Worker requests a day one tenant causes. Each scheduled job's fetches are packed into
 * invocations of FETCHES_PER_INVOCATION, so a tenant's share is its fetches / B:
 * - sales poll: 2.03 fetches per poll, every minute (Free: every 5);
 * - catalog import: 96 cycles x (list pages + token refresh share);
 * - daily verification: one detail per product (upper bound: assumes every product has 5+
 *   images; one with fewer is never re-read);
 * - stock reconciliation: 4 rounds a day x BASE list pages, plus two calls per eBay/Shopify
 *   listing a day (still on sale? how many? -- each listing is checked in one of the 4 rounds).
 */
export function tenantWorkerRequestsPerDay(t: TenantLoad): number {
  const pages = Math.ceil(t.products / 100);
  const pollsPerDay = 1440 / (t.plan === "free" ? 5 : 1);
  const fetches = pollsPerDay * 2.03 + 96 * (pages + 0.02) + t.products + 4 * (pages + 1) + 2 * t.perItemListings;
  return uiRequestsPerDay(t.plan) + fetches / FETCHES_PER_INVOCATION;
}

export function tenantDbBytesPerDay(t: Pick<TenantLoad, "plan">): number {
  return (HISTORY_BYTES_PER_YEAR[t.plan] ?? HISTORY_BYTES_PER_YEAR.standard!) / 365;
}

/**
 * Database bytes one tenant adds over `days`: kept history (orders, events, audit) grows
 * all along, finished-job records only up to JOB_RECORD_DAYS' worth.
 */
export function tenantDbGrowthBytes(t: Pick<TenantLoad, "plan">, days: number): number {
  const perDay = tenantDbBytesPerDay(t);
  const jobs = Math.min(JOB_BYTES_PER_DAY[t.plan] ?? JOB_BYTES_PER_DAY.standard!, perDay);
  return (perDay - jobs) * days + jobs * Math.min(days, JOB_RECORD_DAYS);
}

/** A newcomer is reserved at its plan's limits: every product imported and listed on eBay. */
export function newcomerLoad(plan: string): TenantLoad {
  const products = getPlanLimits(plan).maxProducts;
  return { plan, products, perItemListings: products };
}

export interface AdmissionInput {
  tenants: TenantLoad[];
  dbBytesUsed: number;
  dbBytesLimit: number;
  workerRequestsLimit?: number;
  fixedRequestsPerDay?: number;
}

export interface CapacityHeadroom {
  workerRequests: { projected: number; allowed: number };
  dbBytes: { projected: number; allowed: number };
}

/** Projected use of each resource with the current tenants, and what is allowed. */
export function capacityHeadroom(input: AdmissionInput): CapacityHeadroom {
  const requests = (input.fixedRequestsPerDay ?? MEASURED_FIXED_REQUESTS_PER_DAY) + input.tenants.reduce((s, t) => s + tenantWorkerRequestsPerDay(t), 0);
  const growth = input.tenants.reduce((s, t) => s + tenantDbGrowthBytes(t, GROWTH_HORIZON_DAYS), 0);
  return {
    workerRequests: { projected: requests, allowed: (input.workerRequestsLimit ?? WORKERS_FREE_REQUESTS_PER_DAY) * ADMISSION_FRACTION },
    dbBytes: { projected: input.dbBytesUsed + growth, allowed: input.dbBytesLimit * ADMISSION_FRACTION },
  };
}

export interface CapacityAdmission {
  admitted: boolean;
  /** The resource that refuses the newcomer, if any. */
  limitedBy: "workerRequests" | "dbBytes" | null;
  /** How many more tenants of this plan fit, each at its plan's limits. */
  slots: number;
}

export function capacityAdmission(input: AdmissionInput, plan: string): CapacityAdmission {
  const room = capacityHeadroom(input);
  const load = newcomerLoad(plan);
  const perRequests = tenantWorkerRequestsPerDay(load);
  const perDb = load.products * DB_BYTES_PER_PRODUCT + tenantDbGrowthBytes(load, GROWTH_HORIZON_DAYS);
  const byRequests = Math.floor((room.workerRequests.allowed - room.workerRequests.projected) / perRequests);
  const byDb = Math.floor((room.dbBytes.allowed - room.dbBytes.projected) / perDb);
  const slots = Math.max(0, Math.min(byRequests, byDb));
  return {
    admitted: slots >= 1,
    limitedBy: slots >= 1 ? null : byRequests <= byDb ? "workerRequests" : "dbBytes",
    slots,
  };
}
