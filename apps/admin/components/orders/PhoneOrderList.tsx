import { ChevronIcon } from "@/components/icons";
import { ORDER_STATUS_BADGE, ORDER_STATUS_LABEL } from "@/lib/order-copy";
import { OrderFlags } from "./OrderFlags";
import type { OrderRow } from "./types";

/** The orders on a phone: tap one to see where it goes and mark it sent. */
export function PhoneOrderList({ orders, usdPerJpy, onOpen }: { orders: OrderRow[]; usdPerJpy: number | null; onOpen: (id: string) => void }) {
  return (
    <ul className="review-list">
      {orders.map((o) => (
        <li key={o.id}>
          <button type="button" className="review-list-item" onClick={() => onOpen(o.id)}>
            {o.product?.images[0] ? <img src={o.product.images[0]} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
            <span className="review-list-body">
              <span className="review-list-title">{o.product?.title ?? "(商品が見つかりません)"}</span>
              <span className="order-list-line">
                <span className={ORDER_STATUS_BADGE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</span>
                <OrderFlags order={o} />
              </span>
              <span className="order-list-line">
                <span>{o.channel === "ebay" ? "eBay" : "BASE"}</span>
                <span>{new Date(o.placedAt).toLocaleDateString("ja-JP")}</span>
                {o.profit.priceMissing ? <span>金額不明</span> : usdPerJpy && <span>¥{Math.round(o.profit.revenueUsdCents / 100 / usdPerJpy).toLocaleString()}</span>}
                {o.quantity > 1 && <strong>{o.quantity}個</strong>}
              </span>
            </span>
            <ChevronIcon className="review-list-chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
