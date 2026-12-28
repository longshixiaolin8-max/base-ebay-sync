import Link from "next/link";
import { LoadFailed } from "@/components/Skeleton";
import { Tabs } from "@/components/ui/Tabs";
import { LinkIcon } from "@/components/icons";
import { EventTimeline } from "./EventTimeline";
import { StockRebuildBox } from "./StockRebuildBox";
import type { InventoryProductRow, ProductDetail, SyncTraceEntry } from "./types";

interface ProductDetailPanelProps {
  row: InventoryProductRow;
  detail: ProductDetail | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  activeTab: "overview" | "history";
  onTabChange: (tab: "overview" | "history") => void;
  syncTrace: SyncTraceEntry[];
  syncTraceLoading: boolean;
  syncTraceFailed: boolean;
  onRetryTrace: () => void;
  onExpandHistory: () => void;
  historyExpanded: boolean;
  onNotify: (message: string, kind?: "success") => void;
  onStockChanged: () => Promise<void>;
  possibleDoubleSaleErrorId: string | null;
  mismatchErrorId: string | null;
  /** Absent on a phone, where "back to the list" is above the panel. */
  onClose?: () => void;
}

export function ProductDetailPanel({
  row,
  detail,
  loading,
  failed,
  onRetry,
  activeTab,
  onTabChange,
  syncTrace,
  syncTraceLoading,
  syncTraceFailed,
  onRetryTrace,
  onExpandHistory,
  historyExpanded,
  onNotify,
  onStockChanged,
  possibleDoubleSaleErrorId,
  mismatchErrorId,
  onClose,
}: ProductDetailPanelProps) {
  const categoryLabel = detail?.draft?.categoryCandidates[0]?.label ?? null;

  return (
    <div className="card inventory-detail-panel">
      {onClose && (
        <button type="button" className="icon-button inventory-detail-close" onClick={onClose} aria-label="閉じる">
          ✕
        </button>
      )}

      <div className="inventory-detail-header">
        {row.images[0] ? <img src={row.images[0]} alt="" className="inventory-detail-thumb" /> : <div className="inventory-detail-thumb inventory-detail-thumb-empty" aria-hidden="true" />}
        <div>
          <h3>{row.title}</h3>
          <div className="inventory-detail-meta">商品番号: {row.sku}</div>
          {categoryLabel && <div className="inventory-detail-meta">{categoryLabel}</div>}
        </div>
        <Link href={`/products/detail?id=${row.id}`} className="icon-button" aria-label="商品詳細ページを開く" title="商品詳細ページを開く">
          <LinkIcon width={16} height={16} />
        </Link>
      </div>

      <Tabs
        tabs={[
          { id: "overview", label: "概要" },
          { id: "history", label: "これまでの動き" },
        ]}
        active={activeTab}
        onChange={(id) => onTabChange(id as "overview" | "history")}
      />

      {activeTab === "overview" ? (
        failed && !detail ? (
          <LoadFailed onRetry={onRetry} />
        ) : loading || !detail ? (
          <p className="inventory-detail-loading">読み込み中...</p>
        ) : (
          <div className="inventory-detail-overview">
            <dl className="inventory-detail-rows">
              <div>
                <dt>在庫</dt>
                <dd>{detail.inventory?.onHand ?? "—"}</dd>
              </div>
              <div>
                <dt>取り置き</dt>
                <dd>{row.safetyStockBuffer}</dd>
              </div>
              {detail.listings.map((l) => (
                <div key={l.channel}>
                  <dt>{l.channel === "base" ? "BASE" : "eBay"} に出す数</dt>
                  <dd>{detail.inventory?.sellableByChannel[l.channel] ?? "—"}</dd>
                </div>
              ))}
            </dl>

            {possibleDoubleSaleErrorId && (
              <Link href={`/sync-errors/detail?id=${possibleDoubleSaleErrorId}`} className="inventory-detail-alert-link">
                売り越しの疑いがあります。確かめる
              </Link>
            )}
            {mismatchErrorId && (
              <Link href={`/sync-errors/detail?id=${mismatchErrorId}`} className="inventory-detail-alert-link">
                サイトに違う数が出ています。確かめる
              </Link>
            )}

            <div className="section-eyebrow" style={{ marginTop: "1rem" }}>
              在庫を記録と照らし合わせる
            </div>
            <StockRebuildBox productId={row.id} onNotify={onNotify} onApplied={onStockChanged} />
          </div>
        )
      ) : (
        <div className="inventory-detail-history">
          {syncTraceLoading ? (
            <p className="inventory-detail-loading">読み込み中...</p>
          ) : syncTraceFailed ? (
            <LoadFailed onRetry={onRetryTrace} />
          ) : (
            <>
              <EventTimeline entries={syncTrace} />
              {!historyExpanded && syncTrace.length >= 20 && (
                <button type="button" className="secondary" onClick={onExpandHistory}>
                  もっと前の動きも見る
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
