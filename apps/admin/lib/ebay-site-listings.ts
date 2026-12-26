export interface SiteListing {
  itemId: string;
  title: string;
  sku: string | null;
  price: { cents: number; currency: string } | null;
  quantityAvailable: number | null;
  imageUrl: string | null;
  pageUrl: string;
  maybeSame: { productId: string; title: string } | null;
}

export interface SiteListingsPage {
  page: number;
  pages: number;
  listings: SiteListing[];
}

/** Every listing read so far, once each, less the ones the page above already offers to link. */
export function notOfferedAbove(pages: SiteListingsPage[], linkableSkus: string[]): SiteListing[] {
  const linkable = new Set(linkableSkus);
  const seen = new Set<string>();
  return pages
    .flatMap((p) => p.listings)
    .filter((l) => {
      if (seen.has(l.itemId) || (l.sku && linkable.has(l.sku))) return false;
      seen.add(l.itemId);
      return true;
    });
}

/** 「$59.99・残り2点」, leaving out what eBay did not say. */
export function siteListingPrice(l: Pick<SiteListing, "price" | "quantityAvailable">): string {
  const parts: string[] = [];
  if (l.price) {
    const amount = (l.price.cents / 100).toFixed(2);
    parts.push(l.price.currency === "USD" ? `$${amount}` : `${amount} ${l.price.currency}`);
  }
  if (l.quantityAvailable !== null) parts.push(`残り${l.quantityAvailable}点`);
  return parts.join("・");
}
