/** A sale that arrived after the stock had already reached 0: the same item, two buyers. */

/**
 * What the merchant should do. eBay counts a seller cancellation "because it was out of stock,
 * or because they sold it to someone else" as a transaction defect (Seller standards policy,
 * https://www.ebay.com/help/policies/selling-policies/seller-performance-policy?id=4347,
 * checked 2026-12-22), so when only one of the two orders can be filled, the BASE order is the
 * one to cancel. BASE's own rules on seller cancellations were not checked here.
 */
export const DOUBLE_SALE_STEPS = [
  "BASE と eBay の両方の管理画面で、この商品の注文を確かめてください。",
  "在庫をもう1つ用意できるなら、両方とも発送できます。",
  "用意できないときは、BASE の注文を取り消して返金し、購入者にお詫びの連絡をしてください。eBay の注文を在庫切れで取り消すと、eBay の「取引の不備」として数えられ、eBay での評価に響きます(eBay の決まり)。",
  "足りない注文がなくなるか、どの注文も発送済みになると、「同期エラー」のお知らせは自動で消えます(BASE と eBay での取り消しと発送は、15分ごとに確かめています)。残ったときは、そこで「解決済み」にしてください。",
] as const;
