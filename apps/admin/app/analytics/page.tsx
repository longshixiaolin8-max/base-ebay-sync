"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import Link from "next/link";
import { monthChange } from "@/lib/analytics-view";
import { COST_MISSING_ORDERS_HREF, costMissingNote } from "@/lib/cost-missing";
import { LoadFailed } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { Fold } from "@/components/drafts/Fold";
import { KpiCard } from "@/components/ui/KpiCard";
import { ChartIcon, CoinIcon, RefreshIcon, ShieldIcon, SparkleIcon, TagIcon, TrendUpIcon } from "@/components/icons";
import { DonutChart } from "@/components/dashboard/DonutChart";
import { RevenueTrendChart3Series } from "@/components/analytics/RevenueTrendChart3Series";
import { StackedChannelBarChart } from "@/components/analytics/StackedChannelBarChart";
import { ProfitBreakdown } from "@/components/analytics/ProfitBreakdown";
import { WeeklyUnits } from "@/components/analytics/WeeklyUnits";
import { InsightsPanel } from "@/components/analytics/InsightsPanel";
import { ListingSteps } from "@/components/analytics/ListingSteps";
import { ProductRankingTable } from "@/components/analytics/ProductRankingTable";
import { LocalRevenueTools } from "@/components/analytics/LocalRevenueTools";
import type { AnalyticsSummary, RankedProduct } from "@/components/analytics/types";

const DONUT_COLORS = ["--donut-a", "--donut-b", "--donut-c", "--donut-d", "--donut-e", "--donut-f", "--donut-g", "--donut-h"];

function jpy(n: number): string {
  // U+2060 keeps the sign on the line of its amount.
  return `${n < 0 ? "−\u2060" : ""}¥${Math.abs(n).toLocaleString()}`;
}

/** The line under a figure: how it compares with last month. */
function change(delta: number | null | undefined, unit = "%") {
  const c = monthChange(delta ?? null, unit);
  if (!c) return undefined;
  return c.tone === "same" ? c.text : <span className={`kpi-trend ${c.tone}`}>{c.tone === "up" ? "↑" : "↓"} {c.text}</span>;
}

