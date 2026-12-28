import type { aiListingDraft, channelListings, productMaster } from "@ai-ec/db";

type Draft = typeof aiListingDraft.$inferSelect;
type Product = typeof productMaster.$inferSelect;
type Listing = typeof channelListings.$inferSelect;

/**
 * A listing the seller made on eBay themselves and linked to a product here: it is on eBay, and
 * this service never put it there (published_at is written by a publish, and by nothing else).
 */
export function isSellersOwnListing(listing: Pick<Listing, "publishedAt" | "externalId"> | undefined): boolean {
  return Boolean(listing?.externalId) && listing!.publishedAt === null;
}

/**
 * What of the draft may go to the seller's own listing (decision 215): only what the seller wrote
 * or chose here. The rest of the draft is this service's proposal, and eBay already has the
 * seller's own text, price, specifics and photos.
 */
export function sellersOwnParts(draft: Draft | undefined, product: Pick<Product, "merchantAspects">) {
  const human = draft?.humanCorrectedFields ?? {};
  const aspects = product.merchantAspects ?? {};
  return {
    titleEn: typeof human.titleEn === "string",
    descriptionHtmlEn: typeof human.descriptionHtmlEn === "string",
    condition: Boolean(human.condition),
    price: draft?.priceSetBy === "merchant",
    aspects: Object.keys(aspects).length > 0 ? aspects : undefined,
  };
}
