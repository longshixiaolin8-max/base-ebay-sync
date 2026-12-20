import { describe, expect, it } from "vitest";
import {
  buildBaseDescription,
  hasFourByteChar,
  NEW_LISTING_CONDITIONS,
  newListingAppSku,
  newListingChannels,
  newListingIdentifier,
  preflightNewListing,
  type NewListingFields,
} from "./new-listing.js";
import { detectCondition } from "./rule-listing.js";

const OK: NewListingFields = {
  titleJa: "PS4 ストリートファイター6",
  descriptionJa: "ディスクに傷なし。",
  conditionKey: "no_marks",
  priceJpy: 3500,
  stock: 1,
  target: "both",
  photoCount: 3,
};

describe("new listing rules", () => {
  it("every condition choice is read by the rule engine as exactly one eBay condition (no AI needed)", () => {
    const expected: Record<string, string> = {
      new_sealed: "NEW",
      new_unused: "NEW_OTHER",
      like_new: "USED_EXCELLENT",
      no_marks: "USED_EXCELLENT",
      minor_marks: "USED_GOOD",
      marks: "USED_GOOD",
      poor: "USED_ACCEPTABLE",
      junk: "FOR_PARTS_OR_NOT_WORKING",
    };
    for (const c of NEW_LISTING_CONDITIONS) {
      const result = detectCondition("商品", buildBaseDescription("説明文", c.key));
      expect(result.condition, c.key).toBe(expected[c.key]);
    }
  });

  it("writes the condition once, replacing an earlier condition line", () => {
    const first = buildBaseDescription("説明", "marks");
    expect(first).toBe("説明\n\n【商品の状態】傷や汚れあり");
    expect(buildBaseDescription(first, "like_new")).toBe("説明\n\n【商品の状態】未使用に近い");
    expect(buildBaseDescription("", "new_unused")).toBe("【商品の状態】未使用");
    expect(buildBaseDescription("説明", null)).toBe("説明");
  });

  it("accepts a complete listing and names each missing fact in Japanese", () => {
    expect(preflightNewListing(OK)).toEqual([]);
    const problems = preflightNewListing({ titleJa: " ", descriptionJa: "", conditionKey: null, priceJpy: null, stock: 0, target: "x", photoCount: 0 });
    expect(problems.map((p) => p.field)).toEqual(["titleJa", "conditionKey", "priceJpy", "stock", "target", "photos"]);
    expect(problems[0]!.message).toMatch(/商品名/);
  });

  it("refuses emoji, prices that are not whole yen, and more photos than BASE holds", () => {
    expect(preflightNewListing({ ...OK, titleJa: "限定🎮" }).map((p) => p.field)).toEqual(["titleJa"]);
    expect(preflightNewListing({ ...OK, descriptionJa: "😊" }).map((p) => p.field)).toEqual(["descriptionJa"]);
    expect(preflightNewListing({ ...OK, priceJpy: 99.5 }).map((p) => p.field)).toEqual(["priceJpy"]);
    expect(preflightNewListing({ ...OK, photoCount: 21 }).map((p) => p.field)).toEqual(["photos"]);
    expect(hasFourByteChar("限定★モデル♪")).toBe(false);
  });

  it("makes a BASE item code without spaces, unique per listing", () => {
    expect(newListingIdentifier("0580e20b-57cc-4236-8e08-1d7230be53e7")).toBe("NL0580E20B57CC4236");
    expect(newListingIdentifier("0580e20b-57cc-4236-8e08-1d7230be53e7")).not.toMatch(/\s/);
    // eBay alone: a SKU that is never a BASE one and fits eBay's 50 characters.
    const sku = newListingAppSku("0580e20b-57cc-4236-8e08-1d7230be53e7");
    expect(sku).toBe("app-NL0580E20B57CC4236");
    expect(sku.startsWith("base-")).toBe(false);
    expect(sku.length).toBeLessThanOrEqual(50);
    expect(newListingChannels("ebay")).toEqual(["ebay"]);
    expect(newListingChannels("both")).toEqual(["base", "ebay"]);
    expect(newListingChannels("base")).toEqual(["base"]);
    expect(newListingChannels("amazon")).toEqual([]);
  });
});
