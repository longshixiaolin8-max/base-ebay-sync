import { describe, expect, it } from "vitest";
import { marketView, type MarketPricesResponse } from "./market-prices-copy";

const base: MarketPricesResponse = {
  query: "Silver Bangle",
  categoryId: "261988",
  ownCents: 6500,
  summary: {
    count: 40,
    totalFound: 812,
    minCents: 1999,
    p25Cents: 5000,
    medianCents: 6000,
    p75Cents: 7000,
    maxCents: 25000,
    medianWithShippingCents: 7500,
    fromJapan: 12,
    examples: [],
  },
  verdict: { level: "middle", text: "似た出品の中ほどの価格です。" },
  checkedAt: "2026-12-24T03:00:00Z",
  cached: false,
};

describe("market panel wording", () => {
  it("shows the middle range, extremes, shipping and the seller's own price", () => {
    const v = marketView(base);
    expect(v.range).toBe("多くは $50.00〜$70.00(真ん中 $60.00)");
    expect(v.lines).toEqual([
      "いちばん安い $19.99 ／ いちばん高い $250.00",
      "送料を足した真ん中 $75.00",
      "見つかった似た出品 812件のうち 40件で計算(日本から 12件)",
      "この商品の eBay の価格 $65.00",
    ]);
    expect(v.note).toContain("売れた価格ではありません");
    expect(v.note).toContain("「Silver Bangle」");
  });

  it("has no range when nothing was found", () => {
    const v = marketView({
      ...base,
      ownCents: null,
      summary: { ...base.summary, count: 0, totalFound: 0, minCents: null, p25Cents: null, medianCents: null, p75Cents: null, maxCents: null, medianWithShippingCents: null, fromJapan: 0 },
      verdict: { level: "none", text: "似た出品が 0件しか見つからず、相場とは言えません。" },
    });
    expect(v.range).toBeNull();
    expect(v.lines).toEqual([]);
  });
});
