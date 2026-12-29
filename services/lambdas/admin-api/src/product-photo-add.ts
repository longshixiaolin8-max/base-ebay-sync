/**
 * V2 写真の追加: one more photo at the end of a product's photos, from the product page. The
 * browser has put it in the listing-photo storage (its path is under the shop and the product),
 * and asks once per photo, so a request stays small and a stop loses at most one photo.
 *
 * - A BASE product: BASE gets it in its first empty number; the product takes BASE's photos.
 * - A product of this service's own: eBay's picture servers get it (they serve the product's
 *   photos), and BASE too when the product is there.
 * - Then eBay follows through the usual update, when the product is listed there.
 *
 * Nothing is added unless BASE and this service agree on the photos there are, so a photo is
 * never added twice: when BASE's answer is lost, BASE is read again before anything is said.
 */
import { EBAY_MIN_IMAGE_LONG_SIDE_PX, loginRefused, readImageSize } from "@ai-ec/core";
import { baseItemContentHash, hasPendingChange, listingStillSending, PRODUCT_MAX_PHOTOS, recordPhotoAdded } from "@ai-ec/db";
import { newPhotoPath, ownsPhotoPath, photoPathPrefix, photoType, type PhotoStorage, type PhotoUploadSlot } from "@ai-ec/lambda-shared";
import { baseRefusal } from "./base-refusal.js";
import { filledFromStart, isBasePhoto, type BaseItemPhotos, type BasePhotoAccess } from "./base-photo-reorder.js";
import { baseItemIdOf, baseListingIdOf, isEbayPublished, loadProduct, ProductEditError, productHome, sendToEbay, type ProductEditDeps } from "./product-edit.js";
import { countedUploadSlots } from "./photo-quota.js";
import { urlList } from "./product-photos.js";

export interface PhotoAddDeps extends ProductEditDeps {
  basePhotos: () => Promise<BasePhotoAccess | null>;
  storage: PhotoStorage;
  /** Puts a photo on eBay's picture servers; null when eBay is not connected. */
  uploadToEbay: (bytes: Uint8Array) => Promise<string | null>;
}

export interface PhotoAdd {
  /** The product's photos as the seller saw them. */
  seen: string[];
  path: string;
}

const CHANGED = "写真がほかの画面で先に変更されていたため、足しませんでした。もう一度足すと、いまの写真の最後に入ります。";
const TOO_MANY = `写真は${PRODUCT_MAX_PHOTOS}枚までです。いらない写真を外してから、もう一度お試しください。`;

/** One upload slot per photo. Files an earlier attempt left behind are cleared first. */
export async function productPhotoSlots(deps: Pick<PhotoAddDeps, "db" | "tenantId" | "storage">, productId: string, count: number): Promise<PhotoUploadSlot[]> {
  const product = await loadProduct(deps.db, deps.tenantId, productId);
  if (!productHome(product)) throw new ProductEditError("not_a_base_product", "この商品の写真は、ここでは変更できません。");
  if (!Number.isInteger(count) || count < 1 || product.images.length + count > PRODUCT_MAX_PHOTOS) throw new ProductEditError("invalid_edit", TOO_MANY);
  await deps.storage.removeFolder(photoPathPrefix(deps.tenantId, productId));
  const paths = Array.from({ length: count }, () => newPhotoPath(deps.tenantId, productId));
  return countedUploadSlots(deps, paths, (message) => new ProductEditError("invalid_edit", message));
}

export async function addProductPhoto(deps: PhotoAddDeps, productId: string, raw: unknown): Promise<{ images: string[]; ebay: "queued" | "not_listed" }> {
  const { db, tenantId } = deps;
  // Whose product it is comes first: another shop's number is "not found", whatever is asked.
  const product = await loadProduct(db, tenantId, productId);
  const body = (raw ?? {}) as Record<string, unknown>;
  const seen = urlList(body.seen);
  const path = body.path;
  if (!seen || typeof path !== "string" || !ownsPhotoPath(tenantId, productId, path)) {
    throw new ProductEditError("invalid_edit", "写真の指定が正しくありません。画面を読み込み直してから、もう一度お試しください。");
  }
  const home = productHome(product);
  if (!home) throw new ProductEditError("not_a_base_product", "この商品の写真は、ここでは変更できません。");
  if (JSON.stringify(product.images) !== JSON.stringify(seen)) throw new ProductEditError("photos_changed", CHANGED);
  if (seen.length >= PRODUCT_MAX_PHOTOS) throw new ProductEditError("invalid_edit", TOO_MANY);
  if (await listingStillSending(db, tenantId, productId)) {
    throw new ProductEditError("photos_changed", "この商品はまだ出品の途中です。「出品する」の画面で出品を終えてから、写真を足してください。");
  }

  const bytes = await deps.storage.download(path);
  if (!bytes) throw new ProductEditError("invalid_edit", "写真のアップロードが終わっていません。もう一度選び直してください。");
  const size = photoType(bytes) === "image/jpeg" ? readImageSize(bytes) : null;
  if (!size) throw new ProductEditError("invalid_edit", "写真を読み取れませんでした。別の写真を選んでください。");
  if (Math.max(size.width, size.height) < EBAY_MIN_IMAGE_LONG_SIDE_PX) {
    throw new ProductEditError(
      "invalid_edit",
      `写真が小さすぎます(${size.width}×${size.height})。eBay に載せるには、長い辺が${EBAY_MIN_IMAGE_LONG_SIDE_PX}ピクセル以上の写真が必要です。`,
    );
  }

  const itemId = home === "base" ? baseItemIdOf(product.sku) : await baseListingIdOf(db, tenantId, productId);
  // A product whose photos are BASE's own takes BASE's address; the others are served by eBay.
  const servedByBase = home === "base" || (itemId !== null && seen.length > 0 && seen.every(isBasePhoto));
  const base = itemId ? await readyBase(deps, product, home, itemId) : null;
  let photo: string | null = null;
  if (!servedByBase) {
    // First: a photo left on eBay's picture servers shows nowhere until a listing names it.
    photo = await deps.uploadToEbay(bytes);
    if (!photo) throw new ProductEditError("ebay_not_connected", "eBay が接続されていないため、写真を足せません。「BASE・eBayの接続」から eBay を接続してください。");
  }
  let onBase: BaseItemPhotos | null = null;
  if (base) {
    onBase = await addToBase(deps, base.access, itemId!, base.count, path);
    if (servedByBase) photo = onBase.slots[base.count]!;
  }
  const images = home === "base" ? (onBase!.slots.filter(Boolean) as string[]) : [...seen, photo!];
  const recorded = await recordPhotoAdded(db, {
    tenantId,
    productId,
    actor: deps.actor,
    seen,
    images,
    onBase: onBase !== null,
    ...(home === "base" ? { baseItem: onBase!.item } : {}),
  });
  await deps.storage.remove([path]).catch(() => undefined);
  if (!recorded) {
    if (home === "base") {
      throw new ProductEditError("photo_on_base", "写真は BASE に足しましたが、そのあいだに商品が変わっていました。数分後に BASE の内容が取り込まれると、この画面にも出ます。");
    }
    throw new ProductEditError("photos_changed", CHANGED);
  }
  if (!(await isEbayPublished(db, tenantId, productId))) return { images, ebay: "not_listed" };
  await sendToEbay(deps, productId, recorded.changeId);
  return { images, ebay: "queued" };
}

