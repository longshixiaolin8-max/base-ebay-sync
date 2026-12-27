import type { PhotoEditPlace } from "./photo-order";

/** Photos one product may have (the server's PRODUCT_MAX_PHOTOS). */
export const PRODUCT_MAX_PHOTOS = 20;

/** Why the chosen photos cannot be added, or null. */
export function photoAddProblem(have: number, chosen: number): string | null {
  const room = PRODUCT_MAX_PHOTOS - have;
  if (chosen <= room) return null;
  return room <= 0
    ? `写真は${PRODUCT_MAX_PHOTOS}枚までです。いらない写真を外してから足してください。`
    : `写真は${PRODUCT_MAX_PHOTOS}枚までです。あと${room}枚足せます(${chosen}枚選ばれています)。`;
}

/** Where the photos go out to, in the seller's words; null when they are only kept here. */
export function photoAddSites(place: PhotoEditPlace, ebayPublished: boolean): string | null {
  const base = place === "base" || place === "app_on_base";
  if (base && ebayPublished) return "BASE と eBay";
  return base ? "BASE" : ebayPublished ? "eBay" : null;
}

/** What the seller is told at the end: how many went in, and what stopped the rest. */
export function photoAddEnd(added: number, chosen: number, ebayQueued: boolean, problem: string | null): { text: string; ok: boolean } {
  const ebay = added > 0 && ebayQueued ? "eBay にも送りました(反映まで数分かかります)。" : "";
  if (!problem) return { text: `写真を${added}枚足しました。${ebay}`, ok: true };
  if (added === 0) return { text: problem, ok: false };
  return { text: `${chosen}枚のうち${added}枚を足したところで止まりました。${ebay}${problem}`, ok: false };
}
