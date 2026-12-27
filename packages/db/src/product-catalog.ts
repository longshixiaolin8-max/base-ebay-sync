import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import { calculateChannelAvailableQuantity } from "./inventory.js";
import type { InventoryBreakdown } from "./inventory-breakdown.js";
import { RESERVED_ORDER_STATUSES } from "./orders.js";
import { inventoryMaster } from "./schema.js";

export interface CatalogFilter {
  limit: number;
  offset: number;
  /** Matches title or SKU (case-insensitive substring), like the full list. */
  q?: string;
  status?: string;
  sourceChannel?: string;
  /** The eBay listing's status; "none" for products without one. */
  ebaySyncStatus?: string;
  /** Only these products (the 在庫監視 page's difference filters); empty matches nothing. */
  productIds?: string[];
  /** Only products whose central stock is flagged sold out. */
  soldOutOnly?: boolean;
}

export interface CatalogRow {
  id: string;
  sku: string;
  title: string;
  sourceChannel: string;
  status: string;
  images: string[];
  priceJpy: number;
  costJpy: number | null;
  ebayListingStatus: string | null;
  ebayListingError: string | null;
  inventory: InventoryBreakdown | null;
  /** Units held back from eBay. */
  safetyStockBuffer: number;
  /** When the eBay listing last synced. */
  lastSyncedAt: string | null;
  aiDraftCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogKpi {
  total: number;
  published: number;
  draft: number;
  soldOut: number;
  needsAttention: number;
}

export interface CatalogPage {
  products: CatalogRow[];
  total: number;
  kpi: CatalogKpi;
}

interface RawCatalogRow extends Record<string, unknown> {
  kpi_total: number;
  kpi_published: number;
  kpi_draft: number;
  kpi_sold_out: number;
  kpi_needs_attention: number;
  id: string | null;
  sku: string;
  title: string;
  source_channel: string;
  status: string;
  images: unknown;
  price_jpy: number;
  cost_jpy: number | null;
  created_at: Date | string;
  updated_at: Date | string;
  ebay_status: string | null;
  ebay_error: string | null;
  ebay_last_synced_at: Date | string | null;
  has_inventory: boolean;
  quantity: number | null;
  safety_stock_buffer: number | null;
  reserved: number;
  listing_channels: unknown;
  draft_count: number;
  total: number;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function asStringArray(value: unknown): string[] {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
}

/**
 * The product table and its KPI cards in ONE database round trip (the 商品 page, and the
 * rows of the 在庫監視 page).
 *
 * The general product list (`/admin/products/list` without `view=catalog`) also builds the
 * 在庫監視 aggregates and reads each row's inventory with four more queries. On the Workers
 * free plan (10ms of CPU per request) that request never finished in production: the
 * Supabase statistics show its main row query was never completed since 2026-12-08. Building
 * one SQL statement here instead of ~30 query-builder queries is what keeps this page under
 * that budget. Same numbers as the general list: `inventory` matches getInventoryBreakdown
 * (on hand = available = inventory_master.quantity, reserved = unshipped orders), the KPIs
 * match countProducts / countProductsByStatus / countChannelListingsByStatus, except that
 * "needs attention" also counts live listings whose last update did not go through.
 */
export async function listCatalogProducts(db: Database, tenantId: string, filter: CatalogFilter): Promise<CatalogPage> {
  const conditions: SQL[] = [sql`p.tenant_id = ${tenantId}`];
  if (filter.status) conditions.push(sql`p.status = ${filter.status}`);
  if (filter.sourceChannel) conditions.push(sql`p.source_channel = ${filter.sourceChannel}`);
  // A live listing whose last edit was refused stays "published" (see statusAfterFailedSend).
  if (filter.ebaySyncStatus === "error") conditions.push(sql`(l.status = 'error' OR (l.status = 'published' AND l.last_error IS NOT NULL))`);
  else if (filter.ebaySyncStatus === "none") conditions.push(sql`l.status IS NULL`);
  else if (filter.ebaySyncStatus) conditions.push(sql`l.status = ${filter.ebaySyncStatus}`);
  if (filter.productIds) {
    conditions.push(
      filter.productIds.length > 0
        ? sql`p.id IN (${sql.join(
            filter.productIds.map((id) => sql`${id}`),
            sql`, `,
          )})`
        : sql`false`,
    );
  }
  if (filter.soldOutOnly) conditions.push(sql`i.sold_out = true`);
  if (filter.q) {
    const pattern = `%${filter.q}%`;
    conditions.push(sql`(p.title ILIKE ${pattern} OR p.sku ILIKE ${pattern})`);
  }
  const where = sql.join(conditions, sql` AND `);
  const reservedStatuses = sql.join(
    RESERVED_ORDER_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );

  const result = await db.execute<RawCatalogRow>(sql`
    WITH k AS (
      SELECT
        (SELECT count(*) FROM product_master WHERE tenant_id = ${tenantId})::int AS kpi_total,
        (SELECT count(*) FROM channel_listings WHERE tenant_id = ${tenantId} AND channel = 'ebay' AND status = 'published')::int AS kpi_published,
        (SELECT count(*) FROM product_master WHERE tenant_id = ${tenantId} AND status = 'ai_generated')::int AS kpi_draft,
        (SELECT count(*) FROM product_master WHERE tenant_id = ${tenantId} AND status = 'sold_out')::int AS kpi_sold_out,
        (SELECT count(*) FROM channel_listings WHERE tenant_id = ${tenantId} AND channel = 'ebay'
          AND (status = 'error' OR (status = 'published' AND last_error IS NOT NULL)))::int AS kpi_needs_attention
    ),
    r AS (
      SELECT
        p.id, p.sku, p.title, p.source_channel, p.status, p.images, p.price_jpy, p.cost_jpy, p.created_at, p.updated_at,
        l.status AS ebay_status,
        l.last_error AS ebay_error,
        l.last_synced_at AS ebay_last_synced_at,
        (i.product_id IS NOT NULL) AS has_inventory,
        i.quantity,
        i.safety_stock_buffer,
        (SELECT coalesce(sum(o.quantity), 0) FROM orders o
          WHERE o.tenant_id = p.tenant_id AND o.product_id = p.id AND o.status IN (${reservedStatuses}))::int AS reserved,
        (SELECT coalesce(json_agg(cl.channel), '[]'::json) FROM channel_listings cl
          WHERE cl.tenant_id = p.tenant_id AND cl.product_id = p.id) AS listing_channels,
        (SELECT count(*) FROM ai_listing_draft d WHERE d.tenant_id = p.tenant_id AND d.product_id = p.id)::int AS draft_count,
        (count(*) OVER ())::int AS total
      FROM product_master p
      LEFT JOIN channel_listings l ON l.product_id = p.id AND l.channel = 'ebay'
      LEFT JOIN inventory_master i ON i.product_id = p.id AND i.tenant_id = p.tenant_id
      WHERE ${where}
      ORDER BY p.updated_at DESC, p.id
      LIMIT ${filter.limit} OFFSET ${filter.offset}
    )
    SELECT k.*, r.* FROM k LEFT JOIN r ON true
    ORDER BY r.updated_at DESC NULLS LAST, r.id`);

  const rows = [...result];
  const first = rows[0];
  const kpi: CatalogKpi = {
    total: Number(first?.kpi_total ?? 0),
    published: Number(first?.kpi_published ?? 0),
    draft: Number(first?.kpi_draft ?? 0),
    soldOut: Number(first?.kpi_sold_out ?? 0),
    needsAttention: Number(first?.kpi_needs_attention ?? 0),
  };

  const products: CatalogRow[] = rows
    .filter((r) => r.id !== null)
    .map((r) => {
      const quantity = Number(r.quantity ?? 0);
      const buffer = Number(r.safety_stock_buffer ?? 0);
      const sellableByChannel: Record<string, number> = {};
      for (const channel of asStringArray(r.listing_channels)) {
        sellableByChannel[channel] = calculateChannelAvailableQuantity(quantity, buffer, channel, r.source_channel);
      }
      return {
        id: r.id as string,
        sku: r.sku,
        title: r.title,
        sourceChannel: r.source_channel,
        status: r.status,
        images: asStringArray(r.images),
        priceJpy: Number(r.price_jpy),
        costJpy: r.cost_jpy === null ? null : Number(r.cost_jpy),
        ebayListingStatus: r.ebay_status,
        ebayListingError: r.ebay_error,
        inventory: r.has_inventory
          ? { productId: r.id as string, onHand: quantity, reserved: Number(r.reserved), available: quantity, safetyBuffer: buffer, sellableByChannel }
          : null,
        safetyStockBuffer: quantity - calculateChannelAvailableQuantity(quantity, buffer, "ebay", r.source_channel),
        lastSyncedAt: r.ebay_last_synced_at === null ? null : toIso(r.ebay_last_synced_at),
        aiDraftCount: Number(r.draft_count),
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at),
      };
    });

