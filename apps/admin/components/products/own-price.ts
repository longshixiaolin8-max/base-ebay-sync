import type { ProfitPreviewData } from "../drafts/ProfitPreview";
import type { PriceChanged } from "../../lib/ebay-page";
import { typedDollars } from "../../lib/typed-dollars";
import { needsMarginPrice } from "./price-advice";

/** What the seller typed as the dollar price of a live listing. */
export type OwnPrice = { kind: "empty" } | { kind: "problem"; text: string } | { kind: "ok"; usdCents: number; caution: string | null };

/** With price settings that cannot decide, any price would be held and eBay's would stay. */
export const canSetOwnPrice = (profit: ProfitPreviewData | null): boolean => profit !== null && (profit.ok || needsMarginPrice(profit));

/** The price eBay has now can be decided on as well, unless it is under the lowest profit. */
export const canKeepPrice = (profit: ProfitPreviewData | null, nowUsdCents: number): boolean => canSetOwnPrice(profit) && !(profit?.ok && nowUsdCents < profit.floorUsdCents);

/** eBay has another price than the one sent: the two to choose from, each only when it can be sent. */
export function changedPriceChoices(profit: ProfitPreviewData | null, changed: PriceChanged): { back: boolean; keep: boolean; note: string | null } {
  const back = canKeepPrice(profit, changed.sentUsdCents);
  const keep = canKeepPrice(profit, changed.ebayUsdCents);
  const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const low = [keep ? null : changed.ebayUsdCents, back ? null : changed.sentUsdCents].filter((c): c is number => c !== null).map(usd);
  if (!canSetOwnPrice(profit)) return { back, keep, note: "「価格設定」に足りないものがあるため、ここでは価格を決められません。" };
  return { back, keep, note: low.length > 0 ? `${low.join(" と ")} は、決めておいた最低の利益を下回るため選べません。` : null };
}

/** Two prices so far apart that one may be a slip of the finger. */
export const farApart = (a: number, b: number): boolean => a >= b * 2 || a * 2 <= b;

export function ownPrice(text: string, profit: ProfitPreviewData | null, nowUsdCents: number | null): OwnPrice {
  const typed = typedDollars(text);
  if (typed.kind !== "ok") return typed;
  const { usdCents } = typed;
  if (profit?.ok && usdCents < profit.floorUsdCents) {
    return { kind: "problem", text: `決めておいた最低の利益を下回るため、$${(profit.floorUsdCents / 100).toFixed(2)} より安くはできません。` };
  }
  if (usdCents === nowUsdCents) return { kind: "problem", text: "今の eBay の価格と同じです。" };
  const far = nowUsdCents !== null && farApart(usdCents, nowUsdCents);
  return { kind: "ok", usdCents, caution: far ? "今の価格と大きく違います。打ち間違いがないか、もう一度確かめてください。" : null };
}
