import { describe, expect, it } from "vitest";
import {
  EBAY_FREE_LISTINGS_PER_MONTH,
  EBAY_INSERTION_FEE_NOTICE,
  EBAY_INSERTION_FEE_USD_CENTS,
  EBAY_STANDARD_FEES_JP,
  listingFeeAskedAbout,
  listingFeeHoldMessage,
} from "./ebay-fee-preset.js";
import { ProfitPolicy } from "./profit-guard.js";

describe("a listing waiting for its fee to be accepted", () => {
  it("shows the amount and reads the same amount back", () => {
    for (const cents of [36, 200, 2000, 123405]) expect(listingFeeAskedAbout(listingFeeHoldMessage(cents))).toBe(cents);
    expect(listingFeeHoldMessage(2000)).toContain("$20.00");
  });

  it("reads no fee out of anything else", () => {
    for (const other of [null, undefined, "", EBAY_INSERTION_FEE_NOTICE, "The fee is $20.00", `前の記録: ${listingFeeHoldMessage(2000)}`]) {
      expect(listingFeeAskedAbout(other)).toBeNull();
    }
  });
});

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

describe("eBay insertion fee notice", () => {
  it("states the same numbers as the constants, and who is billed", () => {
    expect(EBAY_INSERTION_FEE_NOTICE).toContain(`月${EBAY_FREE_LISTINGS_PER_MONTH}件`);
    expect(EBAY_INSERTION_FEE_NOTICE).toContain(`$${(EBAY_INSERTION_FEE_USD_CENTS / 100).toFixed(2)}`);
    expect(EBAY_INSERTION_FEE_NOTICE).toContain("お店の eBay アカウントに請求");
    expect(EBAY_INSERTION_FEE_NOTICE).toContain("このサービスからの請求ではありません");
  });
});
