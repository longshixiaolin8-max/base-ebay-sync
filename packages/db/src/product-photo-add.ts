import { and, eq, isNotNull, ne } from "drizzle-orm";
import { appProductContentHash, baseItemContentHash } from "./base-import.js";
import type { Database } from "./client.js";
import { aiListingDraft, newListings, productChanges, productChangeTargets, productMaster } from "./schema.js";

/** Photos one product may have: BASE numbers them 1-20 (items/add_image). */
export const PRODUCT_MAX_PHOTOS = 20;

/** Whether the product's own listing (「出品する」) is still being sent: it fills the photos in itself. */
export async function listingStillSending(db: Database, tenantId: string, productId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: newListings.id })
    .from(newListings)
    .where(and(eq(newListings.tenantId, tenantId), isNotNull(newListings.productId), eq(newListings.productId, productId), ne(newListings.status, "published")))
    .limit(1);
  return Boolean(row);
}

/**
 * V2 写真の追加: records a product's photo list with one more photo at the end, after every site
 * that needs it before the record (BASE, eBay's picture servers) has it. Made only while the
 * product still has the photos the seller saw. The content hash is the one the BASE import will
 * compute, so the import sees nothing new; the text did not change, so a draft written for the
 * old photos stays current (its source hash moves along) and nothing is written again.
 *
 * `false`: the product changed meanwhile, or BASE's text did; the BASE import takes the item in.
 */
export async function recordPhotoAdded(
  db: Database,
  input: {
    tenantId: string;
    productId: string;
    actor: string;
    seen: string[];
    images: string[];
    /** BASE already has the photo: the change is recorded as applied there. */
    onBase: boolean;
    /** For a BASE product: BASE's item now. */
    baseItem?: { title: string; descriptionHtml: string; priceJpy: number };
  },
): Promise<{ changeId: string } | false> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, input.tenantId), eq(productMaster.id, input.productId)))
      .for("update")
      .limit(1);
    if (!row || JSON.stringify(row.images) !== JSON.stringify(input.seen)) return false;
    const item = input.baseItem;
    if (item && (item.title !== row.title || item.descriptionHtml !== row.descriptionJa || item.priceJpy !== row.priceJpy)) return false;
    const newHash = item
      ? baseItemContentHash({ ...item, images: input.images })
      : appProductContentHash({ title: row.title, descriptionJa: row.descriptionJa, priceJpy: row.priceJpy, images: input.images });
    await tx.update(productMaster).set({ images: input.images, contentHash: newHash, updatedAt: new Date() }).where(eq(productMaster.id, input.productId));
    await tx
      .update(aiListingDraft)
      .set({ sourceContentHash: newHash })
      .where(and(eq(aiListingDraft.tenantId, input.tenantId), eq(aiListingDraft.productId, input.productId), eq(aiListingDraft.sourceContentHash, row.contentHash)));
    const [change] = await tx
      .insert(productChanges)
      .values({
        tenantId: input.tenantId,
        productId: input.productId,
        source: "admin",
        actor: input.actor,
        fields: { images: { before: input.seen, after: input.images } },
        baseContentHash: row.contentHash,
      })
      .returning({ id: productChanges.id });
    if (input.onBase) {
      await tx
        .insert(productChangeTargets)
        .values({ changeId: change!.id, tenantId: input.tenantId, productId: input.productId, channel: "base", status: "applied" });
    }
    return { changeId: change!.id };
  });
}
