"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { restockDeclinedText, restockDoneText, restockPrompt, restockResultText, type OrderRestockState } from "@/lib/order-restock";

/**
 * A cancelled or returned order: the item is back with the seller but still counted as sold.
 * One press puts the order's units back on BASE and eBay (the same as setting the stock on
 * the product page), once per order.
 */
export function OrderRestockBox({ orderId, status, onRestocked }: { orderId: string; status: string; onRestocked: () => void }) {
  const [state, setState] = useState<OrderRestockState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setState(null);
    setError(null);
    setDone(null);
    apiGet<OrderRestockState>(`/admin/orders/${orderId}/restock`)
      .then((s) => live && setState(s))
      .catch((err) => live && setError(apiErrorText(err)));
    return () => {
      live = false;
    };
  }, [orderId, status]);

  async function restock() {
    if (!state || state.stock === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiPost<{ before: number; after: number; costTakenOffJpy?: number; base?: { status: string; message?: string }; ebay?: { status: string } }>(
        `/admin/orders/${orderId}/restock`,
        { seen: state.stock },
      );
      if (result.base?.status === "failed") {
        setError(restockResultText(result));
      } else {
        setDone(restockResultText(result));
        setState({ ...state, eligible: false, stock: result.after, restocked: { at: new Date().toISOString(), before: result.before, after: result.after, costTakenOffJpy: result.costTakenOffJpy } });
        onRestocked();
      }
    } catch (err) {
      setError(apiErrorText(err));
      // The stock may have moved: show the number as it is now.
      apiGet<OrderRestockState>(`/admin/orders/${orderId}/restock`).then(setState).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      const { declinedAt } = await apiPost<{ declinedAt: string }>(`/admin/orders/${orderId}/restock/decline`, {});
      setState({ ...state, declinedAt });
      onRestocked();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!state && !error) return null;
  return (
    <div className="order-restock" role="status">
      <div className="order-restock-title">在庫を戻す</div>
      {done && <p className="order-restock-done">{done}</p>}
      {!done && state?.restocked && <p className="order-restock-done">{restockDoneText(state.restocked)}</p>}
      {state && !state.restocked && state.eligible && (
        <>
          {state.note && <p>{state.note}</p>}
          <p>{state.declinedAt ? restockDeclinedText(state.declinedAt) : restockPrompt(state, status)}</p>
          {!state.declinedAt && (
            <p className="order-restock-note">
              壊れている、戻ってこない、BASE の管理画面などでもう在庫を戻した、というときは「在庫に戻さない」を押してください。
              {status !== "CANCELLED" && "もう戻したときは、「利益」の「この注文の仕入れ値を直す」で 0 円にすると、仕入れ値を2回引かずにすみます。"}
            </p>
          )}
          <button type="button" className={state.declinedAt ? "secondary" : ""} onClick={restock} disabled={busy}>
            {busy ? "処理中..." : `在庫を ${state.quantity} 個戻す`}
          </button>
          {!state.declinedAt && (
            <button type="button" className="secondary" style={{ marginLeft: 8 }} onClick={decline} disabled={busy}>
              在庫に戻さない
            </button>
          )}
        </>
      )}
      {state && !state.restocked && !state.eligible && state.reason && <p>{state.reason}</p>}
      {error && <p className="order-restock-error">{error}</p>}
    </div>
  );
}
