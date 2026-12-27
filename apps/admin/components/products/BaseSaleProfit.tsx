"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { baseSaleView, type BaseSale } from "@/lib/base-sale-profit";

/**
 * V2 9章: what one sale of this product on BASE leaves (price − 仕入れ値 − the merchant's BASE fees −
 * domestic shipping). Read-only; reloads when the 仕入れ値 or price changes (`reloadKey`).
 */
export function BaseSaleProfit({ productId, reloadKey }: { productId: string; reloadKey: string }) {
  const [sale, setSale] = useState<BaseSale | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<{ baseSale?: BaseSale }>(`/admin/products/${productId}/profit-preview`)
      .then((r) => live && setSale(r.baseSale ?? null))
      .catch(() => live && setSale(null));
    return () => {
      live = false;
    };
  }, [productId, reloadKey]);
  const v = baseSaleView(sale);
  if (!v) return null;
  return (
    <div className="base-sale-profit" role="status" data-loss={v.loss ? "true" : undefined}>
      <strong>{v.headline}</strong>
      <span>{v.detail}</span>
      {v.loss && <span>このままBASEで売ると赤字です。価格か仕入れ値を見直してください。</span>}
      {v.fixHref && (
        <Link href={v.fixHref} className="reconnect-link">
          設定で入力する
        </Link>
      )}
    </div>
  );
}
