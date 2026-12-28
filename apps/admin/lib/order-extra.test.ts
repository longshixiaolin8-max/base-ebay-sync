import { describe, expect, it } from "vitest";
import { orderCosts, typedYen, type OrderCostFields } from "./order-extra";

const none: OrderCostFields = { shippingCostJpy: "", ebayFeeUsdCents: "", paymentFeeUsdCents: "", adSpendUsdCents: "", fxCostUsdCents: "", returnAmountUsdCents: "" };

describe("the costs typed with a status change", () => {
  it("reads commas, full-width digits and units, in yen and in cents", () => {
    expect(orderCosts({ ...none, shippingCostJpy: "1,200", ebayFeeUsdCents: "１２.５", returnAmountUsdCents: "$1,095.00" })).toEqual({
      ok: true,
      costs: { shippingCostJpy: 1200, ebayFeeUsdCents: 1250, returnAmountUsdCents: 109500 },
    });
  });

  it("sends nothing for an empty box, and 0 for a typed 0", () => {
    expect(orderCosts(none)).toEqual({ ok: true, costs: {} });
    expect(orderCosts({ ...none, shippingCostJpy: "0" })).toEqual({ ok: true, costs: { shippingCostJpy: 0 } });
  });

  it("stops with the names of what it cannot read, instead of leaving it out", () => {
    const r = orderCosts({ ...none, shippingCostJpy: "約1200", returnAmountUsdCents: "-5", ebayFeeUsdCents: "3" });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("「返金額」「かかった送料」") });
    expect(typedYen("1200.5")).toBe("invalid");
  });
});
