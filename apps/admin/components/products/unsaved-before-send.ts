import type { KeptEdit } from "./kept-edit";

/**
 * What was typed on the product page and not saved, in words, or null. eBay gets what is saved:
 * going on would list the old text or price while the new one stands on the screen.
 */
export function unsavedBeforeSend(edit: Pick<KeptEdit, "text" | "stock">, costs: boolean): string | null {
  const where = [...(Object.keys(edit.text).length > 0 || edit.stock !== null ? ["「商品を編集」"] : []), ...(costs ? ["「仕入れ値と送料」"] : [])];
  return where.length > 0 ? `${where.join("と")}に、まだ保存していない内容があります。保存するか元に戻してから、もう一度押してください。まだ eBay に出していません。` : null;
}
