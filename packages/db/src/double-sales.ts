import { UNSHIPPED_ORDER_STATUSES } from "@ai-ec/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { orders, syncErrors } from "./schema.js";

/**
 * Closes the notices of orders there was no stock for (possible_double_sale) that are settled:
 * - that order was cancelled;
 * - orders that came before it were cancelled since, and free as many items as all the short ones miss;
 * - or it and every order before it are off the seller's hands, so nobody waits for an item.
 * One item sent to the later buyer settles nothing: the first one still waits.
 * Called after an order changes; returns how many were closed.
 */
export async function closeSettledDoubleSales(db: Database, tenantId: string, productId: string): Promise<number> {
  const notices = await db
    .select({ id: syncErrors.id, channel: syncErrors.channel, payload: syncErrors.payload })
    .from(syncErrors)
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.productId, productId), eq(syncErrors.errorCode, "possible_double_sale"), eq(syncErrors.resolved, false)));
  if (notices.length === 0) return 0;
  const all = await db
    .select({ channel: orders.channel, externalOrderId: orders.externalOrderId, status: orders.status, quantity: orders.quantity, createdAt: orders.createdAt, cancelledAt: orders.cancelledAt })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.productId, productId)));

  // A notice whose order is not on record yet is left alone.
  const known = notices.flatMap((n) => {
    const order = all.find((o) => o.channel === n.channel && o.externalOrderId === n.payload?.externalOrderId);
    const { short } = n.payload ?? {};
    return order ? [{ id: n.id, order, short: typeof short === "number" ? short : order.quantity }] : [];
  });
  const missing = known.filter((n) => n.order.status !== "CANCELLED").reduce((sum, n) => sum + n.short, 0);
  const settled = known.filter(({ order }) => {
    if (order.status === "CANCELLED") return true;
    const upToIt = all.filter((o) => o.createdAt <= order.createdAt);
    if (!upToIt.some((o) => (UNSHIPPED_ORDER_STATUSES as readonly string[]).includes(o.status))) return true;
    const freed = upToIt.filter((o) => o.status === "CANCELLED" && o.cancelledAt && o.cancelledAt >= order.createdAt).reduce((sum, o) => sum + o.quantity, 0);
    return freed >= missing;
  });
  if (settled.length === 0) return 0;
  await db.update(syncErrors).set({ resolved: true }).where(and(eq(syncErrors.tenantId, tenantId), inArray(syncErrors.id, settled.map((n) => n.id))));
  return settled.length;
}
