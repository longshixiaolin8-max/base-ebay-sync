import { describe, expect, it } from "vitest";
import { EBAY_STANDARD_FEES_JP } from "./ebay-fee-preset.js";
import { ProfitPolicy } from "./profit-guard.js";

describe("eBay standard fee preset (Japan-registered sellers)", () => {
  it("is a valid profit policy fee schedule", () => {
    const parsed = ProfitPolicy.safeParse({
      ebayFees: EBAY_STANDARD_FEES_JP.fees,
      payoutFxSpreadBps: EBAY_STANDARD_FEES_JP.payoutFxSpreadBps,
      costBasis: "base_price",
      baseFeeRateBps: 0,
      baseFeeFixedJpy: 0,
      minimumProfitJpy: 500,
      targetMarkupBps: 3000,
      repricing: {
        enabled: false, maxIncreaseBps: 1000, maxDecreaseBps: 0, driftThresholdBps: 300,
        markdown: { enabled: false, afterDays: 30, stepBps: 500, everyDays: 14 }, maxChangesPerDay: 50, onLoss: "hold",
      },
      confirmedAt: new Date().toISOString(),
    });
    expect(parsed.success).toBe(true);
  });

  it("never under-counts eBay's published rates: at least the highest standard category rate plus the Japan international fee", () => {
    const total = EBAY_STANDARD_FEES_JP.fees.reduce((s, f) => s + f.rateBps, 0);
    expect(total).toBeGreaterThanOrEqual(1530 + 135);
    expect(Math.max(...EBAY_STANDARD_FEES_JP.fees.map((f) => f.fixedUsdCents))).toBe(40);
    expect(EBAY_STANDARD_FEES_JP.payoutFxSpreadBps).toBe(325);
  });
});
