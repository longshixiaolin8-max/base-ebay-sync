"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Readiness } from "@ai-ec/core";
import { EBAY_FEE_PRESET_CHECKED_ON, EBAY_FEE_PRESET_SOURCES, EBAY_STANDARD_FEES_JP } from "@ai-ec/core/ebay-fee-preset";
import { apiGet, apiPatch } from "@/lib/api-client";
import { buildSetupRequests, SUGGESTED_FIRST_DAILY_CAP, type AutoPublishSetupForm } from "@/lib/auto-publish-setup";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EMPTY_FEE_ROW, EMPTY_PROFIT_POLICY_FORM, policyToForm, type ProfitPolicyBody, type ProfitPolicyForm } from "@/components/settings/profit-policy-form";
import type { PricingDefaults } from "@/components/settings/types";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";

interface ReadinessResponse extends Readiness {
  fx: { usdPerJpy: number; rateDate: string; fresh: boolean } | null;
  autoPublish: { maxPerDay: number; publishedToday: number };
}
interface AutoPublishResponse {
  policy: { enabled: boolean; acknowledgedListingFees: boolean; maxPerDay: number; minPriceJpy: number | null; maxPriceJpy: number | null };
}

const EMPTY_FORM: AutoPublishSetupForm = {
  feeMode: "ebay_standard",
  intlShippingJpy: "",
  domesticShippingJpy: "",
  profit: { ...EMPTY_PROFIT_POLICY_FORM, costBasis: "base_price" },
  feesConfirmed: false,
  enableAutoPublish: true,
  acknowledgedListingFees: false,
  maxPerDay: SUGGESTED_FIRST_DAILY_CAP,
  minPriceJpy: "",
  maxPriceJpy: "",
};

const pct = (bps: number) => `${bps / 100}%`;

function isStandardPreset(p: ProfitPolicyBody): boolean {
  const preset = EBAY_STANDARD_FEES_JP;
  return (
    p.payoutFxSpreadBps === preset.payoutFxSpreadBps &&
    p.ebayFees.length === preset.fees.length &&
    p.ebayFees.every((f, i) => f.rateBps === preset.fees[i]!.rateBps && f.fixedUsdCents === preset.fees[i]!.fixedUsdCents)
  );
}

const FEE_LABEL_EXAMPLES = ["例: 落札手数料（Final value fee）", "例: 海外取引手数料（International fee）", "例: その他の手数料"];

/**
 * 自動出品をはじめる: everything automatic listing needs, on one page, saved together, then
 * checked against what the app actually sees. Nothing is guessed: fees are the merchant's
 * own, and a missing value keeps listings on hold rather than publishing at a loss.
 */
