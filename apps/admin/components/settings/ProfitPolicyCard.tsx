"use client";

import { useEffect, useState } from "react";
import { EBAY_FEE_PRESET_CHECKED_ON } from "@ai-ec/core/ebay-fee-preset";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import { presetFeeRows } from "@/lib/auto-publish-setup";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { LoadFailed } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { SameProfitChoice } from "./SameProfitChoice";
import { UnsavedNote } from "./UnsavedNote";
import { UsDutyField } from "./UsDutyField";
import {
  EMPTY_FEE_ROW,
  EMPTY_PROFIT_POLICY_FORM,
  formToPolicy,
  policyToForm,
  type ProfitPolicyBody,
  type ProfitPolicyForm,
} from "./profit-policy-form";

interface ProfitPolicyResponse {
  policy: (ProfitPolicyBody & { confirmedAt: string }) | null;
  fx: { usdPerJpy: number; rateDate: string; fetchedAt: string; fresh: boolean } | null;
  repricesToday: number;
}

type TextKey = {
  [K in keyof ProfitPolicyForm]: ProfitPolicyForm[K] extends string ? K : never;
}[keyof ProfitPolicyForm];

/**
 * V15 赤字防止・自動価格調整. The merchant enters their own eBay fees (nothing is prefilled);
 * with this saved, every eBay price is checked against the profit floor before it is sent.
 */
