/**
 * Joining a product to a listing the seller made on eBay before this service (decision 216):
 * GET /admin/ebay/unmanaged-listings and POST /admin/products/{id}/link-ebay-listing.
 * Nothing is written to eBay here; what may be sent later is decided by decision 215.
 */
import { matchProductIdentity } from "@ai-ec/core";
import {
  aiListingDraft,
  calculateChannelAvailableQuantity,
  cancelScheduledPublish,
  channelListings,
  type Database,
  inventoryMaster,
  productMaster,
  publishUnderWay,
} from "@ai-ec/db";
import { recordAuditLog, resolveProductSyncErrors } from "@ai-ec/lambda-shared";
import { and, desc, eq, sql } from "drizzle-orm";

export interface LinkPort {
  list(cursor?: string): Promise<{ items: { externalId: string; title: string; descriptionHtml: string; images: string[]; quantity: number }[]; nextCursor?: string }>;
  /** Whether this SKU's listing is on eBay right now (EbayAdapter.getListingState). */
  state(sku: string): Promise<string>;
}

/** eBay still has it: on sale, sold out, or held for a moment by eBay. */
const ON_EBAY = new Set(["live", "on_hold"]);
/** Reads of single listings while answering the list, so that it stays within one request's budget. */
const MAX_STATE_CHECKS = 10;
/** Troubles of a listing this service was to make, which the seller's own one ends. */
const ENDED_BY_LINK = [
  "ebay_images_too_small", "ebay_sync_quota_exceeded", "ebay_seller_setup_required", "ebay_publish_failed", "auto_publish_failed", "price_guard_hold",
  "base_item_hold", "ebay_condition_not_allowed", "ebay_listing_setup_missing", "ebay_listing_fee_hold", "ebay_listing_ended",
] as const;

/** On eBay already, or ended there under a number kept for it: neither makes way for another. */
const taken = (l: { externalId: string | null } | undefined) => Boolean(l?.externalId);

export async function unmanagedListings(db: Database, tenantId: string, port: LinkPort) {
  const [listings, products, stock, drafts] = await Promise.all([
    db
      .select({ productId: channelListings.productId, externalId: channelListings.externalId, status: channelListings.status })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "ebay"))),
    db.select().from(productMaster).where(eq(productMaster.tenantId, tenantId)),
    db.select({ productId: inventoryMaster.productId, quantity: inventoryMaster.quantity, buffer: inventoryMaster.safetyStockBuffer }).from(inventoryMaster).where(eq(inventoryMaster.tenantId, tenantId)),
    db
      .selectDistinctOn([aiListingDraft.productId], { productId: aiListingDraft.productId, titleEn: aiListingDraft.titleEn })
      .from(aiListingDraft)
      .where(eq(aiListingDraft.tenantId, tenantId))
      .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt)),
  ]);
  const managed = new Set(listings.flatMap((l) => (l.externalId ? [l.externalId] : [])));
  const rowOf = new Map(listings.map((l) => [l.productId, l]));
  const open = products.filter((p) => !taken(rowOf.get(p.id)));
  const stockOf = new Map(stock.map((s) => [s.productId, s]));
  const bySku = new Map(open.map((p) => [p.sku, p]));
  // eBay titles are English, so a product is compared by the English this service wrote for it.
  const english = new Map(drafts.map((d) => [d.productId, d.titleEn]));
  const candidates = open.map((p) => ({ productId: p.id, title: english.get(p.id) ?? p.title, brand: p.brand, material: p.material, sizeLabel: p.sizeLabel }));

  const unmanaged: { externalId: string; title: string; descriptionHtml: string; images: string[]; quantity: number; suggestedProductId: string | null; sameNumber: boolean }[] = [];
  let checks = 0;
  let cursor: string | undefined;
  do {
    const { items, nextCursor } = await port.list(cursor);
    for (const item of items) {
      if (managed.has(item.externalId)) continue;
      // This service names every eBay SKU after the product's own number: the same number is the
      // same product, not a guess.
      const same = bySku.get(item.externalId);
      // It may also be what is left of a listing this service could not finish, never on sale.
      if (same && rowOf.has(same.id) && checks < MAX_STATE_CHECKS) {
        checks++;
        const state = await port.state(item.externalId).catch(() => null);
        if (state !== null && !ON_EBAY.has(state)) continue;
      }
      unmanaged.push({
        externalId: item.externalId,
        title: item.title,
        descriptionHtml: item.descriptionHtml,
        images: item.images,
        quantity: item.quantity,
        suggestedProductId: same?.id ?? matchProductIdentity({ title: item.title }, candidates)[0]?.productId ?? null,
        sameNumber: Boolean(same),
      });
    }
    cursor = nextCursor;
  } while (cursor);

  return {
    unmanagedListings: unmanaged,
    // What a listing can be joined to, the ones waiting in 確認待ち included.
    products: open
      .filter((p) => p.status !== "archived")
      .map((p) => {
        const s = stockOf.get(p.id);
        return {
          id: p.id, sku: p.sku, title: p.title, descriptionJa: p.descriptionJa, priceJpy: p.priceJpy, image: p.images?.[0] ?? null,
          /** The number eBay is to show once joined (null: not known). */
          ebayStock: s ? calculateChannelAvailableQuantity(s.quantity, s.buffer, "ebay", p.sourceChannel) : null,
        };
      }),
  };
}

