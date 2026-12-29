/** Choices on 「すでにeBayにある商品とつなぐ」 (/products/link-existing/), decision 216. */

export interface LinkableProduct {
  id: string;
  sku: string;
  title: string;
  descriptionJa: string;
  priceJpy: number;
  image: string | null;
  /** The number eBay is to show once joined; null when it is not known. */
  ebayStock: number | null;
}

export interface UnmanagedListing {
  externalId: string;
  title: string;
  descriptionHtml: string;
  images: string[];
  quantity: number;
  suggestedProductId: string | null;
  /** The suggestion has the listing's own number: the same product, not a guess from its name. */
  sameNumber: boolean;
}

/** The answer of GET /admin/ebay/unmanaged-listings. */
export interface Linkable {
  unmanagedListings: UnmanagedListing[];
  products: LinkableProduct[];
}

export type Decision = { action: "link"; productId: string } | { action: "skip" };
export type Decisions = Record<string, Decision>;

/**
 * What is chosen when the page opens: what the seller chose before, and the products with the same
 * number. A guess from the name is only shown; the seller chooses it. No product is taken twice.
 */
export function startingDecisions(listings: UnmanagedListing[], products: LinkableProduct[], saved: Decisions): Decisions {
  const open = new Set(products.map((p) => p.id));
  const out: Decisions = {};
  const take = (externalId: string, d: Decision | undefined) => {
    if (!d || out[externalId] || (d.action === "link" && !open.delete(d.productId))) return;
    out[externalId] = d.action === "link" ? { action: "link", productId: d.productId } : { action: "skip" };
  };
  for (const l of listings) take(l.externalId, saved[l.externalId]);
  for (const l of listings) if (l.sameNumber && l.suggestedProductId) take(l.externalId, { action: "link", productId: l.suggestedProductId });
  return out;
}

/** What happens to the number on eBay when they are joined; shown before the seller confirms. */
export function stockPlan(onEbay: number, ebayStock: number | null): string | null {
  if (ebayStock === null) return null;
  if (onEbay > ebayStock) return `eBay の在庫を ${onEbay}個から ${ebayStock}個に減らします${ebayStock === 0 ? "（eBay では買えなくなります）" : ""}`;
  if (onEbay < ebayStock) return `eBay の在庫は ${onEbay}個のままです。BASE では ${ebayStock}個売れる数があります。eBay で売れた分があれば、BASE の在庫を減らしてください`;
  return `在庫は、どちらも ${onEbay}個です`;
}

/** The answer of the link, as `stock`: what the seller still has to do about it, if anything. */
export function stockAfterLinkText(title: string, stock: { status: string; live?: number; expected?: number } | undefined): string | null {
  if (stock?.status === "ebay_has_fewer") {
    return `「${title}」をつなぎました。eBay の在庫は ${stock.live}個、このサービスの在庫では ${stock.expected}個のはずです。eBay で売れた分があれば、BASE の在庫を減らしてください。`;
  }
  if (stock?.status === "failed") return `「${title}」はつなぎましたが、eBay の在庫を確かめられませんでした。eBay の在庫の数を見てください。`;
  return null;
}

/** What is still to be joined once these listings were: the listings left, and the products not yet taken. */
export function afterLinking(found: Linkable, decisions: Decisions, joined: ReadonlySet<string>): Linkable {
  const taken = new Set([...joined].map((id) => decisions[id]).flatMap((d) => (d?.action === "link" ? [d.productId] : [])));
  return { unmanagedListings: found.unmanagedListings.filter((l) => !joined.has(l.externalId)), products: found.products.filter((p) => !taken.has(p.id)) };
}

/** The products this listing can still be joined to: those not chosen for another listing. */
export function choicesFor(externalId: string, products: LinkableProduct[], decisions: Decisions): LinkableProduct[] {
  const elsewhere = new Set(Object.entries(decisions).flatMap(([id, d]) => (id !== externalId && d.action === "link" ? [d.productId] : [])));
  return products.filter((p) => !elsewhere.has(p.id)).sort((a, b) => a.title.localeCompare(b.title, "ja"));
}
