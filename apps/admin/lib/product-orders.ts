import type { OrderStatus } from "@ai-ec/core";
import { japanDate, shortDate } from "./japan-date";
import { ORDER_STATUS_LABEL } from "./order-copy";

export interface ProductOrder {
  id: string;
  channel: string;
  externalOrderId: string;
  status: OrderStatus;
  quantity: number;
  placedAt: string;
}

/** One order on a product's page. The link shows that order alone, however old it is. */
export function productOrderLine(o: ProductOrder): { what: string; status: string; href: string } {
  const day = japanDate(0, Date.parse(o.placedAt));
  return {
    what: `${shortDate(day)} ${o.channel === "ebay" ? "eBay" : "BASE"} で ${o.quantity}点`,
    status: ORDER_STATUS_LABEL[o.status],
    href: `/orders/?${new URLSearchParams({ q: o.externalOrderId, from: day, id: o.id }).toString()}`,
  };
}
