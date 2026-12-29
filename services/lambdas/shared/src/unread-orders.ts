import { syncErrors, type Database } from "@ai-ec/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { recordSyncError } from "./observability.js";

/**
 * Orders BASE lists but cannot show (decision 252). The other orders are taken in all the same; the
 * seller is told about this one, and that notice is also what brings it back: it is read again by
 * its own number, however long ago it was placed.
 */
export const BASE_ORDER_UNREAD_CODE = "base_order_unread";
/** Read again for this long; the seller has dealt with it on BASE by then. */
const TRY_FOR_MS = 7 * 24 * 60 * 60 * 1000;
/** Of these, at most this many at each poll, in turn. */
const AT_ONCE = 3;

export interface UnreadOrders {
  /** Every open one: passed over in the list. */
  all: string[];
  /** The ones to read this time. */
  now: string[];
}

const open = (tenantId: string, account: string) =>
  and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, BASE_ORDER_UNREAD_CODE), eq(syncErrors.resolved, false), sql`${syncErrors.payload}->>'account' = ${account}`);
const orderNumber = sql<string>`${syncErrors.payload}->>'externalOrderId'`;

export async function openUnreadOrders(db: Database, tenantId: string, account: string, now: Date): Promise<UnreadOrders> {
  const rows = await db
    .select({ id: orderNumber })
    .from(syncErrors)
    .where(and(open(tenantId, account), gte(syncErrors.createdAt, new Date(now.getTime() - TRY_FOR_MS))))
    .orderBy(syncErrors.createdAt, orderNumber);
  const all = [...new Set(rows.map((r) => r.id))];
  const start = all.length > AT_ONCE ? Math.floor(now.getTime() / 60_000) % all.length : 0;
  return { all, now: [...all.slice(start), ...all.slice(0, start)].slice(0, AT_ONCE) };
}

/** `failed`: could not be read this time. `read`: earlier ones that now were. */
export async function saveUnreadOrders(db: Database, tenantId: string, account: string, before: UnreadOrders, failed: string[], read: string[]): Promise<void> {
  for (const externalOrderId of new Set(failed)) {
    if (before.all.includes(externalOrderId)) continue;
    await recordSyncError(db, {
      tenantId,
      // No channel: one order says nothing about BASE as a whole, which isChannelIsolated reads from these rows.
      channel: null,
      productId: null,
      errorCode: BASE_ORDER_UNREAD_CODE,
      errorMessage: `BASE の注文 ${externalOrderId} が「注文」の一覧に出ていません。BASE の画面でこの注文を確かめて、発送してください。`,
      payload: { externalOrderId, account },
    });
  }
  if (read.length > 0) await db.update(syncErrors).set({ resolved: true }).where(and(open(tenantId, account), inArray(orderNumber, read)));
}
