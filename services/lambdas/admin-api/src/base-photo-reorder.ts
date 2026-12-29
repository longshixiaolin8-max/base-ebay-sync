/**
 * V2 写真の並べ替え・削除 on BASE (migration 0042). BASE numbers a product's photos 1-20, does not
 * move later photos up when one is deleted (items/delete_image), and its documentation does not
 * say whether items/add_image replaces a photo already in a number. So the new order is made
 * without ever adding into a taken number:
 *
 * 1. copy: the photos that go back in are copied to private storage first (BASE may stop
 *    serving a photo it deleted), one at a time.
 * 2. delete: from the last photo down to the photos at the front that already sit right.
 * 3. add: the copies, in the new order, each into the first empty number.
 *
 * Every step starts from BASE's photos as BASE reports them, so a reorder cut short (a closed
 * tab, a BASE error, the request's call allowance) resumes exactly where BASE is, and a step
 * whose answer was lost is never done twice. If BASE's photos turn out different from what the
 * reorder expects (changed on BASE meanwhile), it stops and says so; nothing is guessed.
 * While it runs, the change's BASE target is pending: the BASE import leaves the product alone.
 */
import {
  activeBasePhotoReorder,
  baseItemContentHash,
  finishBasePhotoReorder,
  getProductChange,
  recordPhotoCopy,
  settleChangeTarget,
  startBasePhotoReorder,
  updatePhotoReorder,
  type BasePhotoReorder,
} from "@ai-ec/db";
import type { ExternalProduct } from "@ai-ec/core";
import { photoCopyPath, photoType, type PhotoCopies } from "@ai-ec/lambda-shared";
import { baseRefusal } from "./base-refusal.js";
import { isEbayPublished, loadProduct, ProductEditError, productHome, sendToEbay, type ProductEditDeps } from "./product-edit.js";

export interface BaseItemPhotos {
  item: ExternalProduct;
  /** Photo number i + 1 at place i; null when empty. */
  slots: Array<string | null>;
}

/** BASE's photo calls for the tenant's shop, already authorized. */
export interface BasePhotoAccess {
  read(itemId: string): Promise<BaseItemPhotos | null>;
  deleteImage(itemId: string, imageNo: number): Promise<BaseItemPhotos>;
  addImage(itemId: string, imageNo: number, url: string): Promise<BaseItemPhotos>;
}

export interface PhotoReorderDeps extends ProductEditDeps {
  basePhotos: () => Promise<BasePhotoAccess | null>;
  copies: PhotoCopies;
  /** Downloads one of BASE's photos. */
  fetchPhoto: (url: string) => Promise<Uint8Array>;
  /** Whether this request may still make `n` outside calls. */
  canCall: (n: number) => boolean;
}

export type ReorderProgress = { done: number; total: number };

export type BaseReorderOutcome =
  | { status: "running"; progress: ReorderProgress }
  | { status: "error"; message: string; progress: ReorderProgress }
  | { status: "conflict"; message: string }
  | { status: "done"; ebay: "queued" | "not_listed" };

type Job = Pick<BasePhotoReorder, "beforeImages" | "photoOrder" | "keep" | "copies" | "phase">;

export type ReorderStep =
  | { kind: "copy"; photo: string; index: number }
  | { kind: "phase"; phase: "delete" | "add" }
  | { kind: "delete"; imageNo: number }
  | { kind: "add"; imageNo: number; copy: string }
  | { kind: "done"; images: string[] }
  | { kind: "conflict" };

