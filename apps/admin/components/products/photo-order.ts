/** Where a product's photos can be changed from (see admin-api product-photos.ts). */
export type PhotoEditPlace = "here" | "base" | "app_on_base" | "none";

export function photoEditPlace(product: { sku: string; sourceChannel: string }, baseListed: boolean): PhotoEditPlace {
  if (product.sourceChannel === "base" && product.sku.startsWith("base-")) return "base";
  if (product.sku.startsWith("app-")) return baseListed ? "app_on_base" : "here";
  return "none";
}

/** Moves the photo at `from` by `step` places (-1 earlier, +1 later). */
export function movePhoto(list: string[], from: number, step: -1 | 1): string[] {
  const to = from + step;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** Moves the photo at `from` to place `to`, the others keeping their order. */
export function movePhotoTo(list: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const target = Math.max(0, Math.min(list.length - 1, to));
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

/**
 * Where a photo being dragged belongs: after every other photo whose middle is above the finger
 * (`mids` are the photos' vertical middles, in their current order; `from` is the dragged one).
 */
export function dropIndex(mids: number[], from: number, y: number): number {
  return mids.filter((mid, i) => i !== from && mid < y).length;
}

/** How long a finger rests on a photo before it can be moved, and how far it may drift meanwhile. */
export const LONG_PRESS_MS = 350;
export const LONG_PRESS_SLOP_PX = 8;
