import { canRetrySyncError } from "@ai-ec/core";
import { and, count, desc, eq, inArray, min, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import { productMaster, syncErrors, syncJobs } from "./schema.js";

/**
 * The seller's error list (decision 150). A failure is recorded every time it happens, so one
 * product eBay keeps refusing, or a connection down for a day, is many rows. The seller has one
 * thing to deal with: rows of the same kind, site and product are one entry with a count.
 */

/** Errors about one order (or one product not here yet): two orders of the same product are two things to deal with. */
const PER_ORDER_CODES = [
  "possible_double_sale",
  "ebay_cancel_requested",
  "ebay_sale_not_linked",
  "order_record_failed",
  "base_order_unread",
  "base_product_unread",
  "inventory_sync_failed",
  "channel_inventory_push_failed",
  "ebay_tracking_sync_failed",
  "shipping_notice_email_failed",
] as const;

const LIST_LIMIT = 200;
const HISTORY_LIMIT = 10;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type ErrorColumns = Record<"id" | "errorCode" | "channel" | "productId" | "jobId" | "payload", AnyPgColumn>;

/** What makes two rows the same thing. An order row that names neither its order nor its job stands alone. */
function matterKey(t: ErrorColumns): SQL<string> {
  const order = sql`coalesce(${t.payload}->>'externalOrderId', ${t.payload}->'sale'->>'externalOrderId', ${t.jobId}::text, ${t.payload}->>'externalProductId', ${t.id}::text)`;
  return sql<string>`concat_ws('|', ${t.errorCode}, coalesce(${t.channel}, ''), coalesce(${t.productId}::text, ''), case when ${inArray(t.errorCode, [...PER_ORDER_CODES])} then ${order} else '' end)`;
}

/** How many things are open, for counts beside the list: the same number the list shows. */
export function openErrorCount(): SQL<number> {
  return sql<number>`count(distinct ${matterKey(syncErrors)})::int`;
}

export type SyncErrorListItem = typeof syncErrors.$inferSelect & {
  productTitle: string | null;
  productSku: string | null;
  jobType: string | null;
  /** How many times it happened while open. */
  times: number;
  firstAt: Date;
  /** Whether 「もう一度試す」 is offered. */
  canRetry: boolean;
};

const joined = { error: syncErrors, productTitle: productMaster.title, productSku: productMaster.sku, jobType: syncJobs.type };

async function readRows(db: Database, where: SQL | undefined, limit: number): Promise<SyncErrorListItem[]> {
  const rows = await db
    .select(joined)
    .from(syncErrors)
    .leftJoin(productMaster, eq(productMaster.id, syncErrors.productId))
    .leftJoin(syncJobs, eq(syncJobs.id, syncErrors.jobId))
    .where(where)
    .orderBy(desc(syncErrors.createdAt))
    .limit(limit);
  return rows.map(({ error, ...rest }) => ({ ...error, ...rest, times: 1, firstAt: error.createdAt, canRetry: canRetrySyncError(error) }));
}

/** Open errors, one entry each (its latest row); or the closed ones, row by row. Newest first. */
export async function listSyncErrors(db: Database, tenantId: string, filter: { resolved: boolean; productId?: string }): Promise<SyncErrorListItem[]> {
  const where = and(
    eq(syncErrors.tenantId, tenantId),
    eq(syncErrors.resolved, filter.resolved),
    filter.productId ? eq(syncErrors.productId, filter.productId) : undefined,
  );
  if (filter.resolved) return readRows(db, where, LIST_LIMIT);

  const groups = await db
    .select({
      id: sql<string>`(array_agg(${syncErrors.id} order by ${syncErrors.createdAt} desc, ${syncErrors.id}))[1]`,
      times: count(),
      firstAt: min(syncErrors.createdAt),
    })
    .from(syncErrors)
    .where(where)
    .groupBy(matterKey(syncErrors))
    .orderBy(sql`max(${syncErrors.createdAt}) desc`)
    .limit(LIST_LIMIT);
  if (groups.length === 0) return [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const rows = await readRows(db, and(eq(syncErrors.tenantId, tenantId), inArray(syncErrors.id, [...byId.keys()])), LIST_LIMIT);
  return rows.map((r) => ({ ...r, times: byId.get(r.id)?.times ?? 1, firstAt: byId.get(r.id)?.firstAt ?? r.createdAt }));
}

/** One error, however old, with how often it happened and what else happened to its product. */
export async function getSyncError(db: Database, tenantId: string, id: string): Promise<{ error: SyncErrorListItem; history: SyncErrorListItem[] } | null> {
  if (!UUID.test(id)) return null;
  const [error] = await readRows(db, and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.id, id)), 1);
  if (!error) return null;
  const [[same], history] = await Promise.all([
    db.select({ times: count(), firstAt: min(syncErrors.createdAt) }).from(syncErrors).where(sameMatter(tenantId, id)),
    error.productId ? readRows(db, and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.productId, error.productId)), HISTORY_LIMIT) : [],
  ]);
  return { error: same && same.times > 0 ? { ...error, times: same.times, firstAt: same.firstAt ?? error.firstAt } : error, history };
}

const shown = alias(syncErrors, "shown");

/**
 * The open rows that are the same thing as row `id`, up to the moment of that row: one that
 * happened after the seller's screen was loaded has not been seen, so it stays open.
 */
function sameMatter(tenantId: string, id: string): SQL {
  return and(
    eq(syncErrors.tenantId, tenantId),
    eq(syncErrors.resolved, false),
    sql`exists (select 1 from ${syncErrors} as "shown" where ${shown.id} = ${id} and ${shown.tenantId} = ${tenantId} and ${matterKey(shown)} = ${matterKey(syncErrors)} and ${syncErrors.createdAt} <= ${shown.createdAt})`,
  )!;
}

/** Closes an entry of the list: that row and the earlier ones like it. Returns how many were open. */
export async function closeSyncError(db: Database, tenantId: string, id: string): Promise<number> {
  if (!UUID.test(id)) return 0;
  const closed = await db.update(syncErrors).set({ resolved: true }).where(sameMatter(tenantId, id)).returning({ id: syncErrors.id });
  return closed.length;
}

/**
 * Work that had failed went through: what it reported is over. `jobId` is the sync_jobs row an
 * error points to, or the queued job named in its payload. Returns how many were open.
 */
export async function closeJobErrors(db: Database, tenantId: string, jobId: string, errorCode: string): Promise<number> {
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.errorCode, errorCode),
        eq(syncErrors.resolved, false),
        or(eq(syncErrors.jobId, jobId), sql`${syncErrors.payload}->>'jobId' = ${jobId}`),
      ),
    )
    .returning({ id: syncErrors.id });
  return closed.length;
}

/** An order that could not be recorded now is: its error is over. Returns how many were open. */
export async function closeOrderRecordErrors(
  db: Database,
  order: { tenantId: string; channel: string; externalOrderId: string; productId: string },
): Promise<number> {
  const closed = await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(
      and(
        eq(syncErrors.tenantId, order.tenantId),
        eq(syncErrors.channel, order.channel),
        eq(syncErrors.productId, order.productId),
        eq(syncErrors.errorCode, "order_record_failed"),
        eq(syncErrors.resolved, false),
        sql`${syncErrors.payload}->>'externalOrderId' = ${order.externalOrderId}`,
      ),
    )
    .returning({ id: syncErrors.id });
  return closed.length;
}
