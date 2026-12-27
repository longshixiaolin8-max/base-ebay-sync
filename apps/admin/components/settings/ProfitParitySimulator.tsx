"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { EMPTY_PARITY_FORM, EXAMPLE_PARITY_FORM, FIELD_GROUPS, simulateProfitParity, type ParityForm } from "./profit-parity-simulation";

function yen(value: number): string {
  return value.toLocaleString("ja-JP", { style: "currency", currency: "JPY" });
}

export function ProfitParitySimulator() {
  const [form, setForm] = useState<ParityForm>({ ...EMPTY_PARITY_FORM });
  const [result, setResult] = useState<ReturnType<typeof simulateProfitParity> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [example, setExample] = useState(false);

  function reset(next: ParityForm, isExample: boolean) {
    setForm({ ...next });
    setResult(null);
    setError(null);
    setExample(isExample);
  }

  function change(key: keyof ParityForm, value: string) {
    setForm((previous) => ({ ...previous, [key]: value }));
    setResult(null);
    setError(null);
  }

  function calculate() {
    setResult(null);
    setError(null);
    try {
      setResult(simulateProfitParity(form));
    } catch (e) {
      setError(e instanceof Error ? e.message : "価格を計算できませんでした。");
    }
  }

  return (
    <Card>
      <h2 style={{ fontSize: "0.95rem" }}>BASEと同じ利益を目指す価格試算</h2>
      <p className="inventory-detail-hint">
        国内・海外の手取りを比較します。ブラウザ内で計算するだけで、設定保存や出品価格の変更は行いません。
        実際の費用を入力し、費用がない項目には0を入力してください。
      </p>
      <div className="settings-form-actions" style={{ flexWrap: "wrap" }}>
        <button type="button" className="secondary" onClick={() => reset(EXAMPLE_PARITY_FORM, true)}>架空の入力例</button>
        <button type="button" className="secondary" onClick={() => reset(EMPTY_PARITY_FORM, false)}>クリア</button>
      </div>
      {example && <p role="status">入力例（編集後も実際の手数料ではありません）。実際の費用・為替に置き換えてください。</p>}
      {FIELD_GROUPS.map((group) => (
        <fieldset key={group.title} style={{ margin: "1rem 0", minWidth: 0 }}>
          <legend>{group.title}</legend>
          {group.fields.map((field) => (
            <label key={field.key} className="settings-field">
              {field.label}
              <input type="text" inputMode={field.decimals ? "decimal" : "numeric"} maxLength={19}
                value={form[field.key]} onChange={(event) => change(field.key, event.target.value)}
                placeholder="未入力" />
            </label>
          ))}
        </fieldset>
      ))}
      <label className="settings-field">
        仕入れ値（円、任意）
        <input type="text" inputMode="numeric" maxLength={12} value={form.acquisitionCost}
          onChange={(event) => change("acquisitionCost", event.target.value)} placeholder="未入力なら手取りのみ比較" />
      </label>
      <p className="inventory-detail-hint">単品販売・同一の仕入れ値・共通の手数料対象額と固定料率を仮定した簡易試算です。段階料率、料率ごとに異なる課税対象、返品・為替変動などは別途確認が必要です。</p>
      <button type="button" onClick={calculate}>試算する</button>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {result && (
        <div aria-live="polite" style={{ marginTop: "1rem" }}>
          <h3>eBayの商品価格目安</h3>
          <p style={{ fontSize: "1.5rem", fontWeight: 700 }}>${(result.ebayItemPriceUsdCents / 100).toFixed(2)}</p>
          <dl>
            <dt>BASEの手取りの目安（仕入れ値を引く前）</dt><dd>{yen(result.baseNetJpy)}</dd>
            <dt>eBayの手取りの目安（仕入れ値を引く前・円）</dt><dd>{yen(result.estimatedEbayNetJpy)}</dd>
            <dt>手取り差額</dt><dd>{yen(result.estimatedEbayNetJpy - result.baseNetJpy)}</dd>
            <dt>eBay推定手数料</dt><dd>${(result.ebayFeeUsdCents / 100).toFixed(2)}</dd>
            {result.baseProfitJpy !== null && result.ebayProfitJpy !== null && (
              <>
                <dt>BASEの利益の目安（仕入れ値を引いたあと）</dt><dd>{yen(result.baseProfitJpy)}</dd>
                <dt>eBayの利益の目安（仕入れ値を引いたあと）</dt><dd>{yen(result.ebayProfitJpy)}</dd>
              </>
            )}
          </dl>
          {result.baseProfitJpy !== null && result.baseProfitJpy < 0 &&
            <p role="alert">BASE側の推定利益が赤字です。手取りを揃えるだけでは黒字を保証できません。</p>}
          <p className="inventory-detail-hint">入力条件に基づく試算であり、実際の利益や出品成功を保証するものではありません。</p>
        </div>
      )}
    </Card>
  );
}