export default function AutoPublishSetupPage() {
  const { ready: authReady } = useRequireAuth();
  const { notify } = useToast();
  const [form, setForm] = useState<AutoPublishSetupForm | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadReadiness() {
    try {
      setReadiness(await apiGet<ReadinessResponse>("/admin/auto-publish/readiness"));
    } catch (err) {
      notify(`準備状況を取得できませんでした: ${(err as Error).message}`);
    }
  }

  useEffect(() => {
    if (!authReady) return;
    void loadReadiness();
    Promise.all([
      apiGet<PricingDefaults>("/admin/tenant/pricing-defaults"),
      apiGet<{ policy: ProfitPolicyBody | null }>("/admin/tenant/profit-policy"),
      apiGet<AutoPublishResponse>("/admin/tenant/auto-publish"),
    ])
      .then(([pricing, profit, auto]) => {
        setForm({
          ...EMPTY_FORM,
          intlShippingJpy: pricing.defaultShippingCostJpyIntl?.toString() ?? "",
          domesticShippingJpy: pricing.defaultShippingCostJpyDomestic?.toString() ?? "",
          // A saved schedule is kept as it is (custom); a first setup starts from eBay's standard fees.
          feeMode: profit.policy && !isStandardPreset(profit.policy) ? "custom" : "ebay_standard",
          profit: profit.policy ? policyToForm(profit.policy) : EMPTY_FORM.profit,
          enableAutoPublish: auto.policy.enabled || EMPTY_FORM.enableAutoPublish,
          acknowledgedListingFees: auto.policy.acknowledgedListingFees,
          maxPerDay: auto.policy.enabled ? String(auto.policy.maxPerDay) : SUGGESTED_FIRST_DAILY_CAP,
          minPriceJpy: auto.policy.minPriceJpy?.toString() ?? "",
          maxPriceJpy: auto.policy.maxPriceJpy?.toString() ?? "",
        });
      })
      .catch((err) => notify(`設定を取得できませんでした: ${(err as Error).message}`));
  }, [authReady]);

  if (!form) {
    return (
      <>
        <Topbar />
        <div className="page">
          <div className="card card-pad">読み込み中...</div>
        </div>
      </>
    );
  }

  const set = <K extends keyof AutoPublishSetupForm>(key: K, value: AutoPublishSetupForm[K]) => {
    setForm({ ...form, [key]: value });
    setError(null);
  };
  const setProfit = <K extends keyof ProfitPolicyForm>(key: K, value: ProfitPolicyForm[K]) => {
    setForm({ ...form, profit: { ...form.profit, [key]: value }, feesConfirmed: false });
    setError(null);
  };
  const field = (label: string, value: string, onChange: (v: string) => void, placeholder = "未入力", hint?: string) => (
    <label className="settings-field">
      {label}
      <input type="text" inputMode="decimal" maxLength={12} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="inventory-detail-hint">{hint}</span>}
    </label>
  );

  async function save() {
    if (!form) return;
    const built = buildSetupRequests(form);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setSaving(true);
    try {
      // In order: the auto-publish switch goes last, so it is never on without the rest saved.
      await apiPatch("/admin/tenant/pricing-defaults", built.requests.pricingDefaults);
      await apiPatch("/admin/tenant/profit-policy", built.requests.profitPolicy);
      await apiPatch("/admin/tenant/auto-publish", built.requests.autoPublish);
      notify(built.requests.autoPublish.enabled ? "保存しました。条件を満たす新しい商品から自動で出品されます。" : "保存しました（自動出品はオフのままです）。", "success");
      await loadReadiness();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError(`保存できませんでした: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  const p = form.profit;
  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <div>
            <h1>自動出品をはじめる</h1>
            <p className="page-lead">
              このページの3つを入力して保存すると、BASEに登録した商品のうち条件を満たすものが、自動でeBayに出品されます。
              分からない値は推測しません。足りない商品は出品せず「確認待ち」に回します。
            </p>
          </div>
        </div>

        <div style={{ maxWidth: "720px", display: "grid", gap: "1rem" }}>
          {readiness && (
            <div className="card card-pad" role="status">
              <h2 style={{ fontSize: "1rem", margin: "0 0 0.5rem" }}>
                {readiness.ready
                  ? `自動出品は動いています（本日 ${readiness.autoPublish.publishedToday} / ${readiness.autoPublish.maxPerDay} 件）`
                  : `あと${readiness.steps.filter((s) => !s.ok).length}つで自動出品が始まります`}
              </h2>
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.35rem" }}>
                {readiness.steps.map((s) => (
                  <li key={s.key} style={{ display: "flex", gap: "0.5rem", alignItems: "baseline" }}>
                    <span aria-hidden style={{ color: s.ok ? "var(--success, #15803d)" : "var(--warning, #b45309)", fontWeight: 700 }}>{s.ok ? "✓" : "・"}</span>
                    <span style={{ flex: 1 }}>
                      <strong style={{ fontWeight: s.key === readiness.next?.key ? 700 : 500 }}>{s.label}</strong>
                      {!s.ok && <span className="inventory-detail-hint"> — {s.hint}</span>}
                    </span>
                    {!s.ok && s.href && s.href !== "/auto-publish-setup/" && <Link href={s.href}>設定する</Link>}
                  </li>
                ))}
              </ul>
              {readiness.fx && (
                <p className="inventory-detail-hint" style={{ marginTop: "0.5rem" }}>
                  為替: 1ドル = {(1 / readiness.fx.usdPerJpy).toFixed(2)}円（ECB {readiness.fx.rateDate}）
                </p>
              )}
            </div>
          )}

          <section className="card card-pad">
            <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>① 送料</h2>
            <p className="inventory-detail-hint">商品ごとの送料をBASE側で決めていない場合に使う標準の値です。</p>
            {field("海外送料（1商品あたり・円）", form.intlShippingJpy, (v) => set("intlShippingJpy", v), "例: 2500")}
            {p.costBasis === "base_price" &&
              field("国内送料（BASEで売る場合の1商品あたり・円）", form.domesticShippingJpy, (v) => set("domesticShippingJpy", v), "なければ空欄", "BASEで売った場合の手取りを計算するために使います。")}
          </section>

          <section className="card card-pad">
            <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>② 赤字防止（eBayの手数料と最低利益）</h2>
            <label className="ui-checkbox">
              <input type="radio" name="feeMode" checked={form.feeMode === "ebay_standard"}
                onChange={() => setForm({ ...form, feeMode: "ebay_standard", feesConfirmed: false })} />
              eBay公式の標準手数料で計算する（おすすめ・入力不要）
            </label>
            {form.feeMode === "ebay_standard" && (
              <div className="inventory-detail-hint" style={{ margin: "0.25rem 0 0.75rem 1.5rem" }}>
                <ul style={{ margin: "0 0 0.4rem 1rem", padding: 0 }}>
                  {EBAY_STANDARD_FEES_JP.fees.map((f) => (
                    <li key={f.label}>
                      {f.label}: {pct(f.rateBps)}
                      {f.fixedUsdCents > 0 ? ` + 1注文 $${(f.fixedUsdCents / 100).toFixed(2)}` : ""}
                    </li>
                  ))}
                  <li>ドル→円の受取時の為替手数料（eBay）: {pct(EBAY_STANDARD_FEES_JP.payoutFxSpreadBps)}</li>
                </ul>
                日本に住む出品者（eBayストアなし）向けにeBayが公開している料率です（{EBAY_FEE_PRESET_CHECKED_ON} 確認・
                {EBAY_FEE_PRESET_SOURCES.map((u, i) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer">{i === 0 ? "販売手数料" : "海外取引手数料"}</a>
                )).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, "・", el]), [])}
                ）。カテゴリによる違いは一番高い料率にそろえているため、価格は少し高めになることはあっても、手数料の見込み違いで赤字にはなりません。
                eBayストア契約や取引量による割引がある方は、実際の手数料はこれより安くなります。
                <strong>セラーレベルが「Below Standard」の方は手数料が6%上乗せされるため、「自分で入力する」を選んでください。</strong>
              </div>
            )}
            <label className="ui-checkbox">
              <input type="radio" name="feeMode" checked={form.feeMode === "custom"}
                onChange={() => setForm({ ...form, feeMode: "custom", feesConfirmed: false })} />
              自分のeBayアカウントの手数料を入力する
            </label>
            {form.feeMode === "custom" && (
            <div style={{ marginLeft: "1.5rem" }}>
            <p className="inventory-detail-hint">
              eBayのSeller Hubの手数料の明細や、eBayの手数料の案内で、あなたのアカウントの料率を確認して入力してください。
            </p>
            {p.fees.map((row, i) => (
              <div key={i} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "end" }}>
                <label className="settings-field" style={{ flex: "2 1 12rem" }}>
                  名称
                  <input type="text" maxLength={60} value={row.label} placeholder={FEE_LABEL_EXAMPLES[i] ?? "手数料の名称"}
                    onChange={(e) => setProfit("fees", p.fees.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))} />
                </label>
                <label className="settings-field" style={{ flex: "1 1 6rem" }}>
                  料率(%)
                  <input type="text" inputMode="decimal" maxLength={8} value={row.ratePercent} placeholder="未入力"
                    onChange={(e) => setProfit("fees", p.fees.map((r, j) => (j === i ? { ...r, ratePercent: e.target.value } : r)))} />
                </label>
                <label className="settings-field" style={{ flex: "1 1 7rem" }}>
                  1注文の固定額(USD)
                  <input type="text" inputMode="decimal" maxLength={8} value={row.fixedUsd} placeholder="なければ0"
                    onChange={(e) => setProfit("fees", p.fees.map((r, j) => (j === i ? { ...r, fixedUsd: e.target.value } : r)))} />
                </label>
                {p.fees.length > 1 && (
                  <button type="button" className="secondary" onClick={() => setProfit("fees", p.fees.filter((_, j) => j !== i))}>削除</button>
                )}
              </div>
            ))}
            {p.fees.length < 6 && (
              <button type="button" className="secondary" onClick={() => setProfit("fees", [...p.fees, { ...EMPTY_FEE_ROW }])}>手数料を追加</button>
            )}
            {field("ドル→円の受取時の為替差(%)", p.payoutSpreadPercent, (v) => setProfit("payoutSpreadPercent", v), "なければ0")}
            </div>
            )}

            <label className="settings-field">
              利益の基準
              <select value={p.costBasis} onChange={(e) => setProfit("costBasis", e.target.value as ProfitPolicyForm["costBasis"])}>
                <option value="base_price">BASEの価格で利益が出ている（BASEで売った場合の手取り以上で売る）</option>
                <option value="product_cost">商品ごとの仕入価格から計算する（仕入価格がない商品は保留）</option>
              </select>
            </label>
            {p.costBasis === "base_price" && (
              <>
                {field("BASEの手数料率(%・任意)", p.baseFeePercent, (v) => setProfit("baseFeePercent", v), "空欄なら0",
                  "空欄でもかまいません。その場合はeBayの価格が少し高めになります（赤字にはなりません）。")}
                {field("BASEの1注文の固定手数料(円・任意)", p.baseFeeFixedJpy, (v) => setProfit("baseFeeFixedJpy", v), "空欄なら0")}
              </>
            )}
            {field("最低利益額(円)", p.minimumProfitJpy, (v) => setProfit("minimumProfitJpy", v), "例: 500", "これを下回る価格では出品しません。")}
            {field("通常価格の上乗せ率(%)", p.targetMarkupPercent, (v) => setProfit("targetMarkupPercent", v), "例: 30", "eBayでの通常の価格を決めるための上乗せです。")}
            <p className="inventory-detail-hint">為替・送料の変化に合わせた自動の価格見直しは、あとから「請求・設定 &gt; 価格設定」でオンにできます。</p>
            <label className="ui-checkbox">
              <input type="checkbox" checked={form.feesConfirmed} onChange={(e) => set("feesConfirmed", e.target.checked)} />
              {form.feeMode === "ebay_standard"
                ? "eBay公式の標準手数料（上の料率）で計算することに同意します"
                : "入力した手数料は、自分のeBayアカウントの現在の条件で確認しました"}
            </label>
          </section>

          <section className="card card-pad">
            <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>③ 自動出品</h2>
            <label className="ui-checkbox">
              <input type="checkbox" checked={form.enableAutoPublish} onChange={(e) => set("enableAutoPublish", e.target.checked)} />
              条件を満たす商品を、承認なしでeBayに出品する
            </label>
            {field("1日に自動で出品する上限(件)", form.maxPerDay, (v) => set("maxPerDay", v), SUGGESTED_FIRST_DAILY_CAP,
              "最初は少なくして、出品された内容を確認してから増やすのがおすすめです。")}
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 10rem" }}>{field("対象の最低価格(円・任意)", form.minPriceJpy, (v) => set("minPriceJpy", v), "制限なし")}</div>
              <div style={{ flex: "1 1 10rem" }}>{field("対象の最高価格(円・任意)", form.maxPriceJpy, (v) => set("maxPriceJpy", v), "制限なし")}</div>
            </div>
            {form.enableAutoPublish && (
              <label className="ui-checkbox">
                <input type="checkbox" checked={form.acknowledgedListingFees} onChange={(e) => set("acknowledgedListingFees", e.target.checked)} />
                自動で出品された商品にも、eBayの出品手数料・落札手数料がかかる場合があることを理解しました
              </label>
            )}
          </section>

          {error && <p className="auth-error" role="alert">{error}</p>}
          <div className="settings-form-actions">
            <button type="button" onClick={() => void save()} disabled={saving}>
              {saving ? "保存中..." : form.enableAutoPublish ? "保存して自動出品を始める" : "保存する"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