/** How many photo numbers from 1 are filled, and whether any photo sits after an empty number. */
export function filledFromStart(slots: Array<string | null>): { count: number; gap: boolean } {
  let count = 0;
  while (count < slots.length && slots[count]) count += 1;
  return { count, gap: slots.slice(count).some(Boolean) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The one thing to do next, from the reorder and BASE's photos as they are now. */
export function nextReorderStep(job: Job, slots: Array<string | null>): ReorderStep {
  const { count, gap } = filledFromStart(slots);
  const before = job.beforeImages;
  const wanted = job.photoOrder.length;
  if (gap) return { kind: "conflict" };
  // The photos at the front stay as they are through every phase.
  if (!same(slots.slice(0, job.keep), before.slice(0, job.keep))) return { kind: "conflict" };
  switch (job.phase) {
    case "copy": {
      if (!same(slots.slice(0, count), before)) return { kind: "conflict" };
      const index = job.copies.length;
      if (index < wanted - job.keep) return { kind: "copy", photo: before[job.photoOrder[job.keep + index]!]!, index };
      return { kind: "phase", phase: "delete" };
    }
    case "delete":
      // Not yet deleted photos are still the ones it started with.
      if (!same(slots.slice(0, count), before.slice(0, count))) return { kind: "conflict" };
      if (count > job.keep) return { kind: "delete", imageNo: count };
      return { kind: "phase", phase: "add" };
    case "add":
      if (count < wanted) return { kind: "add", imageNo: count + 1, copy: job.copies[count - job.keep]! };
      if (count === wanted) return { kind: "done", images: slots.slice(0, wanted) as string[] };
      return { kind: "conflict" };
    default:
      return { kind: "conflict" };
  }
}

/** Steps done and steps in all: copies, deletions, additions. */
export function reorderProgress(job: Job, slots: Array<string | null>): ReorderProgress {
  const n = job.beforeImages.length;
  const toAdd = job.photoOrder.length - job.keep;
  const toDelete = n - job.keep;
  const { count } = filledFromStart(slots);
  const total = toAdd + toDelete + toAdd;
  let done = Math.min(job.copies.length, toAdd);
  if (job.phase === "delete") done += Math.max(0, n - count);
  if (job.phase === "add" || job.phase === "done") done += toDelete + Math.max(0, count - job.keep);
  return { done: Math.min(done, total), total };
}

export const BASE_PHOTOS_CHANGED_MESSAGE =
  "BASE 側で写真が先に変わっていたため、並べ替えを止めました。BASE の商品ページで写真を確かめてから、もう一度お試しください。";
const BASE_GAP_MESSAGE = "BASE の写真の番号に空きがあるため、並べ替えられません。BASE の管理画面で写真を詰めてから、もう一度お試しください。";

/** True for a photo BASE serves (its own copy, not this service's or eBay's). */
export function isBasePhoto(url: string): boolean {
  try {
    return new URL(url).hostname === "base-ec2.akamaized.net";
  } catch {
    return false;
  }
}

/**
 * Starts reordering a product's BASE photos (a BASE product, or one of this service's own that
 * is also on BASE), then goes as far as this request allows.
 */
export async function startBaseReorder(
  deps: PhotoReorderDeps,
  product: Awaited<ReturnType<typeof loadProduct>>,
  home: "base" | "app",
  itemId: string,
  seen: string[],
  next: string[],
): Promise<{ changeId: string; base: BaseReorderOutcome }> {
  const { db, tenantId } = deps;
  const base = await deps.basePhotos();
  if (!base) throw new ProductEditError("base_not_connected", "BASE が接続されていません。設定から BASE を接続してください。");
  const read = await base.read(itemId);
  if (!read) throw new ProductEditError("product_not_found", "BASE にこの商品が見つかりません(削除された可能性があります)。");
  const { count, gap } = filledFromStart(read.slots);
  if (gap) throw new ProductEditError("photos_changed", BASE_GAP_MESSAGE);
  const baseImages = read.slots.slice(0, count) as string[];
  if (home === "base" && (!same(baseImages, seen) || baseItemContentHash(read.item) !== product.contentHash)) {
    throw new ProductEditError(
      "photos_changed",
      "BASE 側で商品が先に変更されていたため、並べ替えませんでした。数分後に BASE の内容が取り込まれてから、もう一度お試しください。",
    );
  }
  if (home === "app" && baseImages.length !== seen.length) {
    throw new ProductEditError(
      "photos_changed",
      `BASE の写真(${baseImages.length}枚)とこのサービスの写真(${seen.length}枚)の枚数が違うため、並べ替えられません。BASE の写真をそろえてから、もう一度お試しください。`,
    );
  }
  const started = await startBasePhotoReorder(db, { tenantId, productId: product.id, actor: deps.actor, seen, next, baseItemId: itemId, baseImages });
  if (!started.ok) {
    if (started.reason === "busy") throw new ProductEditError("photos_changed", "ほかの変更を BASE に反映しているところです。少し待ってから、もう一度お試しください。");
    if (started.reason === "not_found") throw new ProductEditError("product_not_found", "商品が見つかりません。");
    throw new ProductEditError("photos_changed", "写真がほかの画面で先に変更されていました。画面を読み込み直してから、もう一度お試しください。");
  }
  return { changeId: started.changeId, base: await advanceBaseReorder(deps, product.id, read) };
}

/**
 * Carries a reorder on as far as this request allows. `read` is BASE's item when the caller
 * has just read it. Returns "running" when there is more to do (the screen calls again).
 */
export async function advanceBaseReorder(deps: PhotoReorderDeps, productId: string, read?: BaseItemPhotos): Promise<BaseReorderOutcome> {
  const { db, tenantId } = deps;
  const job = await activeBasePhotoReorder(db, tenantId, productId);
  if (!job) throw new ProductEditError("change_not_found", "途中の写真の並べ替えはありません。");
  const state: Job = { ...job, copies: [...job.copies] };
  let slots: Array<string | null> = read?.slots ?? [];
  try {
    const base = await deps.basePhotos();
    if (!base) throw new Error("BASE が接続されていません。");
    let item = read?.item;
    if (!read) {
      if (!deps.canCall(1)) return { status: "running", progress: reorderProgress(state, slots) };
      const fresh = await base.read(job.baseItemId);
      if (!fresh) return stopAsConflict(deps, job, "BASE にこの商品が見つかりません(削除された可能性があります)。");
      slots = fresh.slots;
      item = fresh.item;
    }
    for (;;) {
      const step = nextReorderStep(state, slots);
      if (step.kind === "conflict") return stopAsConflict(deps, { ...job, copies: state.copies, phase: state.phase }, BASE_PHOTOS_CHANGED_MESSAGE);
      if (step.kind === "phase") {
        await updatePhotoReorder(db, tenantId, job.changeId, { phase: step.phase });
        state.phase = step.phase;
        continue;
      }
      if (step.kind === "done") return finish(deps, { ...job, copies: state.copies }, step.images, item!);
      // Outside calls per step (one spare): copy = download, bucket check, upload; add = link, add_image.
      if (!deps.canCall(step.kind === "copy" ? 4 : step.kind === "add" ? 3 : 2)) {
        await updatePhotoReorder(db, tenantId, job.changeId, { lastError: null });
        return { status: "running", progress: reorderProgress(state, slots) };
      }
      if (step.kind === "copy") {
        const bytes = await deps.fetchPhoto(step.photo);
        const type = photoType(bytes);
        if (!type) throw new Error(`${job.photoOrder[job.keep + step.index]! + 1}枚目の写真の形式を読み取れませんでした。`);
        const path = photoCopyPath(tenantId, job.changeId, step.index, type);
        await deps.copies.put(path, bytes, type);
        await recordPhotoCopy(db, tenantId, job.changeId, path);
        state.copies.push(path);
      } else if (step.kind === "delete") {
        ({ slots, item } = await base.deleteImage(job.baseItemId, step.imageNo));
      } else {
        const url = await deps.copies.link(step.copy);
        if (!url) throw new Error("写真の控えが見つかりません。");
        ({ slots, item } = await base.addImage(job.baseItemId, step.imageNo, url));
      }
    }
  } catch (err) {
    // Not a conflict: BASE or the storage did not answer. Nothing is lost; the next call resumes.
    const message = `BASE の写真の入れ替えが途中で止まりました: ${baseRefusal(err)}`;
    await updatePhotoReorder(db, tenantId, job.changeId, { lastError: message });
    return { status: "error", message, progress: reorderProgress(state, slots) };
  }
}

async function stopAsConflict(deps: PhotoReorderDeps, job: BasePhotoReorder, message: string): Promise<BaseReorderOutcome> {
  await settleChangeTarget(deps.db, deps.tenantId, job.changeId, "base", "conflict", message);
  await updatePhotoReorder(deps.db, deps.tenantId, job.changeId, { phase: "failed", lastError: message });
  // Before anything was deleted the copies are not needed; after, they are kept.
  if (job.phase === "copy") await deps.copies.removeAll(job.copies).catch(() => undefined);
  return { status: "conflict", message };
}

async function finish(deps: PhotoReorderDeps, job: BasePhotoReorder, baseImages: string[], item: ExternalProduct): Promise<BaseReorderOutcome> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, job.productId);
  const home = productHome(product);
  if (home === "base") {
    // When BASE's text changed meanwhile, the BASE import takes the whole item in instead.
    await finishBasePhotoReorder(db, { tenantId, productId: product.id, home: "base", images: baseImages, baseItem: item });
  } else {
    const change = await getProductChange(db, tenantId, job.changeId);
    const seen = ((change?.fields as Record<string, { before: unknown }> | undefined)?.images?.before as string[] | undefined) ?? product.images;
    // Photos this service holds keep their own copies; photos that were BASE's take BASE's new ones.
    const images = seen.every(isBasePhoto) ? baseImages : job.photoOrder.map((i) => seen[i]!);
    if (same(product.images, seen)) await finishBasePhotoReorder(db, { tenantId, productId: product.id, home: "app", images });
  }
  await settleChangeTarget(db, tenantId, job.changeId, "base", "applied");
  await updatePhotoReorder(db, tenantId, job.changeId, { phase: "done", lastError: null });
  await deps.copies.removeAll(job.copies).catch(() => undefined);
  if (await isEbayPublished(db, tenantId, product.id)) {
    await sendToEbay(deps, product.id, job.changeId);
    return { status: "done", ebay: "queued" };
  }
  return { status: "done", ebay: "not_listed" };
}
