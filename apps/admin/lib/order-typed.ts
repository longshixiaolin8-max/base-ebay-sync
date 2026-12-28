import type { OrderStatus } from "@ai-ec/core";
import { orderActions } from "./order-copy";
import type { OrderCostFields } from "./order-extra";
import { canSendTracking } from "./order-tracking";

/** Everything typed with a status change. */
export interface ExtraFields extends OrderCostFields {
  trackingNumber: string;
  shippingCarrierCode: string;
}

export interface TrackingFields {
  trackingNumber: string;
  carrier: string;
}

/** What was typed for one order and is not saved yet. Kept by order: looking at another one loses nothing. */
export interface OrderTyped {
  nextStatus: OrderStatus | null;
  extra: ExtraFields;
  ddpConfirmed: boolean;
  /** 「追跡番号を eBay に送る」 and 「仕入れ値」; null while they hold what is saved. */
  resend: TrackingFields | null;
  cost: string | null;
}

export const NOTHING_TYPED: OrderTyped = {
  nextStatus: null,
  extra: { shippingCostJpy: "", ebayFeeUsdCents: "", paymentFeeUsdCents: "", adSpendUsdCents: "", fxCostUsdCents: "", returnAmountUsdCents: "", trackingNumber: "", shippingCarrierCode: "" },
  ddpConfirmed: false,
  resend: null,
  cost: null,
};

/** Something that would have to be typed again. A chosen button alone is not, nor what has no box on the screen now. */
export const holdsTyped = (t: OrderTyped): boolean =>
  t.resend !== null || t.cost !== null || (t.nextStatus !== null && Object.values(extraFor(t.nextStatus, t.extra)).some((v) => v.trim() !== ""));

/**
 * What of it the order still has a place for. It may have moved on since (sent on the site itself,
 * cancelled): then the button and its boxes are gone, and nothing there is waiting to be saved.
 */
export function typedNow(order: Parameters<typeof canSendTracking>[0] & { status: OrderStatus }, t: OrderTyped): OrderTyped {
  const { main, optional } = orderActions(order.status);
  const stepGone = t.nextStatus !== null && ![...main, ...optional].includes(t.nextStatus);
  return {
    ...t,
    ...(stepGone ? { nextStatus: null, ddpConfirmed: false } : {}),
    resend: canSendTracking(order) ? t.resend : null,
    cost: order.status === "CANCELLED" ? null : t.cost,
  };
}

export const asksForRefund = (next: OrderStatus): boolean => next === "RETURNED" || next === "REFUNDED";

/**
 * Only what the chosen button has a box for. The others are off the screen, and may hold what was
 * typed under another button: a refund typed and then "delivered" used to be recorded.
 */
export function extraFor(next: OrderStatus, extra: ExtraFields): ExtraFields {
  return {
    ...extra,
    ...(asksForRefund(next) ? {} : { returnAmountUsdCents: "" }),
    ...(next === "SHIPPED" ? {} : { trackingNumber: "", shippingCarrierCode: "" }),
  };
}
