import { typedNumber } from "./typed-number";

export type TypedDollars = { kind: "empty" } | { kind: "problem"; text: string } | { kind: "ok"; usdCents: number };

/** The most the server takes (MAX_PRICE_USD_CENTS in admin-api). */
const MAX_USD_CENTS = 100_000_000;

/** A dollar price as a seller types it ("$1,200", "２００ドル"). Never yen, nothing, a minus or a percentage. */
export function typedDollars(text: string): TypedDollars {
  // Yen in a box for dollars would be about 150 times the price meant.
  if (/[円¥￥]/.test(text)) return { kind: "problem", text: "円ではなく、ドルの値段を入れてください。" };
  const typed = typedNumber(text.replace(/\s*ドル\s*$/, ""));
  if (typed === null && text.trim() === "") return { kind: "empty" };
  const usdCents = typeof typed !== "number" || /[%％]/.test(text) ? 0 : Math.round(typed * 100);
  if (usdCents > MAX_USD_CENTS) return { kind: "problem", text: "値段が大きすぎます。桁を確かめてください。" };
  return usdCents > 0 ? { kind: "ok", usdCents } : { kind: "problem", text: "値段は、0より大きいドルの数字で入れてください（例: 149.99）。" };
}
