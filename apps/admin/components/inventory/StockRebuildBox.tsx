"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { stockRebuildConfirm, stockRebuildText, type StockRebuild } from "@/lib/stock-rebuild-copy";

/**
 * 在庫の計算し直し: compares a product's stock with what its recorded deliveries and sales add
 * up to, and changes it only after the seller has read both numbers and agreed.
 */
export function StockRebuildBox({
  productId,
  checkNow = false,
  onNotify,
  onApplied,
}: {
  productId: string;
  /** Compare as soon as the box is shown (reading only). */
  checkNow?: boolean;
  onNotify: (message: string, kind?: "success") => void;
  onApplied: () => void | Promise<void>;
}) {
  const [preview, setPreview] = useState<StockRebuild | null>(null);
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);
  const path = `/admin/products/${productId}/reconstruct-inventory`;

  useEffect(() => {
    let live = true;
    setPreview(null);
    if (checkNow) {
      apiGet<StockRebuild>(path)
        .then((r) => live && setPreview(r))
        .catch(() => undefined); // the button below asks again
    }
    return () => {
      live = false;
    };
  }, [path, checkNow]);

  async function check() {
    setBusy("check");
    try {
      setPreview(await apiGet<StockRebuild>(path));
    } catch (err) {
      onNotify(`在庫を確かめられませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    if (!preview?.drifted || !window.confirm(stockRebuildConfirm(preview))) return;
    setBusy("apply");
    try {
      const result = await apiPost<StockRebuild & { applied: boolean }>(path, {});
      onNotify(result.applied ? `在庫を ${result.reconstructedQuantity} 個にしました。` : stockRebuildText(result), "success");
      setPreview(null);
      await onApplied();
    } catch (err) {
      onNotify(`在庫を変えられませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stock-rebuild">
      <p className="inventory-detail-hint">今の在庫が、これまでの入荷と販売の記録に合っているかを確かめます。確かめるだけでは、何も変わりません。</p>
      {preview && (
        <p role="status" className="inventory-detail-reconstruct-result">
          {stockRebuildText(preview)}
        </p>
      )}
      <div className="inventory-detail-actions">
        <button type="button" className="secondary" onClick={() => void check()} disabled={busy !== null}>
          {busy === "check" ? "確かめています..." : preview ? "もう一度確かめる" : "記録と合っているか確かめる"}
        </button>
        {preview?.drifted && (
          <button type="button" onClick={() => void apply()} disabled={busy !== null}>
            {busy === "apply" ? "変えています..." : `在庫を ${preview.reconstructedQuantity} 個にする`}
          </button>
        )}
      </div>
    </div>
  );
}
