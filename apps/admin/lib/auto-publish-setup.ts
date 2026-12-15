import { formToPolicy, type ProfitPolicyBody, type ProfitPolicyForm } from "../components/settings/profit-policy-form";

/**
 * 自動出品をはじめる: the one-page setup's form -> the three existing settings requests
 * (pricing defaults, profit policy, auto-publish policy), checked before anything is sent.
 * Fees are never prefilled; only the safety cap for the first days has a suggested value.
 */
export interface AutoPublishSetupForm {
  intlShippingJpy: string;
  domesticShippingJpy: string;
  profit: ProfitPolicyForm;
  feesConfirmed: boolean;
  enableAutoPublish: boolean;
  acknowledgedListingFees: boolean;
  maxPerDay: string;
  minPriceJpy: string;
  maxPriceJpy: string;
}

/** Start small: a mistake in the settings then reaches at most this many eBay listings a day. */
export const SUGGESTED_FIRST_DAILY_CAP = "2";

export interface SetupRequests {
  pricingDefaults: { defaultShippingCostJpyIntl: number; defaultShippingCostJpyDomestic: number | null };
  profitPolicy: ProfitPolicyBody;
  autoPublish: { enabled: boolean; acknowledgedListingFees: boolean; maxPerDay: number; minPriceJpy: number | null; maxPriceJpy: number | null };
}

function yen(raw: string, label: string, required: boolean): number | null | string {
  const t = raw.trim().replace(/,/g, "");
  if (t === "") return required ? `${label}を入力してください。` : null;
  if (!/^\d+$/.test(t)) return `${label}は0以上の整数（円）で入力してください。`;
  const v = Number(t);
  return v > 10_000_000 ? `${label}が大きすぎます。` : v;
}

export function buildSetupRequests(f: AutoPublishSetupForm): { ok: true; requests: SetupRequests } | { ok: false; error: string } {
  const intl = yen(f.intlShippingJpy, "海外送料", true);
  if (typeof intl === "string") return { ok: false, error: intl };
  const domestic = yen(f.domesticShippingJpy, "国内送料", false);
  if (typeof domestic === "string") return { ok: false, error: domestic };

  const profit = formToPolicy(f.profit);
  if (!profit.ok) return { ok: false, error: profit.error };
  if (!f.feesConfirmed) return { ok: false, error: "手数料を自分のeBayアカウントの条件で確認した上で、確認欄にチェックしてください。" };

  const perDay = yen(f.maxPerDay, "1日の上限", true);
  if (typeof perDay === "string") return { ok: false, error: perDay };
  if (perDay === null || perDay < 1 || perDay > 10_000) return { ok: false, error: "1日の上限は1〜10000件で入力してください。" };
  const min = yen(f.minPriceJpy, "最低価格", false);
  if (typeof min === "string") return { ok: false, error: min };
  const max = yen(f.maxPriceJpy, "最高価格", false);
  if (typeof max === "string") return { ok: false, error: max };
  if (max === 0) return { ok: false, error: "最高価格は1円以上で入力してください（上限なしなら空欄）。" };
  if (min !== null && max !== null && min > max) return { ok: false, error: "最低価格が最高価格を上回っています。" };
  if (f.enableAutoPublish && !f.acknowledgedListingFees) {
    return { ok: false, error: "自動出品をオンにするには、eBayの出品手数料についての確認欄にチェックしてください。" };
  }

  return {
    ok: true,
    requests: {
      pricingDefaults: { defaultShippingCostJpyIntl: intl!, defaultShippingCostJpyDomestic: domestic },
      profitPolicy: profit.body,
      autoPublish: {
        enabled: f.enableAutoPublish,
        acknowledgedListingFees: f.acknowledgedListingFees,
        maxPerDay: perDay,
        minPriceJpy: min,
        maxPriceJpy: max,
      },
    },
  };
}
