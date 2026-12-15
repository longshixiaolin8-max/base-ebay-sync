import { describe, expect, it } from "vitest";
import { EMPTY_PARITY_FORM, EXAMPLE_PARITY_FORM, simulateProfitParity } from "./profit-parity-simulation";

describe("profit parity simulation", () => {
  it("compares estimated proceeds and common-cost profits", () => {
    const r = simulateProfitParity(EXAMPLE_PARITY_FORM);
    expect(r.ebayItemPriceUsdCents).toBe(8716);
    expect(r.baseNetJpy).toBe(8800);
    expect(r.baseProfitJpy).toBe(3800);
    expect(r.ebayProfitJpy).toBe(3802);
  });
  it("keeps unknown acquisition cost separate from zero", () => {
    const r = simulateProfitParity({ ...EXAMPLE_PARITY_FORM, acquisitionCost: "" });
    expect(r.baseProfitJpy).toBeNull();
    expect(r.ebayProfitJpy).toBeNull();
  });
  it("rejects missing and malformed conditions instead of assuming zero", () => {
    expect(() => simulateProfitParity(EMPTY_PARITY_FORM)).toThrow();
    for (const change of [{ baseFees: "" }, { ebayShipping: "-1" }, { feeRate: "100" }, { fx: "0" },
      { feeFixed: "0.001" }, { basePrice: "1e4" }, { fx: "100000000000" }, { acquisitionCost: "1.5" }]) {
      expect(() => simulateProfitParity({ ...EXAMPLE_PARITY_FORM, ...change })).toThrow();
    }
  });
  it("shows a loss if acquisition cost exceeds the BASE net", () => {
    const r = simulateProfitParity({ ...EXAMPLE_PARITY_FORM, acquisitionCost: "10000" });
    expect(r.baseProfitJpy).toBe(-1200);
    expect(r.ebayProfitJpy).toBe(-1198);
  });
  it("converts decimal amounts exactly and uses the effective payout rate", () => {
    const r = simulateProfitParity({ ...EXAMPLE_PARITY_FORM, fx: "149.123456", feeFixed: "0.29", feeRate: "14.37", ebayShipping: "15.01" });
    expect(r.estimatedEbayNetJpy).toBeGreaterThanOrEqual(r.baseNetJpy);
    expect(Number.isSafeInteger(r.ebayItemPriceUsdCents)).toBe(true);
  });
});
