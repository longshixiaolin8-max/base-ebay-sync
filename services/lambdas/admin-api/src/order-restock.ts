/**
 * After a sale: an order that was cancelled (before shipping) or whose item came back (returned,
 * then refunded) leaves the item in the seller's hands, but the sale already took it off both
 * sites' stock. Nothing puts it back on its own: this service does not learn of cancellations
 * from BASE or eBay. So the order offers the seller one step: put the order's units back, the
 * same way as setting the stock on the product page (BASE first, then here, then eBay; refused
 * when the stock moved since the seller looked). Done at most once per order.
 *
 * A returned item back in stock is not spent (decision 205): its purchase cost leaves the returned
 * order's profit, and is counted on the order that sells it next. Otherwise it came off twice.
 */
import { auditLog, type Database, inventoryMaster, orders, setOrderCost, unitsToPutBack } from "@ai-ec/db";
import { and, desc, eq } from "drizzle-orm";
import { type ProductEditDeps, ProductEditError } from "./product-edit.js";
import { editStock, STOCK_MAX, type StockEditResult } from "./product-stock.js";

/** The item is back with the seller: cancelled before shipping, or returned. */
export const RESTOCKABLE_STATUSES: readonly string[] = ["CANCELLED", "RETURNED", "REFUNDED"];

export const ORDER_RESTOCKED_ACTION = "order_restocked";
/** The seller said the item does not go back on sale (broken, never came back): off やること, still possible later. */
export const ORDER_RESTOCK_DECLINED_ACTION = "order_restock_declined";

export interface OrderRestockState {
  /** Whether the button is offered. */
  eligible: boolean;
  /** Why not, in Japanese, when the order's state allows it but something else does not. */
  reason?: string;
  /** Why it is fewer than the order's own quantity, in Japanese. */
  note?: string;
  /** Units that go back: what the order took from the stock, less what another order is waiting for. */
  quantity: number;
  /** The product's stock now (what the seller sees), or null without an inventory record. */
  stock: number | null;
  /** Already put back from this order. */
  restocked?: { at: string; before: number; after: number; /** The cost (per item) no longer taken off this order. */ costTakenOffJpy?: number };
  /** When the seller said the stock stays out, unless it was put back after all. */
  declinedAt?: string;
}

async function loadOrder(db: Database, tenantId: string, orderId: string) {
  const [order] = await db
    .select({ id: orders.id, productId: orders.productId, quantity: orders.quantity, status: orders.status, costJpy: orders.costJpy })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .limit(1);
  if (!order) throw new ProductEditError("product_not_found", "この注文が見つかりません。");
  return order;
}

async function declinedAt(db: Database, tenantId: string, orderId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ at: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, ORDER_RESTOCK_DECLINED_ACTION), eq(auditLog.entityType, "order"), eq(auditLog.entityId, orderId)))
    .limit(1);
  return row?.at.toISOString();
}

/** The item sold on both sites: one of the orders got no stock, and what the other gives up is for it. */
function notAllText(quantity: number, back: { units: number; neverTaken: number; owed: number }): string | undefined {
  if (back.units >= quantity) return undefined;
  const byHand = "数が違うときは、商品のページで在庫数を直してください。";
  const why = [
    back.neverTaken > 0 && (back.neverTaken >= quantity ? "この注文は、在庫が足りなくなったあとに入りました。在庫は減っていないので、戻すものはありません。" : `この注文のうち ${back.neverTaken} 個は、もともと在庫が足りず、減らしていません。`),
    back.owed > 0 && back.neverTaken < quantity && `同じ商品に、在庫が足りない注文がほかにあります。${Math.min(back.owed, quantity - back.neverTaken)} 個はその注文の分なので、在庫には戻しません。`,
  ].filter(Boolean);
  return [...why, byHand].join("");
}

/** Nothing is written to BASE or eBay: the stock is as the sale left it. */
export async function declineRestock(db: Database, tenantId: string, actor: string, orderId: string): Promise<{ declinedAt: string }> {
  const order = await loadOrder(db, tenantId, orderId);
  if (!RESTOCKABLE_STATUSES.includes(order.status)) throw new ProductEditError("invalid_edit", "キャンセル・返品済み・返金済みの注文だけです。");
  if (await previousRestock(db, tenantId, orderId)) throw new ProductEditError("nothing_to_restore", "この注文の在庫はもう戻してあります。");
  const before = await declinedAt(db, tenantId, orderId);
  if (before) return { declinedAt: before };
  const [row] = await db
    .insert(auditLog)
    .values({ tenantId, actor, action: ORDER_RESTOCK_DECLINED_ACTION, entityType: "order", entityId: orderId, after: { productId: order.productId } })
    .returning({ at: auditLog.createdAt });
  return { declinedAt: row!.at.toISOString() };
}