/** BASE's photos now, when a photo can safely go after them. */
async function readyBase(
  deps: PhotoAddDeps,
  product: Awaited<ReturnType<typeof loadProduct>>,
  home: "base" | "app",
  itemId: string,
): Promise<{ access: BasePhotoAccess; count: number }> {
  const access = await deps.basePhotos();
  if (!access) throw new ProductEditError("base_not_connected", "BASE が接続されていません。設定から BASE を接続してください。");
  if (await hasPendingChange(deps.db, deps.tenantId, product.id, "base")) {
    throw new ProductEditError("photos_changed", "ほかの変更を BASE に反映しているところです。少し待ってから、もう一度お試しください。");
  }
  const read = await access.read(itemId);
  if (!read) throw new ProductEditError("product_not_found", "BASE にこの商品が見つかりません(削除された可能性があります)。");
  const { count, gap } = filledFromStart(read.slots);
  if (gap) throw new ProductEditError("photos_changed", "BASE の写真の番号に空きがあるため、足せません。BASE の管理画面で写真を詰めてから、もう一度お試しください。");
  if (home === "base" && baseItemContentHash(read.item) !== product.contentHash) {
    throw new ProductEditError("photos_changed", "BASE 側で商品が先に変更されていたため、足しませんでした。数分後に BASE の内容が取り込まれてから、もう一度お試しください。");
  }
  if (home === "app" && count !== product.images.length) {
    throw new ProductEditError(
      "photos_changed",
      `BASE の写真(${count}枚)とこのサービスの写真(${product.images.length}枚)の枚数が違うため、足せません。BASE の写真をそろえてから、もう一度お試しください。`,
    );
  }
  return { access, count };
}

/** Adds the stored photo after BASE's `count` photos and returns BASE's photos with it. */
async function addToBase(deps: PhotoAddDeps, access: BasePhotoAccess, itemId: string, count: number, path: string): Promise<BaseItemPhotos> {
  const [url] = await deps.storage.signedReadUrls([path]);
  if (!url) throw new ProductEditError("invalid_edit", "写真のアップロードが終わっていません。もう一度選び直してください。");
  const has = (r: BaseItemPhotos | null): r is BaseItemPhotos => r !== null && filledFromStart(r.slots).count === count + 1;
  try {
    const answer = await access.addImage(itemId, count + 1, url);
    if (has(answer)) return answer;
  } catch (err) {
    // The answer may be what was lost, not the photo: BASE itself says which.
    const now = await access.read(itemId).catch(() => null);
    if (has(now)) return now;
    if ((err as Error).name === "BaseQuotaSpentError") throw err;
    throw new ProductEditError("photo_not_added", `BASE に写真を足せませんでした: ${baseRefusal(err)}`);
  }
  const now = await access.read(itemId).catch(() => null);
  if (has(now)) return now;
  throw new ProductEditError("photo_not_added", "BASE に写真が足されたことを確かめられませんでした。BASE の商品ページで写真を見てから、もう一度お試しください。");
}

/** Why eBay's picture servers did not take the photo, for the seller (no tokens or internals). */
export function ebayPhotoFailure(err: unknown): string {
  const msg = (err as Error)?.message ?? "";
  const status = /eBay API error (\d{3})/.exec(msg)?.[1] ?? "";
  if (loginRefused(msg) || status === "401" || status === "403") return "eBay との接続が切れています。「同期の状況」で eBay の「再接続」を押してください。";
  if (status === "400") return "eBay が写真を受け付けませんでした。別の写真にしてください。";
  return "eBay に写真を送れませんでした。少し待ってから、もう一度お試しください。";
}
