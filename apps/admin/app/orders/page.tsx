"use client";

import { trackingResultText, type TrackingSyncStatus } from "@/lib/order-tracking";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { ORDER_STATUS_LABEL } from "@/lib/order-copy";
import { costMissingNote } from "@/lib/cost-missing";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { KpiCard } from "@/components/ui/KpiCard";
import { CartIcon, ClockIcon, CoinIcon, TagIcon, TrendUpIcon } from "@/components/icons";
import { RevenueTrendChart } from "@/components/orders/RevenueTrendChart";
import { ChannelProfitChart } from "@/components/orders/ChannelProfitChart";
import { OrdersTable } from "@/components/orders/OrdersTable";
import { OrderDetailPanel } from "@/components/orders/OrderDetailPanel";
import { OrderFilters, type OrderFilterValues } from "@/components/orders/OrderFilters";
import { PhoneOrderList } from "@/components/orders/PhoneOrderList";
import { Fold } from "@/components/drafts/Fold";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Card } from "@/components/ui/Card";
import { Pagination } from "@/components/ui/Pagination";
import { japanDate, shortDate } from "@/lib/japan-date";
import { useOpenedRow } from "@/lib/use-opened-row";
import type { OrderRow, OrdersSummary } from "@/components/orders/types";
import { orderCosts } from "@/lib/order-extra";
import { extraFor, holdsTyped, NOTHING_TYPED, typedNow, type OrderTyped } from "@/lib/order-typed";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

function jpy(n: number): string {
  return `${n < 0 ? "-" : ""}¥${Math.abs(n).toLocaleString()}`;
}

function deltaBadge(deltaPct: number | null): { text: string; up: boolean } | null {
  if (deltaPct === null) return null;
  return { text: `${deltaPct > 0 ? "+" : ""}${deltaPct}%(前日比)`, up: deltaPct >= 0 };
}

