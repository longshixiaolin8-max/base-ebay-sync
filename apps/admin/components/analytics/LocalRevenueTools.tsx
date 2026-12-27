"use client";

import { forecastWeeklyRevenue, revenueTrendCsv, withoutToday } from "./local-revenue";
import type { AnalyticsSummary } from "./types";

export function LocalRevenueTools({ summary, loading, formatJpy, onError }: {
  summary: AnalyticsSummary | null;
  loading: boolean;
  formatJpy: (value: number) => string;
  onError: (message: string) => void;
}) {
  const forecast = !loading && summary?.granularity === "daily" ? forecastWeeklyRevenue(withoutToday(summary.trend)) : null;

  function download() {
    if (loading || !summary || summary.trend.length === 0) return;
    try {
      const blob = new Blob([revenueTrendCsv(summary.trend)], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `revenue-${summary.granularity}-${summary.days}days.csv`;
      document.body.appendChild(anchor);
      try { anchor.click(); } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      onError("売上のファイルを作れませんでした。もう一度押してください。");
    }
  }

  return (
    <div className="card card-pad analytics-block">
      <h2>7日間の売上目安</h2>
      <p className="inventory-detail-hint">これまでの売上の平均から出した目安です。</p>
      {loading ? <p>読み込み中...</p> : !summary ? <p>売上を読み込めませんでした。「更新」を押してください。</p> :
        summary.granularity !== "daily" ? <p>「売上の動き」を「日ごと」にすると出ます。</p> :
        forecast ? (
          <>
            <p style={{ fontSize: "1.5rem", fontWeight: 700 }}>{formatJpy(forecast.expectedNext7DaysJpy)}</p>
            <p>これまでの7日間では、いちばん少なくて{formatJpy(forecast.historicalWeeklyLowJpy)}、いちばん多くて{formatJpy(forecast.historicalWeeklyHighJpy)}でした。</p>
            <p className="inventory-detail-hint">直近{forecast.observedDays}日（売上のある日：{forecast.observedSalesDays}日）の平均です。この通りに売れることを約束するものではありません。季節や為替の動きは入っていません。</p>
          </>
        ) : <p>まだ目安を出せません。きょうを除く直近28日のうち、2つ以上の週にまたがって、合わせて3日以上の売上が必要です。集計期間は30日以上を選んでください。</p>}
      <button type="button" className="secondary" onClick={download} disabled={loading || !summary || summary.trend.length === 0}>売上の動きを保存(CSV)</button>
      <p className="inventory-detail-hint">いま表示している期間の売上だけです。購入者の情報は入りません。</p>
    </div>
  );
}
