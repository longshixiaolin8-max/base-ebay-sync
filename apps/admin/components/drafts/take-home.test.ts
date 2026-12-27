import { describe, expect, it } from "vitest";
import { aspectLabel, aspectWord } from "../../lib/aspect-label";
import type { ProfitPreviewData } from "./ProfitPreview";
import { takeHomeAt } from "./take-home";

const at = (priceUsdCents: number, netJpy: number) => ({ priceUsdCents, netJpy, profitJpy: netJpy - 50_000 });
const preview = (over: object = {}): ProfitPreviewData => ({
  ok: true, costBasis: "base_price", floorUsdCents: 40_000, targetUsdCents: 45_000, atFloor: at(40_000, 50_500), atTarget: at(45_000, 57_000), current: null, pausedReason: null, fxRateDate: null, ...over,
});

describe("what a sale leaves at the price on the screen", () => {
  it("is the server's own number at its prices, and in line with them in between", () => {
    expect(takeHomeAt(preview(), "450.00")).toEqual({ netJpy: 57_000, profitJpy: 7_000 });
    expect(takeHomeAt(preview(), "500")).toEqual({ netJpy: 63_500, profitJpy: 13_500 });
    expect(takeHomeAt(preview(), "300")).toEqual({ netJpy: 37_500, profitJpy: -12_500 });
  });

  it("says nothing it cannot work out", () => {
    expect(takeHomeAt(null, "450")).toBeNull();
    expect(takeHomeAt({ ok: false, reasons: [], messages: [] }, "450")).toBeNull();
    expect(takeHomeAt(preview(), "")).toBeNull();
    const onePrice = preview({ targetUsdCents: 40_000, atTarget: at(40_000, 50_500) });
    expect(takeHomeAt(onePrice, "400")).toEqual({ netJpy: 50_500, profitJpy: 500 });
    expect(takeHomeAt(onePrice, "450")).toBeNull();
    // With the same profit as on BASE the lowest and the normal price are one: the second point is above.
    expect(takeHomeAt(preview({ targetUsdCents: 40_000, atTarget: at(40_000, 50_500), atDouble: at(80_000, 102_500) }), "450")).toEqual({ netJpy: 57_000, profitJpy: 7_000 });
  });
});

describe("eBay's item specifics in Japanese", () => {
  it("keeps eBay's own name visible, and unknown names as they are", () => {
    expect(aspectLabel("Metal Purity")).toBe("金属の純度 Metal Purity");
    expect(aspectWord("Metal Purity")).toBe("金属の純度");
    expect(aspectLabel("Blade Edge")).toBe("Blade Edge");
  });
});
