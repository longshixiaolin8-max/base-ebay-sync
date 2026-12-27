"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import Link from "next/link";
import { COST_MISSING_ORDERS_HREF, costMissingNote } from "@/lib/cost-missing";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { KpiCard } from "@/components/ui/KpiCard";
import { ChartIcon, CoinIcon, RefreshIcon, ShieldIcon, SparkleIcon, TagIcon, TrendUpIcon } from "@/components/icons";
import { DonutChart } from "@/components/dashboard/DonutChart";
import { RevenueTrendChart3Series } from "@/components/analytics/RevenueTrendChart3Series";
import { StackedChannelBarChart } from "@/components/analytics/StackedChannelBarChart";
import { WaterfallChartView } from "@/components/analytics/WaterfallChart";
import { TurnoverHeatmap } from "@/components/analytics/TurnoverHeatmap";
import { InsightsPanel } from "@/components/analytics/InsightsPanel";
import { FunnelChartView } from "@/components/analytics/FunnelChart";
import { ProductRankingTable } from "@/components/analytics/ProductRankingTable";
import { LocalRevenueTools } from "@/components/analytics/LocalRevenueTools";
import type { AnalyticsSummary, RankedProduct } from "@/components/analytics/types";

const DONUT_COLORS = ["--donut-a", "--donut-b", "--donut-c", "--donut-d", "--donut-e", "--donut-f", "--donut-g", "--donut-h"];

function jpy(n: number): string {
  return `¥${n.toLocaleString()}`;
}

function deltaText(deltaPct: number | null, unit = "%"): { text: string; up: boolean } | null {
  if (deltaPct === null) return null;
  return { text: `${deltaPct > 0 ? "+" : ""}${deltaPct}${unit}(前月比)`, up: deltaPct >= 0 };
}

