import { EBAY_STANDARD_FEES_JP } from "@ai-ec/core/ebay-fee-preset";
import { EMPTY_PROFIT_POLICY_FORM, formToPolicy, type FeeRow, type ProfitPolicyBody, type ProfitPolicyForm } from "../components/settings/profit-policy-form";

/**
 * 自動出品をはじめる: the one-page setup's form -> the three existing settings requests
 * (pricing defaults, profit policy, auto-publish policy), checked before anything is sent.
 * A first setup starts from shown, changeable starting values (eBay's published standard fees,
 * a small minimum profit and markup, 2 a day), so the merchant types only the shipping cost
 * and agrees once. Nothing is saved until they do.
 */
export interface AutoPublishSetupForm {
  /** ebay_standard = eBay's published standard fees (safe side, nothing to type); custom = the merchant's own. */
  feeMode: "ebay_standard" | "custom";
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

const pct = (bps: number) => String(bps / 100);

/** The preset as form rows, so the same validation and conversion apply to both modes. */
export function presetFeeRows(): { fees: FeeRow[]; payoutSpreadPercent: string } {
  return {
    fees: EBAY_STANDARD_FEES_JP.fees.map((f) => ({ label: f.label, ratePercent: pct(f.rateBps), fixedUsd: String(f.fixedUsdCents / 100) })),
    payoutSpreadPercent: pct(EBAY_STANDARD_FEES_JP.payoutFxSpreadBps),
  };
}

/** Start small: a mistake in the settings then reaches at most this many eBay listings a day. */
export const SUGGESTED_FIRST_DAILY_CAP = "2";

/** Starting values for a first setup, shown on the page and changeable there. */
export const RECOMMENDED_MINIMUM_PROFIT_JPY = "500";
export const RECOMMENDED_MARKUP_PERCENT = "10";

export const NEW_SETUP_FORM: AutoPublishSetupForm = {
  feeMode: "ebay_standard",
  intlShippingJpy: "",
  domesticShippingJpy: "",
  profit: {
    ...EMPTY_PROFIT_POLICY_FORM,
    costBasis: "base_price",
    minimumProfitJpy: RECOMMENDED_MINIMUM_PROFIT_JPY,
    targetMarkupPercent: RECOMMENDED_MARKUP_PERCENT,
  },
  feesConfirmed: false,
  enableAutoPublish: true,
  acknowledgedListingFees: false,
  maxPerDay: SUGGESTED_FIRST_DAILY_CAP,
  minPriceJpy: "",
  maxPriceJpy: "",
};

/** The page asks for one agreement: to the fees shown and, when auto-publish is on, to eBay's listing fees. */
export function setAgreement(f: AutoPublishSetupForm, agreed: boolean): AutoPublishSetupForm {
  return { ...f, feesConfirmed: agreed, acknowledgedListingFees: agreed };
}

export function isAgreed(f: AutoPublishSetupForm): boolean {
  return f.feesConfirmed && (!f.enableAutoPublish || f.acknowledgedListingFees);
}

const AGREE_ERROR = "いちばん下の「同意します」の欄にチェックしてください。";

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

  // A blank BASE fee counts as 0: that only raises the eBay floor (the BASE take-home looks
  // larger), so leaving it out can make a price a little high but never a loss.
  const profitForm: ProfitPolicyForm = {
    ...f.profit,
    ...(f.feeMode === "ebay_standard" ? presetFeeRows() : {}),
    baseFeePercent: f.profit.baseFeePercent.trim() === "" ? "0" : f.profit.baseFeePercent,
    baseFeeFixedJpy: f.profit.baseFeeFixedJpy.trim() === "" ? "0" : f.profit.baseFeeFixedJpy,
  };
  const profit = formToPolicy(profitForm);
  if (!profit.ok) return { ok: false, error: profit.error };
  // The 0 filled in above is a safe floor input, not the merchant's statement of BASE fees: with
  // both left blank no BASE-side profit is shown (V2 9章).
  if (f.profit.baseFeePercent.trim() === "" && f.profit.baseFeeFixedJpy.trim() === "") profit.body.baseFeesSet = false;
  if (!f.feesConfirmed) {
    return {
      ok: false,
      error:
        f.feeMode === "ebay_standard"
          ? AGREE_ERROR
          : "入力した手数料を自分のeBayアカウントの条件で確認した上で、いちばん下の「同意します」の欄にチェックしてください。",
    };
  }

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
    return { ok: false, error: AGREE_ERROR };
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
