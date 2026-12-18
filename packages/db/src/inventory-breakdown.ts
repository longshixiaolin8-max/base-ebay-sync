import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { calculateChannelAvailableQuantity } from "./inventory.js";
import { RESERVED_ORDER_STATUSES, listReservedOrdersForProduct } from "./orders.js";
import { channelListings, inventoryMaster, orders, productMaster } from "./schema.js";

export interface InventoryBreakdown {
  productId: string;
  onHand: number;
  reserved: number;
  available: number;
  safetyBuffer: number;
  sellableByChannel: Record<string, number>;
}

/**
 * Item #2 of the commercial-features round ("在庫を分離"). Maps onto inventory_master's
 * existing fields rather than introducing a parallel counter: on_hand and available are both
 * inventory_master.quantity (a sale is decremented from true stock the moment it's detected
 * -- see applySale -- there is no separate "picked but not yet shipped" hold state that would
 * need subtracting from it), and safety_buffer/sellable-per-channel are exactly the existing
 * safety_stock_buffer column and calculateChannelAvailableQuantity's result. `reserved` is
 * the one genuinely new figure: units tied up in orders placed but not yet shipped -- an
 * operational "how much am I on the hook to ship" metric for reporting, deliberately NOT
 * subtracted from on_hand/available, since applySale already subtracted those units from
 * true stock the moment the sale was detected -- subtracting them again here would double-count.
 */
export async function getInventoryBreakdown(db: Database, tenantId: string, productId: string): Promise<InventoryBreakdown | null> {
  const [product] = await db
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  const [inv] = await db
    .select()
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
    .limit(1);
  if (!product || !inv) return null;

  const reservedOrders = await listReservedOrdersForProduct(db, tenantId, productId);
  const reserved = reservedOrders.reduce((sum, o) => sum + o.quantity, 0);

  const listings = await db
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId)));
  const sellableByChannel: Record<string, number> = {};
  for (const listing of listings) {
    sellableByChannel[listing.channel] = calculateChannelAvailableQuantity(
      inv.quantity,
      inv.safetyStockBuffer,
      listing.channel,
      product.sourceChannel,
    );
  }

  return {
    productId,
    onHand: inv.quantity,
    reserved,
    available: inv.quantity,
    safetyBuffer: inv.safetyStockBuffer,
    sellableByChannel,
  };
}

/**
 * getInventoryBreakdown for many products at once: three queries in total, whatever the
 * number of products (the per-product version is four queries each, which made a 10-row
 * product list cost 40 queries). Same figures; products without inventory are absent.
 */
export async function getInventoryBreakdowns(db: Database, tenantId: string, productIds: string[]): Promise<Map<string, InventoryBreakdown>> {
  const result = new Map<string, InventoryBreakdown>();
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return result;

  const [stock, reservedRows, listings] = await Promise.all([
    db
      .select({
        productId: productMaster.id,
        sourceChannel: productMaster.sourceChannel,
        quantity: inventoryMaster.quantity,
        safetyStockBuffer: inventoryMaster.safetyStockBuffer,
      })
      .from(productMaster)
      .innerJoin(inventoryMaster, and(eq(inventoryMaster.productId, productMaster.id), eq(inventoryMaster.tenantId, tenantId)))
      .where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.id, ids))),
    db
      .select({ productId: orders.productId, reserved: sql<number>`coalesce(sum(${orders.quantity}), 0)::int` })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), inArray(orders.productId, ids), inArray(orders.status, RESERVED_ORDER_STATUSES)))
      .groupBy(orders.productId),
    db
      .select({ productId: channelListings.productId, channel: channelListings.channel })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), inArray(channelListings.productId, ids))),
  ]);

  const reservedBy = new Map(reservedRows.map((r) => [r.productId, r.reserved]));
  const channelsBy = new Map<string, string[]>();
  for (const l of listings) channelsBy.set(l.productId, [...(channelsBy.get(l.productId) ?? []), l.channel]);

  for (const row of stock) {
    const sellableByChannel: Record<string, number> = {};
    for (const channel of channelsBy.get(row.productId) ?? []) {
      sellableByChannel[channel] = calculateChannelAvailableQuantity(row.quantity, row.safetyStockBuffer, channel, row.sourceChannel);
    }
    result.set(row.productId, {
      productId: row.productId,
      onHand: row.quantity,
      reserved: reservedBy.get(row.productId) ?? 0,
      available: row.quantity,
      safetyBuffer: row.safetyStockBuffer,
      sellableByChannel,
    });
  }
  return result;
}
