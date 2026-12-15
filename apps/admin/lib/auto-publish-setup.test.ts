import { describe, expect, it } from "vitest";
import { EMPTY_PROFIT_POLICY_FORM } from "../components/settings/profit-policy-form";
import { buildSetupRequests, SUGGESTED_FIRST_DAILY_CAP, type AutoPublishSetupForm } from "./auto-publish-setup";

const filled: AutoPublishSetupForm = {
  feeMode: "custom",
  intlShippingJpy: "2,500",
  domesticShippingJpy: "",
  profit: {
    ...EMPTY_PROFIT_POLICY_FORM,
    fees: [{ label: "落札手数料", ratePercent: "13.25", fixedUsd: "0.4" }],
    payoutSpreadPercent: "0",
    costBasis: "base_price",
    baseFeePercent: "6.6",
    baseFeeFixedJpy: "40",
    minimumProfitJpy: "500",
    targetMarkupPercent: "30",
  },
  feesConfirmed: true,
  enableAutoPublish: true,
  acknowledgedListingFees: true,
  maxPerDay: SUGGESTED_FIRST_DAILY_CAP,
  minPriceJpy: "",
  maxPriceJpy: "",
};

describe("buildSetupRequests", () => {
  it("fills eBay's published standard fees in the standard mode, so only shipping, profit and the cap are typed", () => {
    const r = buildSetupRequests({
      ...filled,
      feeMode: "ebay_standard",
      profit: { ...filled.profit, fees: [{ label: "", ratePercent: "", fixedUsd: "" }], payoutSpreadPercent: "", baseFeePercent: "", baseFeeFixedJpy: "" },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.requests.profitPolicy.ebayFees.map((f) => [f.rateBps, f.fixedUsdCents])).toEqual([[1530, 40], [135, 0], [200, 0]]);
    expect(r.requests.profitPolicy.payoutFxSpreadBps).toBe(325);
    // Blank BASE fees count as 0 (the safe side for the floor).
    expect(r.requests.profitPolicy.baseFeeRateBps).toBe(0);
    expect(r.requests.profitPolicy.baseFeeFixedJpy).toBe(0);
  });

  it("still requires the merchant to agree to the standard fees", () => {
    const r = buildSetupRequests({ ...filled, feeMode: "ebay_standard", feesConfirmed: false });
    expect(r).toEqual({ ok: false, error: "eBay公式の標準手数料で計算することに同意する欄にチェックしてください。" });
  });

  it("turns the one-page form into the three existing settings requests", () => {
    const r = buildSetupRequests(filled);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.requests.pricingDefaults).toEqual({ defaultShippingCostJpyIntl: 2500, defaultShippingCostJpyDomestic: null });
    expect(r.requests.profitPolicy.ebayFees).toEqual([{ label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 }]);
    expect(r.requests.profitPolicy.repricing.enabled).toBe(false);
    expect(r.requests.autoPublish).toEqual({ enabled: true, acknowledgedListingFees: true, maxPerDay: 2, minPriceJpy: null, maxPriceJpy: null });
  });

  it("never fills in a fee: an empty fee rate is an error", () => {
    const r = buildSetupRequests({ ...filled, profit: { ...filled.profit, fees: [{ label: "", ratePercent: "", fixedUsd: "" }] } });
    expect(r).toMatchObject({ ok: false });
  });

  it("requires the shipping cost, the fee confirmation and the listing-fee acknowledgement", () => {
    expect(buildSetupRequests({ ...filled, intlShippingJpy: "" })).toEqual({ ok: false, error: "海外送料を入力してください。" });
    expect(buildSetupRequests({ ...filled, feesConfirmed: false }).ok).toBe(false);
    expect(buildSetupRequests({ ...filled, acknowledgedListingFees: false }).ok).toBe(false);
    // Saving the settings with auto-publish left off needs no acknowledgement.
    expect(buildSetupRequests({ ...filled, enableAutoPublish: false, acknowledgedListingFees: false }).ok).toBe(true);
  });

  it("checks the daily cap and the price range", () => {
    expect(buildSetupRequests({ ...filled, maxPerDay: "0" }).ok).toBe(false);
    expect(buildSetupRequests({ ...filled, maxPerDay: "1.5" }).ok).toBe(false);
    expect(buildSetupRequests({ ...filled, minPriceJpy: "5000", maxPriceJpy: "3000" }).ok).toBe(false);
    expect(buildSetupRequests({ ...filled, maxPriceJpy: "0" }).ok).toBe(false);
    const r = buildSetupRequests({ ...filled, minPriceJpy: "1000", maxPriceJpy: "30000" });
    expect(r.ok && r.requests.autoPublish).toMatchObject({ minPriceJpy: 1000, maxPriceJpy: 30000 });
  });
});
