import { doubleSaleNotice, dutyNotice } from "@/lib/order-copy";
import { Badge } from "@/components/ui/Badge";
import type { OrderRow } from "./types";

/** What needs a look before sending this order. */
export function OrderFlags({ order }: { order: OrderRow }) {
  return (
    <>
      {doubleSaleNotice(order) && <Badge tone="error">在庫が足りないかもしれません</Badge>}
      {dutyNotice(order) === "required" && <Badge tone="warn">関税の前払いが必要</Badge>}
      {dutyNotice(order) === "unknown" && <Badge tone="warn">関税の前払いを確認</Badge>}
      {order.belowAverageMargin && <Badge tone="warn">利益率が低い</Badge>}
    </>
  );
}
