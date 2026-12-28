/** Choices on 「すでにeBayにある商品とつなぐ」 (/products/link-existing/), decision 216. */

export interface LinkableProduct {
  id: string;
  sku: string;
  title: string;
  descriptionJa: string;
  priceJpy: number;
  image: string | null;
}

export interface UnmanagedListing {
  externalId: string;
  title: string;
  descriptionHtml: string;
  images: string[];
  suggestedProductId: string | null;
  /** The suggestion has the listing's own number: the same product, not a guess from its name. */
  sameNumber: boolean;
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

/** The products this listing can still be joined to: those not chosen for another listing. */
export function choicesFor(externalId: string, products: LinkableProduct[], decisions: Decisions): LinkableProduct[] {
  const elsewhere = new Set(Object.entries(decisions).flatMap(([id, d]) => (id !== externalId && d.action === "link" ? [d.productId] : [])));
  return products.filter((p) => !elsewhere.has(p.id)).sort((a, b) => a.title.localeCompare(b.title, "ja"));
}
