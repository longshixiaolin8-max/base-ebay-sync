import type { ProfitPreviewData } from "./ProfitPreview";

export interface TakeHome {
  netJpy: number;
  profitJpy: number;
}

/**
 * What a sale at this price leaves, between the prices the server worked out. Fees are a rate
 * plus fixed amounts, so take-home follows the price in a straight line (core's netAtPrice);
 * rounding makes it a few yen off, hence 約 on the screen. Null when it cannot be told.
 */
export function takeHomeAt(p: ProfitPreviewData | null, priceInput: string): TakeHome | null {
  if (!p?.ok) return null;
  const cents = Math.round(Number(priceInput) * 100);
  if (!Number.isFinite(cents) || cents <= 0) return null;
  const known = [p.atFloor, p.atTarget, ...(p.current ? [p.current] : []), ...(p.atDouble ? [p.atDouble] : [])];
  const exact = known.find((k) => k.priceUsdCents === cents);
  if (exact) return { netJpy: exact.netJpy, profitJpy: exact.profitJpy };
  const [a] = known;
  const b = known.find((k) => k.priceUsdCents !== a!.priceUsdCents);
  if (!a || !b) return null;
  const at = (from: number, to: number) => Math.round(from + ((to - from) * (cents - a.priceUsdCents)) / (b.priceUsdCents - a.priceUsdCents));
  return { netJpy: at(a.netJpy, b.netJpy), profitJpy: at(a.profitJpy, b.profitJpy) };
}
