import { describe, expect, it } from "vitest";
import { marketQuery, priceVerdict, summarizeMarket, type MarketListing } from "./market-prices.js";

const listing = (itemId: string, priceCents: number, extra: Partial<MarketListing> = {}): MarketListing => ({
  itemId,
  title: itemId,
  priceCents,
  currency: "USD",
  shippingCents: null,
  condition: "Used",
  url: null,
  imageUrl: null,
  country: "US",
  ...extra,
});

describe("market query", () => {
  it("keeps letters and digits, at most 8 words", () => {
    expect(marketQuery("Vintage Silver Bangle, 925 Sterling — Made in Japan (Handmade) 6.5cm wide gift")).toBe(
      "Vintage Silver Bangle 925 Sterling Made in Japan",
    );
    expect(marketQuery("ＮＥＷ　Ｓｉｌｖｅｒ")).toBe("NEW Silver");
  });
});

describe("market range", () => {
  it("uses USD listings only, leaves out the seller's own, and finds the middle", () => {
    const s = summarizeMarket(
      [
        listing("a", 1000, { shippingCents: 500 }),
        listing("b", 2000, { country: "JP", shippingCents: 0 }),
        listing("c", 3000),
        listing("d", 4000, { country: "JP" }),
        listing("own", 1),
        listing("gbp", 9999, { currency: "GBP" }),
      ],
      120,
      new Set(["own"]),
    );
    expect(s).toMatchObject({ count: 4, totalFound: 120, minCents: 1000, medianCents: 2500, maxCents: 4000, fromJapan: 2, medianWithShippingCents: 1750 });
    expect(s.p25Cents).toBe(1750);
    expect(s.p75Cents).toBe(3250);
    expect(s.examples.map((e) => e.itemId)).toEqual(["a", "b", "c", "d"]);
  });

  it("says nothing is a range when too few were found", () => {
    const s = summarizeMarket([listing("a", 1000)], 1);
    expect(priceVerdict(1000, s)).toEqual({ level: "none", text: "似た出品が 1件しか見つからず、相場とは言えません。" });
    expect(summarizeMarket([], 0)).toMatchObject({ count: 0, medianCents: null, examples: [] });
  });

  it("places the seller's price low, middle or high", () => {
    const s = summarizeMarket([1000, 2000, 3000, 4000, 5000].map((p, i) => listing(String(i), p)), 5);
    expect(priceVerdict(1500, s).level).toBe("low");
    expect(priceVerdict(3000, s).level).toBe("middle");
    expect(priceVerdict(4500, s).level).toBe("high");
    expect(priceVerdict(null, s).level).toBe("none");
  });
});
