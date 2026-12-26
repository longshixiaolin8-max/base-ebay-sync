"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { ebayStockConfirm, ebayStockText, type EbayStockState } from "@/lib/ebay-stock-copy";

/** What eBay shows now against what it should, read when shown; lowered only after a confirmation. */
export function EbayStockBox({ productId, onNotify, onMatched }: { productId: string; onNotify: (message: string, kind?: "success") => void; onMatched: () => void | Promise<void> }) {
  const [state, setState] = useState<EbayStockState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(0);
  const path = `/admin/products/${productId}/ebay-stock`;

  useEffect(() => {
    let live = true;
    setState(null);
    setError(null);
    apiGet<EbayStockState>(path)
      .then((s) => live && setState(s))
      .catch((err) => live && setError(apiErrorText(err)));
    return () => {
      live = false;
    };
  }, [path, asked]);

  async function match() {
    if (!state || !window.confirm(ebayStockConfirm(state))) return;
    setBusy(true);
    try {
      const result = await apiPost<EbayStockState>(path, state);
      onNotify(`eBay の在庫は ${result.expected} 個になりました。`, "success");
      await onMatched();
    } catch (err) {
      onNotify(apiErrorText(err));
    } finally {
      setBusy(false);
      setAsked((n) => n + 1);
    }
  }

  return (
    <div className="ebay-stock">
      <p role="status" className="inventory-detail-reconstruct-result">
        {error ?? (state ? ebayStockText(state) : "eBay の在庫を確かめています...")}
      </p>
      <div className="inventory-detail-actions">
        {state && state.live > state.expected && (
          <button type="button" onClick={() => void match()} disabled={busy}>
            {busy ? "eBay に送っています..." : `eBay の在庫を ${state.expected} 個にする`}
          </button>
        )}
        {(state || error) && (
          <button type="button" className="secondary" onClick={() => setAsked((n) => n + 1)} disabled={busy}>
            もう一度確かめる
          </button>
        )}
      </div>
    </div>
  );
}
