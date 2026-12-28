import { AUTO_PUBLISH_HOLD_LABELS } from "@ai-ec/core/auto-publish";

/** PRICE_HOLD_LABELS of packages/core/src/profit-guard.ts, which a page cannot import; the test compares them. */
const PRICE_HOLD: Record<string, string> = {
  profit_policy_missing: "利益設定(eBay手数料・為替手数料・何をもとに利益を出すか)が未設定です",
  fx_unavailable: "最新の為替レートを取得できませんでした",
  cost_unknown: "仕入れ値が未入力です",
  shipping_unknown: "海外送料が未入力です",
  base_net_not_positive: "BASEの手数料・送料を引くと手取りが0円以下です",
  price_out_of_range: "価格を計算できませんでした(入力値の範囲外)",
};

const HOLD_REASON: Record<string, string> = {
  ...AUTO_PUBLISH_HOLD_LABELS,
  ...PRICE_HOLD,
  daily_cap_reached: "1日の自動出品数の上限に達しました",
  hidden_on_base: "BASE で非公開の商品です",
  plan_limit_reached: "ご利用のプランの上限に達しました",
};

/** Why a product was not put on eBay by itself; null for a reason there are no words for yet. */
export function holdReasonText(reason: string): string | null {
  return Object.hasOwn(HOLD_REASON, reason) ? HOLD_REASON[reason]! : null;
}
