import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { inventoryMaster, productMaster } from "./schema.js";
import { countManagedProducts } from "./usage.js";

/**
 * Archiving a sold product frees its slot under the plan's managed-product limit
 * (countManagedProducts). A product that can still be bought -- any stock left -- cannot be
 * archived, so the limit can't be dodged by hiding products that are still for sale.
 * Archiving never deletes the product, its listings or its order history.
 */
export type ArchiveDecision = { ok: true; alreadyArchived: boolean } | { ok: false; error: "product_still_for_sale"; quantity: number };

export function decideArchive(product: { status: string }, inventory: { quantity: number } | null): ArchiveDecision {
  if (product.status === "archived") return { ok: true, alreadyArchived: true };
  const quantity = inventory?.quantity ?? 0;
  if (quantity > 0) return { ok: false, error: "product_still_for_sale", quantity };
  return { ok: true, alreadyArchived: false };
}

export type UnarchiveDecision =
  | { ok: true; restoredStatus: "active" | "sold_out"; countsTowardLimit: boolean }
  | { ok: false; error: "not_archived" }
  | { ok: false; error: "product_quota_exceeded"; used: number; limit: number };

/**
 * `managedCount` is the tenant's current countManagedProducts. An archived product that
 * still has stock (restocked after archiving) is already counted there, so restoring it
 * never needs a free slot; one without stock does.
 */
export function decideUnarchive(
  product: { status: string },
  inventory: { quantity: number } | null,
  managedCount: number,
  limit: number,
): UnarchiveDecision {
  if (product.status !== "archived") return { ok: false, error: "not_archived" };
  const quantity = inventory?.quantity ?? 0;
  const alreadyCounted = quantity > 0;
  if (!alreadyCounted && managedCount >= limit) return { ok: false, error: "product_quota_exceeded", used: managedCount, limit };
  return { ok: true, restoredStatus: quantity > 0 ? "active" : "sold_out", countsTowardLimit: !alreadyCounted };
}

/** Same per-tenant lock product-fetch takes around its quota check + insert. */
function lockTenantProductQuota(tx: { execute: Database["execute"] }, tenantId: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtext(${tenantId} || ':product_quota')::bigint)`);
}

async function loadForUpdate(tx: Pick<Database, "select">, tenantId: string, productId: string) {
  const [row] = await tx
    .select({ status: productMaster.status, quantity: inventoryMaster.quantity })
    .from(productMaster)
    .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!row) return null;
  return { product: { status: row.status }, inventory: row.quantity == null ? null : { quantity: row.quantity } };
}

export async function archiveProduct(db: Database, tenantId: string, productId: string): Promise<ArchiveDecision | { ok: false; error: "not_found" }> {
  return db.transaction(async (tx) => {
    await lockTenantProductQuota(tx, tenantId);
    const loaded = await loadForUpdate(tx, tenantId, productId);
    if (!loaded) return { ok: false as const, error: "not_found" as const };
    const decision = decideArchive(loaded.product, loaded.inventory);
    if (decision.ok && !decision.alreadyArchived) {
      await tx
        .update(productMaster)
        .set({ status: "archived", updatedAt: new Date() })
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)));
    }
    return decision;
  });
}

export async function unarchiveProduct(
  db: Database,
  tenantId: string,
  productId: string,
  limit: number,
): Promise<UnarchiveDecision | { ok: false; error: "not_found" }> {
  return db.transaction(async (tx) => {
    await lockTenantProductQuota(tx, tenantId);
    const loaded = await loadForUpdate(tx, tenantId, productId);
    if (!loaded) return { ok: false as const, error: "not_found" as const };
    const decision = decideUnarchive(loaded.product, loaded.inventory, await countManagedProducts(tx, tenantId), limit);
    if (decision.ok) {
      await tx
        .update(productMaster)
        .set({ status: decision.restoredStatus, updatedAt: new Date() })
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)));
    }
    return decision;
  });
}
