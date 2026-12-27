import { computePriceBands, profitAtPrice, type ProfitPolicy } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { buildSetupRequests, NEW_SETUP_FORM, setAgreement } from "../../lib/auto-publish-setup";
import { EMPTY_PROFIT_POLICY_FORM, type ProfitPolicyBody, type ProfitPolicyForm } from "./profit-policy-form";
import { basePlanOf, exampleBaseNet, isSameProfit, toSameProfit, withBasePlan } from "./same-profit";

const saved: ProfitPolicyForm = { ...EMPTY_PROFIT_POLICY_FORM, costBasis: "base_price", minimumProfitJpy: "500", targetMarkupPercent: "10" };
const now = new Date("2026-12-27T00:00:00Z");
const fx = { usdPerJpy: 0.0065, rateDate: "2026-12-26", fetchedAt: now };

/** What a ¥56,000 product leaves on eBay at the normal price, with the settings a form saves. */
function left(profit: ProfitPolicyForm, domesticShippingJpy: number | null = null) {
  const r = buildSetupRequests(setAgreement({ ...NEW_SETUP_FORM, intlShippingJpy: "2500", enableAutoPublish: false, profit }, true));
  if (!r.ok) throw new Error(r.error);
  const policy = { ...(r.requests.profitPolicy as ProfitPolicyBody), confirmedAt: now.toISOString() } as ProfitPolicy;
  const b = computePriceBands(policy, { priceJpy: 56_000, costJpy: null, intlShipping: { jpy: 2500 }, domesticShippingJpy }, fx, now);
  if (!b.ok) throw new Error(b.reasons.join());
  return profitAtPrice(b.bands, b.bands.targetUsdCents).netJpy;
}

describe("the same profit as on BASE", () => {
  it("leaves on eBay what BASE leaves after its fees, to a few yen and never less", () => {
    const onBase = 56_000 - 3_696 - 40;
    for (const form of [NEW_SETUP_FORM.profit, toSameProfit(saved)]) {
      expect(left(form)).toBeGreaterThanOrEqual(onBase);
      expect(left(form)).toBeLessThan(onBase + 10);
    }
    expect(left(toSameProfit(saved), 800)).toBeLessThan(onBase - 800 + 10);
    expect(left(saved)).toBeGreaterThan(61_000); // the earlier starting values: 10% on top, no BASE fee
  });

  it("is what a new setup starts with, and is told from other settings", () => {
    expect(isSameProfit(NEW_SETUP_FORM.profit)).toBe(true);
    expect(isSameProfit(saved)).toBe(false);
    expect(isSameProfit({ ...toSameProfit(saved), costBasis: "product_cost" })).toBe(false);
    expect(isSameProfit({ ...toSameProfit(saved), targetMarkupPercent: "" })).toBe(false);
  });

  it("keeps the BASE fees the seller entered, and never saves without them", () => {
    expect(toSameProfit({ ...saved, baseFeePercent: "2.9", baseFeeFixedJpy: "0" })).toMatchObject({ baseFeePercent: "2.9", baseFeeFixedJpy: "0" });
    expect(toSameProfit({ ...saved, baseFeePercent: "0", baseFeeFixedJpy: "0" })).toMatchObject({ baseFeePercent: "6.6", baseFeeFixedJpy: "40" });
    const blank = withBasePlan(toSameProfit(saved), "custom");
    expect(isSameProfit(blank)).toBe(true);
    expect(() => left(blank)).toThrow("BASEの手数料率を入力してください");
  });

  it("knows the plan from the numbers", () => {
    expect(["6.6", "2.9", "6.6", ""].map((baseFeePercent, i) => basePlanOf({ ...saved, baseFeePercent, baseFeeFixedJpy: ["40", "0", "", ""][i]! }))).toEqual(["standard", "growth", "custom", "custom"]);
    expect(exampleBaseNet(toSameProfit(saved))).toBe(9_300);
    expect(exampleBaseNet(withBasePlan(saved, "custom"))).toBeNull();
  });
});
