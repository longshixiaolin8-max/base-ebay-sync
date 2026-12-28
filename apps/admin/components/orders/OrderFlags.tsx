import { dutyNotice } from "@/lib/order-copy";
import { Badge } from "@/components/ui/Badge";
import type { OrderRow } from "./types";

/** What needs a look before sending this order. */
export function OrderFlags({ order }: { order: OrderRow }) {
  return (
    <>
      {order.hasPossibleDoubleSale && <Badge tone="error">二重に売れたかもしれません</Badge>}
      {dutyNotice(order) === "required" && <Badge tone="warn">関税の前払いが必要</Badge>}
      {dutyNotice(order) === "unknown" && <Badge tone="warn">関税の前払いを確認</Badge>}
      {order.belowAverageMargin && <Badge tone="warn">利益率が低い</Badge>}
    </>
  );
}