export default function AnalyticsPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();

  const [days, setDays] = useState(30);
  const [granularity, setGranularity] = useState<"daily" | "weekly" | "monthly">("daily");

  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryFailed, setSummaryFailed] = useState(false);

  const [ranking, setRanking] = useState<RankedProduct[]>([]);
  const [rankingLoading, setRankingLoading] = useState(true);
  const [rankingFailed, setRankingFailed] = useState(false);
  const [rankingSort, setRankingSort] = useState<"revenue" | "profit" | "orders" | "turnover">("revenue");

  const summaryRequest = useRef(0);
  const rankingRequest = useRef(0);

  const loadSummary = useCallback(async () => {
    const request = ++summaryRequest.current;
    setSummaryLoading(true);
    setSummary(null);
    setSummaryFailed(false);
    try {
      const res = await apiGet<AnalyticsSummary>(`/admin/analytics/summary?days=${days}&granularity=${granularity}`);
      if (request === summaryRequest.current) setSummary(res);
    } catch (err) {
      if (request !== summaryRequest.current) return;
      setSummaryFailed(true);
      notify(`分析データを読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === summaryRequest.current) setSummaryLoading(false);
    }
  }, [days, granularity, notify]);

  const loadRanking = useCallback(async () => {
    const request = ++rankingRequest.current;
    setRankingLoading(true);
    setRanking([]);
    setRankingFailed(false);
    try {
      const res = await apiGet<{ products: RankedProduct[] }>(`/admin/analytics/products?days=${days}&sort=${rankingSort}&limit=10`);
      if (request === rankingRequest.current) setRanking(res.products);
    } catch (err) {
      if (request !== rankingRequest.current) return;
      setRankingFailed(true);
      notify(`商品ランキングを読み込めませんでした: ${apiErrorText(err)}`);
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

  const kpi = summary?.kpi;
  const waiting = summaryFailed ? "—" : "...";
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
          lead="売上と利益の動き、よく売れている商品を見られます。"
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
          <KpiCard icon={CoinIcon} color="green" value={kpi ? jpy(kpi.monthlyRevenueJpy.value ?? 0) : waiting} label="今月の売上" sub={change(kpi?.monthlyRevenueJpy.deltaPct)} />
          <KpiCard icon={TrendUpIcon} color="green" value={kpi ? jpy(kpi.monthlyProfitJpy.value ?? 0) : waiting} label="今月の利益" sub={change(kpi?.monthlyProfitJpy.deltaPct)} />
          <KpiCard icon={TagIcon} color="orange" value={kpi?.ebayListingConversionRate.value != null ? `${kpi.ebayListingConversionRate.value}%` : "—"} label="eBayで売れた割合" sub={change(kpi?.ebayListingConversionRate.deltaPct, "ポイント")} />
          <KpiCard icon={ChartIcon} color="blue" value={kpi?.turnoverRate.value != null ? `${kpi.turnoverRate.value}回` : "—"} label="在庫の入れかわり" sub={change(kpi?.turnoverRate.deltaPct, "回")} />
          <KpiCard icon={ShieldIcon} color="green" value={kpi ? `${kpi.syncSuccessRate.value}%` : waiting} label="BASE・eBayとの連携" />
          <KpiCard icon={SparkleIcon} color="purple" value={kpi?.aiDraftApprovalRate.value != null ? `${kpi.aiDraftApprovalRate.value}%` : "—"} label="承認した出品文" sub={change(kpi?.aiDraftApprovalRate.deltaPct, "ポイント")} />
        </div>
        <div className="analytics-block">
        <Fold title="数字の見かた">
          <dl className="analytics-help">
            <dt>先月より</dt>
            <dd>先月の1か月分と比べています。今月はまだ途中なので、月のはじめは少なく出ます。</dd>
            <dt>eBayで売れた割合</dt>
            <dd>今月の eBay の注文の数を、いま eBay に出ている商品の数で割ったものです。</dd>
            <dt>在庫の入れかわり</dt>
            <dd>今月売れた数を、いまの在庫の数で割ったものです。1回なら、いまの在庫と同じ数が売れています。</dd>
            <dt>BASE・eBayとの連携</dt>
            <dd>選んだ集計期間に、BASE や eBay とのやりとりがうまくいった割合の目安です。</dd>
            <dt>承認した出品文</dt>
            <dd>今月できた出品文のうち、今月あなたが承認した割合です。</dd>
          </dl>
        </Fold>
        </div>
        {costNote && (
          <p className="inventory-detail-hint cost-missing-hint">
            {costNote}
            <Link href={COST_MISSING_ORDERS_HREF}>その注文を見る</Link>
          </p>
        )}

        {summaryFailed ? (
          <div className="card card-pad analytics-block">
            <LoadFailed what="売上と利益を" onRetry={() => void loadSummary()} />
          </div>
        ) : (
        <>
        <div className="inventory-charts-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>売上の動き</h2>
            {summary && <RevenueTrendChart3Series data={summary.trend} granularity={granularity} onGranularityChange={setGranularity} formatJpy={jpy} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>BASEとeBayの売上</h2>
            {summary && <StackedChannelBarChart data={summary.channelByMonth} formatJpy={jpy} />}
          </div>
        </div>

        <div className="analytics-tri-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>売上から利益まで</h2>
            {summary && <ProfitBreakdown data={summary.profitWaterfall} missing={{ cost: summary.costMissingOrders?.range ?? 0, fees: summary.feesMissingOrders ?? 0 }} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>カテゴリごとの売上</h2>
            {summary && (
              <>
                <DonutChart segments={categorySegments} centerLabel="合計" centerValue={jpy(categoryTotal)} formatValue={jpy} />
                {summary.categoryRevenue.length === 0 && <p className="inventory-detail-hint">この期間はまだ売れた商品がありません。</p>}
              </>
            )}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>
              週ごとに売れた数<span className="section-subtitle">(8週間)</span>
            </h2>
            {summary && <WeeklyUnits data={summary.turnoverHeatmap} />}
          </div>
        </div>

        <div className="analytics-bottom-row">
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>最近変わったこと</h2>
            {summary && <InsightsPanel insights={summary.insights} />}
          </div>
          <div className="card card-pad">
            <h2 style={{ marginBottom: "0.75rem" }}>出品文から注文まで</h2>
            {summary && <ListingSteps funnel={summary.funnel} />}
          </div>
        </div>

        <LocalRevenueTools summary={summary?.days === days && summary.granularity === granularity ? summary : null} loading={summaryLoading} formatJpy={jpy} onError={(message) => notify(message)} />
        </>
        )}

        <ProductRankingTable products={ranking} loading={rankingLoading} failed={rankingFailed} onRetry={() => void loadRanking()} sort={rankingSort} onSortChange={setRankingSort} formatJpy={jpy} />
      </div>
    </>
  );
}
