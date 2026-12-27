import { describe, expect, it } from "vitest";
import { chosenProducts, ebayBadge } from "./product-list";

describe("the product list", () => {
  it("says where each product stands on eBay, and why eBay refused it", () => {
    const badge = (ebayListingStatus: string | null, ebayListingError: string | null = null) => ebayBadge({ ebayListingStatus, ebayListingError });
    expect(badge(null)).toEqual({ label: "未出品", tone: "neutral" });
    expect(badge("pending_approval")).toEqual({ label: "確認待ち", tone: "warn" });
    expect(badge("published", " ")).toEqual({ label: "公開中", tone: "ok" });
    expect(badge("published", "No <Item.Country> exists")).toMatchObject({ label: "公開中(変更が届いていません)", tone: "error", why: expect.stringContaining("発送元の国") });
    expect(badge("error", "No <Item.Country> exists")).toMatchObject({ label: "直す必要あり", tone: "error", why: expect.stringContaining("発送元の国") });
    expect(badge("delisted", "ended")).toEqual({ label: "終了", tone: "neutral" });
  });

  it("keeps what was chosen on another page, with the newest state of what is on this one", () => {
    const chosen = new Map([["a", { id: "a", state: "old" }], ["b", { id: "b", state: "old" }]]);
    expect(chosenProducts(chosen, [{ id: "b", state: "new" }, { id: "c", state: "new" }])).toEqual([
      { id: "a", state: "old" },
      { id: "b", state: "new" },
    ]);
  });
});
