/**
 * V2 写真の並べ替え・削除: after listing, the seller puts a product's photos in a new order or
 * leaves some out, from the product page.
 *
 * - A product of this service's own (its photos are held here) that is not on BASE: the new
 *   order is saved here and sent to eBay through the usual eBay update, recorded on the edit.
 * - A product of this service's own that is also on BASE: not yet. BASE holds its own copies
 *   numbered 1 to 20, and changing them safely (delete from the end, add in order, read back,
 *   resume after a cut) needs a record of how far it got. Refused with the reason.
 * - A BASE product: its photos are BASE's. The seller changes them on BASE; the BASE import
 *   notices within minutes and eBay follows, as for any BASE change.
 */
import { reorderAppProductPhotos } from "@ai-ec/db";
import {
  baseListingIdOf,
  isEbayPublished,
  loadProduct,
  ProductEditError,
  productHome,
  sendToEbay,
  type ProductEditDeps,
} from "./product-edit.js";

export interface PhotoOrderEdit {
  /** The photos as the seller saw them, in order. */
  seen: string[];
  /** The photos to keep, in the new order. */
  images: string[];
}

export interface PhotoOrderResult {
  changeId: string;
  ebay: { status: "queued" | "not_listed" };
}

export const PHOTOS_ON_BASE_MESSAGE =
  "この商品の写真は BASE で並べ替え・削除してください。数分で取り込まれ、eBay にも反映されます。";
export const APP_PHOTOS_ON_BASE_MESSAGE =
  "BASE にも出品している商品の写真の並べ替え・削除には、まだ対応していません。BASE と eBay で写真がずれないよう、今は変更できません。";

const MAX_PHOTOS = 24;

function urlList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_PHOTOS) return null;
  if (!value.every((v) => typeof v === "string" && /^https:\/\/\S+$/.test(v) && v.length <= 2048)) return null;
  return value as string[];
}

export function validatePhotoOrderEdit(raw: unknown): PhotoOrderEdit {
  const body = (raw ?? {}) as Record<string, unknown>;
  const seen = urlList(body.seen);
  const images = urlList(body.images);
  if (!seen || !images) throw new ProductEditError("invalid_edit", "写真の指定が正しくありません。画面を読み込み直してから、もう一度お試しください。");
  return { seen, images };
}

export async function editProductPhotos(deps: ProductEditDeps, productId: string, edit: PhotoOrderEdit): Promise<PhotoOrderResult> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, productId);
  const home = productHome(product);
  if (home === "base") throw new ProductEditError("not_a_base_product", PHOTOS_ON_BASE_MESSAGE);
  if (home !== "app") throw new ProductEditError("not_a_base_product", "この商品の写真は、ここでは変更できません。");
  if (await baseListingIdOf(db, tenantId, productId)) throw new ProductEditError("not_a_base_product", APP_PHOTOS_ON_BASE_MESSAGE);

  const result = await reorderAppProductPhotos(db, { tenantId, productId, actor: deps.actor, seen: edit.seen, next: edit.images });
  if (!result.ok) {
    switch (result.reason) {
      case "unchanged":
        throw new ProductEditError("invalid_edit", "写真の並びは変わっていません。");
      case "invalid":
        throw new ProductEditError("invalid_edit", "写真は1枚以上残してください。追加はここではできません。");
      case "changed_meanwhile":
        throw new ProductEditError("photos_changed", "写真がほかの画面で先に変更されていました。画面を読み込み直してから、もう一度お試しください。");
      case "not_found":
        throw new ProductEditError("product_not_found", "商品が見つかりません。");
      default:
        throw new ProductEditError("not_a_base_product", "この商品の写真は、ここでは変更できません。");
    }
  }
  if (await isEbayPublished(db, tenantId, productId)) {
    await sendToEbay(deps, productId, result.changeId);
    return { changeId: result.changeId, ebay: { status: "queued" } };
  }
  return { changeId: result.changeId, ebay: { status: "not_listed" } };
}
