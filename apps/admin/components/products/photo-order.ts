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

/** How far a reorder of the BASE photos got, as the server reports it. */
export type BaseReorderOutcome =
  | { status: "running"; progress: { done: number; total: number } }
  | { status: "error"; message: string; progress: { done: number; total: number } }
  | { status: "conflict"; message: string }
  | { status: "done"; ebay: "queued" | "not_listed" };

/** What the seller is told when a reorder of the BASE photos ends (done or stopped). */
export function baseReorderEndMessage(outcome: BaseReorderOutcome): { text: string; ok: boolean } {
  switch (outcome.status) {
    case "done":
      return {
        text: outcome.ebay === "queued" ? "BASE の写真を新しい並びにしました。eBay にも送りました(反映まで数分かかります)。" : "BASE の写真を新しい並びにしました。",
        ok: true,
      };
    case "conflict":
      return { text: outcome.message, ok: false };
    case "error":
      return { text: `${outcome.message} 「続ける」で、止まったところから再開できます。`, ok: false };
    default:
      return { text: "BASE の写真を入れ替えています。", ok: true };
  }
}

/** "3 / 7" style progress, as a whole percent for the bar. */
export function progressPercent(progress: { done: number; total: number }): number {
  if (progress.total <= 0) return 0;
  return Math.min(100, Math.round((progress.done / progress.total) * 100));
}
