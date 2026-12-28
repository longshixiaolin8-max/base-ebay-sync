import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Checkbox } from "@/components/ui/Checkbox";
import { Pagination } from "@/components/ui/Pagination";
import { confirmWithoutCostNote } from "@/lib/cost-missing";
import { orderDeductions } from "@/lib/order-deductions";
import { ORDER_STATUS_BADGE, ORDER_STATUS_LABEL } from "@/lib/order-copy";
import type { ReactNode } from "react";
import { OrderFlags } from "./OrderFlags";
import type { OrderRow } from "./types";

interface OrdersTableProps {
  orders: OrderRow[];
  /** Null while it is not known. */
  total: number | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  usdPerJpy: number | null;
  q: string;
  onQChange: (v: string) => void;
  /** The other filters, beside the search box. */
  filters: ReactNode;
  page: number;
  pageSize: number;
  onPageChange: (p: number) => void;
  onPageSizeChange: (n: number) => void;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  selectedOrderId: string | null;
  onSelectRow: (id: string) => void;
  onBulkFinalize: () => void;
  bulkFinalizing: boolean;
}

function jpy(n: number): string {
  return `¥${n.toLocaleString()}`;
}

export function OrdersTable({
  orders,
  total,
  loading,
  failed,
  onRetry,
  usdPerJpy,
  q,
  onQChange,
  filters,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  selectedOrderId,
  onSelectRow,
  onBulkFinalize,
  bulkFinalizing,
}: OrdersTableProps) {
  const visibleOrders = orders;
  const confirmNote = confirmWithoutCostNote(visibleOrders.filter((o) => selectedIds.has(o.id)));
  const allSelected = visibleOrders.length > 0 && visibleOrders.every((o) => selectedIds.has(o.id));

  return (
    <div className="card card-pad">
      <div className="orders-table-toolbar">
        <h2>注文一覧{total !== null && `(全${total.toLocaleString()}件)`}</h2>
      </div>
      <div className="orders-table-filters">
        <input type="text" className="inventory-search-input" aria-label="注文を探す" placeholder="注文番号・商品名で探す" value={q} onChange={(e) => onQChange(e.target.value)} />
        {filters}
      </div>

      {selectedIds.size > 0 && (
        <div className="inventory-bulk-bar">
          <span>{selectedIds.size}件を選んでいます</span>
          <button type="button" className="secondary" onClick={onBulkFinalize} disabled={bulkFinalizing}>
            {bulkFinalizing ? "確定中..." : "選んだ注文の利益を確定"}
          </button>
          {confirmNote && <span className="inventory-detail-hint" style={{ flexBasis: "100%" }}>{confirmNote}</span>}
        </div>
      )}

      {loading ? (
        <SkeletonRows />
      ) : failed ? (
        <LoadFailed onRetry={onRetry} />
      ) : visibleOrders.length === 0 ? (
        <EmptyState>該当する注文はありません。</EmptyState>
      ) : (
        <div className="table-wrapper orders-list">
          <table>
            <thead>
              <tr>
                <th>
                  <Checkbox checked={allSelected} onChange={onToggleSelectAll} label="すべて選択" labelHidden />
                </th>
                <th>注文</th>
                <th>状態</th>
                <th>売れた金額</th>
                <th>利益</th>
              </tr>
            </thead>
            <tbody>
              {visibleOrders.map((o) => (
                <tr key={o.id} data-active={o.id === selectedOrderId} onClick={() => onSelectRow(o.id)} style={{ cursor: "pointer" }}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={selectedIds.has(o.id)} onChange={() => onToggleSelect(o.id)} label={`${o.externalOrderId}を選択`} labelHidden />
                  </td>
                  <td>
                    <div className="inventory-row-product">
                      {o.product?.images[0] ? <img src={o.product.images[0]} alt="" className="inventory-row-thumb" /> : <div className="inventory-row-thumb inventory-row-thumb-empty" aria-hidden="true" />}
                      <div>
                        {/* The row's own click does the opening; the button is what the keyboard reaches. */}
                        <button type="button" className="orders-row-open" aria-expanded={o.id === selectedOrderId}>
                          {o.product?.title ?? "(商品が見つかりません)"}
                          {o.quantity > 1 && ` × ${o.quantity}個`}
                        </button>
                        <div className="job-queue-sku">
                          {o.channel === "ebay" ? "eBay" : "BASE"} {o.externalOrderId}
                        </div>
                        <div className="job-queue-sku">{new Date(o.placedAt).toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>
                        <div className="order-list-line">
                          <OrderFlags order={o} />
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={ORDER_STATUS_BADGE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</span>
                  </td>
                  <td>{o.profit.priceMissing ? "不明" : usdPerJpy ? jpy(Math.round(o.profit.revenueUsdCents / 100 / usdPerJpy)) : "—"}</td>
                  <td>
                    {usdPerJpy && o.status !== "CANCELLED" && !o.profit.priceMissing ? jpy(Math.round(o.profit.netProfitUsdCents / 100 / usdPerJpy)) : "—"}
                    {orderDeductions(o, usdPerJpy).map((d) => (
                      <div key={d} className="job-queue-sku" style={{ whiteSpace: "nowrap" }}>
                        {d}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total !== null && <Pagination page={page} totalPages={Math.max(1, Math.ceil(total / pageSize))} onPageChange={onPageChange} pageSize={pageSize} onPageSizeChange={onPageSizeChange} totalCount={total} />}
    </div>
  );
}
