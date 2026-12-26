"use client";

import { useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";

/**
 * It was on eBay once and is not now. Not only "delisted": listing it again can be held (its
 * price, its photos) or fail, and the product stays "active" then, which has no approval button.
 */
export function canRelistOnEbay(l: { channel: string; status: string; externalId?: string | null }, productStatus: string): boolean {
  if (l.channel !== "ebay" || productStatus === "archived") return false;
  return l.status === "delisted" || (productStatus === "active" && !l.externalId);
}

/**
 * The product's eBay listing has ended (on eBay itself, or because the service was cancelled).
 * It goes back on eBay only from here, after the seller confirms.
 */
export function EbayEnded({ productId, ended, reason, available }: { productId: string; ended: boolean; reason: string | null; available: number | null }) {
  const [state, setState] = useState<"idle" | "confirming" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const soldOut = available !== null && available <= 0;

  async function relist() {
    setState("sending");
    setError(null);
    try {
      await apiPost(`/admin/products/${productId}/approve-ebay-listing`);
      setState("sent");
    } catch (err) {
      setError(apiErrorText(err));
      setState("confirming");
    }
  }

  return (
    <section className="card card-pad">
      <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>{ended ? "eBay の出品は終了しています" : "この商品は、今 eBay に出ていません"}</h2>
      {reason && <p style={{ margin: "0 0 0.5rem" }}>{reason}</p>}
      {state === "sent" ? (
        <p style={{ margin: 0, color: "var(--success)" }}>✓ 出し直しを受け付けました。順番が来ると eBay に出ます。</p>
      ) : soldOut ? (
        <p style={{ margin: 0 }}>在庫が0のため、今は出し直せません。在庫が入ったら、ここから出し直せます。</p>
      ) : state === "idle" ? (
        <>
          <p className="inventory-detail-hint" style={{ marginTop: 0 }}>
            自動では出し直しません。もう一度売るときだけ、ボタンを押してください。
          </p>
          <button type="button" onClick={() => setState("confirming")}>
            eBay にもう一度出す
          </button>
        </>
      ) : (
        <>
          <p style={{ margin: "0 0 0.5rem" }}>
            上の英語のタイトル・説明と価格で、新しい出品として eBay に出します。よろしいですか？
          </p>
          <div className="page-actions">
            <button type="button" className="secondary" onClick={() => setState("idle")} disabled={state === "sending"}>
              やめる
            </button>
            <button type="button" onClick={relist} disabled={state === "sending"}>
              {state === "sending" ? "送っています..." : "出し直す"}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="auth-error" role="alert" style={{ marginTop: "0.5rem" }}>
          {error}
        </p>
      )}
    </section>
  );
}
