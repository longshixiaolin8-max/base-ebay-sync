import {
  type CapacityAdmission,
  type CapacityHeadroom,
  PLATFORM_PAID_TIER,
  type TenantLoad,
  WORKERS_FREE_REQUESTS_PER_DAY,
  capacityAdmission,
  capacityHeadroom,
  freeTierLimitFor,
} from "@ai-ec/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { getScalingPolicy } from "./scaling.js";

/**
 * Every tenant that costs capacity (the workers' tenants) with its actual load: plan,
 * managed products, and listings the reconciliation reads one by one. One query.
 */
export async function listTenantLoads(db: Database): Promise<TenantLoad[]> {
  const rows = await db.execute<{ plan: string; products: string; listings: string }>(sql`
    SELECT t.plan,
      (SELECT count(*) FROM product_master p WHERE p.tenant_id = t.id)::text AS products,
      (SELECT count(*) FROM channel_listings l
        WHERE l.tenant_id = t.id AND l.status = 'published' AND l.channel <> 'base')::text AS listings
    FROM tenants t
    WHERE t.status <> 'pending_payment' AND (t.status <> 'canceled' OR t.marketplace_offboarded_at IS NULL)`);
  return [...rows].map((r) => ({ plan: r.plan, products: Number(r.products), perItemListings: Number(r.listings) }));
}

export interface CapacityAdmissionReport extends CapacityAdmission {
  headroom: CapacityHeadroom;
  tenants: number;
}

/**
 * Whether one more tenant on `plan` fits the capacity left (V14.2), measured now: the
 * database's real size, every tenant's real catalog, and the limits of the tiers in use.
 */
export async function measureCapacityAdmission(db: Database, plan: string): Promise<CapacityAdmissionReport> {
  const [tenants, policy, sizeRows] = await Promise.all([
    listTenantLoads(db),
    getScalingPolicy(db),
    db.execute<{ bytes: string }>(sql`SELECT pg_database_size(current_database())::text AS bytes`),
  ]);
  const input = {
    tenants,
    dbBytesUsed: Number([...sizeRows][0]!.bytes),
    dbBytesLimit: freeTierLimitFor("dbStorage", policy.activeUpgrades),
    workerRequestsLimit: policy.activeUpgrades.includes("cloudflare_workers_paid")
      ? PLATFORM_PAID_TIER.cloudflareWorkersPaidIncludedRequestsPerMonth.value / 30
      : WORKERS_FREE_REQUESTS_PER_DAY,
  };
  return { ...capacityAdmission(input, plan), headroom: capacityHeadroom(input), tenants: tenants.length };
}
