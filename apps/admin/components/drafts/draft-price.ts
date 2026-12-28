import { typedDollars, type TypedDollars } from "../../lib/typed-dollars";
import { farApart } from "../products/own-price";
import type { ProfitPreviewData } from "./ProfitPreview";

export type DraftPrice = Exclude<TypedDollars, { kind: "ok" }> | { kind: "ok"; usdCents: number; plain: string; caution: string | null };

/**
 * What is typed as the eBay price of a draft. A price under the lowest profit is allowed here: it
 * is raised when sent, and the screen says so. `before` is the price the box opened with.
 */
export function draftPrice(text: string, before: string, profit: ProfitPreviewData | null): DraftPrice {
  const typed = typedDollars(text);
  if (typed.kind !== "ok") return typed;
  const { usdCents } = typed;
  const start = typedDollars(before);
  const [name, usual] = profit?.ok ? ["おすすめの価格", profit.targetUsdCents] : ["前の値段", start.kind === "ok" ? start.usdCents : null];
  const caution = usual !== null && farApart(usdCents, usual as number) ? `${name}と大きく違います。打ち間違いがないか、もう一度確かめてください。` : null;
  return { kind: "ok", usdCents, plain: (usdCents / 100).toFixed(2), caution };
}

/** Why what is typed cannot be saved or sent, or null. A box that opened empty may stay empty. */
export function draftPriceStop(text: string, before: string): string | null {
  const typed = typedDollars(text);
  if (typed.kind === "problem") return typed.text;
  return typed.kind === "empty" && before !== "" ? "eBay で売る値段を入れてください。" : null;
}
