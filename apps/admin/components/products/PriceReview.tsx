"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import type { ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { needsMarginPrice, priceAdvice, type MarginPrice, type PriceAdvice } from "./price-advice";

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const left = (netJpy: number | null) => (netJpy === null ? "" : `（手元に約¥${(Math.floor(netJpy / 100) * 100).toLocaleString()}）`);

/** For a product on eBay: the price the shop's settings give today, sent only after a second press. */
export function PriceReview({ productId, listedUsdCents }: { productId: string; listedUsdCents: number | null }) {
  const { notify } = useToast();
  const [advice, setAdvice] = useState<PriceAdvice | null>(null);
  const [state, setState] = useState<"idle" | "confirming" | "sending" | "sent">("idle");

  useEffect(() => {
    let here = true;
    void (async () => {
      const profit = await apiGet<ProfitPreviewData>(`/admin/products/${productId}/profit-preview`).catch(() => null);
      const margin = needsMarginPrice(profit) ? await apiGet<MarginPrice>(`/admin/products/${productId}/dynamic-price`).catch(() => null) : null;
      if (here) setAdvice(priceAdvice(profit, margin, listedUsdCents));
    })();
    return () => {
      here = false;
    };
  }, [productId, listedUsdCents]);

  async function send(usdCents: number) {
    setState("sending");
    try {
      await apiPost(`/admin/products/${productId}/apply-dynamic-price`, { shownUsdCents: usdCents });
      setState("sent");
    } catch (err) {
      notify(`価格を変えられませんでした: ${apiErrorText(err)}`);
      setState("idle");
    }
  }

  if (!advice) return <p className="inventory-detail-hint">計算しています...</p>;
  if (advice.kind === "none") return <p className="inventory-detail-hint">{advice.reason}</p>;
  if (advice.kind === "keep") return <p style={{ fontSize: "0.85rem" }}>今の {usd(advice.usdCents)}{left(advice.netJpy)} は、価格の設定どおりです。変えなくて大丈夫です。</p>;
  return (
    <>
      <div className="detail-metric-grid">
        <div className="detail-metric">
          <div className="detail-metric-label">今の eBay の価格</div>
          <div className="detail-metric-value">{advice.nowUsdCents === null ? "—" : usd(advice.nowUsdCents)}</div>
          <div className="inventory-detail-hint">{left(advice.nowNetJpy)}</div>
        </div>
        <div className="detail-metric">
          <div className="detail-metric-label">おすすめの価格</div>
          <div className="detail-metric-value" style={{ color: "var(--accent)" }}>{usd(advice.usdCents)}</div>
          <div className="inventory-detail-hint">{left(advice.netJpy)}</div>
        </div>
      </div>
      <p className="inventory-detail-hint">手数料・送料・利益の設定と、今の為替で計算しています。ほかの出品の相場は入っていません。</p>
      {state === "sent" ? (
        <p style={{ color: "var(--success)" }}>✓ {usd(advice.usdCents)} への変更を受け付けました。eBay に出るまで数分かかります。</p>
      ) : state === "idle" ? (
        <button type="button" style={{ width: "100%" }} onClick={() => setState("confirming")}>
          eBay の価格を {usd(advice.usdCents)} にする
        </button>
      ) : (
        <>
          <p className="review-confirm">出品中の価格を{advice.nowUsdCents === null ? "" : ` ${usd(advice.nowUsdCents)} から`} {usd(advice.usdCents)} に変えます。よろしいですか？</p>
          <div className="page-actions">
            <button type="button" className="secondary" onClick={() => setState("idle")} disabled={state === "sending"}>
              やめる
            </button>
            <button type="button" onClick={() => void send(advice.usdCents)} disabled={state === "sending"}>
              {state === "sending" ? "送っています..." : "変える"}
            </button>
          </div>
        </>
      )}
    </>
  );
}
