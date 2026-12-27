import Link from "next/link";
import { productOrderLine, type ProductOrder } from "@/lib/product-orders";

const SHOWN = 5;

/** The latest orders of one product, each opening on the 注文 screen. */
export function ProductOrders({ orders }: { orders: ProductOrder[] }) {
  if (orders.length === 0) return null;
  return (
    <section className="card card-pad">
      <div className="section-eyebrow">この商品の注文（{orders.length}件）</div>
      <div style={{ marginTop: "0.3rem" }}>
        {orders.slice(0, SHOWN).map((o) => {
          const line = productOrderLine(o);
          return (
            <Link key={o.id} href={line.href} className="dashboard-sync-row product-order-row">
              <span>{line.what}</span>
              <span className="badge">{line.status}</span>
            </Link>
          );
        })}
      </div>
      {orders.length > SHOWN && <p className="inventory-detail-hint">新しい{SHOWN}件です。前の注文は、「注文」の画面で商品名を入れると探せます。</p>}
    </section>
  );
}
