import { describe, expect, it } from "vitest";
import { ebayRefusalJa, splitEbayLinks } from "./ebay-refusal-copy";

describe("eBay's refusals in Japanese", () => {
  it.each([
    ["A user error has occurred. No <Item.Country> exists or <Item.Country> is specified as an empty tag", "発送元の国"],
    ["A user error has occurred. The item specific Metal is missing. Add Metal to this listing, enter a valid value, and then try again.", "必須項目「金属の種類」が空"],
    ['The item specific "Main Stone" is required.', "必須項目"],
    ["It looks like this listing is for an item you already have on eBay: Ring (123).", "同じ商品がもう eBay に"],
    ["The item cannot be listed or modified. The title and/or description may contain improper words, or the listing or seller may be in violation of eBay policy.", "使えない言葉"],
    ["This listing is on hold due to a policy violation. You may revise it to resolve the situation.", "止められています"],
    ["Selling limit exceeded. You can list 10 more items.", "上限に達しました"],
    ["You will be unable to list new items until payment is made.", "支払いが止まって"],
    ["Before you can list this item we need some additional information to create a seller's account.", "販売者登録"],
    ["The resolution for provided picture(s) does not meet eBay's Picture Policy requirements. Please only use pictures that are at least 500 pixels on the longest side.", "500ピクセル以上"],
    ["Listing titles are limited to 80 characters.", "長すぎます(80文字まで)"],
    ["The eBay listing associated with the inventory item, or the unpublished offer has invalid item condition information. ", "商品の状態"],
    ["The eBay listing associated with the inventory item, or the unpublished offer has invalid data in the associated Fulfillment policy. ", "「送料(配送)」"],
    ["The eBay listing associated with the inventory item, or the unpublished offer has invalid data in the associated Return policy. ", "「返品」"],
    ["Invalid inventory location. ", "発送元の住所"],
    ["Access token for ebay/default expired and no refresh token is stored", "つなぎ直して"],
    ["A system error has occurred. ", "一時的に"],
    ['eBay API error 503: <html>Service Unavailable</html>', "一時的に"],
  ])("%s", (english, ja) => {
    const shown = ebayRefusalJa(english);
    expect(shown.split("\n")[0]).toContain(ja);
    expect(shown).toContain("届いた英語の文: ");
  });

  it("shows an unknown refusal as eBay wrote it, cut when very long", () => {
    expect(ebayRefusalJa("Listing blocked")).toBe("eBay に送れませんでした。\n届いた英語の文: Listing blocked");
    expect(ebayRefusalJa("x".repeat(1000)).length).toBeLessThan(400);
  });

  it("leaves this service's own Japanese reasons alone", () => {
    const own = "今月のeBay同期回数の上限(100件)に達しました。";
    expect(ebayRefusalJa(own)).toBe(own);
  });

  it("keeps the link eBay gave for the next step, and links only to eBay", () => {
    const shown = ebayRefusalJa("You need the necessary selling privileges.\n\n次のステップ: https://www.ebay.com/sl/sell?x=1");
    expect(shown).toContain("販売者登録");
    expect(splitEbayLinks(shown).filter((p) => p.href)).toEqual([{ text: "https://www.ebay.com/sl/sell?x=1", href: "https://www.ebay.com/sl/sell?x=1" }]);
    for (const other of ["https://ebay.com.evil.test/a", "https://notebay.com/", "http://www.ebay.com/"]) {
      expect(splitEbayLinks(`見る ${other}`).every((p) => p.href === null)).toBe(true);
    }
  });
});
