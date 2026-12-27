/** Orders sold with no purchase cost entered (decision 165): what a profit without it is, in words. */

/** Next to a total that holds such orders; null when there is none. */
export function costMissingNote(count: number | undefined): string | null {
  return count ? `仕入れ値が未入力の注文が${count.toLocaleString("ja-JP")}件あり、その分は仕入れを引いていません。` : null;
}

/** Next to the button that confirms the profit of the chosen orders. */
export function confirmWithoutCostNote(orders: Array<{ profit: { finalized: boolean; costMissing: boolean } }>): string | null {
  const missing = orders.filter((o) => !o.profit.finalized && o.profit.costMissing).length;
  if (missing === 0) return null;
  const which = orders.length === 1 ? "この注文" : `うち${missing}件`;
  return `${which}は仕入れ値が未入力です。確定すると、仕入れを引いていない金額で決まります。先に仕入れ値を入れてください(0円で手に入れたものは 0)。`;
}

/** Opens the order list on exactly these orders. */
export const COST_MISSING_ORDERS_HREF = "/orders?profitStatus=cost_missing";
