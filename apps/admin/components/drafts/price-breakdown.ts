import type { ProfitPreviewData } from "./ProfitPreview";
import { takeHomeAt } from "./take-home";

export interface BreakdownRow {
  label: string;
  /** Yen; negative for what is taken off. */
  jpy: number;
}
export interface PriceBreakdown {
  rows: BreakdownRow[];
  netJpy: number;
  /** What a sale on BASE leaves, where the price is worked out from that. */
  baseNetJpy: number | null;
  /** The BASE fees were never entered, so they count as 0 yen and the eBay price is higher. */
  baseFeesMissing: boolean;
  /** The duty paid in advance on a sale to the United States was never stated, so it is not in the price. */
  usDutyMissing: boolean;
  jpyPerUsd: number;
}

/**
 * Where the money of one sale at this price goes. The rows add up to the take-home exactly: the
 * exchange loss and shipping come from the server's rates, and eBay's fees are what is left over.
 */
export function priceBreakdown(p: ProfitPreviewData | null, priceInput: string): PriceBreakdown | null {
  const left = takeHomeAt(p, priceInput);
  if (!p?.ok || !p.rates || !left) return null;
  const usd = Math.round(Number(priceInput) * 100) / 100;
  const { usDutyBps, jpyPerUsd, payoutJpyPerUsd, shippingJpy } = p.rates;
  // eBay's fees and the exchange loss are taken on the price and the buyer's shipping together.
  const total = usd + (p.rates.buyerShippingUsdCents ?? 0) / 100;
  const price = Math.round(usd * jpyPerUsd);
  const paid = Math.round(total * jpyPerUsd);
  const exchange = paid - Math.round(total * payoutJpyPerUsd);
  const duty = Math.round((total * payoutJpyPerUsd * (usDutyBps ?? 0)) / 10_000);
  const fees = paid - exchange - shippingJpy - duty - left.netJpy;
  const fromBase = p.costBasis === "base_price";
  return {
    rows: [
      { label: "買い手が払う値段", jpy: price },
      ...(paid > price ? [{ label: "買い手が払う送料", jpy: paid - price }] : []),
      { label: "eBay の手数料", jpy: -fees },
      { label: "海外送料", jpy: -shippingJpy },
      ...(duty > 0 ? [{ label: "アメリカの関税", jpy: -duty }] : []),
      ...(exchange > 0 ? [{ label: "ドルを円に替える費用", jpy: -exchange }] : []),
    ],
    netJpy: left.netJpy,
    baseNetJpy: fromBase ? (p.basisJpy ?? null) : null,
    baseFeesMissing: fromBase && (p.baseSale?.reasons?.includes("base_fees_unknown") ?? false),
    usDutyMissing: usDutyBps === null || usDutyBps === undefined,
    jpyPerUsd,
  };
}
