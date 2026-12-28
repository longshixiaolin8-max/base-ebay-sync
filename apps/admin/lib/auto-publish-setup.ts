import { plainNumber } from "./typed-number";
import { EBAY_STANDARD_FEES_JP } from "@ai-ec/core/ebay-fee-preset";
import { isSameProfit, toSameProfit } from "../components/settings/same-profit";
import { EMPTY_PROFIT_POLICY_FORM, formToPolicy, type FeeRow, type ProfitPolicyBody, type ProfitPolicyForm } from "../components/settings/profit-policy-form";

/**
 * 自動出品をはじめる: the one-page setup's form -> the three existing settings requests
 * (pricing defaults, profit policy, auto-publish policy), checked before anything is sent.
 * A first setup starts from shown, changeable starting values (eBay's published standard fees,
 * a price that leaves what BASE leaves), so the merchant types only the shipping cost, picks
 * whether each product waits for their approval, and agrees once. Nothing is saved until they do.
 */
export interface AutoPublishSetupForm {
  /** ebay_standard = eBay's published standard fees (safe side, nothing to type); custom = the merchant's own. */
  feeMode: "ebay_standard" | "custom";
  intlShippingJpy: string;
  domesticShippingJpy: string;
  profit: ProfitPolicyForm;
  feesConfirmed: boolean;
  /** null = not chosen yet: listing without approval is never picked for the merchant. */
  enableAutoPublish: boolean | null;
  acknowledgedListingFees: boolean;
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

/**
 * The number of listings auto-publish may make is the plan's limit, applied by the service;
 * the seller no longer sets one. The saved policy still carries a number (its schema
 * requires one), set to the highest it allows, and nothing reads it.
 */
export const AUTO_PUBLISH_POLICY_MAX_PER_DAY = 10_000;

export const NEW_SETUP_FORM: AutoPublishSetupForm = {
  feeMode: "ebay_standard",
  intlShippingJpy: "",
  domesticShippingJpy: "",
  profit: toSameProfit(EMPTY_PROFIT_POLICY_FORM),
  feesConfirmed: false,
  enableAutoPublish: null,
  acknowledgedListingFees: false,
  minPriceJpy: "",
  maxPriceJpy: "",
};

/**
 * What the page opens with. A merchant who has been set up before sees the switch exactly as it
 * is saved: this page used to open with it on, so saving a new shipping cost turned on a switch
 * the merchant (or the move to another eBay account) had turned off. A first setup starts unchosen.
 */
export function initialAutoPublishChoice(saved: { enabled: boolean }, setUpBefore: boolean): boolean | null {
  return saved.enabled || setUpBefore ? saved.enabled : NEW_SETUP_FORM.enableAutoPublish;
}

/** The page asks for one agreement: to the fees shown and, when auto-publish is on, to eBay's listing fees. */
export function setAgreement(f: AutoPublishSetupForm, agreed: boolean): AutoPublishSetupForm {
  return { ...f, feesConfirmed: agreed, acknowledgedListingFees: agreed && f.enableAutoPublish === true };
}

export function isAgreed(f: AutoPublishSetupForm): boolean {
  return f.feesConfirmed && (!f.enableAutoPublish || f.acknowledgedListingFees);
}

/** Whether the page holds something not saved yet. The agreement is asked for at every save, so it is not a change by itself. */
export function hasUnsaved(now: AutoPublishSetupForm, saved: AutoPublishSetupForm): boolean {
  const values = (f: AutoPublishSetupForm) => JSON.stringify({ ...f, feesConfirmed: null, acknowledgedListingFees: null });
  return values(now) !== values(saved);
}

/** How the saved settings decide eBay's price, in the words of the choices on the page. */
export function priceRuleText(p: ProfitPolicyForm): string {
  if (isSameProfit(p)) return "BASE と同じ利益にする";
  if (p.costBasis === "product_cost") return "自分で決める(商品ごとの仕入れ値から計算)";
  return `自分で決める(BASE の手取りより ¥${Number(p.minimumProfitJpy || 0).toLocaleString("ja-JP")} 以上多く・上乗せ ${p.targetMarkupPercent || "0"}%)`;
}

/** The part of the page an error is about, as an element id. */
export function errorPlace(error: string): "setup-shipping" | "setup-mode" | "setup-agree" | "setup-price" {
  if (/同意します/.test(error)) return "setup-agree";
  if (/海外送料|アメリカの関税/.test(error)) return "setup-shipping";
  if (/出品のしかた/.test(error)) return "setup-mode";
  return "setup-price";
}

const CHOICE_ERROR = "「② 出品のしかた」を選んでください。";
const AGREE_ERROR = "いちばん下の「同意します」の欄にチェックしてください。";

export interface SetupRequests {
  pricingDefaults: { defaultShippingCostJpyIntl: number; defaultShippingCostJpyDomestic: number | null };
  profitPolicy: ProfitPolicyBody;
  autoPublish: { enabled: boolean; acknowledgedListingFees: boolean; maxPerDay: number; minPriceJpy: number | null; maxPriceJpy: number | null };
}

function yen(raw: string, label: string, required: boolean): number | null | string {
  const t = plainNumber(raw).trim();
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

  if (f.enableAutoPublish === null) return { ok: false, error: CHOICE_ERROR };

  // 「BASE と同じ利益」 without BASE's fees would be a price above it.
  if (isSameProfit(f.profit) && !(Number(plainNumber(f.profit.baseFeePercent)) > 0)) return { ok: false, error: "BASEの手数料率を入力してください。" };
  // Otherwise a blank BASE fee counts as 0: that only raises the eBay floor (the BASE take-home looks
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
        maxPerDay: AUTO_PUBLISH_POLICY_MAX_PER_DAY,
        minPriceJpy: min,
        maxPriceJpy: max,
      },
    },
  };
}
