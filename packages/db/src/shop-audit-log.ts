import { and, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { aiListingDraft, auditLog, orders, productMaster, syncErrors } from "./schema.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** What 「操作の記録」 shows. */
export const AUDIT_LOG_MAX = 200;

/** That a site was left alone because it did not answer or no longer takes the login. */
export const SITE_PAUSE_ACTIONS = ["channel_isolated_skip", "other_channel_isolated_skip"] as const;

/** The records that belong to one product, by the kind of thing an entry names. */
const OF_PRODUCT = { ai_listing_draft: aiListingDraft, order: orders, sync_error: syncErrors } as const;

/**
 * The newest records of one shop, each with the name of the product it is about. Never those
 * without a shop (tenant_id NULL): they are the platform's own, and a password reset carries the
 * email address of whoever asked for it. The address of the person who runs the service, on what
 * they did for the shop, is left out as well. With `productId`, the newest about that product and
 * its English, however many the shop has had since. Of the records that a site was left alone,
 * written every minute until decision 259, the newest of each day (in Japan) stands for the rest.
 */
export async function listShopAuditLog(db: Database, tenantId: string, { limit = AUDIT_LOG_MAX, productId }: { limit?: number; productId?: string } = {}) {
  if (productId !== undefined && !UUID.test(productId)) return [];
  const about =
    productId === undefined
      ? undefined
      : or(
          and(eq(auditLog.entityType, "product"), eq(auditLog.entityId, productId)),
          and(
            eq(auditLog.entityType, "ai_listing_draft"),
            inArray(
              auditLog.entityId,
              db
                .select({ id: sql<string>`${aiListingDraft.id}::text` })
                .from(aiListingDraft)
                .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId))),
            ),
          ),
        );
  const japanDay = sql`(${auditLog.createdAt} AT TIME ZONE 'Asia/Tokyo')::date`;
  const pauseOfTheDay = db
    .selectDistinctOn([auditLog.action, auditLog.entityId, japanDay], { id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), inArray(auditLog.action, [...SITE_PAUSE_ACTIONS])))
    .orderBy(auditLog.action, auditLog.entityId, japanDay, desc(auditLog.createdAt));
  const notRepeated = or(notInArray(auditLog.action, [...SITE_PAUSE_ACTIONS]), inArray(auditLog.id, pauseOfTheDay));
  const entries = await db.select().from(auditLog).where(and(eq(auditLog.tenantId, tenantId), about, notRepeated)).orderBy(desc(auditLog.createdAt)).limit(limit);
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
