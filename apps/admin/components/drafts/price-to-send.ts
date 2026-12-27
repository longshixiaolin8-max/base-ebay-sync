import type { ProfitPreviewData } from "./ProfitPreview";

/**
 * The eBay price a first listing goes out with, in cents, as the publish worker decides it
 * under a profit policy: the seller's own price, lifted to the lowest allowed one, else the
 * target. Null when the policy cannot decide (the listing is then held). Without a policy it is
 * the draft's price as it stands; with none there either, approving is refused.
 */
export function priceToSendCents(draft: { priceSetBy?: string | null; suggestedPriceUsd?: number | null }, profit: ProfitPreviewData | null): number | null {
  if (!profit) return null;
  if (!profit.ok) return profit.reasons.includes("profit_policy_missing") ? draft.suggestedPriceUsd || null : null;
  if (draft.priceSetBy === "merchant" && draft.suggestedPriceUsd) return Math.max(draft.suggestedPriceUsd, profit.floorUsdCents);
  return profit.targetUsdCents;
}

/** Why the seller sees another dollar price than the one they once saw or typed: BASE's price moved, and it moved along. */
export function priceFollowedNote(
  draft: { priceSetBy?: string | null; suggestedPriceUsd?: number | null; sourcePriceJpy?: number | null; freshness?: string },
  priceJpy: number,
  profit: ProfitPreviewData | null,
): string | null {
  if (draft.freshness !== "price_changed" || !draft.suggestedPriceUsd || !draft.sourcePriceJpy) return null;
  // With price settings and no price of the seller's own, the settings decide it anew.
  if (draft.priceSetBy !== "merchant" && (!profit || profit.ok || !profit.reasons.includes("profit_policy_missing"))) return null;
  return `BASE の値段が ¥${draft.sourcePriceJpy.toLocaleString("ja-JP")} から ¥${priceJpy.toLocaleString("ja-JP")} に変わったので、同じ割合で直した値段です。`;
}
