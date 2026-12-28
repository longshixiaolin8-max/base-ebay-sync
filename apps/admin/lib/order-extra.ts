import { typedNumber } from "./typed-number";

/** What is typed when an order's status is changed: the costs that count in its profit. */
export interface OrderCostFields {
  shippingCostJpy: string;
  ebayFeeUsdCents: string;
  paymentFeeUsdCents: string;
  adSpendUsdCents: string;
  fxCostUsdCents: string;
  returnAmountUsdCents: string;
}

/** Each field's name on the screen, and whether it is typed in yen (whole) or in dollars (sent in cents). */
const FIELD: Record<keyof OrderCostFields, { label: string; unit: "yen" | "usd" }> = {
  returnAmountUsdCents: { label: "返金額", unit: "usd" },
  shippingCostJpy: { label: "かかった送料", unit: "yen" },
  ebayFeeUsdCents: { label: "eBay手数料", unit: "usd" },
  paymentFeeUsdCents: { label: "決済手数料", unit: "usd" },
  adSpendUsdCents: { label: "広告費", unit: "usd" },
  fxCostUsdCents: { label: "為替コスト", unit: "usd" },
};

/** Yen as typed: whole and not below 0; null for an empty box. */
export function typedYen(text: string): number | null | "invalid" {
  const n = typedNumber(text);
  return typeof n === "number" && !Number.isSafeInteger(n) ? "invalid" : n;
}

/**
 * The amounts to send with the status change. An amount that cannot be read stops it with the field's
 * name: it used to be left out without a word, and the profit stayed wrong.
 */
export function orderCosts(typed: OrderCostFields): { ok: true; costs: Partial<Record<keyof OrderCostFields, number>> } | { ok: false; message: string } {
  const costs: Partial<Record<keyof OrderCostFields, number>> = {};
  const unread: string[] = [];
  for (const key of Object.keys(FIELD) as Array<keyof OrderCostFields>) {
    const { label, unit } = FIELD[key];
    const n = unit === "yen" ? typedYen(typed[key]) : typedNumber(typed[key]);
    if (n === "invalid") unread.push(label);
    else if (n !== null) costs[key] = unit === "yen" ? n : Math.round(n * 100);
  }
  if (unread.length > 0) return { ok: false, message: `「${unread.join("」「")}」は、0以上の数字で入れてください(例: 1200)。まだ何も変えていません。` };
  return { ok: true, costs };
}
