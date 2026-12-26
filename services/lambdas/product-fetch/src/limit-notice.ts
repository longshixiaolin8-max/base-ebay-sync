/**
 * The notice that BASE products are left out because the plan's product slots are full
 * (errorCode "product_quota_exceeded", decision 161). The shop is read every 15 minutes and used
 * to add a row each time, and the notice stayed after slots were freed. Now it is said once, and
 * again only for a product not named before; it is over once there is a free slot, or none of the
 * products it names is left out any more.
 */
import { syncErrors, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, desc, eq, sql } from "drizzle-orm";

const CODE = "product_quota_exceeded";
const standing = (tenantId: string) =>
  and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, CODE), sql`coalesce(${syncErrors.payload} ->> 'over', '') <> 'true'`);
const skusOf = () => sql`(CASE WHEN jsonb_typeof(${syncErrors.payload} -> 'skus') = 'array' THEN ${syncErrors.payload} -> 'skus' ELSE '[]'::jsonb END)`;

export async function reportLeftOut(db: Database, tenantId: string, left: { skus: string[]; currentCount: number; limit: number }): Promise<void> {
  if (left.skus.length === 0) return;
  const skus = JSON.stringify(left.skus);
  // Compared in the database: a large shop's list is not read back for every page.
  const earlier = await db
    .select({ id: syncErrors.id, resolved: syncErrors.resolved, named: sql<boolean>`${skusOf()} @> ${skus}::jsonb` })
    .from(syncErrors)
    .where(standing(tenantId))
    .orderBy(desc(syncErrors.createdAt));
  // Also when the seller closed it: they know about these products.
  if (earlier.some((e) => e.named)) return;
  const open = earlier.find((e) => !e.resolved);
  if (open) {
    await db
      .update(syncErrors)
      .set({
        payload: sql`${syncErrors.payload} || jsonb_build_object('limit', ${left.limit}::int, 'currentCount', ${left.currentCount}::int, 'skus',
          (SELECT jsonb_agg(DISTINCT sku) FROM jsonb_array_elements_text(${skusOf()} || ${skus}::jsonb) AS named(sku)))`,
      })
      .where(eq(syncErrors.id, open.id));
    return;
  }
  await recordSyncError(db, {
    tenantId,
    channel: "base",
    productId: null,
    errorCode: CODE,
    errorMessage: `Tenant has reached its plan's product limit (${left.limit}); new products are not imported`,
    payload: left,
  });
}

/** After an import: closes the notice if it is over. Marked, so that the next time the slots fill up is reported. */
export async function closeLeftOut(db: Database, tenantId: string, hasFreeSlot: boolean): Promise<void> {
  // The import keeps the products it leaves out in product_candidates, and takes them out again when they come in.
  const allCameIn = sql`NOT EXISTS (SELECT 1 FROM product_candidates AS waiting WHERE waiting.tenant_id = ${tenantId} AND ${skusOf()} ? waiting.sku)`;
  await db
    .update(syncErrors)
    .set({ resolved: true, payload: { over: "true" } })
    .where(and(standing(tenantId), hasFreeSlot ? undefined : allCameIn));
}
