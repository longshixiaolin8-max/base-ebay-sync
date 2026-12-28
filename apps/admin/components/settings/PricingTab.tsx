"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import { typedNumber } from "@/lib/typed-number";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { LoadFailed } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import type { PricingDefaults } from "./types";
import { ProfitParitySimulator } from "./ProfitParitySimulator";
import { ProfitPolicyCard } from "./ProfitPolicyCard";
import { UnsavedNote } from "./UnsavedNote";

interface FormState {
  domestic: string;
  intl: string;
  marginPercent: string;
}

function toFormState(d: PricingDefaults): FormState {
  return {
    domestic: d.defaultShippingCostJpyDomestic != null ? String(d.defaultShippingCostJpyDomestic) : "",
    intl: d.defaultShippingCostJpyIntl != null ? String(d.defaultShippingCostJpyIntl) : "",
    marginPercent: d.defaultTargetMarginBasisPoints != null ? String(d.defaultTargetMarginBasisPoints / 100) : "",
  };
}

export default function PricingTab() {
  const { notify } = useToast();
  const [defaults, setDefaults] = useState<PricingDefaults | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  /** With the settings above saved, their own rate decides the price and the one here does nothing. */
  const [policySaved, setPolicySaved] = useState<boolean | null>(null);

  const unsaved = form !== null && defaults !== null && JSON.stringify(form) !== JSON.stringify(toFormState(defaults));
  useUnsavedGuard(unsaved);

  useEffect(() => {
    setLoading(true);
    apiGet<PricingDefaults>("/admin/tenant/pricing-defaults")
      .then((res) => {
        setDefaults(res);
        setForm(toFormState(res));
      })
      .catch((err) => notify(`送料の設定を読み込めませんでした: ${apiErrorText(err)}`))
      .finally(() => setLoading(false));
  }, [attempt]);

  async function save() {
    if (!form) return;
    const domestic = typedNumber(form.domestic);
    const intl = typedNumber(form.intl);
    const marginPercent = typedNumber(form.marginPercent);
    if (domestic === "invalid" || intl === "invalid" || marginPercent === "invalid") {
      notify("送料と上乗せする割合は、0以上の数字で入れてください。");
      return;
    }
    setSaving(true);
    try {
      const body = {
        defaultShippingCostJpyDomestic: domestic,
        defaultShippingCostJpyIntl: intl,
        ...(policySaved === false ? { defaultTargetMarginPercent: marginPercent } : {}),
      };
      const updated = await apiPatch<PricingDefaults>("/admin/tenant/pricing-defaults", body);
      setDefaults(updated);
      setForm(toFormState(updated));
      notify("送料の設定を保存しました。", "success");
    } catch (err) {
      notify(`送料の設定を保存できませんでした: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="card card-pad">読み込み中...</div>;
  if (!defaults || !form)
    return (
      <div className="card card-pad">
        <LoadFailed what="送料の設定を" onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );

  return (
    <div className="settings-grid">
      <ProfitPolicyCard onPolicy={setPolicySaved} />
      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.4rem" }}>いつもの送料</h2>
        <p style={{ fontSize: "0.8rem", color: "var(--fg-subtle)", margin: "0 0 0.9rem" }}>
          eBay の値段と利益の計算に使います。商品のページで送料を入れた商品は、そちらを使います。
        </p>
        <label className="settings-field">
          国内の送料(円)
          <input
            type="text"
            inputMode="decimal"
            value={form.domestic}
            onChange={(e) => setForm({ ...form, domestic: e.target.value })}
            placeholder="未入力"
          />
        </label>
        <label className="settings-field">
          海外への送料(円)
          <input
            type="text"
            inputMode="decimal"
            value={form.intl}
            onChange={(e) => setForm({ ...form, intl: e.target.value })}
            placeholder="未入力"
          />
        </label>
        {policySaved === false && (
          <>
            <label className="settings-field">
              上乗せする割合(%)
              <input
                type="text"
            inputMode="decimal"
                value={form.marginPercent}
                onChange={(e) => setForm({ ...form, marginPercent: e.target.value })}
                placeholder="未入力"
              />
            </label>
            <p className="inventory-detail-hint">
              商品のページに出す値段の目安に使います。仕入れ値に手数料と送料を足し、さらにこの割合を上乗せします（売上に対する利益の割合ではありません）。
              「赤字防止・自動価格調整」を保存すると、そちらの上乗せ率で決めます。
            </p>
          </>
        )}
        <div className="settings-form-actions">
          <button type="button" onClick={save} disabled={saving}>
            {saving ? "保存中..." : "保存"}
          </button>
          <UnsavedNote unsaved={unsaved} />
        </div>
      </Card>

      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.5rem" }}>為替レート</h2>
        <p style={{ fontSize: "0.85rem", margin: 0 }}>
          ドルと円の為替レートは、欧州中央銀行（ECB）が公表している数字を6時間ごとに受け取って使います。受け取れないときや古いときは、eBay の値段を変えずに待ちます。
        </p>
        <p className="settings-disabled-note">
          下の「BASEと同じ利益を目指す価格試算」に入れた為替は、試すためだけのものです。eBay の値段には使いません。
        </p>
      </Card>
      <ProfitParitySimulator />
    </div>
  );
}
