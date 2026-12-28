"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { bulkRebuildConfirm, bulkRebuildNothing, type StockRebuild } from "@/lib/stock-rebuild-copy";
import { useOpenedRow } from "@/lib/use-opened-row";
import { useRequireAuth } from "@/lib/use-require-auth";
import { Topbar } from "@/components/Topbar";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { KpiCard } from "@/components/ui/KpiCard";
import { AlertIcon, BoxIcon, ShieldIcon } from "@/components/icons";
import { InventoryHealthBar } from "@/components/inventory/InventoryHealthBar";
import { InventoryTrendChart } from "@/components/inventory/InventoryTrendChart";
import { HowItWorksCard } from "@/components/inventory/HowItWorksCard";
import { InventoryTable } from "@/components/inventory/InventoryTable";
import { ProductDetailPanel } from "@/components/inventory/ProductDetailPanel";
import type { InventoryHealthByChannel, InventoryKpi, InventoryProductRow, InventoryTrendPoint, ProductDetail, SyncErrorRow, SyncTraceEntry } from "@/components/inventory/types";

export default function InventoryPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();

  const [products, setProducts] = useState<InventoryProductRow[]>([]);
  const [total, setTotal] = useState(0);
  const [inventoryKpi, setInventoryKpi] = useState<InventoryKpi | null>(null);
  const [healthByChannel, setHealthByChannel] = useState<InventoryHealthByChannel | null>(null);
  const [trend, setTrend] = useState<InventoryTrendPoint[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  /** Only the latest answer counts, for the list and for the opened product. */
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

  const [q, setQ] = useState("");
  const [diffStatus, setDiffStatus] = useState("all");
  const [channel, setChannel] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkReconstructing, setBulkReconstructing] = useState(false);

  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const selectedNow = useRef<string | null>(null);
  selectedNow.current = selectedProductId;
  const { isPhone, sideRef, openOnPhone, backToList } = useOpenedRow(selectedProductId, setSelectedProductId);
  const [detail, setDetail] = useState<ProductDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "history">("overview");
  const [syncTrace, setSyncTrace] = useState<SyncTraceEntry[]>([]);
  const [syncTraceLoading, setSyncTraceLoading] = useState(false);
  const [syncTraceFailed, setSyncTraceFailed] = useState(false);
  const traceRequest = useRef(0);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [possibleDoubleSaleErrorId, setPossibleDoubleSaleErrorId] = useState<string | null>(null);
  const [mismatchErrorId, setMismatchErrorId] = useState<string | null>(null);

  const loadProducts = useCallback(async () => {
    const request = ++listRequest.current;
    setListLoading(true);
    try {
      const params = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (q.trim()) params.set("q", q.trim());
      if (diffStatus !== "all") params.set("diffStatus", diffStatus);
      if (channel !== "all") params.set("channel", channel);
      const res = await apiGet<{
        products: InventoryProductRow[];
        total: number;
        inventoryKpi: InventoryKpi;
        inventoryHealthByChannel: InventoryHealthByChannel;
        inventoryTrend: InventoryTrendPoint[];
      }>(`/admin/products/list?${params.toString()}`);
      if (request !== listRequest.current) return;
      setListFailed(false);
      setProducts(res.products);
      setTotal(res.total);
      setInventoryKpi(res.inventoryKpi);
      setHealthByChannel(res.inventoryHealthByChannel);
      setTrend(res.inventoryTrend);
    } catch (err) {
      if (request !== listRequest.current) return;
      setListFailed(true);
      setSelectedIds(new Set()); // chosen in a list that is no longer shown
      notify(`在庫一覧を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === listRequest.current) setListLoading(false);
    }
  }, [page, pageSize, q, diffStatus, channel, notify]);

  const loadDetail = useCallback(async (productId: string) => {
    // Asked again after a correction, when another product was opened meanwhile: that one stays.
    if (productId !== selectedNow.current) return;
    const request = ++detailRequest.current;
    setDetailLoading(true);
    setDetailFailed(false);
    try {
      const [d, errors] = await Promise.all([
        apiGet<ProductDetail>(`/admin/products/${productId}`),
        apiGet<{ syncErrors: SyncErrorRow[] }>(`/admin/sync-errors?resolved=false&productId=${productId}`),
      ]);
      if (request !== detailRequest.current) return;
      setDetail(d);
      const doubleSale = errors.syncErrors.find((e) => e.errorCode === "possible_double_sale");
      setPossibleDoubleSaleErrorId(doubleSale?.id ?? null);
      setMismatchErrorId(errors.syncErrors.find((e) => e.errorCode === "inventory_drift")?.id ?? null);
    } catch (err) {
      if (request !== detailRequest.current) return;
      setDetailFailed(true);
      notify(`商品詳細を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }, [notify]);

  const loadSyncTrace = useCallback(async (productId: string, limit: number) => {
    const request = ++traceRequest.current;
    setSyncTraceLoading(true);
    setSyncTraceFailed(false);
    try {
      const res = await apiGet<SyncTraceEntry[] | { entries: SyncTraceEntry[] }>(`/admin/products/${productId}/sync-trace?limit=${limit}`);
      if (request === traceRequest.current) setSyncTrace(Array.isArray(res) ? res : res.entries);
    } catch (err) {
      if (request !== traceRequest.current) return;
      setSyncTraceFailed(true);
      notify(`これまでの動きを読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === traceRequest.current) setSyncTraceLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (ready) void loadProducts();
  }, [ready, loadProducts]);

  useEffect(() => {
    setDetail(null); // never the numbers of the product before
    setSyncTrace([]);
    if (!selectedProductId) {
      detailRequest.current++;
      traceRequest.current++;
      setActiveTab("overview");
      setHistoryExpanded(false);
      return;
    }
    void loadDetail(selectedProductId);
    void loadSyncTrace(selectedProductId, 20);
    setActiveTab("overview");
    setHistoryExpanded(false);
  }, [selectedProductId, loadDetail, loadSyncTrace]);

  function selectRow(id: string) {
    setSelectedProductId((current) => (current === id ? null : id));
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedIds((prev) => (prev.size === products.length ? new Set() : new Set(products.map((p) => p.id))));
  }

  /** Reads every selected product's numbers, asks once with the list, then changes only those. */
  async function handleBulkReconstruct() {
    setBulkReconstructing(true);
    try {
      const chosen = products.filter((p) => selectedIds.has(p.id));
      const checked = await Promise.all(
        chosen.map(async (p) => ({ id: p.id, title: p.title, preview: await apiGet<StockRebuild>(`/admin/products/${p.id}/reconstruct-inventory`).catch(() => null) })),
      );
      const seen = checked.filter((c): c is typeof c & { preview: StockRebuild } => c.preview !== null);
      const failed = checked.length - seen.length;
      const wrong = seen.filter((c) => c.preview.drifted);
      if (wrong.length === 0) {
        notify(bulkRebuildNothing(seen.map((c) => c.preview), failed), failed > 0 ? undefined : "success");
        return;
      }
      if (!window.confirm(bulkRebuildConfirm(wrong))) return;
      const results = await Promise.all(
        wrong.map((c) => apiPost<{ applied: boolean }>(`/admin/products/${c.id}/reconstruct-inventory`, {}).catch(() => null)),
      );
      const applied = results.filter((r) => r?.applied).length;
      const notDone = results.filter((r) => r === null).length + failed;
      notify(`${applied}件の在庫を直しました。${notDone > 0 ? `${notDone}件はできませんでした。もう一度お試しください。` : ""}`, notDone > 0 ? undefined : "success");
      setSelectedIds(new Set());
      await loadProducts();
    } catch (err) {
      notify(`在庫を直せませんでした: ${apiErrorText(err)}`);
    } finally {
      setBulkReconstructing(false);
    }
  }

  function handleExpandHistory() {
    if (!selectedProductId) return;
    setHistoryExpanded(true);
    void loadSyncTrace(selectedProductId, 100);
  }

  const selectedRow = products.find((p) => p.id === selectedProductId) ?? null;

  const table = (
    <InventoryTable
      products={products}
      total={listFailed || (listLoading && products.length === 0) ? null : total}
      loading={listLoading}
      failed={listFailed}
      onRetry={() => void loadProducts()}
      q={q}
      onQChange={(v) => {
        setQ(v);
        setPage(1);
      }}
      diffStatus={diffStatus}
      onDiffStatusChange={(v) => {
        setDiffStatus(v);
        setPage(1);
      }}
      channel={channel}
      onChannelChange={(v) => {
        setChannel(v);
        setPage(1);
      }}
      page={page}
      pageSize={pageSize}
      onPageChange={setPage}
      onPageSizeChange={(n) => {
        setPageSize(n);
        setPage(1);
      }}
      selectedIds={selectedIds}
      onToggleSelect={toggleSelect}
      onToggleSelectAll={toggleSelectAll}
      onBulkReconstruct={handleBulkReconstruct}
      bulkReconstructing={bulkReconstructing}
      selectedProductId={selectedProductId}
      onSelectRow={isPhone ? openOnPhone : selectRow}
    />
  );
  const panel = selectedRow && (
    <ProductDetailPanel
      row={selectedRow}
      detail={detail}
      loading={detailLoading}
      failed={detailFailed}
      onRetry={() => void loadDetail(selectedRow.id)}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      syncTrace={syncTrace}
      syncTraceLoading={syncTraceLoading}
      syncTraceFailed={syncTraceFailed}
      onRetryTrace={() => void loadSyncTrace(selectedRow.id, historyExpanded ? 100 : 20)}
      onExpandHistory={handleExpandHistory}
      historyExpanded={historyExpanded}
      onNotify={notify}
      onStockChanged={async () => {
        await Promise.all([loadProducts(), loadDetail(selectedRow.id)]);
      }}
      possibleDoubleSaleErrorId={possibleDoubleSaleErrorId}
      mismatchErrorId={mismatchErrorId}
      onClose={isPhone ? undefined : () => setSelectedProductId(null)}
    />
  );
  const waiting = listFailed ? "—" : "...";
  const charts = listFailed && !healthByChannel ? null : (
    <div className="inventory-charts-row">
      <div className="card card-pad">
        <h2 style={{ marginBottom: "0.75rem" }}>サイトごとの様子</h2>
        {healthByChannel && (
          <InventoryHealthBar
            rows={[
              { label: "BASE", bucket: healthByChannel.base },
              { label: "eBay", bucket: healthByChannel.ebay },
              { label: "全体", bucket: healthByChannel.central },
            ]}
          />
        )}
      </div>
      <div className="card card-pad">
        <h2 style={{ marginBottom: "0.75rem" }}>この7日間に見つかった件数</h2>
        <InventoryTrendChart data={trend} />
      </div>
    </div>
  );

  if (isPhone && selectedProductId) {
    return (
      <>
        <Topbar />
        <div className="page">
          <div className="review-nav">
            <button type="button" className="review-back" onClick={backToList}>
              ← 一覧に戻る
            </button>
          </div>
          {panel ?? <div className="card card-pad">{listLoading ? <SkeletonRows /> : listFailed ? <LoadFailed onRetry={() => void loadProducts()} /> : <EmptyState>この商品は、いまの一覧にありません。</EmptyState>}</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <PageHeader title="在庫の監視" lead="BASE と eBay に出ている在庫の数が合っているかを、自動で見守ります。" />

        <div className="kpi-grid">
          <KpiCard icon={BoxIcon} color="blue" value={inventoryKpi?.monitored ?? waiting} label="見守っている商品" />
          <KpiCard icon={AlertIcon} color="orange" value={inventoryKpi?.reconstructPendingCount ?? waiting} label="数の食い違い" />
          <KpiCard icon={AlertIcon} color="red" value={inventoryKpi?.possibleDoubleSaleCount ?? waiting} label="売り越しの疑い" />
          <KpiCard icon={ShieldIcon} color="green" value={inventoryKpi?.safetyStockAppliedCount ?? waiting} label="取り置きがある商品" />
        </div>

        {!isPhone && charts}

        {!isPhone && <HowItWorksCard />}

        <div className="inventory-main-layout">
          <div className="inventory-main-col">
            {table}
          </div>

          {panel && (
            <div className="inventory-side-col" ref={sideRef}>
              {panel}
            </div>
          )}
        </div>
        {isPhone && charts}
        {isPhone && <HowItWorksCard />}
      </div>
    </>
  );
}
