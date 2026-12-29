import { type CustomerUse, startOfJstMonth } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

/**
 * What every contract has used this month, in one query: the operator's screen reads all shops
 * at once, so nothing here is asked shop by shop. AI and eBay counters reset on the UTC month,
 * photos on the Japanese one (usage.ts), and products are the ones the plan's limit counts.
 *
 * Two contracts whose oldest or newest BASE item is the same one are the same BASE shop (an item
 * number belongs to one shop): someone who signed up again, for another free trial for example.
 */
export async function listCustomerUse(db: Pick<Database, "execute">, now: Date = new Date()): Promise<CustomerUse[]> {
  const utcMonth = sql`${new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()}::timestamptz`;
  const jstMonth = sql`${startOfJstMonth(now).toISOString()}::timestamptz`;
  const rows = await db.execute<{
    id: string;
    name: string;
    plan: string;
    status: string;
    contracted: boolean;
    trial_ends_at: string | Date | null;
    products: number;
    ai: number;
    ai_cost: number;
    ebay: number;
    photos: number;
    same_shop: string[] | null;
  }>(sql`
    WITH managed AS (
      SELECT p.tenant_id, count(*)::int AS n
      FROM product_master p LEFT JOIN inventory_master i ON i.product_id = p.id
      WHERE p.status <> 'archived' OR i.quantity > 0
      GROUP BY p.tenant_id
    ), used AS (
      SELECT tenant_id,
        sum("count") FILTER (WHERE metric = 'ai_generation' AND period_start = ${utcMonth})::int AS ai,
        sum("count") FILTER (WHERE metric = 'ai_cost_mjpy' AND period_start = ${utcMonth})::int AS ai_cost,
        sum("count") FILTER (WHERE metric = 'ebay_sync' AND period_start = ${utcMonth})::int AS ebay,
        sum("count") FILTER (WHERE metric = 'photo_upload' AND period_start = ${jstMonth})::int AS photos
      FROM usage_counters
      WHERE period_start IN (${utcMonth}, ${jstMonth})
      GROUP BY tenant_id
    ), ends AS (
      SELECT t.id AS tenant_id, t.name, e.sku
      FROM tenants t
      CROSS JOIN LATERAL (
        (SELECT sku FROM product_master WHERE tenant_id = t.id AND sku LIKE 'base-%' ORDER BY sku LIMIT 1)
        UNION
        (SELECT sku FROM product_master WHERE tenant_id = t.id AND sku LIKE 'base-%' ORDER BY sku DESC LIMIT 1)
      ) e
    ), same AS (
      SELECT a.tenant_id, array_agg(DISTINCT b.name) AS names
      FROM ends a JOIN ends b ON b.sku = a.sku AND b.tenant_id <> a.tenant_id
      GROUP BY a.tenant_id
    )
    SELECT t.id, t.name, t.plan, t.status, t.stripe_subscription_id IS NOT NULL AS contracted, t.trial_ends_at,
      COALESCE(m.n, 0) AS products, COALESCE(u.ai, 0) AS ai, COALESCE(u.ai_cost, 0) AS ai_cost,
      COALESCE(u.ebay, 0) AS ebay, COALESCE(u.photos, 0) AS photos, s.names AS same_shop
    FROM tenants t
    LEFT JOIN managed m ON m.tenant_id = t.id
    LEFT JOIN used u ON u.tenant_id = t.id
    LEFT JOIN same s ON s.tenant_id = t.id
    WHERE t.status <> 'pending_payment'`);
  return [...rows].map((r) => ({
    id: r.id,
    name: r.name,
    plan: r.plan,
    status: r.status,
    contracted: r.contracted,
    trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null,
    products: r.products,
    aiGenerations: r.ai,
    aiCostMilliJpy: r.ai_cost,
    ebaySyncs: r.ebay,
    photos: r.photos,
    sameShopAs: r.same_shop ?? [],
  }));
}
