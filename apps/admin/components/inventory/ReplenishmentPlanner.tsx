"use client";

import { useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { Fold } from "@/components/drafts/Fold";
import { estimateReplenishment } from "./replenishment";
import { plainNumber } from "@/lib/typed-number";

interface Risk {
  productId: string;
  currentQuantity: number;
  salesPerDay: number;
  windowDays: number;
}

function parseDays(raw: string): number {
  const n = plainNumber(raw);
  return /^\d{1,4}$/.test(n) ? Number(n) : NaN;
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
        setError("在庫が変わったようです。画面を読み込み直してから、もう一度押してください。");
        return;
      }
      setRisk(result);
      setCheckedAt(Date.now());
    } catch (e) {
      setError(apiErrorText(e));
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
    <Fold title="何点仕入れるかの目安">
      <p className="inventory-detail-hint">これまでの売れ方から、仕入れる数の目安を計算します。注文も在庫の変更もしません。1点ものには向きません。</p>
      {archived ? <p>アーカイブした商品では使えません。</p> : available === null ? <p>在庫の数がまだ分からないため、計算できません。</p> : (
        <>
          <p>今売れる在庫：{available.toLocaleString()}点</p>
          <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
            {loading ? "計算中..." : risk ? "計算し直す" : "計算する"}
          </button>
          {checkedAt !== null && <p className="inventory-detail-hint">{new Date(checkedAt).toLocaleString("ja-JP")} の記録で計算しました。</p>}
          {error && <p role="alert" className="auth-error">{error}</p>}
          {risk && risk.currentQuantity !== available && <p role="alert">在庫が変わりました。もう一度計算してください。</p>}
          {risk && (
            <>
              <label className="settings-field">仕入れてから届くまでの日数<input type="text" inputMode="numeric" maxLength={3} value={lead} onChange={(e) => setLead(e.target.value)} /></label>
              <label className="settings-field">届いたあと、何日ぶんほしいか<input type="text" inputMode="numeric" maxLength={3} value={coverage} onChange={(e) => setCoverage(e.target.value)} /></label>
              <label className="settings-field">余分に持っておく数（点）<input type="text" inputMode="numeric" maxLength={4} value={buffer} onChange={(e) => setBuffer(e.target.value)} /></label>
              {inputError && <p role="alert" className="auth-error">{inputError}</p>}
              {result?.state === "insufficient_history" && <p>売れた数がまだ少ないため、計算できません（7日以上の記録と、3点以上の売上が必要です）。</p>}
              {result?.state === "estimate" && (
                <div aria-live="polite">
                  <p>この{risk.windowDays}日間に売れた数：{result.observedUnits.toLocaleString()}点</p>
                  <dl className="kv-list">
                    <div><dt>売り切れまでの目安</dt><dd>{result.daysUntilStockout.toFixed(1)}日</dd></div>
                    <div><dt>届くまでに売れそうな数</dt><dd>{result.leadDemand.toLocaleString()}点</dd></div>
                    <div><dt>届いたときに残っていそうな数</dt><dd>{result.expectedRemainingAtArrival.toLocaleString()}点</dd></div>
                    <div><dt>仕入れる数の目安</dt><dd><strong>{result.suggestedUnits.toLocaleString()}点</strong></dd></div>
                  </dl>
                  {result.shortageBeforeArrival > 0 && <p className="order-margin-alert" role="alert">このままのペースだと、届く前に約{result.shortageBeforeArrival.toLocaleString()}点足りなくなりそうです。</p>}
                </div>
              )}
            </>
          )}
          <p className="inventory-detail-hint">同じペースで売れ続けると考えた目安です。季節や、もう仕入れを頼んだ分は入っていません。</p>
        </>
      )}
    </Fold>
  );
}
