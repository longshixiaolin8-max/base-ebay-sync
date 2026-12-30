import type { BillingDetails } from "@/components/settings/types";
import { formatStripeAmount } from "./format";

type Subscription = NonNullable<BillingDetails["subscription"]>;
type Priced = Pick<Subscription, "priceAmount" | "priceCurrency" | "priceInterval" | "discount">;

const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });

function money(amount: number, currency: string, interval: string | null): string {
  const formatted = formatStripeAmount(amount, currency);
  return interval ? `${formatted} / ${interval === "month" ? "月" : interval === "year" ? "年" : interval}` : formatted;
}

/** Nothing is charged, now or later. */
export const freeForGood = (s: Priced): boolean => s.discount?.priceAmount === 0 && s.discount.until === null;

/** The price that is really charged, and under it what the plan costs without the discount. */
export function priceShown(s: Priced): { price: string; note: string | null } | null {
  if (s.priceAmount === null || !s.priceCurrency) return null;
  const full = money(s.priceAmount, s.priceCurrency, s.priceInterval);
  if (!s.discount) return { price: full, note: null };
  if (s.discount.priceAmount === null) return { price: full, note: "割引の前の金額です。この契約には割引が付いていて、請求のときに引かれます。" };
  return {
    price: money(s.discount.priceAmount, s.priceCurrency, s.priceInterval),
    note: s.discount.until ? `割引後の金額です。割引は${day(s.discount.until)}までで、そのあとは${full}です。` : `割引後の金額です（割引の前は${full}）。`,
  };
}

/** During the free trial: what happens on the day it ends. */
export function afterTrial(s: Priced): string {
  if (freeForGood(s)) return "そのあとも、割引で0円のままです。請求はありません。";
  const shown = priceShown(s);
  if (!s.discount || !shown) return "それ以降は登録済みのお支払い方法へ自動的に請求されます。";
  if (s.discount.priceAmount === null) return "それ以降は、割引を引いた金額が登録済みのお支払い方法へ自動的に請求されます。";
  if (s.discount.priceAmount === 0) return `そのあとも${day(s.discount.until!)}までは、割引で0円です。割引が終わると、登録済みのお支払い方法へ自動的に請求されます。`;
  return `それ以降は、割引後の金額(${shown.price})が登録済みのお支払い方法へ自動的に請求されます。`;
}
