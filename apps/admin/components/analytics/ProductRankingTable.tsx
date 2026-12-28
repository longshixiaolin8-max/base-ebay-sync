import Link from "next/link";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { ChevronIcon } from "@/components/icons";
import { Tabs } from "@/components/ui/Tabs";
import { useIsPhone } from "@/lib/use-is-phone";
import type { RankedProduct } from "./types";

const MEDALS = ["🥇", "🥈", "🥉"];

/** What the profit does not count yet. */
const beforeCost = (p: RankedProduct) => (p.costMissingOrders === 0 ? null : p.costMissingOrders === p.orderCount ? "仕入れを引く前" : `${p.costMissingOrders}件は仕入れを引く前`);

export function ProductRankingTable({
  products,
  loading,
  failed,
  onRetry,
  sort,
  onSortChange,
  formatJpy,
}: {
  products: RankedProduct[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  sort: "revenue" | "profit" | "orders" | "turnover";
  onSortChange: (s: "revenue" | "profit" | "orders" | "turnover") => void;
  formatJpy: (jpy: number) => string;
}) {
  const isPhone = useIsPhone();
  return (
    <div className="card card-pad analytics-block">
      <div className="analytics-ranking-header">
        <h2>よく売れている商品</h2>
        <Tabs
          tabs={[
            { id: "revenue", label: "売上" },
            { id: "profit", label: "利益" },
            { id: "orders", label: "注文数" },
            { id: "turnover", label: "入れかわり" },
          ]}
          active={sort}
          onChange={(id) => onSortChange(id as typeof sort)}
        />
      </div>

      {loading ? (
        <SkeletonRows />
      ) : failed ? (
        <LoadFailed onRetry={onRetry} />
      ) : products.length === 0 ? (
        <EmptyState>この期間はまだ注文がありません。</EmptyState>
      ) : isPhone ? (
        <ul className="review-list">
          {products.map((p, i) => (
            <li key={p.productId}>
              <Link href={`/products/detail?id=${p.productId}`} className="review-list-item" style={{ textDecoration: "none" }}>
                {p.images[0] ? <img src={p.images[0]} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
                <span className="review-list-body">
                  <span className="review-list-title">{MEDALS[i] ?? `${i + 1}.`} {p.title ?? "(商品が見つかりません)"}</span>
                  <span className="order-list-line">
                    <span>売上 {formatJpy(p.revenueJpy)}</span>
                    <span>利益 {formatJpy(p.profitJpy)}</span>
                    <span>注文 {p.orderCount}件</span>
                    {sort === "turnover" && p.turnoverRate != null && <span>入れかわり {p.turnoverRate}回</span>}
                  </span>
                  {beforeCost(p) && <span className="order-list-line">利益: {beforeCost(p)}</span>}
                </span>
                <ChevronIcon className="review-list-chevron" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="table-wrapper">
          <table className="fit-table">
            <thead>
              <tr>
                <th>#</th>
                <th>商品</th>
                <th>売上</th>
                <th>利益</th>
                <th>注文数</th>
                <th>在庫の入れかわり</th>
                <th aria-label="アクション" />
              </tr>
            </thead>
            <tbody>
              {products.map((p, i) => (
                <tr key={p.productId}>
                  <td>{MEDALS[i] ?? i + 1}</td>
                  <td>
                    <div className="inventory-row-product">
                      {p.images[0] ? <img src={p.images[0]} alt="" className="inventory-row-thumb" /> : <div className="inventory-row-thumb inventory-row-thumb-empty" aria-hidden="true" />}
                      <div>
                        {p.title ?? "(商品が見つかりません)"}
                        <div className="job-queue-sku">{p.sku ?? "—"}</div>
                      </div>
                    </div>
                  </td>
                  <td>{formatJpy(p.revenueJpy)}</td>
                  <td>
                    {formatJpy(p.profitJpy)}
                    {beforeCost(p) && <div className="job-queue-sku">{beforeCost(p)}</div>}
                  </td>
                  <td>{p.orderCount}</td>
                  <td>{p.turnoverRate != null ? `${p.turnoverRate}回` : "—"}</td>
                  <td>
                    <Link href={`/products/detail?id=${p.productId}`} className="secondary" style={{ whiteSpace: "nowrap" }}>
                      詳細を見る
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
