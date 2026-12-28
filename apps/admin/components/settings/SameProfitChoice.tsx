"use client";

import { useState, type ReactNode } from "react";
import type { ProfitPolicyForm } from "./profit-policy-form";
import { BASE_PLANS, BASE_PRICE_PAGE, basePlanOf, exampleBaseNet, isSameProfit, toSameProfit, withBasePlan, type BasePlan } from "./same-profit";

/** How eBay's price is decided: as much as BASE leaves, or the seller's own numbers (`children`). */
export function SameProfitChoice({ form, onChange, children }: { form: ProfitPolicyForm; onChange: (form: ProfitPolicyForm) => void; children: ReactNode }) {
  const [own, setOwn] = useState(false);
  const same = !own && isSameProfit(form);
  const plan = basePlanOf(form);
  const net = exampleBaseNet(form);
  const input = (key: "baseFeePercent" | "baseFeeFixedJpy", label: string, placeholder: string) => (
    <label className="settings-field">
      {label}
      <input type="text" inputMode="decimal" maxLength={12} value={form[key]} placeholder={placeholder} onChange={(e) => onChange({ ...form, [key]: e.target.value })} />
    </label>
  );
  return (
    <div role="radiogroup" aria-label="eBay の価格の決め方" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.75rem", marginBottom: "0.75rem" }}>
      <label className="ui-checkbox">
        <input type="radio" name="priceRule" checked={same} onChange={() => { setOwn(false); onChange(toSameProfit(form)); }} />
        <span>
          <strong>BASE と同じ利益にする</strong>（おすすめ）
          <span className="inventory-detail-hint" style={{ display: "block" }}>
            eBay の手数料・海外送料・為替の差を足して、BASE で売れたときと同じ金額が手元に残る価格にします。
          </span>
        </span>
      </label>
      {same && (
        <div style={{ marginLeft: "1.5rem", minWidth: 0 }}>
          <label className="settings-field">
            BASE の料金プラン
            <select style={{ width: "100%", minWidth: 0 }} value={plan} onChange={(e) => onChange(withBasePlan(form, e.target.value as BasePlan))}>
              {Object.entries(BASE_PLANS).map(([key, p]) => <option key={key} value={key}>{p.label}</option>)}
              <option value="custom">自分で入力する</option>
            </select>
          </label>
          {plan === "custom" && (
            <>
              {input("baseFeePercent", "BASEの手数料率(%)", "例: 6.6")}
              {input("baseFeeFixedJpy", "BASEの1注文の固定手数料(円)", "なければ0")}
            </>
          )}
          <p className="inventory-detail-hint">
            {net !== null && `例: BASE で ¥10,000 の商品なら、BASE でも eBay でも約¥${net.toLocaleString("ja-JP")}が残ります(国内送料を自分で払うときは、その分も引きます)。`}
          </p>
          <p className="inventory-detail-hint">
            決済とサービス利用料の合計です。変わることがあるので、<a href={BASE_PRICE_PAGE} target="_blank" rel="noreferrer">BASE の料金ページ</a>で確かめてください。支払い方法によっては、これより高いことがあります。
          </p>
        </div>
      )}
      <label className="ui-checkbox">
        <input type="radio" name="priceRule" checked={!same} onChange={() => setOwn(true)} />
        <span>
          <strong>自分で決める</strong>
          <span className="inventory-detail-hint" style={{ display: "block" }}>BASE より多く残したいときや、仕入れ値から計算したいとき。</span>
        </span>
      </label>
      {!same && <div style={{ marginLeft: "1.5rem", minWidth: 0 }}>{children}</div>}
    </div>
  );
}
