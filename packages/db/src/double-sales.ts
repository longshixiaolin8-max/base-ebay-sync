import { UNSHIPPED_ORDER_STATUSES } from "@ai-ec/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { orders, syncErrors } from "./schema.js";

type Site = "base" | "ebay";
const waits = (o: { status: string }) => (UNSHIPPED_ORDER_STATUSES as readonly string[]).includes(o.status);

/** Per product with an open notice: its orders, oldest first, each with the units there was none for, and the open notices. */
async function shortSales(db: Database, tenantId: string, productId?: string) {
  const isNotice = and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, "possible_double_sale"));
  const open = await db
    .select({ id: syncErrors.id, productId: syncErrors.productId, channel: syncErrors.channel, payload: syncErrors.payload })
    .from(syncErrors)
    .where(and(isNotice, eq(syncErrors.resolved, false), productId ? eq(syncErrors.productId, productId) : undefined));
  const productIds = [...new Set(open.flatMap((n) => (n.productId ? [n.productId] : [])))];
  if (productIds.length === 0) return [];
  // The closed notices too: a cancelled order that was short had not taken all of its quantity.
  const [notices, all] = await Promise.all([
    db.select({ productId: syncErrors.productId, channel: syncErrors.channel, payload: syncErrors.payload }).from(syncErrors).where(and(isNotice, inArray(syncErrors.productId, productIds))),
    db
      .select({ id: orders.id, productId: orders.productId, channel: orders.channel, externalOrderId: orders.externalOrderId, status: orders.status, quantity: orders.quantity, createdAt: orders.createdAt, cancelledAt: orders.cancelledAt })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), inArray(orders.productId, productIds)))
      .orderBy(orders.createdAt),
  ]);
  type Notice = (typeof notices)[number];
  const isOf = (n: Notice, o: (typeof all)[number]) => n.productId === o.productId && n.channel === o.channel && n.payload?.externalOrderId === o.externalOrderId;
  const shortOf = (o: (typeof all)[number]) => {
    const notice = notices.find((n) => isOf(n, o));
    if (!notice) return 0;
    const { short } = notice.payload ?? {};
    return Math.min(o.quantity, typeof short === "number" ? short : o.quantity);
  };
  return productIds.map((id) => {
    const own = all.filter((o) => o.productId === id).map((o) => ({ ...o, short: shortOf(o) }));
    // A notice whose order is not on record yet is left alone.
    const known = open.filter((n) => n.productId === id).flatMap((n) => {
      const order = own.find((o) => isOf(n, o));
      return order ? [{ id: n.id, order }] : [];
    });
    return { productId: id, orders: own, known };
  });
}
type ShortSale = Awaited<ReturnType<typeof shortSales>>[number];

const missingOf = (sale: ShortSale) => sale.known.filter((n) => n.order.status !== "CANCELLED").reduce((sum, n) => sum + n.order.short, 0);
/** Items that orders up to this one had taken, and gave back since by being cancelled. */
const freedFor = (sale: ShortSale, order: ShortSale["orders"][number]) =>
  sale.orders.filter((o) => o.createdAt <= order.createdAt && o.status === "CANCELLED" && o.cancelledAt && o.cancelledAt >= order.createdAt).reduce((sum, o) => sum + o.quantity - o.short, 0);

/**
 * Closes the notices of orders there was no stock for (possible_double_sale) that are settled:
 * - that order was cancelled;
 * - orders that came before it were cancelled since, and free as many items as all the short ones miss;
 * - or it and every order before it are off the seller's hands, so nobody waits for an item.
 * One item sent to the later buyer settles nothing: the first one still waits.
 * Called after an order changes; returns how many were closed.
 */
export async function closeSettledDoubleSales(db: Database, tenantId: string, productId: string): Promise<number> {
  const [sale] = await shortSales(db, tenantId, productId);
  if (!sale) return 0;
  const missing = missingOf(sale);
  const settled = sale.known.filter(({ order }) => {
    if (order.status === "CANCELLED") return true;
    if (!sale.orders.some((o) => o.createdAt <= order.createdAt && waits(o))) return true;
    return freedFor(sale, order) >= missing;
  });
  if (settled.length === 0) return 0;
  await db.update(syncErrors).set({ resolved: true }).where(and(eq(syncErrors.tenantId, tenantId), inArray(syncErrors.id, settled.map((n) => n.id))));
  return settled.length;
}

/** More of a product was sold than there is: how many are missing, and every order still waiting for one, oldest first. */
export interface Shortage {
  missing: number;
  waiting: Array<{ id: string; channel: Site; externalOrderId: string; quantity: number }>;
}

/** The shop's open shortages, by product. */
export async function openShortages(db: Database, tenantId: string): Promise<Map<string, Shortage>> {
  const out = new Map<string, Shortage>();
  for (const sale of await shortSales(db, tenantId)) {
    const waiting = sale.orders.filter(waits).map((o) => ({ id: o.id, channel: o.channel as Site, externalOrderId: o.externalOrderId, quantity: o.quantity }));
    const last = sale.known.at(-1);
    if (!last || waiting.length === 0) continue;
    const latest = sale.known.reduce((a, n) => (n.order.createdAt > a.createdAt ? n.order : a), last.order);
    const missing = missingOf(sale) - freedFor(sale, latest);
    const wanted = waiting.reduce((sum, o) => sum + o.quantity, 0);
    // The notice is still open, so at least one is.
    out.set(sale.productId, { missing: Math.min(wanted, Math.max(1, missing)), waiting });
  }
  return out;
}
