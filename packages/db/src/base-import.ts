/**
 * A BASE item becoming one of this service's products. Shared by the BASE import
 * (product-fetch) and by an item the seller lists on BASE from this app (V2 直接出品), so a
 * product is the same whichever way it arrived: product record, stock, the BASE listing row,
 * and (unless the seller chose BASE only) the job that drafts its eBay listing.
 */
import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { channelListings, inventoryMaster, jobs, productMaster, syncJobs } from "./schema.js";

type Tx = Pick<Database, "insert" | "select" | "update" | "execute">;

/** The content hash of a BASE item as product-fetch computes it: an unchanged item is skipped. */
export function baseItemContentHash(item: Pick<ExternalProduct, "title" | "descriptionHtml" | "priceJpy" | "images">): string {
  return contentHash({ title: item.title, descriptionHtml: item.descriptionHtml, priceJpy: item.priceJpy, images: item.images });
}

export function baseSku(externalId: string): string {
  return `base-${externalId}`;
}

/**
 * Serializes product creation for one tenant until the transaction ends, so the plan's product
 * limit is counted and used by one writer at a time (see product-fetch insertNewProducts).
 */
export async function lockProductQuota(tx: Pick<Database, "execute">, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${tenantId} || ':product_quota')::bigint)`);
}

export interface ImportBaseItemOptions {
  /** Draft the eBay listing (the usual path). False for an item the seller wants on BASE only. */
  ebayDraft: boolean;
  /**
   * Queue the eBay draft job in this same transaction. The import instead leaves it in the
   * outbox for its own dispatcher (product-fetch dispatchPendingOutboxJobs).
   */
  queueNow?: boolean;
  costJpy?: number | null;
  /** Defaults to baseItemContentHash(item). */
  hash?: string;
}

/** Inserts the product and everything that comes with it. Call inside the quota transaction. */
export async function insertImportedBaseProduct(tx: Tx, tenantId: string, item: ExternalProduct, opts: ImportBaseItemOptions): Promise<string> {
  const [inserted] = await tx
    .insert(productMaster)
    .values({
      tenantId,
      sku: baseSku(item.externalId),
      sourceChannel: "base",
      title: item.title,
      descriptionJa: item.descriptionHtml,
      priceJpy: item.priceJpy,
      images: item.images,
      status: "draft",
      contentHash: opts.hash ?? baseItemContentHash(item),
      ...(opts.costJpy !== undefined && opts.costJpy !== null ? { costJpy: opts.costJpy, purchasedAt: new Date() } : {}),
    })
    .returning({ id: productMaster.id });
  const productId = inserted!.id;

  await tx.insert(inventoryMaster).values({
    tenantId,
    productId,
    quantity: item.quantity,
    version: 0,
    soldOut: item.quantity === 0,
    // Baseline the logical clock watermark to this first-seen BASE state, so the next poll's
    // applyBaseStockReport has something to compare against.
    lastBaseSeq: item.updatedAt,
  });
  await tx.insert(channelListings).values({
    tenantId,
    productId,
    channel: "base",
    externalId: item.externalId,
    status: "published",
    lastSyncedAt: new Date(),
  });

  if (opts.ebayDraft) {
    const payload = { type: "ai_generate", tenantId, productId };
    // The outbox row doubles as the duplicate guard: one draft job per product, ever.
    await tx
      .insert(syncJobs)
      .values({
        tenantId,
        type: "ai_generate",
        idempotencyKey: `${tenantId}:ai-generate:${productId}`,
        productId,
        payload,
        status: opts.queueNow ? "completed" : "pending",
      })
      .onConflictDoNothing({ target: [syncJobs.tenantId, syncJobs.idempotencyKey] });
    if (opts.queueNow) await tx.insert(jobs).values({ type: "ai_generate", payload });
  }
  return productId;
}
