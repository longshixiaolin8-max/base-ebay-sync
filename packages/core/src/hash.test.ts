import { describe, expect, it } from "vitest";
import { contentHash, draftBasisForNewPrice, draftFreshness, draftPriceCents, repriceUsdForBaseChange } from "./hash.js";

const product = { title: "陶器のカップ", descriptionJa: "<p>新品です</p>", priceJpy: 3000, images: ["https://img/1.jpg"] };
const hashOf = (p: typeof product) => contentHash({ title: p.title, descriptionHtml: p.descriptionJa, priceJpy: p.priceJpy, images: p.images });
const draftFor = (p: typeof product) => ({ sourceContentHash: hashOf(p), sourcePriceJpy: p.priceJpy });

describe("draftFreshness", () => {
  it("is current when nothing changed", () => {
    expect(draftFreshness(draftFor(product), { ...product, contentHash: hashOf(product) })).toBe("current");
  });

  it("is price_changed when only the price changed", () => {
    const now = { ...product, priceJpy: 3500 };
    expect(draftFreshness(draftFor(product), { ...now, contentHash: hashOf(now) })).toBe("price_changed");
  });

  it.each([
    ["title", { title: "陶器のマグ" }],
    ["description", { descriptionJa: "<p>中古です</p>" }],
    ["images", { images: ["https://img/2.jpg"] }],
  ])("is stale when the %s changed, even together with the price", (_field, change) => {
    const now = { ...product, ...change, priceJpy: 3500 };
    expect(draftFreshness(draftFor(product), { ...now, contentHash: hashOf(now) })).toBe("stale");
    const samePrice = { ...product, ...change };
    expect(draftFreshness(draftFor(product), { ...samePrice, contentHash: hashOf(samePrice) })).toBe("stale");
  });

  it("is stale for a draft written before the source price was recorded", () => {
    const now = { ...product, priceJpy: 3500 };
    expect(draftFreshness({ sourceContentHash: hashOf(product), sourcePriceJpy: null }, { ...now, contentHash: hashOf(now) })).toBe(
      "stale",
    );
  });

  it("ignores image order, like contentHash", () => {
    const two = { ...product, images: ["https://img/1.jpg", "https://img/2.jpg"] };
    const now = { ...two, images: ["https://img/2.jpg", "https://img/1.jpg"], priceJpy: 2800 };
    expect(draftFreshness(draftFor(two), { ...now, contentHash: hashOf(now) })).toBe("price_changed");
  });
});

describe("repriceUsdForBaseChange", () => {
  it("moves the USD price in proportion to the yen price, to the cent", () => {
    expect(repriceUsdForBaseChange(24.5, 3000, 3500)).toBe(28.58);
    expect(repriceUsdForBaseChange(24.5, 3000, 2700)).toBe(22.05);
  });

  it("refuses a non-positive input instead of producing a zero or negative price", () => {
    expect(() => repriceUsdForBaseChange(24.5, 0, 3500)).toThrow();
    expect(() => repriceUsdForBaseChange(24.5, 3000, 0)).toThrow();
    expect(() => repriceUsdForBaseChange(0, 3000, 3500)).toThrow();
  });
});

describe("draftBasisForNewPrice", () => {
  const at = (change: Partial<typeof product>) => {
    const now = { ...product, ...change };
    return { ...now, contentHash: hashOf(now) };
  };
  const choose = (cents: number, now: ReturnType<typeof at>) => ({ ...draftFor(product), ...draftBasisForNewPrice(draftFor(product), now), suggestedPriceUsd: cents });

  it("takes the price as made for BASE's of now, and leaves a stale draft stale", () => {
    const pricier = at({ priceJpy: 3500 });
    expect(draftPriceCents(choose(5000, pricier), pricier)).toBe(5000);
    const both = at({ priceJpy: 3500, title: "陶器のマグ" });
    expect(choose(5000, both)).toMatchObject({ sourcePriceJpy: 3500, sourceContentHash: hashOf(product) });
    expect(draftFreshness(choose(5000, both), both)).toBe("stale");
    // The old text at the new price is not what the English was marked for: written again, not guessed.
    expect(draftFreshness(choose(5000, both), pricier)).toBe("stale");
  });

  it("does not mark a price of 0 yen, which nothing can be scaled from", () => {
    expect(draftBasisForNewPrice(draftFor(product), at({ priceJpy: 0 }))).toEqual({});
    expect(draftBasisForNewPrice(draftFor(product), at({ priceJpy: 0, title: "陶器のマグ" }))).toEqual({});
  });
});
