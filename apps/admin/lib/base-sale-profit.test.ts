import { describe, expect, it } from "vitest";
import { baseSaleView } from "./base-sale-profit";

describe("baseSaleView (V2 9章)", () => {
  it("shows the profit, margin and the breakdown from the merchant's numbers", () => {
    const v = baseSaleView({ ok: true, priceJpy: 9800, costJpy: 5000, feesJpy: 687, shippingJpy: 600, profitJpy: 3513, marginBps: 3584 });
    expect(v).toEqual({
      headline: "BASEで1個売れると 利益 ¥3,513（35.8%）",
      detail: "価格 ¥9,800 − 仕入れ値 ¥5,000 − BASE手数料 ¥687 − 国内送料 ¥600",
      loss: false,
      fixHref: null,
    });
  });

  it("flags a loss with a minus sign", () => {
    const v = baseSaleView({ ok: true, priceJpy: 1000, costJpy: 900, feesJpy: 76, shippingJpy: 300, profitJpy: -276, marginBps: -2760 });
    expect(v?.loss).toBe(true);
    expect(v?.headline).toContain("-¥276（-27.6%）");
  });

  it("names what is missing and links to the settings only when the fix is there", () => {
    const fees = baseSaleView({ ok: false, reasons: ["base_fees_unknown"], messages: ["BASEの手数料が未入力です"] });
    expect(fees).toMatchObject({ detail: "BASEの手数料が未入力です。", fixHref: "/billing/?tab=pricing" });
    // A missing 仕入れ値 is typed on the product page itself.
    expect(baseSaleView({ ok: false, reasons: ["cost_unknown"], messages: ["仕入れ値が未入力です"] })?.fixHref).toBeNull();
  });

  it("shows nothing when the API predates the field", () => {
    expect(baseSaleView(undefined)).toBeNull();
  });
});
