import { describe, expect, it } from "vitest";
import { describeEbayPage } from "./ebay-page";

const base = {
  linked: true as const,
  sku: "base-1",
  status: "published",
  listingId: "1",
  pageUrl: "https://www.ebay.com/itm/1",
  offerStatus: "PUBLISHED",
  ebayImageCount: 6,
  baseImageCount: 6,
  photosMatchBase: true,
};

describe("describeEbayPage", () => {
  it("confirms the photos when eBay shows exactly the BASE photos", () => {
    expect(describeEbayPage(base)).toEqual({
      state: "eBayで公開中です。",
      photos: "写真: BASEと同じ6枚が表示されています。",
      photosNeedAttention: false,
    });
  });

  it("flags different photos and says what the next sync will do", () => {
    const v = describeEbayPage({ ...base, ebayImageCount: 3, photosMatchBase: false });
    expect(v.photosNeedAttention).toBe(true);
    expect(v.photos).toContain("eBay 3枚 / BASE 6枚");
    expect(v.photos).toContain("置き換わります");
  });

  it("does not say BASE's photos will replace those of a listing the seller made on eBay", () => {
    const v = describeEbayPage({ ...base, ebayImageCount: 3, photosMatchBase: false, sellersOwn: true });
    expect(v).toMatchObject({ photosNeedAttention: false, photos: expect.stringContaining("置き換えません") });
  });

  it("flags a live listing with no photos", () => {
    const v = describeEbayPage({ ...base, ebayImageCount: 0, photosMatchBase: false });
    expect(v.photosNeedAttention).toBe(true);
    expect(v.photos).toContain("写真がありません");
  });

  it("has no photo line when nothing is public on eBay", () => {
    expect(describeEbayPage({ ...base, pageUrl: null, listingId: null, offerStatus: "UNPUBLISHED" })).toMatchObject({
      state: "eBayにはまだ公開されていません。",
      photos: null,
    });
    expect(describeEbayPage({ ...base, pageUrl: null, listingId: null, offerStatus: null }).state).toContain("見つかりません");
  });

  it("says which BASE photos are left off eBay as too small, and what to do", () => {
    const v = describeEbayPage({
      ...base,
      ebayImageCount: 5,
      baseImageCount: 6,
      photosMatchBase: true,
      skippedImageCount: 1,
      skippedImagesNote: "写真1枚は小さすぎるため(長い辺が500ピクセル未満)eBayに載せていません。",
    });
    expect(v.photos).toBe("写真: BASE 6枚のうち5枚を表示しています。写真1枚は小さすぎるため(長い辺が500ピクセル未満)eBayに載せていません。");
    expect(v.photosNeedAttention).toBe(true);
  });
});
