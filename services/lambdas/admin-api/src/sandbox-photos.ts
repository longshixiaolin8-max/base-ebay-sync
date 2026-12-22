import { isEbaySandboxImage } from "@ai-ec/db";

/**
 * What moving a product's photos off eBay's Sandbox needs. Injected, so the rule is tested
 * without BASE or a database.
 */
export interface SandboxPhotoDeps {
  /** Whether this service itself is on eBay's Sandbox (then Sandbox photos are right). */
  ebaySandbox(): Promise<boolean>;
  product(): Promise<{ sku: string; images: string[] } | null>;
  /** The product's BASE item id, when it is listed on BASE. */
  baseItemId(): Promise<string | null>;
  /** The BASE item's photos, in order (read only); null when BASE is not connected. */
  baseImages(itemId: string): Promise<string[] | null>;
  /** Swaps the product onto `next`, only if it still has `expected`. */
  replace(expected: string[], next: string[]): Promise<boolean>;
}

export type SandboxPhotoOutcome = { kind: "none" } | { kind: "replaced"; count: number } | { kind: "blocked"; message: string };

const ONLY_ON_SANDBOX = "この商品の写真は eBay のテスト環境(Sandbox)にしかないため、本物の eBay には出せません。";

/**
 * Before one of this service's products goes to the real eBay: if its photos live only on
 * eBay's Sandbox picture server (uploaded while this service was on the Sandbox), use BASE's
 * copies of the same photos instead -- BASE copied each photo when the item was listed there.
 * Only BASE is read; nothing is written to BASE. When there is no usable copy, says so and the
 * listing is not sent.
 */
export async function movePhotosOffEbaySandbox(deps: SandboxPhotoDeps): Promise<SandboxPhotoOutcome> {
  const product = await deps.product();
  if (!product || !product.sku.startsWith("app-") || !product.images.some(isEbaySandboxImage)) return { kind: "none" };
  if (await deps.ebaySandbox()) return { kind: "none" };

  const itemId = await deps.baseItemId();
  if (!itemId) {
    return { kind: "blocked", message: `${ONLY_ON_SANDBOX}BASE にも出ていないので写真の控えがありません。写真を付けて、新しく出品し直してください。` };
  }
  const baseImages = await deps.baseImages(itemId);
  if (!baseImages) {
    return { kind: "blocked", message: `${ONLY_ON_SANDBOX}BASE の写真を使うので、先に BASE をつないでください。` };
  }
  if (baseImages.length !== product.images.length || baseImages.some(isEbaySandboxImage)) {
    return {
      kind: "blocked",
      message:
        `${ONLY_ON_SANDBOX}BASE の写真(${baseImages.length}枚)がこの商品の写真(${product.images.length}枚)と合わないため、` +
        "自動では入れ替えられませんでした。BASE の写真を確かめてください。",
    };
  }
  if (!(await deps.replace(product.images, baseImages))) {
    return { kind: "blocked", message: "写真を入れ替えている間に商品が変わりました。もう一度お試しください。" };
  }
  return { kind: "replaced", count: baseImages.length };
}