  let total = products.length > 0 ? Number(rows[0]!.total) : 0;
  if (products.length === 0 && filter.offset > 0) {
    // Past the last page: the window count isn't there, so count once.
    const countRows = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM product_master p
      LEFT JOIN channel_listings l ON l.product_id = p.id AND l.channel = 'ebay'
      LEFT JOIN inventory_master i ON i.product_id = p.id AND i.tenant_id = p.tenant_id
      WHERE ${where}`);
    total = Number([...countRows][0]?.n ?? 0);
  }

  return { products, total, kpi };
}

/**
 * The home dashboard's stock card: the same totals as summing getInventoryBreakdown over
 * these products (available = inventory_master.quantity; low stock = available at or below
 * the safety buffer; a product with no inventory row is skipped), in one query instead of
 * four per product.
 */
export async function getInventoryTotals(
  db: Database,
  tenantId: string,
  productIds: string[],
): Promise<{ totalAvailable: number; lowStockCount: number }> {
  if (productIds.length === 0) return { totalAvailable: 0, lowStockCount: 0 };
  const [row] = await db
    .select({
      totalAvailable: sql<number>`coalesce(sum(${inventoryMaster.quantity}), 0)::int`,
      lowStockCount: sql<number>`(count(*) filter (where ${inventoryMaster.quantity} <= ${inventoryMaster.safetyStockBuffer}))::int`,
    })
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), inArray(inventoryMaster.productId, productIds)));
  return { totalAvailable: Number(row?.totalAvailable ?? 0), lowStockCount: Number(row?.lowStockCount ?? 0) };
}
