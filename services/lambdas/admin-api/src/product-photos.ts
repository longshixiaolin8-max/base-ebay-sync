/**
 * V2 写真の並べ替え・削除: after listing, the seller puts a product's photos in a new order or
 * leaves some out, from the product page.
 *
 * - A product of this service's own (its photos are held here) that is not on BASE: the new
 *   order is saved here and sent to eBay through the usual eBay update, recorded on the edit.
 * - A BASE product, or one of this service's own that is also on BASE: BASE's photos are put
 *   in the new order first, safely and resumably (base-photo-reorder.ts), then the product and
 *   eBay follow.
 */
import { photoOrderProblem, reorderAppProductPhotos } from "@ai-ec/db";
import { advanceBaseReorder, startBaseReorder, type BaseReorderOutcome, type PhotoReorderDeps } from "./base-photo-reorder.js";
import {
  baseItemIdOf,
  baseListingIdOf,
  isEbayPublished,
  loadProduct,
  ProductEditError,
  productHome,
  sendToEbay,
} from "./product-edit.js";

export interface PhotoOrderEdit {
  /** The photos as the seller saw them, in order. */
  seen: string[];
  /** The photos to keep, in the new order. */
  images: string[];
}

export interface PhotoOrderResult {
  changeId: string;
  /** Without BASE: where eBay got to. */
  ebay?: { status: "queued" | "not_listed" };
  /** With BASE: how far BASE's photos got (eBay follows once BASE is done). */
  base?: BaseReorderOutcome;
}

const MAX_PHOTOS = 24;

export function urlList(value: unknown): string[] | null {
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

function refusal(reason: "invalid" | "unchanged"): never {
  if (reason === "unchanged") throw new ProductEditError("invalid_edit", "写真の並びは変わっていません。");
  throw new ProductEditError("invalid_edit", "写真は1枚以上残してください。足すときは「写真を足す」を押してください。");
}

export async function editProductPhotos(deps: PhotoReorderDeps, productId: string, edit: PhotoOrderEdit): Promise<PhotoOrderResult> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, productId);
  const home = productHome(product);
  if (!home) throw new ProductEditError("not_a_base_product", "この商品の写真は、ここでは変更できません。");
  const problem = photoOrderProblem(edit.seen, edit.images);
  if (problem) refusal(problem);
  if (JSON.stringify(product.images) !== JSON.stringify(edit.seen)) {
    throw new ProductEditError("photos_changed", "写真がほかの画面で先に変更されていました。画面を読み込み直してから、もう一度お試しください。");
  }

  const baseItem = home === "base" ? baseItemIdOf(product.sku) : await baseListingIdOf(db, tenantId, productId);
  if (baseItem) {
    const { changeId, base } = await startBaseReorder(deps, product, home, baseItem, edit.seen, edit.images);
    return { changeId, base };
  }

  const result = await reorderAppProductPhotos(db, { tenantId, productId, actor: deps.actor, seen: edit.seen, next: edit.images });
  if (!result.ok) {
    switch (result.reason) {
      case "unchanged":
      case "invalid":
        refusal(result.reason);
      // falls through: refusal never returns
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

/** Carries on a reorder of the product's BASE photos that was not finished. */
export async function continueProductPhotos(deps: PhotoReorderDeps, productId: string): Promise<BaseReorderOutcome> {
  return advanceBaseReorder(deps, productId);
}
