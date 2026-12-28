import type { OrderRow } from "../components/orders/types";

type Costs = Pick<OrderRow, "status" | "quantity" | "costJpy" | "shippingCostJpy" | "ebayFeeUsdCents" | "paymentFeeUsdCents" | "adSpendUsdCents" | "fxCostUsdCents" | "returnAmountUsdCents"> & {
  profit: Pick<OrderRow["profit"], "costMissing" | "priceMissing">;
};

/** What was taken from the sale to get the profit shown, as far as anybody entered it. */
export function orderDeductions(o: Costs, usdPerJpy: number | null): string[] {
  if (o.status === "CANCELLED" || o.profit.priceMissing) return [];
  const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
  const usd = (cents: number) => Math.round(cents / 100 / usdPerJpy!);
  const out: string[] = [];
  if (o.profit.costMissing) out.push("仕入れを引く前");
  else if (o.costJpy != null) out.push(`仕入れ値 ${yen(o.costJpy * o.quantity)}`);
  if (usdPerJpy && (o.ebayFeeUsdCents != null || o.paymentFeeUsdCents != null)) out.push(`手数料 ${yen(usd((o.ebayFeeUsdCents ?? 0) + (o.paymentFeeUsdCents ?? 0)))}`);
  if (o.shippingCostJpy != null) out.push(`送料 ${yen(o.shippingCostJpy)}`);
  if (usdPerJpy && (o.returnAmountUsdCents ?? 0) > 0) out.push(`返金 ${yen(usd(o.returnAmountUsdCents!))}`);
  const others = (o.adSpendUsdCents ?? 0) + (o.fxCostUsdCents ?? 0);
  if (usdPerJpy && others > 0) out.push(`ほか ${yen(usd(others))}`);
  return out;
}
