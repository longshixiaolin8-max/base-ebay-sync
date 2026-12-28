"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AutoPublishPolicy } from "@ai-ec/core/auto-publish";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import { holdReasonText } from "@/lib/hold-reason";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { LoadFailed } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Switch } from "@/components/ui/Switch";
import { typedYen } from "@/lib/order-extra";
import { UnsavedNote } from "./UnsavedNote";

interface AutoPublishState {
  policy: AutoPublishPolicy;
  publishedToday: number;
  recentHolds: Array<{ productId: string; after: { reasons?: string[]; matchedKeywords?: string[] } | null; createdAt: string }>;
}

/**
 * The merchant's prior approval for automatic eBay publishing (V14 §3). Off by default;
 * turning it on requires acknowledging eBay listing fees. Shows why recent items were held
 * so the merchant can fix the source data in BASE rather than guess.
 */
export default function AutoPublishTab() {
  const { notify } = useToast();
  const [state, setState] = useState<AutoPublishState | null>(null);
  const [form, setForm] = useState<{ min: string; max: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  // Compared as numbers: 「3,500」 stays as typed after it is saved.
  const unsaved =
    form !== null && state !== null && (typedYen(form.min) !== (state.policy.minPriceJpy ?? null) || typedYen(form.max) !== (state.policy.maxPriceJpy ?? null));
  useUnsavedGuard(unsaved);

  useEffect(() => {
    setFailed(false);
    apiGet<AutoPublishState>("/admin/tenant/auto-publish")
      .then((s) => {
        setState(s);
        setForm({ min: s.policy.minPriceJpy?.toString() ?? "", max: s.policy.maxPriceJpy?.toString() ?? "" });
      })
      .catch((err) => {
        setFailed(true);
        notify(`自動出品の設定を取得できませんでした: ${apiErrorText(err)}`);
      });
  }, [attempt]);

  async function save(patch: Partial<AutoPublishPolicy>) {
    if (!state) return;
    setSaving(true);
    try {
      const { policy } = await apiPatch<{ policy: AutoPublishPolicy }>("/admin/tenant/auto-publish", patch);
      setState({ ...state, policy });
      notify("自動出品の設定を保存しました。", "success");
    } catch (err) {
      notify(`保存できませんでした: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  /** An unreadable limit stops the save: read as "no limit" it would list what the seller meant to keep back. */
  function saveLimits() {
    if (!form) return;
    const min = typedYen(form.min);
    const max = typedYen(form.max);
    if (min === "invalid" || max === "invalid" || max === 0) return notify("価格の下限と上限は、円の数字で入れてください(例: 3500)。制限しないときは空欄にします。");
    if (min !== null && max !== null && min > max) return notify("価格の下限が、上限より高くなっています。");
    void save({ minPriceJpy: min, maxPriceJpy: max });
  }

  if (!state || !form) return <div className="card card-pad">{failed ? <LoadFailed what="自動出品の設定を" onRetry={() => setAttempt((n) => n + 1)} /> : "読み込み中..."}</div>;
  const { policy } = state;

  return (
    <div className="settings-grid">
      {!state.policy.enabled && (
        <Card>
          <p style={{ margin: 0 }}>
            送料・赤字防止・自動出品の3つを1ページで設定できます: <Link href="/auto-publish-setup/">自動出品の設定</Link>
          </p>
        </Card>
      )}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
          <div>
            <h2 style={{ fontSize: "0.95rem", margin: 0 }}>eBayへの自動出品</h2>
            <p style={{ fontSize: "0.8rem", color: "var(--fg-subtle)", margin: "0.3rem 0 0" }}>
              BASEに登録した商品のうち、下の条件を満たし、AIが推測した情報を含まないものだけを自動でeBayに出品します。
              それ以外は「確認待ち」に残り、理由を下に表示します。
            </p>
          </div>
          <Switch
            label="自動出品"
            checked={policy.enabled}
            disabled={saving || !policy.acknowledgedListingFees}
            onChange={(next) => save({ enabled: next })}
          />
        </div>
        <div style={{ marginTop: "0.9rem" }}>
          <Checkbox
            label="eBayの出品手数料・落札手数料が発生する場合があることを理解しました(オンにするには必須)"
            checked={policy.acknowledgedListingFees}
            onChange={(next) => save(next ? { acknowledgedListingFees: true } : { acknowledgedListingFees: false, enabled: false })}
          />
        </div>
        <div style={{ marginTop: "0.6rem" }}>
          <Checkbox
            label="BASEにブランド名を入力した商品も自動出品する(真贋は出品者の責任で確認済み)"
            checked={policy.allowSellerStatedBrands}
            onChange={(next) => save({ allowSellerStatedBrands: next })}
          />
        </div>
        <div style={{ marginTop: "0.6rem" }}>
          <Checkbox
            label="eBayの必須項目が商品情報に書かれていないときは、BASEの情報から自動で選ぶ(BASEに書いてあることが優先です。書かれていない項目は、無料プラン以外ではAIが商品写真を見て選びます。AIの回数を、商品ごとに1回使います。写真でも分からない項目は「Unknown(不明)」か「なし」になります)"
            checked={policy.estimateRequiredAspects === true}
            onChange={(next) => save({ estimateRequiredAspects: next })}
          />
        </div>
        <label className="settings-field">
          価格の下限(円・空欄で制限なし)
          <input type="text" inputMode="numeric" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} />
        </label>
        <label className="settings-field">
          価格の上限(円・空欄で制限なし)
          <input type="text" inputMode="numeric" value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} />
        </label>
        <div className="settings-form-actions">
          <button
            type="button"
            disabled={saving}
            onClick={saveLimits}
          >
            {saving ? "保存中..." : "条件を保存"}
          </button>
          <UnsavedNote unsaved={unsaved} />
        </div>
        <p style={{ fontSize: "0.8rem", color: "var(--fg-muted)", margin: "0.8rem 0 0" }}>今日の自動出品: {state.publishedToday}件。自動で出品する件数はご利用のプランの上限までです(今の利用状況は「プラン」のタブで見られます)。</p>
      </Card>

      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.6rem" }}>最近、確認待ちになった商品</h2>
        {state.recentHolds.length === 0 ? (
          <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)", margin: 0 }}>ありません。</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.85rem" }}>
            {state.recentHolds.map((h) => (
              <li key={`${h.productId}-${h.createdAt}`} style={{ marginBottom: "0.35rem" }}>
                <Link href={`/products/detail?id=${encodeURIComponent(h.productId)}`}>商品を開く</Link>:{" "}
                {[...new Set((h.after?.reasons ?? []).map((r) => holdReasonText(r) ?? "そのほかの理由"))].join("、")}
                {h.after?.matchedKeywords?.length ? `(${h.after.matchedKeywords.join("、")})` : ""}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
