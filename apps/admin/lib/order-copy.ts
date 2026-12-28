import type { OrderStatus } from "@ai-ec/core";
import type { OrderShortage } from "../components/orders/types";

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  ORDER_RECEIVED: "新しい注文",
  PAID: "入金済み",
  ALLOCATED: "発送の準備中",
  SHIPPED: "発送済み",
  DELIVERED: "配達完了",
  CANCELLED: "キャンセル",
  RETURN_REQUESTED: "返品の申し出",
  RETURNED: "返品完了",
  REFUNDED: "返金済み",
};

/** What pressing the button records, in the seller's words. */
export const ORDER_ACTION_LABEL: Record<OrderStatus, string> = {
  ORDER_RECEIVED: "新しい注文に戻す",
  PAID: "入金を確認した",
  ALLOCATED: "発送の準備を始めた",
  SHIPPED: "発送した",
  DELIVERED: "届いた",
  CANCELLED: "キャンセルになった",
  RETURN_REQUESTED: "返品の申し出があった",
  RETURNED: "返品が戻ってきた",
  REFUNDED: "返金した",
};

/** Notes an unshipped order can carry; never needed before shipping it. */
const OPTIONAL_STATUSES: OrderStatus[] = ["PAID", "ALLOCATED"];

/** The buttons of an order: what usually comes next, and the notes nobody has to keep. */
export function orderActions(status: OrderStatus): { main: OrderStatus[]; optional: OrderStatus[] } {
  const next = validNextOrderStatuses(status);
  return { main: next.filter((s) => !OPTIONAL_STATUSES.includes(s)), optional: next.filter((s) => OPTIONAL_STATUSES.includes(s)) };
}

/** An order still to be sent: what the seller does on the site itself comes back here (decision 154). */
export function shippedOnSiteNote(order: { channel: string; quantity: number }): string {
  if (order.channel !== "ebay") return "BASE の管理画面で発送を済ませると、しばらくして、ここも自動で「発送済み」になります。";
  return order.quantity > 1
    ? "2個以上の注文です。eBay の画面で発送を済ませたときは、全部送ったあとで、ここでも「発送した」を押してください。"
    : "eBay の画面で発送を済ませると、しばらくして、ここも自動で「発送済み」になります。";
}

/** What else happens, or does not, when an order is moved to this status: said before the button is pressed. */
export function orderActionNote(next: OrderStatus, order: { channel: string; buyerEmail: string | null }): string | null {
  const site = order.channel === "ebay" ? "eBay" : "BASE";
  if (next === "SHIPPED" && site === "BASE") {
    return `BASE には送られません。BASE の管理画面でも発送済みにしてください(先に BASE で済ませると、ここは押さなくて大丈夫です)。${order.buyerEmail ? "更新すると、このサービスから購入者に発送のお知らせメールを送ります。" : ""}`;
  }
  if (next === "CANCELLED" || next === "REFUNDED") {
    return `ここで変わるのは、このサービスの記録だけです。購入者への${next === "CANCELLED" ? "キャンセルと返金" : "返金"}は、${site} の管理画面で行ってください。`;
  }
  return null;
}

/** What to mind about import duty: only while the order still has to be sent, and nobody confirmed it. */
export function dutyNotice(order: { status: OrderStatus; ddp: { status: string }; ddpConfirmedAt: string | null }): "required" | "unknown" | null {
  if (order.ddpConfirmedAt || !validNextOrderStatuses(order.status).includes("SHIPPED")) return null;
  return order.ddp.status === "required" || order.ddp.status === "unknown" ? order.ddp.status : null;
}

/**
 * More was sold than there is, and this order is one of those waiting for an item: how many are
 * missing, who else waits, and which one to give up (packages/core/src/double-sale.ts says why:
 * cancelling on eBay counts against the seller). Only names a BASE order there is one to cancel of.
 */
