import { and, eq } from "drizzle-orm";
import { appProductContentHash } from "./base-import.js";
import type { Database } from "./client.js";
import { aiListingDraft, productMaster } from "./schema.js";

/** eBay's Sandbox picture server: photos there are only for eBay's test environment. */
export const EBAY_SANDBOX_IMAGE_HOST = "i.sandbox.ebayimg.com";

export function isEbaySandboxImage(url: string): boolean {
  try {
    return new URL(url).hostname === EBAY_SANDBOX_IMAGE_HOST;
  } catch {
    return false;
  }
}

/**
 * Points one of this service's products at other copies of the same photos, in the same order
 * (BASE's copies of the photos this service sent to both sites). Nothing about the product's
 * text changes, so a draft written for the old copies stays current: its source hash moves
 * with the product's, and no new draft is generated. A draft that was already out of date
 * stays out of date. Refuses (returns false) unless the count matches and the product is still
 * on the photos it was read with.
 */
export async function replaceAppProductImages(
  db: Database,
  tenantId: string,
  productId: string,
  expectedImages: string[],
  newImages: string[],
): Promise<boolean> {
  if (newImages.length !== expectedImages.length || newImages.length === 0) return false;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
      .for("update")
      .limit(1);
    if (!row || !row.sku.startsWith("app-")) return false;
    if (JSON.stringify(row.images) !== JSON.stringify(expectedImages)) return false;

    const oldHash = row.contentHash;
    const newHash = appProductContentHash({ title: row.title, descriptionJa: row.descriptionJa, priceJpy: row.priceJpy, images: newImages });
    await tx
      .update(productMaster)
      .set({ images: newImages, imageSizes: null, contentHash: newHash, updatedAt: new Date() })
      .where(eq(productMaster.id, productId));
    await tx
      .update(aiListingDraft)
      .set({ sourceContentHash: newHash })
      .where(
        and(
          eq(aiListingDraft.tenantId, tenantId),
          eq(aiListingDraft.productId, productId),
          eq(aiListingDraft.sourceContentHash, oldHash),
        ),
      );
    return true;
  });
}
