import { classifyStaleness, daysWithoutSale, type StaleLevel } from "@ai-ec/core";
import { and, eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { lastSaleDates } from "./commerce.js";
import { inventoryMaster, productMaster } from "./schema.js";

export interface StaleProduct {
  productId: string;
  sku: string;
  title: string;
  daysListed: number;
  level: StaleLevel;
}

/**
 * Item #5 of the commercial-features round ("滞留商品管理"). Counted from
 * the last sale, or from product_master.created_at when it never sold (decision 148). Three
 * separate queries merged in application code (this codebase's established style -- see
 * sync-trace.ts -- rather than a SQL join) so results are easy to reason about and test.
 */
export async function findStaleProducts(db: Database, tenantId: string, minDaysListed = 30): Promise<StaleProduct[]> {
  const [products, inventories, lastSale] = await Promise.all([
    db.select().from(productMaster).where(eq(productMaster.tenantId, tenantId)),
    db.select().from(inventoryMaster).where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.soldOut, false))),
    lastSaleDates(db, tenantId),
  ]);
  const notSoldOut = new Set(inventories.map((i) => i.productId));
  const now = new Date();

  return products
    .filter((p) => notSoldOut.has(p.id))
    .map((p) => {
      const daysListed = daysWithoutSale(p.createdAt, lastSale.get(p.id) ?? null, now);
      return { productId: p.id, sku: p.sku, title: p.title, daysListed, level: classifyStaleness(daysListed) };
    })
    .filter((p) => p.daysListed >= minDaysListed)
    .sort((a, b) => b.daysListed - a.daysListed);
}
