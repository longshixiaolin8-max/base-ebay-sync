import { createHash } from "node:crypto";

/**
 * Deterministic content hash used to detect whether a BASE-side product edit needs to be
 * re-synced (avoids re-running AI generation / eBay updates for no-op polls).
 */
export function contentHash(input: {
  title: string;
  descriptionHtml: string;
  priceJpy: number;
  images: string[];
}): string {
  const normalized = JSON.stringify({
    title: input.title,
    descriptionHtml: input.descriptionHtml,
    priceJpy: input.priceJpy,
    images: [...input.images].sort(),
  });
  return createHash("sha256").update(normalized).digest("hex");
}

/**
 * Whether an AI draft still describes the product as it is now on BASE (V14 priority 2).
 *
 * - "current": nothing changed since the draft was written.
 * - "price_changed": only the price changed. The English title, description and item
 *   specifics are still accurate, so the listing can be updated at once (repriced, see
 *   repriceUsdForBaseChange) without waiting for an AI regeneration -- which may be a day
 *   away when the tenant's AI limit is used up, leaving eBay selling at the old price.
 * - "stale": the title, description or images changed (or the draft predates
 *   sourcePriceJpy, so the two cases can't be told apart): regenerate first.
 */
export type DraftFreshness = "current" | "price_changed" | "stale";

export function draftFreshness(
  draft: { sourceContentHash: string; sourcePriceJpy: number | null },
  product: { title: string; descriptionJa: string; priceJpy: number; images: string[]; contentHash: string },
): DraftFreshness {
  if (draft.sourceContentHash === product.contentHash) return "current";
  if (draft.sourcePriceJpy == null || draft.sourcePriceJpy === product.priceJpy) return "stale";
  // product_master.description_ja holds BASE's descriptionHtml as-is (see product-fetch).
  const atDraftPrice = contentHash({
    title: product.title,
    descriptionHtml: product.descriptionJa,
    priceJpy: draft.sourcePriceJpy,
    images: product.images,
  });
  return atDraftPrice === draft.sourceContentHash ? "price_changed" : "stale";
}

/**
 * The eBay price after a BASE price change, keeping the listing's own yen-to-dollar ratio
 * (whatever the AI suggested or the merchant set): the USD price moves in proportion to the
 * yen price. Rounded to the cent. A big jump is still stopped by the price-anomaly gate.
 */
export function repriceUsdForBaseChange(draftPriceUsd: number, sourcePriceJpy: number, currentPriceJpy: number): number {
  if (!(sourcePriceJpy > 0) || !(currentPriceJpy > 0) || !(draftPriceUsd > 0)) {
    throw new Error(`Cannot reprice: USD ${draftPriceUsd} at JPY ${sourcePriceJpy} to JPY ${currentPriceJpy}`);
  }
  return Math.round(((draftPriceUsd * currentPriceJpy) / sourcePriceJpy) * 100) / 100;
}

/**
 * The eBay price the draft stands for at the product's price on BASE now, in cents: what the
 * worker sends, and so what the screens show. Null when the draft carries none.
 */
export function draftPriceCents(
  draft: { sourceContentHash: string; sourcePriceJpy: number | null; suggestedPriceUsd: number | null },
  product: Parameters<typeof draftFreshness>[1],
): number | null {
  if (!draft.suggestedPriceUsd) return null;
  // "current" with another yen price: chosen while the text differed, which has gone back since.
  const { sourcePriceJpy } = draft;
  return sourcePriceJpy != null && sourcePriceJpy !== product.priceJpy && draftFreshness(draft, product) !== "stale"
    ? Math.round(repriceUsdForBaseChange(draft.suggestedPriceUsd / 100, sourcePriceJpy, product.priceJpy) * 100)
    : draft.suggestedPriceUsd;
}

/**
 * A dollar price chosen now is for the BASE price of now, and the draft is marked so: otherwise
 * the change on BASE made before the choice would be put on top of it, here or when the English is
 * written again (keptSellerChoices). While the English still fits, the draft is marked as written
 * for the product as it is; a stale one keeps its hash, and so stays stale.
 */
export function draftBasisForNewPrice(
  draft: { sourceContentHash: string; sourcePriceJpy: number | null },
  product: Parameters<typeof draftFreshness>[1],
): { sourceContentHash?: string; sourcePriceJpy?: number } {
  if (!(product.priceJpy > 0)) return {};
  return { sourcePriceJpy: product.priceJpy, ...(draftFreshness(draft, product) === "stale" ? {} : { sourceContentHash: product.contentHash }) };
}