export function ProfitPolicyCard({ onPolicy }: { onPolicy?: (saved: boolean) => void }) {
  const { notify } = useToast();
  const [data, setData] = useState<ProfitPolicyResponse | null>(null);
  const [form, setForm] = useState<ProfitPolicyForm>({ ...EMPTY_PROFIT_POLICY_FORM });
  /** The form as it was read or last saved. */
  const [savedForm, setSavedForm] = useState(form);
  const unsaved = JSON.stringify(form) !== JSON.stringify(savedForm);
  useUnsavedGuard(unsaved);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFailed(false);
    apiGet<ProfitPolicyResponse>("/admin/tenant/profit-policy")
      .then((res) => {
        setData(res);
        onPolicy?.(res.policy !== null);
        if (!res.policy) return;
        const read = policyToForm(res.policy);
        setForm(read);
        setSavedForm(read);
      })
      .catch((err) => {
        setFailed(true);
        notify(`赤字防止の設定を読み込めませんでした: ${apiErrorText(err)}`);
      });
  }, [attempt]);

  const set = <K extends keyof ProfitPolicyForm>(key: K, value: ProfitPolicyForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setConfirmed(false);
    setError(null);
  };
  const text = (key: TextKey, label: string, hint?: string) => (
    <label className="settings-field">
      {label}
      <input type="text" inputMode="decimal" maxLength={12} value={form[key]} onChange={(e) => set(key, e.target.value)} placeholder={hint ?? "未入力"} />
    </label>
  );

  async function save() {
    const r = formToPolicy(form);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    if (!confirmed) {
      setError("手数料を自分のeBayアカウントの条件で確認した上で、確認欄にチェックしてください。");
      return;
    }
    setSaving(true);
    try {
      const res = await apiPatch<{ policy: ProfitPolicyResponse["policy"] }>("/admin/tenant/profit-policy", r.body);
      setData((d) => (d ? { ...d, policy: res.policy } : d));
      setSavedForm(form);
      onPolicy?.(res.policy !== null);
      notify("赤字防止の設定を保存しました。次回の出品・更新から適用されます。", "success");
    } catch (err) {
      setError(`保存できませんでした: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    if (!window.confirm("赤字防止の設定を削除します。自動出品は止まり、eBay に出すときは商品ごとに値段を入れることになります。よろしいですか？")) return;
    setSaving(true);
    try {
      await apiPatch("/admin/tenant/profit-policy", { clear: true });
      setData((d) => (d ? { ...d, policy: null } : d));
      onPolicy?.(false);
      setForm({ ...EMPTY_PROFIT_POLICY_FORM });
      setSavedForm({ ...EMPTY_PROFIT_POLICY_FORM });
      notify("赤字防止の設定を削除しました。", "success");
    } catch (err) {
      setError(`削除できませんでした: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (!data) return <Card>{failed ? <LoadFailed what="赤字防止の設定を" onRetry={() => setAttempt((n) => n + 1)} /> : "読み込み中..."}</Card>;

  return (
    <Card>
      <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.4rem" }}>赤字防止・自動価格調整</h2>
      <p className="inventory-detail-hint">
        設定すると、eBayへ送る価格は必ず「最低利益」を確保した下限以上になります。手数料・為替・送料が不明な商品は推測せず、出品を保留します。
        自動出品はこの設定が保存されている場合のみ動きます。
      </p>
      <p className="inventory-detail-hint" role="status">
        状態: {data.policy ? `設定済み（確認日 ${new Date(data.policy.confirmedAt).toLocaleDateString("ja-JP")}）` : "まだ設定していません（自動では出品せず、eBay に出すときは商品ごとに値段を入れます）"}
        {" / "}為替:{" "}
        {data.fx
          ? `1ドル = ${(1 / data.fx.usdPerJpy).toFixed(2)}円（ECB ${data.fx.rateDate}${data.fx.fresh ? "" : "・古いため価格変更は保留"}）`
          : "取得できていません（価格変更は保留）"}
        {" / "}本日の自動価格変更: {data.repricesToday}件
      </p>

      <fieldset style={{ margin: "1rem 0", minWidth: 0 }}>
        <legend>eBayの手数料（あなたのアカウントの条件を入力）</legend>
        {form.fees.map((row, i) => (
          <div key={i} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "end" }}>
            <label className="settings-field" style={{ flex: "2 1 10rem" }}>
              名称
              <input type="text" maxLength={60} value={row.label} placeholder="例: 落札手数料"
                onChange={(e) => set("fees", form.fees.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))} />
            </label>
            <label className="settings-field" style={{ flex: "1 1 6rem" }}>
              料率(%)
              <input type="text" inputMode="decimal" maxLength={8} value={row.ratePercent} placeholder="未入力"
                onChange={(e) => set("fees", form.fees.map((r, j) => (j === i ? { ...r, ratePercent: e.target.value } : r)))} />
            </label>
            <label className="settings-field" style={{ flex: "1 1 6rem" }}>
              1注文の固定額(USD)
              <input type="text" inputMode="decimal" maxLength={8} value={row.fixedUsd} placeholder="なければ0"
                onChange={(e) => set("fees", form.fees.map((r, j) => (j === i ? { ...r, fixedUsd: e.target.value } : r)))} />
            </label>
            {form.fees.length > 1 && (
              <button type="button" className="secondary" onClick={() => set("fees", form.fees.filter((_, j) => j !== i))}>削除</button>
            )}
          </div>
        ))}
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {form.fees.length < 6 && (
            <button type="button" className="secondary" onClick={() => set("fees", [...form.fees, { ...EMPTY_FEE_ROW }])}>手数料を追加</button>
          )}
          <button
            type="button"
            className="secondary"
            title={`日本の出品者（eBayストアなし）向けにeBayが公開している料率（${EBAY_FEE_PRESET_CHECKED_ON} 確認）。カテゴリの最高料率にそろえた安全側の値です。`}
            onClick={() => {
              const preset = presetFeeRows();
              setForm((f) => ({ ...f, fees: preset.fees, payoutSpreadPercent: preset.payoutSpreadPercent }));
              setConfirmed(false);
              setError(null);
            }}
          >
            eBay公式の標準手数料を入れる
          </button>
        </div>
        {text("payoutSpreadPercent", "ドル→円の受取時の為替差(%)", "なければ0")}
        <UsDutyField value={form.usDutyPercent} onChange={(v) => set("usDutyPercent", v)} />
      </fieldset>

      <fieldset style={{ margin: "1rem 0", minWidth: 0 }}>
        <legend>eBay の価格の決め方</legend>
        <SameProfitChoice form={form} onChange={(f) => { setForm(f); setConfirmed(false); setError(null); }}>
        <label className="settings-field">
          下限価格の基準
          <select value={form.costBasis} onChange={(e) => set("costBasis", e.target.value as ProfitPolicyForm["costBasis"])}>
            <option value="product_cost">商品の仕入れ値（仕入れ値がない商品は保留）</option>
            <option value="base_price">BASEで売った場合の手取り</option>
          </select>
        </label>
        {form.costBasis === "base_price" ? (
          <>
            {text("baseFeePercent", "BASEの手数料率(%)")}
            {text("baseFeeFixedJpy", "BASEの1注文の固定手数料(円)", "なければ0")}
          </>
        ) : (
          <>
            {text("baseFeePercent", "BASEの手数料率(%)（任意）", "空欄なら表示しません")}
            {text("baseFeeFixedJpy", "BASEの1注文の固定手数料(円)（任意）", "なければ0")}
            <p className="inventory-detail-hint">
              BASEで売れたときの利益を商品ページに出すためだけに使います（eBayの価格には影響しません）。ご自分のBASEの管理画面に出ている手数料を入れてください。
            </p>
          </>
        )}
        {text("minimumProfitJpy", "最低利益額(円)：これを下回る価格では売りません")}
        {text("targetMarkupPercent", "通常価格の上乗せ率(%)")}
        </SameProfitChoice>
      </fieldset>

      <fieldset style={{ margin: "1rem 0", minWidth: 0 }}>
        <legend>自動価格調整（任意）</legend>
        <label className="ui-checkbox">
          <input type="checkbox" checked={form.repricingEnabled} onChange={(e) => set("repricingEnabled", e.target.checked)} />
          為替・手数料・送料の変化に合わせて、出品中の価格を自動で見直す（1商品1日1回）
        </label>
        {form.repricingEnabled && (
          <>
            {text("maxIncreasePercent", "1回の値上げ上限(%)")}
            {text("maxDecreasePercent", "1回の値下げ上限(%)：0なら為替による値下げはしません")}
            {text("driftPercent", "見直しのしきい値(%)：目標価格がこれ以上動いたら調整")}
            <label className="ui-checkbox">
              <input type="checkbox" checked={form.markdownEnabled} onChange={(e) => set("markdownEnabled", e.target.checked)} />
              売れない商品を段階的に値下げする（下限価格より下げません）
            </label>
            {form.markdownEnabled && (
              <>
                {text("markdownAfterDays", "値下げを始めるまでの日数（売れていない日数）")}
                {text("markdownStepPercent", "1回の値下げ幅(%)")}
                {text("markdownEveryDays", "値下げの間隔(日)")}
              </>
            )}
            {text("maxChangesPerDay", "1日の自動変更の上限(件)")}
            <label className="settings-field">
              値上げ上限内で赤字を解消できない時
              <select value={form.onLoss} onChange={(e) => set("onLoss", e.target.value as ProfitPolicyForm["onLoss"])}>
                <option value="hold">通知のみ（価格はそのまま）</option>
                <option value="pause">eBayの在庫を0にして販売を一時停止</option>
              </select>
            </label>
          </>
        )}
      </fieldset>

      <label className="ui-checkbox">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        入力した手数料は、自分のeBayアカウントの現在の条件で確認しました
      </label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="settings-form-actions">
        <button type="button" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
        {data.policy && <button type="button" className="secondary" onClick={clear} disabled={saving}>設定を削除</button>}
        <UnsavedNote unsaved={unsaved} />
      </div>
    </Card>
  );
}
