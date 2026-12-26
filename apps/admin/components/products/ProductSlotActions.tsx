"use client";

import { useState } from "react";
import { apiErrorText, apiPost, ApiError } from "@/lib/api-client";

const UNIMPORT_ERRORS: Record<string, string> = {
  listed_elsewhere: "eBayなどに出品済み（または出品処理中）のため外せません。売り切れ後にアーカイブしてください。",
  has_orders: "注文履歴があるため外せません。売り切れ後にアーカイブしてください。",
  has_sales: "販売履歴があるため外せません。売り切れ後にアーカイブしてください。",
  job_in_progress: "処理中の作業があります。少し待ってから再度お試しください。",
  not_base_product: "BASEから取り込んだ商品だけが対象です。",
};

function errorCode(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : undefined;
  } catch {
    return undefined;
  }
}

/**
 * V17 商品枠: free a plan slot. Archive = a sold-out product (existing rule). 取り込みを外す
 * = a product never listed or sold anywhere through this app goes back to the candidates
 * (BASE itself is not changed).
 */
export function ProductSlotActions({
  productId,
  status,
  available,
  onDone,
}: {
  productId: string;
  status: string;
  available: number | null;
  onDone: (message: string, leftPage?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "archive" | "unarchive" | "unimport") {
    if (action === "unimport" && !window.confirm("この商品の取り込みを外し、候補一覧に戻します。作成済みの出品下書きは削除されます（BASEの商品はそのままです）。よろしいですか？")) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/admin/products/${productId}/${action}`, {});
      onDone(
        action === "unimport" ? "取り込みを外しました。商品枠が1つ空きました。" : action === "archive" ? "アーカイブしました。" : "アーカイブを解除しました。",
        action === "unimport",
      );
    } catch (err) {
      const code = err instanceof ApiError ? errorCode(err.message) : undefined;
      setError(
        (code && UNIMPORT_ERRORS[code]) ??
          (code === "product_still_for_sale" ? "在庫が残っているためアーカイブできません。" : `実行できませんでした: ${apiErrorText(err)}`),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad">
      <div className="section-eyebrow">商品枠</div>
      <p className="inventory-detail-hint" style={{ marginTop: 0 }}>
        プランの商品枠を空けると、<a href="/products/select/">取り込む商品を選ぶ</a>で選んだ別の商品が取り込まれます。
      </p>
      <div className="settings-form-actions" style={{ flexWrap: "wrap" }}>
        {status === "archived" ? (
          <button type="button" className="secondary" disabled={busy} onClick={() => run("unarchive")}>アーカイブを解除</button>
        ) : (
          <button type="button" className="secondary" disabled={busy || (available ?? 0) > 0} onClick={() => run("archive")}
            title={(available ?? 0) > 0 ? "在庫がある商品はアーカイブできません" : undefined}>
            売り切れ商品をアーカイブ
          </button>
        )}
        <button type="button" className="secondary" disabled={busy} onClick={() => run("unimport")}>取り込みを外す</button>
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
    </section>
  );
}
