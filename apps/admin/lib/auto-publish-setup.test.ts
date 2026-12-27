import { describe, expect, it } from "vitest";
import { EMPTY_PROFIT_POLICY_FORM } from "../components/settings/profit-policy-form";
import { buildSetupRequests, initialAutoPublishChoice, isAgreed, NEW_SETUP_FORM, setAgreement, AUTO_PUBLISH_POLICY_MAX_PER_DAY, type AutoPublishSetupForm } from "./auto-publish-setup";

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
  minPriceJpy: "",
  maxPriceJpy: "",
};

describe("buildSetupRequests", () => {
  it("a first setup needs only the shipping cost, how to list, and one agreement", () => {
    const blank = buildSetupRequests(NEW_SETUP_FORM);
    expect(blank).toEqual({ ok: false, error: "海外送料を入力してください。" });
    const unchosen = buildSetupRequests(setAgreement({ ...NEW_SETUP_FORM, intlShippingJpy: "2500" }, true));
    expect(unchosen).toEqual({ ok: false, error: "「② 出品のしかた」を選んでください。" });
    const first: AutoPublishSetupForm = { ...NEW_SETUP_FORM, intlShippingJpy: "2500", enableAutoPublish: true };
    const noAgreement = buildSetupRequests(first);
    expect(noAgreement).toEqual({ ok: false, error: "いちばん下の「同意します」の欄にチェックしてください。" });

    const r = buildSetupRequests(setAgreement(first, true));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.requests.profitPolicy.ebayFees.map((f) => f.rateBps)).toEqual([1530, 135, 200]);
    expect(r.requests.profitPolicy.costBasis).toBe("base_price");
    // The same profit as on BASE: its published fees off, nothing on top.
    expect(r.requests.profitPolicy).toMatchObject({ minimumProfitJpy: 0, targetMarkupBps: 0, baseFeeRateBps: 660, baseFeeFixedJpy: 40, baseFeesSet: true });
    expect(r.requests.profitPolicy.repricing.enabled).toBe(false);
    expect(r.requests.autoPublish).toEqual({ enabled: true, acknowledgedListingFees: true, maxPerDay: AUTO_PUBLISH_POLICY_MAX_PER_DAY, minPriceJpy: null, maxPriceJpy: null });
  });

  it("one agreement covers both the fees and eBay's listing fees", () => {
    const agreed = setAgreement({ ...NEW_SETUP_FORM, enableAutoPublish: true }, true);
    expect(agreed.feesConfirmed && agreed.acknowledgedListingFees).toBe(true);
    expect(isAgreed(agreed)).toBe(true);
    expect(isAgreed({ ...agreed, acknowledgedListingFees: false })).toBe(false);
    // With auto-publish off there are no listing fees to agree to.
    expect(isAgreed({ ...agreed, enableAutoPublish: false, acknowledgedListingFees: false })).toBe(true);
    expect(isAgreed(setAgreement(agreed, false))).toBe(false);
    // Agreeing to the fees with auto-publish off is not agreeing to eBay's listing fees.
    expect(setAgreement({ ...agreed, enableAutoPublish: false }, true)).toMatchObject({ feesConfirmed: true, acknowledgedListingFees: false });
  });

  it("opens with the saved switch, and never turns auto-publish on by itself", () => {
    // Set up before, then turned off by the merchant or by moving to another eBay account.
    expect(initialAutoPublishChoice({ enabled: false }, true)).toBe(false);
    expect(initialAutoPublishChoice({ enabled: true }, true)).toBe(true);
    expect(initialAutoPublishChoice({ enabled: true }, false)).toBe(true);
    // First setup: nothing is chosen for them.
    expect(initialAutoPublishChoice({ enabled: false }, false)).toBeNull();
  });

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
    // ...but that 0 is not a statement of BASE fees, so no BASE-side profit is shown from it.
    expect(r.requests.profitPolicy.baseFeesSet).toBe(false);
  });

  it("still requires the merchant to agree to the standard fees", () => {
    const r = buildSetupRequests({ ...filled, feeMode: "ebay_standard", feesConfirmed: false });
    expect(r).toEqual({ ok: false, error: "いちばん下の「同意します」の欄にチェックしてください。" });
  });

  it("turns the one-page form into the three existing settings requests", () => {
    const r = buildSetupRequests(filled);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.requests.pricingDefaults).toEqual({ defaultShippingCostJpyIntl: 2500, defaultShippingCostJpyDomestic: null });
    expect(r.requests.profitPolicy.ebayFees).toEqual([{ label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 }]);
    expect(r.requests.profitPolicy.repricing.enabled).toBe(false);
    expect(r.requests.autoPublish).toEqual({ enabled: true, acknowledgedListingFees: true, maxPerDay: AUTO_PUBLISH_POLICY_MAX_PER_DAY, minPriceJpy: null, maxPriceJpy: null });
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
    expect(buildSetupRequests({ ...filled, minPriceJpy: "5000", maxPriceJpy: "3000" }).ok).toBe(false);
    expect(buildSetupRequests({ ...filled, maxPriceJpy: "0" }).ok).toBe(false);
    const r = buildSetupRequests({ ...filled, minPriceJpy: "1000", maxPriceJpy: "30000" });
    expect(r.ok && r.requests.autoPublish).toMatchObject({ minPriceJpy: 1000, maxPriceJpy: 30000 });
  });
});
