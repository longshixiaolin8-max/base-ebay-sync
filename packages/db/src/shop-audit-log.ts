import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { aiListingDraft, auditLog, orders, productMaster, syncErrors } from "./schema.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The records that belong to one product, by the kind of thing an entry names. */
const OF_PRODUCT = { ai_listing_draft: aiListingDraft, order: orders, sync_error: syncErrors } as const;

/**
 * The newest records of one shop, each with the name of the product it is about. Never those
 * without a shop (tenant_id NULL): they are the platform's own, and a password reset carries the
 * email address of whoever asked for it. The address of the person who runs the service, on what
 * they did for the shop, is left out as well.
 */
export async function listShopAuditLog(db: Database, tenantId: string, limit = 200) {
  const entries = await db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId)).orderBy(desc(auditLog.createdAt)).limit(limit);
  const idsOf = (type: string) => [...new Set(entries.filter((e) => e.entityType === type && UUID.test(e.entityId)).map((e) => e.entityId))];

  const titles = new Map<string, string>();
  const named = async (type: string, rows: Promise<Array<{ id: string; title: string }>>) => {
    for (const row of await rows) titles.set(`${type}/${row.id}`, row.title);
  };
  const products = idsOf("product");
  await Promise.all([
    products.length > 0 &&
      named(
        "product",
        db.select({ id: productMaster.id, title: productMaster.title }).from(productMaster).where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.id, products))),
      ),
    ...Object.entries(OF_PRODUCT).map(([type, table]) => {
      const ids = idsOf(type);
      if (ids.length === 0) return null;
      return named(
        type,
        db
          .select({ id: table.id, title: productMaster.title })
          .from(table)
          .innerJoin(productMaster, eq(productMaster.id, table.productId))
          .where(and(eq(productMaster.tenantId, tenantId), inArray(table.id, ids))),
      );
    }),
  ]);

  return entries.map((e) => ({
    ...e,
    actor: e.actor.startsWith("operator:") ? "operator:" : e.actor,
    productTitle: titles.get(`${e.entityType}/${e.entityId}`) ?? null,
  }));
}
