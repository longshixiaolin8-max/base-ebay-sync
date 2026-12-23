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
