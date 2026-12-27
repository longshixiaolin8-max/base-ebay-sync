/**
 * V2 9章: what one sale on BASE leaves, as the admin API's profit-preview returns it
 * (`baseSale`). Only the merchant's own numbers are used there; this turns it into the lines
 * the product page shows. Pure so it is unit-tested.
 */

export type BaseSale =
  | { ok: true; priceJpy: number; costJpy: number; feesJpy: number; shippingJpy: number; profitJpy: number; marginBps: number }
  | { ok: false; reasons: string[]; messages: string[] };

export interface BaseSaleView {
  /** The headline, e.g. "BASEで1個売れると 利益 ¥3,513（35.8%）". */
  headline: string;
  /** The breakdown, or what is missing. */
  detail: string;
  loss: boolean;
  /** Where the missing value is entered, when one is missing. */
  fixHref: string | null;
}

const yen = (n: number) => `${n < 0 ? "-" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;

export function baseSaleView(s: BaseSale | undefined | null): BaseSaleView | null {
  if (!s) return null; // an API that predates the field
  if (!s.ok) {
    const settings = s.reasons.some((r) => r === "profit_policy_missing" || r === "base_fees_unknown" || r === "domestic_shipping_unknown");
    return {
      headline: "BASEで売れたときの利益はまだ出せません",
      detail: `${s.messages.join("、")}。`,
      loss: false,
      // A missing 仕入れ値 is entered right here on the product page.
      fixHref: settings ? "/billing/?tab=pricing" : null,
    };
  }
  const pct = (s.marginBps / 100).toFixed(1);
  return {
    headline: `BASEで1個売れると 利益 ${yen(s.profitJpy)}（${pct}%）`,
    detail: `価格 ${yen(s.priceJpy)} − 仕入れ値 ${yen(s.costJpy)} − BASE手数料 ${yen(s.feesJpy)} − 国内送料 ${yen(s.shippingJpy)}`,
    loss: s.profitJpy < 0,
    fixHref: null,
  };
}
