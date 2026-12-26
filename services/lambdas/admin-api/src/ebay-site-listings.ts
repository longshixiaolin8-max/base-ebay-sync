/**
 * GET /admin/ebay/site-listings (decision 105): the shop's live eBay listings this service does
 * not manage, including the ones made on eBay's own site, which the Inventory API cannot list.
 * Read only. Shown so the seller does not list the same item twice; a likely match is a hint
 * for the seller to check, never a link made for them.
 */
import { matchProductIdentity } from "@ai-ec/core";
import { aiListingDraft, channelListings, type Database, productMaster } from "@ai-ec/db";
import { and, desc, eq } from "drizzle-orm";

export interface SiteListing {
  itemId: string;
  title: string;
  sku: string | null;
  price: { cents: number; currency: string } | null;
  quantityAvailable: number | null;
  imageUrl: string | null;
  pageUrl: string;
}

export interface SiteListingsPort {
  list(page: number): Promise<{ listings: SiteListing[]; total: number; pages: number }>;
}

export async function ebaySiteListings(db: Database, tenantId: string, port: SiteListingsPort, page: number) {
  const found = await port.list(page);
  const [tracked, products, drafts] = await Promise.all([
    db
      .select({ productId: channelListings.productId, externalId: channelListings.externalId })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "ebay"))),
    db.select({ id: productMaster.id, sku: productMaster.sku, title: productMaster.title }).from(productMaster).where(eq(productMaster.tenantId, tenantId)),
    db
      .selectDistinctOn([aiListingDraft.productId], { productId: aiListingDraft.productId, titleEn: aiListingDraft.titleEn })
      .from(aiListingDraft)
      .where(eq(aiListingDraft.tenantId, tenantId))
      .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt)),
  ]);
  const managedSkus = new Set(tracked.flatMap((t) => (t.externalId ? [t.externalId] : [])));
  const managedProducts = new Set(tracked.flatMap((t) => (t.externalId ? [t.productId] : [])));
  const english = new Map(drafts.map((d) => [d.productId, d.titleEn]));
  const open = products.filter((p) => !managedProducts.has(p.id));
  const bySku = new Map(open.map((p) => [p.sku, p]));
  const byId = new Map(open.map((p) => [p.id, p]));
  // eBay titles are English, so a product is compared by the English this service wrote for it.
  const candidates = open.map((p) => ({ productId: p.id, title: english.get(p.id) ?? p.title }));

  return {
    page,
    pages: found.pages,
    listings: found.listings
      .filter((l) => !(l.sku && managedSkus.has(l.sku)))
      .map((l) => {
        const match = (l.sku ? bySku.get(l.sku) : undefined) ?? byId.get(matchProductIdentity({ title: l.title }, candidates)[0]?.productId ?? "");
        return { ...l, maybeSame: match ? { productId: match.id, title: match.title } : null };
      }),
  };
}
