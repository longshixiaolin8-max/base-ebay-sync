"use client";

import { useState } from "react";
import { Fold } from "@/components/drafts/Fold";
import { apiErrorText, apiPost, ApiError } from "@/lib/api-client";

const REFUSED: Record<string, string> = {
  listed_elsewhere: "eBayなどに出品済み（または出品処理中）のため外せません。売り切れ後にアーカイブしてください。",
  has_orders: "注文があるため外せません。売り切れ後にアーカイブしてください。",
  has_sales: "売れた記録があるため外せません。売り切れ後にアーカイブしてください。",
  job_in_progress: "処理中の作業があります。少し待ってから再度お試しください。",
  not_base_product: "BASEから取り込んだ商品だけが対象です。",
  product_still_for_sale: "在庫が残っているためアーカイブできません。",
  product_quota_exceeded: "プランの商品数がいっぱいのため、元に戻せません。ほかの売り切れ商品をアーカイブすると空きます。",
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
 * (BASE itself is not changed). Folded: it is rarely what the page was opened for.
 */
export function ProductSlotActions({
  productId,
  fromBase,
  status,
  available,
  onDone,
}: {
  productId: string;
  fromBase: boolean;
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
        action === "unimport" ? "取り込みを外しました。" : action === "archive" ? "アーカイブしました。" : "アーカイブを解除しました。",
        action === "unimport",
      );
    } catch (err) {
      const code = err instanceof ApiError ? errorCode(err.message) : undefined;
      setError((code && REFUSED[code]) ?? `実行できませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const inStock = (available ?? 0) > 0;
  return (
    <Fold title={status === "archived" ? "アーカイブした商品を元に戻す" : "この商品の管理をやめる"}>
      {status === "archived" ? (
        <>
          <p className="inventory-detail-hint">元に戻すと、プランの商品数にまた数えられます。</p>
          <button type="button" className="secondary" disabled={busy} onClick={() => run("unarchive")}>アーカイブを解除</button>
        </>
      ) : (
        <>
          <p className="inventory-detail-hint">
            プランで扱える商品の数に空きを作ります。BASE や eBay の商品は消えません。空いたところには、<a href="/products/select/">取り込む商品を選ぶ</a>で別の商品を入れられます。
          </p>
          <div>
            <button type="button" className="secondary" disabled={busy || inStock} onClick={() => run("archive")}>売り切れ商品をアーカイブ</button>
            <p className="inventory-detail-hint">{inStock ? "在庫があるうちは押せません。" : "売り切れた商品を片付けます。注文の記録は残り、あとで元に戻せます。"}</p>
          </div>
          {fromBase && (
            <div>
              <button type="button" className="secondary" disabled={busy} onClick={() => run("unimport")}>取り込みを外す</button>
              <p className="inventory-detail-hint">まだ eBay に出したことも売れたこともない商品だけです。作った英語の出品文は消えます。</p>
            </div>
          )}
        </>
      )}
      {error && <p className="auth-error" role="alert">{error}</p>}
    </Fold>
  );
}