async function previousRestock(db: Database, tenantId: string, orderId: string): Promise<OrderRestockState["restocked"]> {
  const [row] = await db
    .select({ at: auditLog.createdAt, before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, tenantId),
        eq(auditLog.action, ORDER_RESTOCKED_ACTION),
        eq(auditLog.entityType, "order"),
        eq(auditLog.entityId, orderId),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  if (!row) return undefined;
  const before = (row.before as { stock?: number } | null)?.stock ?? 0;
  const recorded = row.after as { stock?: number; costTakenOffJpy?: number } | null;
  return { at: row.at.toISOString(), before, after: recorded?.stock ?? 0, ...(recorded?.costTakenOffJpy ? { costTakenOffJpy: recorded.costTakenOffJpy } : {}) };
}

export async function orderRestockState(db: Database, tenantId: string, orderId: string): Promise<OrderRestockState> {
  const order = await loadOrder(db, tenantId, orderId);
  const [inventory] = await db
    .select({ quantity: inventoryMaster.quantity })
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, order.productId)))
    .limit(1);
  const stock = inventory?.quantity ?? null;
  const base: Omit<OrderRestockState, "eligible"> = { quantity: order.quantity, stock };
  if (!RESTOCKABLE_STATUSES.includes(order.status)) return { ...base, eligible: false };
  const restocked = await previousRestock(db, tenantId, orderId);
  if (restocked) return { ...base, eligible: false, restocked };
  const back = await unitsToPutBack(db, tenantId, orderId);
  base.quantity = back.units;
  const notAll = notAllText(order.quantity, back);
  if (back.units === 0) return { ...base, eligible: false, reason: notAll };
  if (notAll) base.note = notAll;
  const declined = await declinedAt(db, tenantId, orderId);
  if (declined) base.declinedAt = declined;
  if (stock === null) return { ...base, eligible: false, reason: "この商品の在庫の記録がありません。" };
  if (stock + back.units > STOCK_MAX) return { ...base, eligible: false, reason: `在庫数が上限(${STOCK_MAX.toLocaleString()}個)を超えるため戻せません。` };
  return { ...base, eligible: true };
}

/**
 * Puts the order's units back. `seen` is the stock the seller saw next to the button: the new
 * number is seen + the units it gives back, and nothing is written when the stock is no longer
 * `seen` (a sale or a change on BASE since).
 */
export async function restockOrder(
  deps: ProductEditDeps,
  orderId: string,
  seen: number,
): Promise<StockEditResult & { before: number; after: number; costTakenOffJpy?: number }> {
  const { db, tenantId } = deps;
  if (!Number.isInteger(seen) || seen < 0) throw new ProductEditError("invalid_edit", "画面を読み込み直してから押してください。");
  const order = await loadOrder(db, tenantId, orderId);
  if (!RESTOCKABLE_STATUSES.includes(order.status)) {
    throw new ProductEditError("invalid_edit", "在庫を戻せるのは、キャンセル・返品済み・返金済みの注文だけです。");
  }
  if (await previousRestock(db, tenantId, orderId)) {
    throw new ProductEditError("nothing_to_restore", "この注文の在庫はもう戻してあります。");
  }
  const back = await unitsToPutBack(db, tenantId, orderId);
  if (back.units === 0) throw new ProductEditError("nothing_to_restore", notAllText(order.quantity, back) ?? "戻す在庫がありません。");
  const after = seen + back.units;
  if (after > STOCK_MAX) throw new ProductEditError("invalid_edit", `在庫数が上限(${STOCK_MAX.toLocaleString()}個)を超えるため戻せません。`);
  const result = await editStock(deps, order.productId, { seen, stock: after });
  // Recorded once BASE (or this service, for a product without BASE) holds the new number; a
  // failure on BASE changed nothing and leaves the button for another try.
  let takenOff = {};
  if (result.base?.status !== "failed") {
    // A cancelled order counts no profit at all, so its cost is left as it was.
    const returned = order.status !== "CANCELLED";
    if (returned && order.costJpy) takenOff = { costTakenOffJpy: order.costJpy };
    await db.insert(auditLog).values({
      tenantId,
      actor: deps.actor,
      action: ORDER_RESTOCKED_ACTION,
      entityType: "order",
      entityId: orderId,
      before: { stock: seen },
      after: { stock: after, productId: order.productId, changeId: result.changeId, ebay: result.ebay?.status ?? null, ...takenOff },
    });
    if (returned) await setOrderCost(db, tenantId, orderId, 0);
  }
  return { ...result, before: seen, after, ...takenOff };
}
