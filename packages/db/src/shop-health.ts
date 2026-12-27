import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

/** The work a shop has in the queue. Named one by one: the index on jobs starts with the type. */
const SHOP_JOB_TYPES = ["ai_generate", "ebay_sync", "inventory_sync"] as const;

export interface ShopHealth {
  /** Differences between the stock here and on a site: found since then, and still open. */
  stock: { found: number; open: number };
  /** Products whose English text was made since then, and those it still could not be made for. */
  english: { made: number; open: number };
  /** Work given up on since then, by job type. Types with none are left out. */
  stopped: { type: string; count: number }[];
}

/**
 * The figures of the システムの状態 page, of this shop alone (decision 163). The number of stopped
 * jobs used to be that of every shop together, so one shop saw the failures of another.
 */
export async function getShopHealth(db: Database, tenantId: string, since: Date): Promise<ShopHealth> {
  const from = sql`${since.toISOString()}::timestamptz`;
  const types = sql.join(SHOP_JOB_TYPES.map((t) => sql`${t}`), sql`, `);
  const [errors, [drafts], stopped] = await Promise.all([
    db.execute<{ error_code: string; found: number; open: number }>(sql`
      SELECT error_code,
        (count(*) FILTER (WHERE created_at >= ${from}))::int AS found,
        (count(DISTINCT coalesce(product_id, id)) FILTER (WHERE NOT resolved))::int AS open
      FROM sync_errors
      WHERE tenant_id = ${tenantId} AND error_code IN ('inventory_drift', 'ai_generate_failed') AND (created_at >= ${from} OR NOT resolved)
      GROUP BY error_code`),
    db.execute<{ made: number }>(sql`
      SELECT count(DISTINCT product_id)::int AS made FROM ai_listing_draft WHERE tenant_id = ${tenantId} AND created_at >= ${from}`),
    db.execute<{ type: string; count: number }>(sql`
      SELECT type, count(*)::int AS count FROM jobs
      WHERE type IN (${types}) AND status = 'dead' AND coalesce(payload ->> 'tenantId', '') = ${tenantId} AND updated_at >= ${from}
      GROUP BY type ORDER BY type`),
  ]);
  const of = (code: string) => [...errors].find((e) => e.error_code === code);
  return {
    stock: { found: of("inventory_drift")?.found ?? 0, open: of("inventory_drift")?.open ?? 0 },
    english: { made: drafts?.made ?? 0, open: of("ai_generate_failed")?.open ?? 0 },
    stopped: [...stopped].map(({ type, count }) => ({ type, count })),
  };
}
