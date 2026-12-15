"use client";

import { forecastWeeklyRevenue, revenueTrendCsv } from "./local-revenue";
import type { AnalyticsSummary } from "./types";

export function LocalRevenueTools({ summary, loading, formatJpy, onError }: {
  summary: AnalyticsSummary | null;
  loading: boolean;
  formatJpy: (value: number) => string;
  onError: (message: string) => void;
}) {
  const forecast = !loading && summary?.granularity === "daily" ? forecastWeeklyRevenue(summary.trend) : null;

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
      onError("売上CSVの作成に失敗しました。");
    }
  }

  return (
    <div className="card card-pad">
      <h2>7日間の売上目安</h2>
      <p className="inventory-detail-hint">過去の売上からブラウザで計算します。生成AI・追加APIは使用しません。</p>
      {loading ? <p>読み込み中...</p> : !summary ? <p>売上データを取得できません。</p> :
        summary.granularity !== "daily" ? <p>売上推移を日次表示に切り替えてください。</p> :
        forecast ? (
          <>
            <p style={{ fontSize: "1.5rem", fontWeight: 700 }}>{formatJpy(forecast.expectedNext7DaysJpy)}</p>
            <p>過去の7日間売上の最小〜最大：{formatJpy(forecast.historicalWeeklyLowJpy)}〜{formatJpy(forecast.historicalWeeklyHighJpy)}</p>
            <p className="inventory-detail-hint">直近{forecast.observedDays}日（売上のある日：{forecast.observedSalesDays}日）の週平均。過去の実績範囲であり、予測区間や売上保証ではありません。注文同期遅延・季節性・為替変動は考慮していません。</p>
          </>
        ) : <p>連続14日以上、2週間以上にまたがる3日以上の売上実績が必要です。データ不足または不整合のため予測を表示しません。</p>}
      <button type="button" className="secondary" onClick={download} disabled={loading || !summary || summary.trend.length === 0}>表示中の売上推移をCSV保存</button>
      <p className="inventory-detail-hint">表示中の集計のみ（UTC・円）。注文の個人情報は含みません。</p>
    </div>
  );
}