export function shortageNotice(order: { id: string; channel: string; shortage: OrderShortage | null }): string | null {
  if (!order.shortage) return null;
  const { missing, waiting } = order.shortage;
  const others = waiting.filter((o) => o.id !== order.id);
  const name = (o: { channel: string; externalOrderId: string }) => `${o.channel === "ebay" ? "eBay" : "BASE"} の注文 ${o.externalOrderId}`;
  const named = others.length > 2 ? `${others.slice(0, 2).map(name).join("、")} など${others.length}件` : `${others.map(name).join("、")} `;
  const lead = others.length > 0 ? `${named}と合わせて、在庫が${missing}個足りません。` : `この注文を送る在庫が、${missing}個足りません。`;
  const onBase = waiting.filter((o) => o.channel !== "ebay");
  const onEbay = waiting.length > onBase.length;
  if (onBase.length === 0) return `${lead}取り消せる BASE の注文はありません。eBay で取り消すと評価に響くので、同じ品を用意できないか先に確かめてください。`;
  const giveUp = onBase.length > 1 ? "BASE の注文のどれか" : onBase[0]!.id === order.id ? "この BASE の注文" : "BASE の注文";
  if (!onEbay) return `${lead}用意できないときは、${giveUp}を取り消して返金してください。`;
  return `${lead}用意できないときは、${order.channel === "ebay" ? "この eBay" : "eBay"} の注文を先に送り、${giveUp}を取り消してください(eBay で取り消すと、評価に響きます)。`;
}

/** Money already went back on eBay (decision 204): whether the item came back is for the seller to say. */
export function refundedOnEbayNote(order: { channel: string; status: OrderStatus; returnAmountUsdCents: number | null }): string | null {
  if (order.channel !== "ebay" || !order.returnAmountUsdCents || !validNextOrderStatuses(order.status).includes("RETURNED")) return null;
  return `買い手に $${(order.returnAmountUsdCents / 100).toFixed(2)} を返金しています。商品が戻ってきたら「${ORDER_ACTION_LABEL.RETURNED}」を押してください。在庫に戻せるようになります。`;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Next to a profit from which no fee was taken off because nobody knows it (null, unlike 0). eBay's
 * is filled in by the order check (decision 166): open orders up to 60 days, sent ones up to 14.
 */
export function unknownFeeNote(
  order: { channel: string; status: OrderStatus; ebayFeeUsdCents: number | null; paymentFeeUsdCents: number | null; ebayLineItemId: string | null; profitFinalizedAt: string | null; placedAt: string },
  now = Date.now(),
): string | null {
  if (order.status === "CANCELLED" || order.ebayFeeUsdCents !== null || order.paymentFeeUsdCents !== null) return null;
  if (order.channel !== "ebay") return "手数料が未入力なので、この利益からは引いていません。";
  const age = now - new Date(order.placedAt).getTime();
  const lookedUp =
    order.ebayLineItemId !== null &&
    order.profitFinalizedAt === null &&
    ((["ORDER_RECEIVED", "PAID", "ALLOCATED"].includes(order.status) && age < 60 * DAY) || (["SHIPPED", "DELIVERED"].includes(order.status) && age < 14 * DAY));
  return lookedUp
    ? "eBay の手数料は、eBay から分かりしだい自動で入ります。いまの利益からは、まだ引いていません。利益の確定は、入ったあとにしてください。"
    : "eBay の手数料が分からないので、この利益からは引いていません。";
}

/** Badge color class (see globals.css's .badge variants) for each order status. */
export const ORDER_STATUS_BADGE: Record<OrderStatus, string> = {
  ORDER_RECEIVED: "badge warn",
  PAID: "badge",
  ALLOCATED: "badge",
  SHIPPED: "badge ok",
  DELIVERED: "badge ok",
  CANCELLED: "badge error",
  RETURN_REQUESTED: "badge warn",
  RETURNED: "badge error",
  REFUNDED: "badge error",
};

/**
 * Mirrors @ai-ec/order.ts's own ALLOWED_TRANSITIONS exactly (the source of truth the backend
 * actually enforces) -- duplicated here, rather than imported, because @ai-ec/core's barrel
 * also re-exports hash.ts (node:crypto), which Next.js's client bundle can't resolve. Both
 * sides are pure data with no reason to diverge; a change to one must be mirrored in the other.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  ORDER_RECEIVED: ["SHIPPED", "PAID", "ALLOCATED", "CANCELLED"],
  PAID: ["SHIPPED", "ALLOCATED", "CANCELLED"],
  ALLOCATED: ["SHIPPED", "CANCELLED"],
  SHIPPED: ["DELIVERED", "RETURN_REQUESTED", "RETURNED"],
  DELIVERED: ["RETURN_REQUESTED", "RETURNED"],
  CANCELLED: [],
  RETURN_REQUESTED: ["RETURNED"],
  RETURNED: ["REFUNDED"],
  REFUNDED: [],
};

export function validNextOrderStatuses(status: OrderStatus): OrderStatus[] {
  return ALLOWED_TRANSITIONS[status];
}

export function isOrderStatusTerminal(status: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}
