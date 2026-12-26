"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import type { PricingDefaults } from "./types";
import { ProfitParitySimulator } from "./ProfitParitySimulator";
import { ProfitPolicyCard } from "./ProfitPolicyCard";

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
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiGet<PricingDefaults>("/admin/tenant/pricing-defaults")
      .then((res) => {
        setDefaults(res);
        setForm(toFormState(res));
      })
      .catch((err) => notify(`価格設定を読み込めませんでした: ${apiErrorText(err)}`))
      .finally(() => setLoading(false));
  }, []);

  function parseOrNull(raw: string): number | null | "invalid" {
    if (raw.trim() === "") return null;
    const n = Number(raw);
    // JSON.stringify(NaN) silently serializes as null, so without this check an invalid
    // (but non-empty) value would save as "no override" with no error shown at all.
    return Number.isFinite(n) ? n : "invalid";
  }

  async function save() {
    if (!form) return;
    const domestic = parseOrNull(form.domestic);
    const intl = parseOrNull(form.intl);
    const marginPercent = parseOrNull(form.marginPercent);
    if (domestic === "invalid" || intl === "invalid" || marginPercent === "invalid") {
      notify("入力された数値が正しくありません。内容を確認してください。");
      return;
    }
    setSaving(true);
    try {
      const body = {
        defaultShippingCostJpyDomestic: domestic,
        defaultShippingCostJpyIntl: intl,
        defaultTargetMarginPercent: marginPercent,
      };
      const updated = await apiPatch<PricingDefaults>("/admin/tenant/pricing-defaults", body);
      setDefaults(updated);
      setForm(toFormState(updated));
      notify("価格設定のデフォルト値を更新しました。", "success");
    } catch (err) {
      notify(`価格設定の更新に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="card card-pad">読み込み中...</div>;
  if (!defaults || !form) return null;

  return (
    <div className="settings-grid">
      <ProfitPolicyCard />
      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.4rem" }}>価格設定のデフォルト値</h2>
        <p style={{ fontSize: "0.8rem", color: "var(--fg-subtle)", margin: "0 0 0.9rem" }}>
          商品ごとに個別設定がある場合はそちらが優先されます。ここで設定した値は、個別設定のない商品にのみ適用されます。
        </p>
        <label className="settings-field">
          国内配送料(円)
          <input
            type="number"
            min={0}
            value={form.domestic}
            onChange={(e) => setForm({ ...form, domestic: e.target.value })}
            placeholder="未設定(プラットフォーム既定値を使用)"
          />
        </label>
        <label className="settings-field">
          海外配送料(円)
          <input
            type="number"
            min={0}
            value={form.intl}
            onChange={(e) => setForm({ ...form, intl: e.target.value })}
            placeholder="未設定(プラットフォーム既定値を使用)"
          />
        </label>
        <label className="settings-field">
          目標利益率(%)
          <input
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={form.marginPercent}
            onChange={(e) => setForm({ ...form, marginPercent: e.target.value })}
            placeholder="未設定(プラットフォーム既定値を使用)"
          />
        </label>
        <div className="settings-form-actions">
          <button type="button" onClick={save} disabled={saving}>
            {saving ? "保存中..." : "保存"}
          </button>
        </div>
      </Card>

      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.5rem" }}>為替レート</h2>
        <p style={{ fontSize: "0.85rem", margin: 0 }}>
          USD/JPYの為替レートは欧州中央銀行(ECB)の公表値を無料APIで6時間ごとに取得し、価格計算に反映します。取得できない・古い場合は推測せず価格変更を保留します。
        </p>
        <p className="settings-disabled-note">
          実際の出品価格は自動取得モードです。下の価格試算で入力した為替は、実際の出品設定に反映されません。
        </p>
      </Card>
      <ProfitParitySimulator />
    </div>
  );
}
