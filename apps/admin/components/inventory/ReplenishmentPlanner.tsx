"use client";

import { useState } from "react";
import { apiGet } from "@/lib/api-client";
import { estimateReplenishment } from "./replenishment";

interface Risk {
  productId: string;
  currentQuantity: number;
  salesPerDay: number;
  windowDays: number;
}

function parseDays(raw: string): number {
  return /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
}

export function ReplenishmentPlanner({ productId, available, archived }: {
  productId: string;
  available: number | null;
  archived: boolean;
}) {
  const [risk, setRisk] = useState<Risk | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lead, setLead] = useState("7");
  const [coverage, setCoverage] = useState("14");
  const [buffer, setBuffer] = useState("0");
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  async function load() {
    setLoading(true);
    setRisk(null);
    setError(null);
    setCheckedAt(null);
    try {
      const result = await apiGet<Risk>(`/admin/products/${encodeURIComponent(productId)}/stockout-risk`);
      if (result.productId !== productId || result.currentQuantity !== available) {
        throw new Error("在庫が変わった可能性があります。商品詳細を更新して再試算してください。");
      }
      setRisk(result);
      setCheckedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : "販売実績を取得できませんでした。");
    } finally {
      setLoading(false);
    }
  }

  let result: ReturnType<typeof estimateReplenishment> | null = null;
  let inputError: string | null = null;
  if (risk && available !== null && risk.currentQuantity === available) {
    try {
      result = estimateReplenishment({ available, salesPerDay: risk.salesPerDay, windowDays: risk.windowDays,
        leadDays: parseDays(lead), coverageDays: parseDays(coverage), extraBuffer: parseDays(buffer) });
    } catch (e) {
      inputError = e instanceof Error ? e.message : "入力を確認してください。";
    }
  }

  return (
    <section className="card card-pad">
      <h2 style={{ fontSize: "0.95rem" }}>在庫切れ予測・仕入れ計画</h2>
      <p className="inventory-detail-hint">記録済み販売実績から補充の目安を計算します。発注・在庫更新は行いません。</p>
      {archived ? <p>アーカイブ済みの商品は補充対象外です。</p> : available === null ? <p>在庫データがないため試算できません。</p> : (
        <>
          <p>現在の利用可能在庫：{available.toLocaleString()}点</p>
          <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
            {loading ? "確認中..." : "販売実績を取得・更新"}
          </button>
          {checkedAt !== null && <p className="inventory-detail-hint">取得時刻：{new Date(checkedAt).toLocaleString("ja-JP")}（再取得までのスナップショット）</p>}
          {error && <p role="alert" className="auth-error">{error}</p>}
          {risk && risk.currentQuantity !== available && <p role="alert">在庫が変わりました。販売実績を再取得してください。</p>}
          {risk && (
            <>
              <label className="settings-field">仕入れ納期（日）<input type="text" inputMode="numeric" maxLength={3} value={lead} onChange={(e) => setLead(e.target.value)} /></label>
              <label className="settings-field">入荷後に確保したい販売期間（日）<input type="text" inputMode="numeric" maxLength={3} value={coverage} onChange={(e) => setCoverage(e.target.value)} /></label>
              <label className="settings-field">追加予備在庫（点）<input type="text" inputMode="numeric" maxLength={4} value={buffer} onChange={(e) => setBuffer(e.target.value)} /></label>
              {inputError && <p role="alert" className="auth-error">{inputError}</p>}
              {result?.state === "insufficient_history" && <p>販売実績不足（7日以上の集計期間・3点以上の記録販売が必要）。推奨数量は表示しません。</p>}
              {result?.state === "estimate" && (
                <div aria-live="polite">
                  <p>直近{risk.windowDays}日間の記録販売数：{result.observedUnits.toLocaleString()}点</p>
                  <dl className="kv-list">
                    <div><dt>売り切れまでの目安</dt><dd>{result.daysUntilStockout.toFixed(1)}日</dd></div>
                    <div><dt>納期中の予想販売数</dt><dd>{result.leadDemand.toLocaleString()}点</dd></div>
                    <div><dt>入荷時の予想残数</dt><dd>{result.expectedRemainingAtArrival.toLocaleString()}点</dd></div>
                    <div><dt>仕入れ数量の目安</dt><dd><strong>{result.suggestedUnits.toLocaleString()}点</strong></dd></div>
                  </dl>
                  {result.shortageBeforeArrival > 0 && <p className="order-margin-alert" role="alert">現在の平均販売ペースでは、入荷前に約{result.shortageBeforeArrival.toLocaleString()}点不足する見込みです。納期短縮などを検討してください。</p>}
                </div>
              )}
            </>
          )}
          <p className="inventory-detail-hint">一定の販売ペースを仮定した参考値です。入荷予定・最低発注数量・季節性・欠品期間・未同期の注文は考慮しません。単品在庫や再仕入れ不能商品には適用しないでください。納期・確保期間の初期値は例です。</p>
        </>
      )}
    </section>
  );
}