export type LinkRefusal = { status: 404 | 409; error: string };
class Refused extends Error {
  constructor(readonly refusal: LinkRefusal) {
    super(refusal.error);
  }
}

/** Null when the product is this shop's and free to be joined to `externalId`. */
async function refusal(db: Database, tenantId: string, productId: string, externalId: string): Promise<LinkRefusal | null> {
  const [product] = await db
    .select({ underWay: sql<boolean>`${publishUnderWay(tenantId, productMaster.id)}` })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) return { status: 404, error: "product_not_found" };
  const rows = await db
    .select({ productId: channelListings.productId, externalId: channelListings.externalId })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "ebay"), sql`(${channelListings.productId} = ${productId} OR ${channelListings.externalId} = ${externalId})`));
  if (taken(rows.find((r) => r.productId === productId))) return { status: 409, error: "product_already_has_an_ebay_listing" };
  if (rows.some((r) => r.externalId === externalId)) return { status: 409, error: "ebay_listing_already_linked_to_another_product" };
  // On its way to eBay: joined now, the same item could go on sale there twice.
  if (product.underWay) return { status: 409, error: "ebay_publish_under_way" };
  return null;
}

/**
 * Joins them. The draft written here stays as this service's proposal, but nothing in it counts
 * as the seller's wish for this listing any more: it was typed for a listing not made.
 */
export async function linkEbayListing(db: Database, tenantId: string, actor: string, productId: string, externalId: string, state: LinkPort["state"]): Promise<LinkRefusal | null> {
  // One reserved for later has not started: it is taken back below, with the link.
  const first = await refusal(db, tenantId, productId, externalId);
  if (first && first.error !== "ebay_publish_under_way") return first;
  if (!ON_EBAY.has(await state(externalId))) return { status: 409, error: "ebay_listing_not_on_sale" };

  try {
    await db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      const unscheduled = await cancelScheduledPublish(tx, tenantId, productId);
      const now = await refusal(tx, tenantId, productId, externalId);
      if (now) throw new Refused(now);
      const [product] = await tx.select().from(productMaster).where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId))).limit(1);
      const [draft] = await tx.select().from(aiListingDraft).where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId))).orderBy(desc(aiListingDraft.createdAt)).limit(1);

      // published_at stays empty: that is what keeps its text the seller's (decision 215). The yen
      // price it was linked at: a later change of it on BASE is what moves eBay's price.
      const linked = {
        externalId, status: "published", lastSyncedAt: new Date(), lastSyncedPriceJpy: product!.priceJpy, lastSyncedPriceUsdCents: null, lastError: null, updatedAt: new Date(),
        publishedAt: null, repricedUsdCents: null, repricedForPriceJpy: null, repricedAt: null, repriceReason: null, pausedReason: null, priceCheckedAt: null,
      };
      await tx
        .insert(channelListings)
        .values({ tenantId, productId, channel: "ebay", ...linked })
        .onConflictDoUpdate({ target: [channelListings.productId, channelListings.channel], set: linked });

      await tx.update(productMaster).set({ merchantAspects: {}, ...(product!.status === "ai_generated" ? { status: "active" } : {}), updatedAt: new Date() }).where(eq(productMaster.id, productId));
      if (draft) await tx.update(aiListingDraft).set({ humanCorrectedFields: null, priceSetBy: null }).where(eq(aiListingDraft.id, draft.id));
      const typed = {
        ...(draft?.humanCorrectedFields ? { english: draft.humanCorrectedFields } : {}),
        ...(draft?.priceSetBy === "merchant" ? { priceUsdCents: draft.suggestedPriceUsd } : {}),
        ...(Object.keys(product!.merchantAspects ?? {}).length > 0 ? { aspects: product!.merchantAspects } : {}),
        ...(unscheduled ? { scheduledPublish: true } : {}),
      };
      await recordAuditLog(tx, { tenantId, actor, action: "ebay_listing_linked", entityType: "product", entityId: productId, ...(Object.keys(typed).length > 0 ? { before: typed } : {}), after: { externalId } });
      await resolveProductSyncErrors(tx, { tenantId, productId, channel: "ebay", errorCodes: ENDED_BY_LINK });
    });
  } catch (err) {
    if (err instanceof Refused) return err.refusal;
    throw err;
  }
  return null;
}
