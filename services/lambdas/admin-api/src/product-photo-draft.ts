import { PHOTO_ANALYSIS_MAX_IMAGES, PUBLIC_PHOTO_HOSTS, type PhotoAnalysisInput } from "@ai-ec/ai";
import { channelListings, productMaster, type Database } from "@ai-ec/db";
import { and, eq } from "drizzle-orm";
import { PHOTO_DRAFT_NOTES_MAX } from "./new-listing.js";

/**
 * 写真から下書き on the product page (編集する): the same AI draft as the listing screen, for a
 * product already listed. Its photos go as public links the AI fetches itself: BASE's own
 * copies, which the AI is known to read (checked in production on 2026-12-20). A product whose
 * photos are only on eBay is not sent (whether the AI can fetch eBay's links is unchecked).
 * What the seller already wrote goes along as their notes, so facts they stated (brand, size,
 * material) are used rather than guessed.
 */

export class ProductPhotoDraftError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "ProductPhotoDraftError";
  }
}

export interface ProductPhotoDraftDeps {
  db: Database;
  tenantId: string;
  /** The photos of the shop's BASE item (one BASE call, in the shop's quota). */
  baseItemImages: (itemId: string) => Promise<string[]>;
}

/** How much of the current description goes along (the AI reads it as the seller's notes). */
const DESCRIPTION_NOTES_MAX = 1500;

const isPublicPhoto = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && PUBLIC_PHOTO_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
};

/** The seller's notes for the AI: their extra words, then the product's current text. */
export function productDraftNotes(product: { title: string; descriptionJa: string }, extra: string): string {
  const description = product.descriptionJa.trim().slice(0, DESCRIPTION_NOTES_MAX);
  return [extra && `わかっていること: ${extra}`, `今の商品名: ${product.title.trim()}`, description && `今の説明:\n${description}`]
    .filter(Boolean)
    .join("\n");
}

export async function productPhotoDraftInput(deps: ProductPhotoDraftDeps, productId: string, rawNotes: unknown): Promise<PhotoAnalysisInput> {
  if (rawNotes !== undefined && rawNotes !== null && typeof rawNotes !== "string") {
    throw new ProductPhotoDraftError(400, "わかっていることは文字で入力してください。");
  }
  const notes = (rawNotes ?? "").trim();
  if (notes.length > PHOTO_DRAFT_NOTES_MAX) throw new ProductPhotoDraftError(400, `わかっていることは${PHOTO_DRAFT_NOTES_MAX}文字までです。`);

  const [product] = await deps.db
    .select({ title: productMaster.title, descriptionJa: productMaster.descriptionJa, images: productMaster.images })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, deps.tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new ProductPhotoDraftError(404, "商品が見つかりません。");

  let photos = product.images.filter(isPublicPhoto);
  if (photos.length === 0) {
    // Made here and listed on BASE: BASE keeps its own copies of the photos.
    const [onBase] = await deps.db
      .select({ externalId: channelListings.externalId })
      .from(channelListings)
      .where(
        and(
          eq(channelListings.tenantId, deps.tenantId),
          eq(channelListings.productId, productId),
          eq(channelListings.channel, "base"),
          eq(channelListings.status, "published"),
        ),
      )
      .limit(1);
    if (onBase?.externalId) photos = (await deps.baseItemImages(onBase.externalId)).filter(isPublicPhoto);
  }
  if (photos.length === 0) {
    throw new ProductPhotoDraftError(
      409,
      product.images.length === 0
        ? "この商品には写真がありません。"
        : "この商品の写真は eBay にだけあるため、AI に送れません。BASE にも出品している商品で使えます。",
    );
  }
  return { photoUrls: photos.slice(0, PHOTO_ANALYSIS_MAX_IMAGES), sellerNotes: productDraftNotes(product, notes) };
}
