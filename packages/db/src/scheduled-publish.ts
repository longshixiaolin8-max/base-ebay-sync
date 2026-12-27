import { and, eq, inArray, sql } from "drizzle-orm";
import { approvedContentKey, CHANGED_AFTER_APPROVAL } from "./approved-content.js";
import type { Database } from "./client.js";
import { auditLog, channelListings, jobs } from "./schema.js";

/**
 * An approved eBay listing that waits for the time the seller chose: an ordinary publish job
 * that is not due yet, marked with `scheduledFor`. At that time the worker checks everything it
 * checks for any approval (the content is still what was approved, the price, the photos).
 * Waiting here rather than on eBay (offer.listingStartDate) keeps it changeable until then.
 */
export interface ScheduledPublish {
  at: Date;
  approvedContent: string | null;
}

const reservation = (tenantId: string, productIds: readonly string[]) =>
  and(
    eq(jobs.type, "ebay_sync"),
    eq(jobs.status, "pending"),
    sql`coalesce(${jobs.payload} ->> 'tenantId', '') = ${tenantId}`,
    sql`${jobs.payload} ->> 'type' = 'ebay_publish'`,
    sql`${jobs.payload} ->> 'scheduledFor' IS NOT NULL`,
    inArray(sql`${jobs.payload} ->> 'productId'`, [...productIds]),
  );

/** Puts the reservation in place of an earlier one of the same product. */
export async function schedulePublish(db: Database, payload: { type: "ebay_publish"; tenantId: string; productId: string; [key: string]: unknown }, at: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(jobs).where(reservation(payload.tenantId, [payload.productId]));
    await tx.insert(jobs).values({ type: "ebay_sync", payload: { ...payload, scheduledFor: at.toISOString() }, availableAt: at });
  });
}

/** Takes the reservation back. False when there is none (any more): it may have just started. */
export async function cancelScheduledPublish(db: Database, tenantId: string, productId: string): Promise<boolean> {
  return (await db.delete(jobs).where(reservation(tenantId, [productId])).returning({ id: jobs.id })).length > 0;
}

/** The products whose reserved time is still to come. */
export async function scheduledPublishes(db: Database, tenantId: string, productIds: readonly string[]): Promise<Map<string, ScheduledPublish>> {
  if (productIds.length === 0) return new Map();
  const rows = await db
    .select({
      productId: sql<string>`${jobs.payload} ->> 'productId'`,
      at: sql<string>`${jobs.payload} ->> 'scheduledFor'`,
      approvedContent: sql<string | null>`${jobs.payload} ->> 'approvedContent'`,
    })
    .from(jobs)
    .where(and(reservation(tenantId, productIds), sql`(${jobs.payload} ->> 'scheduledFor')::timestamptz > now()`));
  return new Map(rows.map((r) => [r.productId, { at: new Date(r.at), approvedContent: r.approvedContent }]));
}

/**
 * The English of a product was written again. A reservation of the same content stays; one of
 * other content is taken back now, so that the seller hears of it before the time comes.
 */
export async function settleScheduledPublish(db: Database, tenantId: string, productId: string, actor: string): Promise<"none" | "kept" | "dropped"> {
  const reserved = (await scheduledPublishes(db, tenantId, [productId])).get(productId);
  if (!reserved) return "none";
  if (reserved.approvedContent === (await approvedContentKey(db, tenantId, productId))) return "kept";
  if (!(await cancelScheduledPublish(db, tenantId, productId))) return "none";
  await db
    .update(channelListings)
    .set({ lastError: CHANGED_AFTER_APPROVAL, updatedAt: new Date() })
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay"), eq(channelListings.status, "pending_approval")));
  await db.insert(auditLog).values({ tenantId, actor, action: "ebay_publish_held_changed_after_approval", entityType: "product", entityId: productId });
  return "dropped";
}
