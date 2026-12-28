import { ProfitPolicy } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { EMPTY_PROFIT_POLICY_FORM, formToPolicy, policyToForm, type ProfitPolicyForm } from "./profit-policy-form";

const filled: ProfitPolicyForm = {
  ...EMPTY_PROFIT_POLICY_FORM,
  fees: [
    { label: "落札手数料", ratePercent: "13.25", fixedUsd: "0.4" },
    { label: "海外取引手数料", ratePercent: "1.35", fixedUsd: "0" },
  ],
  payoutSpreadPercent: "2",
  minimumProfitJpy: "1000",
  targetMarkupPercent: "30",
};

describe("profit policy form", () => {
  it("starts with blank fees and refuses to save them blank (no guessed defaults)", () => {
    const r = formToPolicy(EMPTY_PROFIT_POLICY_FORM);
    expect(r).toEqual({ ok: false, error: expect.stringContaining("料率") });
  });

  it("converts percent/dollars to integer bps/cents that the server schema accepts, and back", () => {
    const r = formToPolicy(filled);
    if (!r.ok) throw new Error(r.error);
    expect(r.body.ebayFees).toEqual([
      { label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 },
      { label: "海外取引手数料", rateBps: 135, fixedUsdCents: 0 },
    ]);
    expect(r.body).toMatchObject({ payoutFxSpreadBps: 200, minimumProfitJpy: 1000, targetMarkupBps: 3000, baseFeeRateBps: 0 });
    expect(ProfitPolicy.safeParse({ ...r.body, confirmedAt: new Date().toISOString() }).success).toBe(true);
    expect(formToPolicy(policyToForm(r.body))).toEqual(r);
  });

  it("saves the American duty only when it was entered, 0 included", () => {
    const save = (usDutyPercent: string) => formToPolicy({ ...filled, usDutyPercent });
    const r = save("12.5");
    if (!r.ok) throw new Error(r.error);
    expect(r.body.usDutyBps).toBe(1250);
    expect(ProfitPolicy.parse({ ...r.body, confirmedAt: new Date().toISOString() }).usDutyBps).toBe(1250);
    expect(formToPolicy(policyToForm(r.body))).toEqual(r);
    expect(save("0")).toMatchObject({ ok: true, body: { usDutyBps: 0 } });
    const blank = save(" ");
    expect(blank.ok && "usDutyBps" in blank.body).toBe(false);
    expect(save("１２.５%")).toEqual(r);
    // "12,5" may be 12.5 or a slip for 125: refused, never guessed.
    expect(save("12,5")).toEqual({ ok: false, error: expect.stringContaining("アメリカの関税") });
    // 14.6% of fees and 90% of duty leave nothing.
    expect(save("90").ok).toBe(false);
  });

  it("requires BASE fees only when the floor is based on the BASE price", () => {
    expect(formToPolicy({ ...filled, costBasis: "base_price" })).toEqual({ ok: false, error: expect.stringContaining("BASE") });
    const r = formToPolicy({ ...filled, costBasis: "base_price", baseFeePercent: "6.6", baseFeeFixedJpy: "40" });
    expect(r.ok && r.body).toMatchObject({ baseFeeRateBps: 660, baseFeeFixedJpy: 40, baseFeesSet: true });
  });

  it("takes optional BASE fees on the product_cost basis, marking whether they were entered (V2 9章)", () => {
    const none = formToPolicy(filled);
    expect(none.ok && none.body).toMatchObject({ baseFeeRateBps: 0, baseFeeFixedJpy: 0, baseFeesSet: false });
    const rateOnly = formToPolicy({ ...filled, baseFeePercent: "3.6" });
    expect(rateOnly.ok && rateOnly.body).toMatchObject({ baseFeeRateBps: 360, baseFeeFixedJpy: 0, baseFeesSet: true });
    // A fixed fee alone still needs the rate (0 is a valid stated rate), never a guessed one.
    expect(formToPolicy({ ...filled, baseFeeFixedJpy: "40" })).toEqual({ ok: false, error: expect.stringContaining("BASEの手数料率") });
    const zero = formToPolicy({ ...filled, baseFeePercent: "0", baseFeeFixedJpy: "0" });
    expect(zero.ok && zero.body).toMatchObject({ baseFeesSet: true });
    if (!rateOnly.ok || !zero.ok || !none.ok) return;
    expect(ProfitPolicy.safeParse({ ...rateOnly.body, confirmedAt: new Date().toISOString() }).success).toBe(true);
    // Round trip: entered fees come back; "not entered" comes back blank, not as 0.
    expect(policyToForm(rateOnly.body)).toMatchObject({ baseFeePercent: "3.6", baseFeeFixedJpy: "0" });
    expect(policyToForm(none.body)).toMatchObject({ baseFeePercent: "", baseFeeFixedJpy: "" });
    // Older saves without the flag: product_cost shows blank, base_price shows the stored fees.
    const legacy = { ...zero.body };
    delete legacy.baseFeesSet;
    expect(policyToForm(legacy)).toMatchObject({ baseFeePercent: "" });
    expect(policyToForm({ ...legacy, costBasis: "base_price" })).toMatchObject({ baseFeePercent: "0", baseFeeFixedJpy: "0" });
  });

  it("rejects negative, non-numeric and fee totals of 100% or more", () => {
    expect(formToPolicy({ ...filled, minimumProfitJpy: "-1" }).ok).toBe(false);
    expect(formToPolicy({ ...filled, payoutSpreadPercent: "abc" }).ok).toBe(false);
    expect(
      formToPolicy({ ...filled, fees: [{ label: "a", ratePercent: "50", fixedUsd: "0" }, { label: "b", ratePercent: "50", fixedUsd: "0" }] }),
    ).toEqual({ ok: false, error: "手数料と関税の合計が100%以上です。" });
  });
});
