"use client";

import { takeHomeAt } from "./take-home";

interface AtPrice {
  priceUsdCents: number;
  /** After eBay's fees and the shipping the seller pays. */
  netJpy: number;
  profitJpy: number;
}
export type ProfitPreviewData =
  | { ok: false; reasons: string[]; messages: string[] }
  | {
      ok: true;
      costBasis?: "product_cost" | "base_price" | null;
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
/** An estimate, so never more than it may be: down to the hundred. */
const roughYen = (n: number) => yen(Math.floor(n / 100) * 100);

/** The phone's version: what the sale leaves, in one line, for the price on the screen. */
export function TakeHomeLine({ preview: p, priceInput }: { preview: ProfitPreviewData | null; priceInput: string }) {
  if (!p) return null;
  if (!p.ok) {
    return (
      <p className="auth-error" role="status">
        価格の設定が足りないため、承認しても出品は止まります（{p.messages.join("、")}）。
      </p>
    );
  }
  const typed = Math.round(Number(priceInput) * 100);
  if (typed > 0 && typed < p.floorUsdCents) {
    return (
      <p className="auth-error" role="status">
        この価格だと、決めておいた最低の利益を下回ります。送るときに {usd(p.floorUsdCents)} に上げます。
      </p>
    );
  }
  const left = takeHomeAt(p, priceInput);
  if (!left) return null;
  return (
    <div className="take-home" role="status">
      <span>売れたら手元に残るお金（目安）</span>
      <strong>約{roughYen(left.netJpy)}</strong>
      <span>
        {p.costBasis === "base_price"
          ? `手数料と送料を引いた額です。BASE で売るより約${roughYen(left.profitJpy)}多く残ります。`
          : p.costBasis === "product_cost"
            ? `手数料と送料を引いた額です。仕入れ値も引くと約${roughYen(left.profitJpy)}です。`
            : "手数料と送料を引いた額です。"}
      </span>
    </div>
  );
}

/**
 * V15: the same floor/target the publish path enforces, for this product with today's FX.
 * Read-only; a price typed below the floor is raised to it when sent.
 */
export function ProfitPreview({ preview: p, priceInput }: { preview: ProfitPreviewData | null; priceInput: string }) {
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
