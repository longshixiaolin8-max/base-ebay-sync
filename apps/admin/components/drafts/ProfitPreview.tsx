"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";

interface AtPrice {
  priceUsdCents: number;
  profitJpy: number;
}
type Preview =
  | { ok: false; reasons: string[]; messages: string[] }
  | {
      ok: true;
      floorUsdCents: number;
      targetUsdCents: number;
      atFloor: AtPrice;
      atTarget: AtPrice;
      current: AtPrice | null;
      pausedReason: string | null;
      fxRateDate: string | null;
    };

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const yen = (n: number) => `¥${n.toLocaleString()}`;

/**
 * V15: the same floor/target the publish path enforces, for this product with today's FX.
 * Read-only; a price typed below the floor is raised to it when sent.
 */
export function ProfitPreview({ productId, priceInput }: { productId: string; priceInput: string }) {
  const [p, setP] = useState<Preview | null>(null);
  useEffect(() => {
    apiGet<Preview>(`/admin/products/${productId}/profit-preview`)
      .then(setP)
      .catch(() => setP(null));
  }, [productId]);
  if (!p) return null;
  if (!p.ok) {
    return (
      <p className="draft-editor-readonly-note" role="status">
        利益保護: 出品は保留されます（{p.messages.join("、")}）。
      </p>
    );
  }
  const typed = Math.round(Number(priceInput) * 100);
  const below = Number.isFinite(typed) && typed > 0 && typed < p.floorUsdCents;
  return (
    <div className="draft-editor-readonly-note" role="status">
      利益保護: 下限 {usd(p.floorUsdCents)}（利益 {yen(p.atFloor.profitJpy)}）／ 目標 {usd(p.targetUsdCents)}（利益 {yen(p.atTarget.profitJpy)}）
      {p.current && <>／ eBay現在 {usd(p.current.priceUsdCents)}（利益 {yen(p.current.profitJpy)}）</>}
      {p.fxRateDate && <> ／ 為替 ECB {p.fxRateDate}</>}
      {below && <strong> — 入力価格は下限未満のため、送信時に下限 {usd(p.floorUsdCents)} へ引き上げます。</strong>}
      {p.pausedReason && <strong> — 赤字のため販売停止中（在庫0）。</strong>}
    </div>
  );
}
