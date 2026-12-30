// Browser-safe subpath: the package root also exports node:crypto-based helpers.
import { PLAN_CATALOG, type PlanId } from "@ai-ec/core/pricing";

const yen = (n: number) => `毎月${n.toLocaleString("ja-JP")}円`;
const count = (n: number) => n.toLocaleString("ja-JP");
const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });

export interface PlanChange {
  from: PlanId;
  to: PlanId;
  /** What Stripe charges now, in yen: an older contract can cost other than today's price. */
  priceNow: number | null;
  /** null: Stripe could not be read. */
  subscription: { currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; trialEnd: string | null; discount?: object | null } | null;
  managedProducts: number | null;
}

/** The price, when it is charged and what else changes: read before 「変更する」 is pressed, because it takes effect at once. */
export function planChangeLines({ from, to, priceNow, subscription, managedProducts }: PlanChange): string[] {
  const [a, b] = [PLAN_CATALOG[from], PLAN_CATALOG[to]];
  const old = priceNow ?? a.monthlyPriceJpy;
  const lines = [`料金: ${yen(old)} → ${yen(b.monthlyPriceJpy)}(税込)`];
  if (subscription?.discount) {
    lines.push("いまの契約には割引が付いています。ここに出ている料金は、どれも割引の前の金額です。割引後の金額は、変更したあとにこの画面で確かめてください。");
  }

  const end = subscription?.currentPeriodEnd ?? null;
  if (subscription?.cancelAtPeriodEnd) {
    lines.push(`解約の予約はそのままです。${end ? `${day(end)}に` : ""}契約が終わります。`);
  } else if (subscription?.trialEnd) {
    lines.push(`${day(subscription.trialEnd)}までは0円のままです。その日から、${yen(b.monthlyPriceJpy)}を自動で請求します。`);
  } else if (end) {
    lines.push(`今すぐ切り替わります。残りの日数の差額は日割りにして、次の請求(${day(end)})${b.monthlyPriceJpy > old ? "に足します" : "から引きます"}。`);
  } else {
    lines.push("今すぐ切り替わり、次の請求から新しい料金です。請求の日は読み込めませんでした。");
  }

  lines.push(
    `管理できる商品: ${count(a.maxManagedProducts)}件 → ${count(b.maxManagedProducts)}件`,
    `AI の商品処理: 1か月${count(a.maxAiGenerationsPerMonth)}回 → ${count(b.maxAiGenerationsPerMonth)}回`,
    `送れる写真: 1か月${count(a.maxPhotoUploadsPerMonth)}枚 → ${count(b.maxPhotoUploadsPerMonth)}枚`,
  );
  if (managedProducts !== null && managedProducts >= b.maxManagedProducts) {
    lines.push(`いま管理している商品は${count(managedProducts)}件です。変更すると、新しい商品は取り込まれなくなります。`);
  }
  return lines;
}

/** What pressing the button to Stripe signs the shop up for: the button alone does not name the plan or its price. */
export function contractLine(plan: PlanId, status: string): string {
  const { label, monthlyPriceJpy } = PLAN_CATALOG[plan];
  const what = `「${label}」(${yen(monthlyPriceJpy)}・税込)の契約になります。`;
  if (status === "trialing") return `${what}無料期間が終わると、この金額の請求が始まります。`;
  if (status === "pending_payment") return `${what}最初の30日間は無料です。`;
  return `${what}手続きが終わると、すぐに最初の料金がかかります。`;
}
