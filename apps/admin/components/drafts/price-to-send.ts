import type { ProfitPreviewData } from "./ProfitPreview";

/**
 * The eBay price a first listing goes out with, in cents, as the publish worker decides it
 * under a profit policy: the seller's own price, lifted to the lowest allowed one, else the
 * target. Null when the policy cannot decide (the listing is then held).
 */
export function priceToSendCents(draft: { priceSetBy?: string | null; suggestedPriceUsd?: number | null }, profit: ProfitPreviewData | null): number | null {
  if (!profit?.ok) return null;
  if (draft.priceSetBy === "merchant" && draft.suggestedPriceUsd) return Math.max(draft.suggestedPriceUsd, profit.floorUsdCents);
  return profit.targetUsdCents;
}
