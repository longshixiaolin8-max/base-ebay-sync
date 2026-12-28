/** What the order's "put the stock back" box says (see services/lambdas/admin-api/src/order-restock.ts). */
export interface OrderRestockState {
  eligible: boolean;
  reason?: string;
  note?: string;
  quantity: number;
  stock: number | null;
  restocked?: { at: string; before: number; after: number; costTakenOffJpy?: number };
  declinedAt?: string;
}

export const RESTOCK_STATUSES = ["CANCELLED", "RETURNED", "REFUNDED"] as const;

export function showsRestockBox(status: string): boolean {
  return (RESTOCK_STATUSES as readonly string[]).includes(status);
}

/** The line above the button: why it is there and what it will do, with the exact numbers. */
export function restockPrompt(state: OrderRestockState, status: string): string {
  const why = status === "CANCELLED" ? "この注文はキャンセルされました。" : "この注文の商品は返品されました。";
  const now = state.stock ?? 0;
  return (
    `${why}売れたときに在庫を ${state.quantity} 個減らしたままです。` +
    `商品が手元にあるなら、在庫を ${now} 個 → ${now + state.quantity} 個 に戻して、BASE と eBay でまた売れるようにできます。` +
    (status === "CANCELLED" ? "" : "戻すと、仕入れ値はこの注文から引かず、次に売れた注文から引きます。")
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function restockDeclinedText(at: string): string {
  return `${when(at)} に、在庫に戻さないと決めました。あとから戻すこともできます。`;
}

export function restockDoneText(restocked: NonNullable<OrderRestockState["restocked"]>): string {
  return `${when(restocked.at)} に在庫を戻しました(${restocked.before} 個 → ${restocked.after} 個)。${costText(restocked.costTakenOffJpy)}`;
}

/** Said only when a cost was really taken off the returned order. */
function costText(jpy: number | undefined): string {
  return jpy ? `仕入れ値(1点 ¥${jpy.toLocaleString("ja-JP")})は、この注文の利益から引くのをやめました。次に売れた注文から引きます。` : "";
}

/** After a press: what happened on each site. */
export function restockResultText(result: { before: number; after: number; costTakenOffJpy?: number; base?: { status: string; message?: string }; ebay?: { status: string } }): string {
  if (result.base?.status === "failed") return `BASE に反映できなかったため、在庫は変えていません。${result.base.message ?? ""} 少し待ってからもう一度押してください。`;
  const ebay = result.ebay?.status === "queued" ? "eBay にも続けて反映します(結果は商品ページの履歴に出ます)。" : "";
  return `在庫を ${result.before} 個 → ${result.after} 個 に戻しました。${ebay}${costText(result.costTakenOffJpy)}`;
}
