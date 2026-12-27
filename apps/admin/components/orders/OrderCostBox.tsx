"use client";

import { useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { typedNumber } from "@/lib/typed-number";

/**
 * What this order's item cost to buy, for one sold before the cost was entered or with a wrong
 * one. The product's own cost, when there is one by now, is filled in to be checked and saved.
 */
export function OrderCostBox({ orderId, quantity, costJpy, productCostJpy, onSaved }: { orderId: string; quantity: number; costJpy: number | null; productCostJpy: number | null; onSaved: () => void }) {
  const [text, setText] = useState(String(costJpy ?? productCostJpy ?? ""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = costJpy === null;

  async function save() {
    const typed = typedNumber(text);
    if (typed === "invalid" || (typed === null && missing)) {
      setError("0以上の数字で入れてください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/admin/orders/${orderId}/cost`, { costJpy: typed });
      onSaved();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <>
      <label className="specifics-field">
        <span>{quantity > 1 ? "1点の仕入れ値(円)" : "仕入れ値(円)"}</span>
        <input type="text" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {missing && productCostJpy !== null && <p className="order-restock-note">商品のページに入っている仕入原価です。違うときは直してください。</p>}
      {!missing && <p className="order-restock-note">空にして保存すると、未入力に戻ります。</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="button" onClick={save} disabled={busy}>
        {busy ? "保存中..." : "仕入れ値を保存"}
      </button>
    </>
  );
  if (!missing) {
    return (
      <details className="order-costs">
        <summary>この注文の仕入れ値を直す</summary>
        {form}
      </details>
    );
  }
  return (
    <div className="order-restock">
      <div className="order-restock-title">仕入れ値が未入力です</div>
      <p>この注文の利益は、まだ仕入れを引いていません。入れると、計算し直します(0円で手に入れたものは 0)。</p>
      {form}
    </div>
  );
}