export default function OrdersPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();

  const [summary, setSummary] = useState<OrdersSummary | null>(null);
  const [from, setFrom] = useState(() => japanDate(29));
  const [to, setTo] = useState(() => japanDate());

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [total, setTotal] = useState(0);
  const [avgProfitMarginBasisPoints, setAvgProfitMarginBasisPoints] = useState<number | null>(null);
  const [usdPerJpy, setUsdPerJpy] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(true);
  /** What was asked for could not be read: an older list stays out of sight, and nothing says "0件". */
  const [listFailed, setListFailed] = useState(false);
  const [summaryFailed, setSummaryFailed] = useState(false);

  const [q, setQ] = useState("");
  const [channel, setChannel] = useState("all");
  const [status, setStatus] = useState("all");
  const [profitStatus, setProfitStatus] = useState("all");
  // A link can open the list on one state (e.g. やること's "キャンセル・返品された注文" → ?status=RESTOCK).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromLink = params.get("status");
    if (fromLink) {
      setStatus(fromLink);
      // A cancellation or a return can come weeks or months after the order.
      setFrom(japanDate(fromLink === "UNSHIPPED" || fromLink === "RESTOCK" ? 364 : 89));
    }
    // One order, from its product's page: the search box holds its number, the days reach back to it.
    const number = params.get("q");
    if (number) setQ(number);
    const since = params.get("from");
    if (since && /^\d{4}-\d{2}-\d{2}$/.test(since)) setFrom(since);
    const opened = params.get("id");
    if (opened) setSelectedOrderId(opened);
    if (params.get("profitStatus") === "cost_missing") {
      setProfitStatus("cost_missing");
      setFrom(japanDate(364));
    }
  }, []);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkFinalizing, setBulkFinalizing] = useState(false);

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"info" | "customer" | "profit" | "timeline">("info");
  /** By order: another one can be looked at, and the list searched, with something typed. */
  const [typed, setTyped] = useState<Record<string, OrderTyped>>({});
  const type = (id: string, part: Partial<OrderTyped>) => setTyped((all) => ({ ...all, [id]: { ...(all[id] ?? NOTHING_TYPED), ...part } }));
  /** The orders typed in, as last read: a search may have taken them out of the list. */
  const seen = useRef(new Map<string, OrderRow>());
  for (const o of orders) if (typed[o.id]) seen.current.set(o.id, o);
  const unsaved = [...seen.current.values()].filter((o) => holdsTyped(typedNow(o, typed[o.id] ?? NOTHING_TYPED)));
  useUnsavedGuard(unsaved.length > 0);
  const [busy, setBusy] = useState(false);

  // Only the latest request may fill the list or the totals: a filter set right after the first
  // load (a link's ?status=) must not be overwritten by that first, slower answer.
  const summarySeq = useRef(0);
  const loadSeq = useRef(0);
  const loadSummary = useCallback(async () => {
    const seq = ++summarySeq.current;
    try {
      const params = new URLSearchParams();
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const res = await apiGet<OrdersSummary>(`/admin/orders/summary?${params.toString()}`);
      if (seq !== summarySeq.current) return;
      setSummary(res);
      setSummaryFailed(false);
    } catch (err) {
      if (seq !== summarySeq.current) return;
      setSummaryFailed(true);
      notify(`売上と利益のまとめを読み込めませんでした: ${apiErrorText(err)}`);
    }
  }, [from, to, notify]);

  const loadOrders = useCallback(async () => {
    const seq = ++loadSeq.current;
    setListLoading(true);
    try {
      const params = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (q.trim()) params.set("q", q.trim());
      if (channel !== "all") params.set("channel", channel);
      if (status !== "all") params.set("status", status);
      if (profitStatus !== "all") params.set("profitStatus", profitStatus);
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const res = await apiGet<{ orders: OrderRow[]; total: number; avgProfitMarginBasisPoints: number | null; usdPerJpy: number }>(
        `/admin/orders?${params.toString()}`,
      );
      if (seq !== loadSeq.current) return;
      setListFailed(false);
      setOrders(res.orders);
      // Only what is in sight stays chosen: a profit is never confirmed for an order the list no longer shows.
      setSelectedIds((prev) => new Set(res.orders.filter((o) => prev.has(o.id)).map((o) => o.id)));
      setTotal(res.total);
      setAvgProfitMarginBasisPoints(res.avgProfitMarginBasisPoints);
      setUsdPerJpy(res.usdPerJpy);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setListFailed(true);
      setSelectedIds(new Set()); // chosen in a list that is no longer shown
      notify(`注文一覧を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (seq === loadSeq.current) setListLoading(false);
    }
  }, [page, pageSize, q, channel, status, profitStatus, from, to, notify]);

  useEffect(() => {
    if (ready) void loadSummary();
  }, [ready, loadSummary]);

  useEffect(() => {
    if (ready) void loadOrders();
  }, [ready, loadOrders]);

  const { isPhone, sideRef, openOnPhone, backToList } = useOpenedRow(selectedOrderId, setSelectedOrderId);

  useEffect(() => {
    setActiveTab(profitStatus === "cost_missing" ? "profit" : "info"); // where the cost is entered
  }, [selectedOrderId, profitStatus]);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) ?? null;
  const selectedTyped = selectedOrder && typedNow(selectedOrder, typed[selectedOrder.id] ?? NOTHING_TYPED);
  const leftOpen = unsaved.filter((o) => o.id !== selectedOrder?.id);

  function openLeft(o: OrderRow) {
    if (!orders.some((x) => x.id === o.id)) {
      clearFilters();
      setQ(o.externalOrderId);
      setFrom(japanDate(364));
    }
    if (isPhone) openOnPhone(o.id);
    else setSelectedOrderId(o.id);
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
    setSelectedIds((prev) => (prev.size === orders.length ? new Set() : new Set(orders.map((o) => o.id))));
  }

  function changeFilters(next: Partial<OrderFilterValues>) {
    if (next.from !== undefined) setFrom(next.from);
    if (next.to !== undefined) setTo(next.to);
    if (next.channel !== undefined) setChannel(next.channel);
    if (next.profitStatus !== undefined) setProfitStatus(next.profitStatus);
    if (next.status !== undefined) {
      setStatus(next.status);
      // Whatever still has to be sent is shown however old it is.
      if ((next.status === "UNSHIPPED" || next.status === "RESTOCK") && from > japanDate(364)) setFrom(japanDate(364));
    }
    setPage(1);
  }

  /** The orders the note next to the totals is about: nothing else may narrow the list. */
  function showCostMissing() {
    setQ("");
    setChannel("all");
    setStatus("all");
    setProfitStatus("cost_missing");
    setPage(1);
    if (isPhone) window.scrollTo(0, 0);
  }

  function clearFilters() {
    setQ("");
    setFrom(japanDate(29));
    setTo(japanDate());
    setChannel("all");
    setStatus("all");
    setProfitStatus("all");
    setPage(1);
  }

  async function handleSubmitStatusChange() {
    const id = selectedOrderId;
    if (!id || !selectedTyped?.nextStatus) return;
    const { nextStatus, ddpConfirmed } = selectedTyped;
    const extra = extraFor(nextStatus, selectedTyped.extra);
    const read = orderCosts(extra);
    if (!read.ok) return notify(read.message);
    const extraPayload = read.costs;

    setBusy(true);
    try {
      const res = await apiPost<{
        ebayTrackingSyncStatus?: TrackingSyncStatus;
        shippingNoticeEmailStatus?: "sent" | "skipped" | "failed";
      }>(`/admin/orders/${id}/status`, {
        status: nextStatus,
        extra: Object.keys(extraPayload).length > 0 ? extraPayload : undefined,
        trackingNumber: extra.trackingNumber.trim() || undefined,
        shippingCarrierCode: extra.shippingCarrierCode.trim() || undefined,
        ddpConfirmed: ddpConfirmed || undefined,
      });
      if (res.ebayTrackingSyncStatus === "synced") {
        notify(`注文を「${ORDER_STATUS_LABEL[nextStatus]}」に更新し、追跡番号をeBayに連携しました。`, "success");
      } else if (res.ebayTrackingSyncStatus === "failed" || res.ebayTrackingSyncStatus === "retrying") {
        const result = trackingResultText(res.ebayTrackingSyncStatus);
        notify(`注文を「${ORDER_STATUS_LABEL[nextStatus]}」に更新しました。${result.text}`, result.ok ? "success" : undefined);
      } else if (res.shippingNoticeEmailStatus === "sent") {
        notify(`注文を「${ORDER_STATUS_LABEL[nextStatus]}」に更新し、購入者に発送通知メールを送信しました。`, "success");
      } else if (res.shippingNoticeEmailStatus === "failed") {
        notify(`注文は「${ORDER_STATUS_LABEL[nextStatus]}」に更新しましたが、発送通知メールの送信に失敗しました。同期エラー一覧をご確認ください。`);
      } else {
        notify(`注文を「${ORDER_STATUS_LABEL[nextStatus]}」に更新しました。`, "success");
      }
      type(id, { nextStatus: null, extra: NOTHING_TYPED.extra, ddpConfirmed: false });
      await Promise.all([loadOrders(), loadSummary()]);
    } catch (err) {
      notify(`状態を変えられませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleFinalizeProfit() {
    if (!selectedOrderId) return;
    setBusy(true);
    try {
      await apiPost(`/admin/orders/${selectedOrderId}/finalize-profit`);
      notify("利益を確定しました。", "success");
      await Promise.all([loadOrders(), loadSummary()]);
    } catch (err) {
      notify(`利益を確定できませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkFinalize() {
    setBulkFinalizing(true);
    try {
      const ids = [...selectedIds];
      const failed: string[] = [];
      await Promise.all(ids.map((id) => apiPost(`/admin/orders/${id}/finalize-profit`).catch(() => failed.push(id))));
      const done = ids.length - failed.length;
      if (failed.length === 0) notify(`${done}件の利益を確定しました。`, "success");
      else notify(`${failed.length}件は利益を確定できませんでした。${done > 0 ? `${done}件は確定しました。` : ""}選んだままにしてあるので、もう一度押してください。`);
      setSelectedIds(new Set(failed));
      await Promise.all([loadOrders(), loadSummary()]);
    } catch (err) {
      notify(`一括確定に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setBulkFinalizing(false);
    }
  }

  const orderCountDelta = summary ? deltaBadge(summary.kpi.orderCount.deltaPct) : null;
  const revenueDelta = summary ? deltaBadge(summary.kpi.revenueJpy.deltaPct) : null;
  const ebayRevenueDelta = summary ? deltaBadge(summary.kpi.ebayRevenueJpy.deltaPct) : null;
  const profitDelta = summary ? deltaBadge(summary.kpi.netProfitJpy.deltaPct) : null;
  const marginDelta = summary ? deltaBadge(summary.kpi.profitMarginPct.deltaPct) : null;

  const filters = <OrderFilters values={{ from, to, channel, status, profitStatus }} onChange={changeFilters} onClear={clearFilters} />;
  const changeSearch = (v: string) => {
    setQ(v);
    setPage(1);
  };
  const changePageSize = (n: number) => {
    setPageSize(n);
    setPage(1);
  };
  const detail = selectedOrder && selectedTyped && (
    <OrderDetailPanel
      order={selectedOrder}
      usdPerJpy={usdPerJpy}
      avgProfitMarginBasisPoints={avgProfitMarginBasisPoints}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      typed={selectedTyped}
      onTyped={(part) => type(selectedOrder.id, part)}
      onSubmitStatusChange={handleSubmitStatusChange}
      onFinalizeProfit={handleFinalizeProfit}
      onTrackingSent={() => void loadOrders().then(() => type(selectedOrder.id, { resend: null }))}
      onRestocked={() => void Promise.all([loadOrders(), loadSummary()])}
      onCostSaved={() => {
        notify("仕入れ値を保存しました。利益を計算し直しています。", "success");
        void Promise.all([loadOrders(), loadSummary()]).then(() => type(selectedOrder.id, { cost: null }));
        // It has just left the list of orders without a cost: on to the next one.
        if (isPhone && profitStatus === "cost_missing") backToList();
      }}
      busy={busy}
      onClose={isPhone ? undefined : () => setSelectedOrderId(null)}
    />
  );
  const leftNote = leftOpen.length > 0 && (
    <p className="inventory-detail-hint cost-missing-hint">
      打ったまま、まだ保存していない注文があります。
      {leftOpen.slice(0, 3).map((o) => (
        <button key={o.id} type="button" className="secondary" onClick={() => openLeft(o)}>
          {o.externalOrderId} を開く
        </button>
      ))}
    </p>
  );
  const shownTotal = listFailed || (listLoading && orders.length === 0) ? null : total;
  const waiting = summaryFailed ? "—" : "...";
  const figures = (
    <div className="kpi-grid">
      <KpiCard icon={CartIcon} color="blue" value={summary?.kpi.orderCount.value ?? waiting} label="24時間の注文" sub={orderCountDelta ? <span className={orderCountDelta.up ? "kpi-trend up" : "kpi-trend down"}>{orderCountDelta.up ? "↑" : "↓"} {orderCountDelta.text}</span> : undefined} />
      <KpiCard icon={CoinIcon} color="green" value={summary ? jpy(summary.kpi.revenueJpy.value) : waiting} label="24時間の売上" sub={revenueDelta ? <span className={revenueDelta.up ? "kpi-trend up" : "kpi-trend down"}>{revenueDelta.up ? "↑" : "↓"} {revenueDelta.text}</span> : undefined} />
      <KpiCard icon={TagIcon} color="orange" value={summary ? jpy(summary.kpi.ebayRevenueJpy.value) : waiting} label="うち eBay" sub={ebayRevenueDelta ? <span className={ebayRevenueDelta.up ? "kpi-trend up" : "kpi-trend down"}>{ebayRevenueDelta.up ? "↑" : "↓"} {ebayRevenueDelta.text}</span> : undefined} />
      <KpiCard icon={TrendUpIcon} color="green" value={summary ? jpy(summary.kpi.netProfitJpy.value) : waiting} label="24時間の利益" sub={profitDelta ? <span className={profitDelta.up ? "kpi-trend up" : "kpi-trend down"}>{profitDelta.up ? "↑" : "↓"} {profitDelta.text}</span> : undefined} />
      <KpiCard icon={ClockIcon} color="orange" value={summary?.kpi.returnCount.value ?? waiting} label="24時間の返品" sub={summary && summary.kpi.returnCount.deltaAbs !== 0 ? <span className={summary.kpi.returnCount.deltaAbs < 0 ? "kpi-trend up" : "kpi-trend down"}>{summary.kpi.returnCount.deltaAbs > 0 ? "↑" : "↓"} {Math.abs(summary.kpi.returnCount.deltaAbs)}件(前日比)</span> : undefined} />
      <KpiCard icon={TrendUpIcon} color="green" value={summary?.kpi.profitMarginPct.value != null ? `${summary.kpi.profitMarginPct.value.toFixed(1)}%` : summary ? "—" : waiting} label="24時間の利益率" sub={marginDelta ? <span className={marginDelta.up ? "kpi-trend up" : "kpi-trend down"}>{marginDelta.up ? "↑" : "↓"} {marginDelta.text}</span> : undefined} />
    </div>
  );
  const shippingLink = (
    <Link href="/orders/shipping/" className="button-link">
      発送の作業リスト
    </Link>
  );
  const costNote = costMissingNote(summary?.costMissingOrders?.range);
  const costHint = costNote && profitStatus !== "cost_missing" && (
    <p className="inventory-detail-hint cost-missing-hint">
      {costNote}
      <button type="button" className="secondary" onClick={showCostMissing}>
        その注文を見る
      </button>
    </p>
  );
  const chartPeriod = summary && (
    <p className="inventory-detail-hint" style={{ margin: "0.2rem 0 0.75rem" }}>
      {summary.from === summary.to ? shortDate(summary.from) : `${shortDate(summary.from)}から${shortDate(summary.to)}まで`}
      {summary.shortened && `（選んだ期間が長いので、最後の${summary.days}日分です）`}
    </p>
  );
  const charts = summaryFailed && !summary ? (
    <Card>
      <LoadFailed what="売上と利益のまとめを" onRetry={() => void loadSummary()} />
    </Card>
  ) : (
    <div className="inventory-charts-row">
      <div className="card card-pad">
        <h2>日ごとの売上</h2>
        {chartPeriod}
        {summary && <RevenueTrendChart data={summary.trend} formatJpy={jpy} />}
      </div>
      <div className="card card-pad">
        <h2>BASE と eBay の利益</h2>
        {chartPeriod}
        {summary && <ChannelProfitChart base={summary.channelBreakdown.base} ebay={summary.channelBreakdown.ebay} formatJpy={jpy} />}
      </div>
    </div>
  );

  if (isPhone) {
    return (
      <>
        <Topbar />
        <div className="page">
          {selectedOrderId ? (
            <>
              <div className="review-nav">
                <button type="button" className="review-back" onClick={backToList}>
                  ← 一覧に戻る
                </button>
              </div>
              {detail ?? <Card>{listLoading ? <SkeletonRows count={3} /> : listFailed ? <LoadFailed onRetry={() => void loadOrders()} /> : <EmptyState>この注文は、いまの一覧にありません。</EmptyState>}</Card>}
            </>
          ) : (
            <>
              <PageHeader title={shownTotal === null ? "注文" : `注文（${shownTotal.toLocaleString()}件）`} lead="注文をタップすると、発送先を見て「発送した」を記録できます。" actions={shippingLink} />
              <input type="text" className="inventory-search-input" aria-label="注文を探す" placeholder="注文番号・商品名で探す" value={q} onChange={(e) => changeSearch(e.target.value)} />
              <div className="filter-tabs" style={{ margin: "0.75rem 0" }}>
                {[
                  ["all", "すべて"],
                  ["UNSHIPPED", "これから発送"],
                ].map(([value, label]) => (
                  <button key={value} type="button" className="filter-tab" data-active={status === value && profitStatus !== "cost_missing"} onClick={() => changeFilters({ status: value, profitStatus: "all" })}>
                    {label}
                  </button>
                ))}
                {profitStatus === "cost_missing" && (
                  <button type="button" className="filter-tab" data-active="true">
                    仕入れ値が未入力
                  </button>
                )}
              </div>
              {leftNote}
              {listFailed ? (
                <Card>
                  <LoadFailed onRetry={() => void loadOrders()} />
                </Card>
              ) : orders.length > 0 ? (
                <PhoneOrderList orders={orders} usdPerJpy={usdPerJpy} onOpen={openOnPhone} />
              ) : (
                <Card>{!ready || listLoading ? <SkeletonRows count={3} /> : <EmptyState>{status === "UNSHIPPED" ? "これから発送する注文はありません。" : "あてはまる注文はありません。"}</EmptyState>}</Card>
              )}
              {!listFailed && total > pageSize && <Pagination page={page} totalPages={Math.max(1, Math.ceil(total / pageSize))} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={changePageSize} totalCount={total} />}
              <Fold title="絞り込み">
                <div className="orders-table-filters">{filters}</div>
              </Fold>
              <Fold title="売上と利益のまとめ">
                {figures}
                {costHint}
                {charts}
              </Fold>
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <PageHeader title="注文" lead="注文を選ぶと、発送先を見て「発送した」を記録できます。" actions={shippingLink} />

        {figures}
        {costHint}
        {leftNote}

        <div className="inventory-main-layout">
          <div className="inventory-main-col">
            <OrdersTable
              orders={orders}
              total={shownTotal}
              loading={listLoading}
              failed={listFailed}
              onRetry={() => void loadOrders()}
              usdPerJpy={usdPerJpy}
              q={q}
              onQChange={changeSearch}
              filters={filters}
              page={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={changePageSize}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
              onToggleSelectAll={toggleSelectAll}
              selectedOrderId={selectedOrderId}
              onSelectRow={(id) => setSelectedOrderId((cur) => (cur === id ? null : id))}
              onBulkFinalize={handleBulkFinalize}
              bulkFinalizing={bulkFinalizing}
            />
          </div>

          {detail && (
            <div className="inventory-side-col" ref={sideRef}>
              {detail}
            </div>
          )}
        </div>

        {charts}
      </div>
    </>
  );
}
