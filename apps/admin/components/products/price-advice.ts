import type { ProfitPreviewData } from "../drafts/ProfitPreview";

/** A price to move a live eBay listing to, and what one sale leaves (yen) at each price. */
export type PriceAdvice =
  | { kind: "none"; reason: string }
  | { kind: "keep"; usdCents: number; netJpy: number | null }
  | { kind: "change"; usdCents: number; netJpy: number | null; nowUsdCents: number | null; nowNetJpy: number | null };

/** The older calculation (purchase price plus a margin), for a shop with no price settings. */
export interface MarginPrice {
  recommendedPriceUsd: number;
}

/** Without price settings only: with them, a price of another kind would not be what is sent. */
export const needsMarginPrice = (profit: ProfitPreviewData | null): boolean => profit !== null && !profit.ok && profit.reasons.includes("profit_policy_missing");

export function priceAdvice(profit: ProfitPreviewData | null, margin: MarginPrice | null, listedUsdCents: number | null): PriceAdvice {
  if (!profit) return { kind: "none", reason: "価格を計算できませんでした。時間をおいて、もう一度開いてください。" };
  if (!profit.ok && !needsMarginPrice(profit)) return { kind: "none", reason: `価格を計算できません（${profit.messages.join("、")}）。` };
  if (!profit.ok && !margin) return { kind: "none", reason: "価格の設定がまだありません。「自動出品の設定」で手数料と利益を決めると、ここにおすすめの価格が出ます。" };
  const usdCents = profit.ok ? profit.targetUsdCents : Math.round(margin!.recommendedPriceUsd * 100);
  const netJpy = profit.ok ? profit.atTarget.netJpy : null;
  const now = profit.ok ? profit.current : null;
  const nowUsdCents = now?.priceUsdCents ?? listedUsdCents;
  if (nowUsdCents === usdCents) return { kind: "keep", usdCents, netJpy };
  return { kind: "change", usdCents, netJpy, nowUsdCents, nowNetJpy: now?.netJpy ?? null };
}