export default function AnalyticsPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();

  const [days, setDays] = useState(30);
  const [granularity, setGranularity] = useState<"daily" | "weekly" | "monthly">("daily");

  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);

  const [ranking, setRanking] = useState<RankedProduct[]>([]);
  const [rankingLoading, setRankingLoading] = useState(true);
  const [rankingSort, setRankingSort] = useState<"revenue" | "profit" | "orders" | "turnover">("revenue");

  const summaryRequest = useRef(0);
  const rankingRequest = useRef(0);

  const loadSummary = useCallback(async () => {
    const request = ++summaryRequest.current;
    setSummaryLoading(true);
    setSummary(null);
    try {
      const res = await apiGet<AnalyticsSummary>(`/admin/analytics/summary?days=${days}&granularity=${granularity}`);
      if (request === summaryRequest.current) setSummary(res);
    } catch (err) {
      if (request === summaryRequest.current) notify(`分析データを読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === summaryRequest.current) setSummaryLoading(false);
    }
  }, [days, granularity, notify]);

  const loadRanking = useCallback(async () => {
    const request = ++rankingRequest.current;
    setRankingLoading(true);
    setRanking([]);
    try {
      const res = await apiGet<{ products: RankedProduct[] }>(`/admin/analytics/products?days=${days}&sort=${rankingSort}&limit=10`);
      if (request === rankingRequest.current) setRanking(res.products);
    } catch (err) {
      if (request === rankingRequest.current) notify(`商品ランキングを読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === rankingRequest.current) setRankingLoading(false);
    }
  }, [days, rankingSort, notify]);

  useEffect(() => {
    if (ready) void loadSummary();
  }, [ready, loadSummary]);

  useEffect(() => {
    if (ready) void loadRanking();
  }, [ready, loadRanking]);

  const revenueDelta = summary ? deltaText(summary.kpi.monthlyRevenueJpy.deltaPct) : null;
  const profitDelta = summary ? deltaText(summary.kpi.monthlyProfitJpy.deltaPct) : null;
  const conversionDelta = summary ? deltaText(summary.kpi.ebayListingConversionRate.deltaPct, "pt") : null;
  const turnoverDelta = summary ? deltaText(summary.kpi.turnoverRate.deltaPct, "回") : null;
  const approvalDelta = summary ? deltaText(summary.kpi.aiDraftApprovalRate.deltaPct, "pt") : null;

  const categorySegments = summary?.categoryRevenue.map((c, i) => ({ label: c.category, value: c.revenueJpy, colorVar: DONUT_COLORS[i % DONUT_COLORS.length]! })) ?? [];
  // The figures above are this month's, the ones below the chosen period's: whichever holds more.
  const costNote = costMissingNote(Math.max(summary?.costMissingOrders?.month ?? 0, summary?.costMissingOrders?.range ?? 0));
  const categoryTotal = categorySegments.reduce((s, c) => s + c.value, 0);

  return (
    <>
      <Topbar />
      <div className="page">
        <PageHeader
          title="売上・分析"
          lead="売上・商品パフォーマンス・同期品質・運用のインサイトを一目で把握し、よりよい意思決定をサポートします。"
          actions={
            <div className="draft-date-range">
              <label>集計期間 <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>直近{n}日</option>)}
              </select></label>
              <button type="button" className="secondary" onClick={() => void Promise.all([loadSummary(), loadRanking()])} disabled={summaryLoading}>
                <RefreshIcon /> 更新
              </button>
            </div>
          }
        />

        <div className="kpi-grid">
          <KpiCard icon={CoinIcon} color="green" value={summary ? jpy(summary.kpi.monthlyRevenueJpy.value ?? 0) : "..."} label="月間売上" sub={revenueDelta ? <span className={revenueDelta.up ? "kpi-trend up" : "kpi-trend down"}>{revenueDelta.up ? "↑" : "↓"} {revenueDelta.text}</span> : undefined} />
          <KpiCard icon={TrendUpIcon} color="green" value={summary ? jpy(summary.kpi.monthlyProfitJpy.value ?? 0) : "..."} label="月間利益" sub={profitDelta ? <span className={profitDelta.up ? "kpi-trend up" : "kpi-trend down"}>{profitDelta.up ? "↑" : "↓"} {profitDelta.text}</span> : undefined} />
          <KpiCard icon={TagIcon} color="orange" value={summary?.kpi.ebayListingConversionRate.value != null ? `${summary.kpi.ebayListingConversionRate.value}%` : "—"} label="eBay出品成約率" sub={conversionDelta ? <span className={conversionDelta.up ? "kpi-trend up" : "kpi-trend down"}>{conversionDelta.up ? "↑" : "↓"} {conversionDelta.text}</span> : undefined} />
          <KpiCard icon={ChartIcon} color="blue" value={summary?.kpi.turnoverRate.value != null ? `${summary.kpi.turnoverRate.value}回/月` : "—"} label="商品回転率" sub={turnoverDelta ? <span className={turnoverDelta.up ? "kpi-trend up" : "kpi-trend down"}>{turnoverDelta.up ? "↑" : "↓"} {turnoverDelta.text}</span> : undefined} />
          <KpiCard icon={ShieldIcon} color="green" value={summary ? `${summary.kpi.syncSuccessRate.value}%` : "..."} label="同期成功率" />
          <KpiCard icon={SparkleIcon} color="purple" value={summary?.kpi.aiDraftApprovalRate.value != null ? `${summary.kpi.aiDraftApprovalRate.value}%` : "—"} label="AI下書き承認率" sub={approvalDelta ? <span className={approvalDelta.up ? "kpi-trend up" : "kpi-trend down"}>{approvalDelta.up ? "↑" : "↓"} {approvalDelta.text}</span> : undefined} />
        </div>
        {costNote && (
          <p className="inventory-detail-hint cost-missing-hint">
            {costNote}
            <Link href={COST_MISSING_ORDERS_HREF}>その注文を見る</Link>
          </p>
        )}

        <div className="inventory-charts-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>売上推移</h2>
            {summary && <RevenueTrendChart3Series data={summary.trend} granularity={granularity} onGranularityChange={setGranularity} formatJpy={jpy} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>チャネル別売上</h2>
            {summary && <StackedChannelBarChart data={summary.channelByMonth} formatJpy={jpy} />}
          </div>
        </div>

        <div className="analytics-tri-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>利益構成(ウォーターフォール)</h2>
            {summary && <WaterfallChartView data={summary.profitWaterfall} formatJpy={jpy} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>カテゴリ別売上</h2>
            {summary && (
              <>
                <DonutChart segments={categorySegments} centerLabel="合計" centerValue={jpy(categoryTotal)} />
                {summary.categoryRevenue.length === 0 && <p className="inventory-detail-hint">この期間のカテゴリ別データがありません。</p>}
              </>
            )}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>
              在庫回転ヒートマップ<span className="section-subtitle">(過去8週間・週次販売数)</span>
            </h2>
            {summary && <TurnoverHeatmap data={summary.turnoverHeatmap} />}
          </div>
        </div>

        <div className="analytics-bottom-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>運用インサイト</h2>
            {summary && <InsightsPanel insights={summary.insights} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>AI出品 → 公開 → 受注ファネル</h2>
            {summary && <FunnelChartView funnel={summary.funnel} />}
          </div>
        </div>

        <LocalRevenueTools summary={summary?.days === days && summary.granularity === granularity ? summary : null} loading={summaryLoading} formatJpy={jpy} onError={(message) => notify(message)} />

        <ProductRankingTable products={ranking} loading={rankingLoading} sort={rankingSort} onSortChange={setRankingSort} formatJpy={jpy} />
      </div>
    </>
  );
}
