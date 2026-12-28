import { classifyStaleness, countsAsSale, daysWithoutSale, isCostMissing, mergeMerchantAspects, type StaleLevel } from "@ai-ec/core";
import { and, desc, eq, inArray, max, ne } from "drizzle-orm";
import type { Database } from "./client.js";
import type { InventoryBreakdown } from "./inventory-breakdown.js";
import { getLiveOrderProfit, profitColumns } from "./orders.js";
import { listCatalogProducts } from "./product-catalog.js";
import { aiListingDraft, channelListings, orders, productMaster, snsContent } from "./schema.js";

export interface CommerceProduct {
  productId: string;
  sku: string;
  title: string;
  images: string[];
  channelStatus: Record<string, string>;
  inventory: InventoryBreakdown | null;
  /** Per unit; null when the seller never entered it, which is not the same as free. */
  costJpy: number | null;
  /** The dollars last sent to eBay, as profit-preview reads them; never the yen price converted. */
  currentEbayPriceUsdCents: number | null;
  revenueUsdCents: number;
  netProfitUsdCents: number;
  /** Orders in these sums whose purchase cost nobody entered: it is not taken off the profit. */
  costMissingOrders: number;
  profitMarginBasisPoints: number | null;
  /** Days since the last sale, or since it was registered; null when there is none left to sell. */
  daysUnsold: number | null;
  staleLevel: StaleLevel;
  snsScript: string | null;
  /** The newest English title, and the item details left empty or as "Unknown". Null before there is one. */
  english: { title: string; emptyDetails: string[] } | null;
}

const isEmptyDetail = (value: string | null) => value === null || value.trim() === "" || value.trim().toLowerCase() === "unknown";

/** When each product last sold. Cancelled orders are not sales (decision 147). */
export async function lastSaleDates(db: Database, tenantId: string, productIds?: string[]): Promise<Map<string, Date>> {
  if (productIds?.length === 0) return new Map();
  const rows = await db
    .select({ productId: orders.productId, at: max(orders.placedAt) })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), ne(orders.status, "CANCELLED"), productIds ? inArray(orders.productId, productIds) : undefined))
    .groupBy(orders.productId);
  return new Map(rows.flatMap((r) => (r.at ? [[r.productId, r.at] as const] : [])));
}

/**
 * The 利益と売れ行き page: every product with its profit and how long it has gone unsold, in
 * five queries however many products there are (it was seven per product, see listCatalogProducts).
 */
export async function listCommerceProducts(
  db: Database,
  tenantId: string,
  usdPerJpy: number,
  limit: number,
): Promise<{ products: CommerceProduct[]; total: number; waitingApproval: number }> {
  const { products, total, kpi } = await listCatalogProducts(db, tenantId, { limit, offset: 0 });
  if (products.length === 0) return { products: [], total, waitingApproval: kpi.draft };
  const ids = products.map((p) => p.id);
  const [listings, sales, scripts, drafts] = await Promise.all([
    db
      .select({
        productId: channelListings.productId,
        channel: channelListings.channel,
        status: channelListings.status,
        synced: channelListings.lastSyncedPriceUsdCents,
      })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), inArray(channelListings.productId, ids))),
    db.select(profitColumns).from(orders).where(and(eq(orders.tenantId, tenantId), inArray(orders.productId, ids))),
    db
      .select({ productId: snsContent.productId, scriptText: snsContent.scriptText })
      .from(snsContent)
      .where(and(eq(snsContent.tenantId, tenantId), inArray(snsContent.productId, ids))),
    db
      .selectDistinctOn([aiListingDraft.productId], {
        productId: aiListingDraft.productId,
        titleEn: aiListingDraft.titleEn,
        itemSpecifics: aiListingDraft.itemSpecifics,
        merchantAspects: productMaster.merchantAspects,
      })
      .from(aiListingDraft)
      .innerJoin(productMaster, eq(productMaster.id, aiListingDraft.productId))
      .where(and(eq(aiListingDraft.tenantId, tenantId), inArray(aiListingDraft.productId, ids)))
      .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt)),
  ]);

  const sums = new Map<string, { revenue: number; profit: number; costMissing: number; last: Date | null }>();
  for (const order of sales.filter(countsAsSale)) {
    const sum = sums.get(order.productId) ?? { revenue: 0, profit: 0, costMissing: 0, last: null };
    const live = getLiveOrderProfit(order, usdPerJpy);
    sum.revenue += live.revenueUsdCents;
    sum.profit += order.profitFinalizedAt ? (order.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents;
    if (isCostMissing(order)) sum.costMissing += 1;
    if (!sum.last || order.placedAt > sum.last) sum.last = order.placedAt;
    sums.set(order.productId, sum);
  }
  const listingsOf = new Map<string, typeof listings>();
  for (const l of listings) listingsOf.set(l.productId, [...(listingsOf.get(l.productId) ?? []), l]);
  const scriptOf = new Map(scripts.map((s) => [s.productId, s.scriptText]));
  const englishOf = new Map(
    drafts.map((d) => {
      const details = Object.entries(mergeMerchantAspects(d.itemSpecifics, d.merchantAspects));
      return [d.productId, { title: d.titleEn, emptyDetails: details.filter(([, value]) => isEmptyDetail(value)).map(([name]) => name) }] as const;
    }),
  );
  const now = new Date();

  return {
    total,
    waitingApproval: kpi.draft,
    products: products.map((p) => {
      const own = listingsOf.get(p.id) ?? [];
      const ebay = own.find((l) => l.channel === "ebay");
      const sum = sums.get(p.id);
      const soldOut = !p.inventory || p.inventory.available <= 0;
      const daysUnsold = soldOut ? null : daysWithoutSale(new Date(p.createdAt), sum?.last ?? null, now);
      return {
        productId: p.id,
        sku: p.sku,
        title: p.title,
        images: p.images,
        channelStatus: Object.fromEntries(own.map((l) => [l.channel, l.status])),
        inventory: p.inventory,
        costJpy: p.costJpy,
        currentEbayPriceUsdCents: ebay?.synced ?? null,
        revenueUsdCents: sum?.revenue ?? 0,
        netProfitUsdCents: sum?.profit ?? 0,
        costMissingOrders: sum?.costMissing ?? 0,
        profitMarginBasisPoints: sum && sum.revenue > 0 ? Math.round((sum.profit / sum.revenue) * 10_000) : null,
        daysUnsold,
        staleLevel: classifyStaleness(daysUnsold ?? 0),
        snsScript: scriptOf.get(p.id) ?? null,
        english: englishOf.get(p.id) ?? null,
      };
    }),
  };
}
