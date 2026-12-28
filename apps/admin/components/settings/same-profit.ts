import { plainNumber } from "../../lib/typed-number";
import type { ProfitPolicyForm } from "./profit-policy-form";

/**
 * 「BASE と同じ利益」: the eBay price that leaves, after eBay's fees, the shipping abroad and the
 * exchange, what a sale on BASE leaves after BASE's own fees. In the policy: the BASE take-home as
 * the basis, nothing on top. A blank BASE fee would count as 0 and price the item too high by it,
 * so this choice always carries one.
 */
export const BASE_PRICE_PAGE = "https://thebase.com/price/";

/** BASE's fees per plan (the payment fee plus the service fee) as of December 2026; the screen asks the seller to check them. */
export const BASE_PLANS = {
  standard: { label: "スタンダード: 6.6% + 40円", baseFeePercent: "6.6", baseFeeFixedJpy: "40" },
  growth: { label: "グロース: 2.9%", baseFeePercent: "2.9", baseFeeFixedJpy: "0" },
} as const;
export type BasePlan = keyof typeof BASE_PLANS | "custom";

const isZero = (raw: string) => raw.trim() !== "" && Number(plainNumber(raw)) === 0;

export function isSameProfit(f: ProfitPolicyForm): boolean {
  return f.costBasis === "base_price" && isZero(f.minimumProfitJpy) && isZero(f.targetMarkupPercent);
}

export function basePlanOf(f: ProfitPolicyForm): BasePlan {
  const is = (raw: string, value: string) => raw.trim() !== "" && Number(plainNumber(raw)) === Number(value);
  for (const [plan, p] of Object.entries(BASE_PLANS)) {
    if (is(f.baseFeePercent, p.baseFeePercent) && is(f.baseFeeFixedJpy, p.baseFeeFixedJpy)) return plan as BasePlan;
  }
  return "custom";
}

export function withBasePlan(f: ProfitPolicyForm, plan: BasePlan): ProfitPolicyForm {
  const { baseFeePercent, baseFeeFixedJpy } = plan === "custom" ? { baseFeePercent: "", baseFeeFixedJpy: "" } : BASE_PLANS[plan];
  return { ...f, baseFeePercent, baseFeeFixedJpy };
}

/** Fees the seller entered stay; none entered (blank, or the 0 saved for it) starts from the free plan. */
export function toSameProfit(f: ProfitPolicyForm): ProfitPolicyForm {
  const same: ProfitPolicyForm = { ...f, costBasis: "base_price", minimumProfitJpy: "0", targetMarkupPercent: "0" };
  return Number(plainNumber(f.baseFeePercent)) > 0 ? same : withBasePlan(same, "standard");
}

/** What a ¥10,000 sale on BASE leaves with these fees; null while they are not numbers. */
export function exampleBaseNet(f: ProfitPolicyForm): number | null {
  const [rate, fixed] = [f.baseFeePercent, f.baseFeeFixedJpy].map(plainNumber).map((v) => (/^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN));
  const net = 10_000 - Math.ceil(Math.round(rate! * 100)) - fixed!;
  return Number.isFinite(net) && net > 0 ? net : null;
}
