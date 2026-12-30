import { describe, expect, it } from "vitest";
import { baseBadge, baseStateOf, chosenProducts, ebayBadge, emptyListJa, oldBaseStateJa, productTabs } from "./product-list";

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

  it("says where each product stands on BASE, and never 公開中 for one BASE hides or no longer has", () => {
    const label = (listing?: { status: string; lastError?: string | null }) => baseBadge(baseStateOf(listing)).label;
    expect(label()).toBe("未出品");
    expect(label({ status: "published", lastError: null })).toBe("公開中");
    expect(label({ status: "published", lastError: "hidden" })).toBe("非公開");
    expect(label({ status: "published", lastError: "gone" })).toBe("見つかりません");
    expect(label({ status: "published", lastError: "an older failure" })).toBe("公開中");
    expect(label({ status: "failed", lastError: "hidden" })).toBe("出品できませんでした");
    expect(baseBadge("something new")).toEqual({ label: "準備中", tone: "warn" });
  });

  it("always shows the tabs per site, and the others only while they hold something", () => {
    const none = { both: 0, base_only: 3, ebay_only: 0, nowhere: 0, sold_out: 0, attention: 0, gone: 0 };
    expect(productTabs(3, none, "").map((t) => `${t.label} ${t.count}`)).toEqual(["すべて 3", "両方で公開中 0", "BASE だけ 3", "eBay だけ 0"]);
    expect(productTabs(3, { ...none, attention: 1 }, "").at(-1)).toEqual({ id: "attention", label: "直す必要あり", count: 1 });
    // The open one stays when its last product is dealt with.
    expect(productTabs(3, none, "sold_out").at(-1)).toMatchObject({ id: "sold_out", count: 0 });
    expect(emptyListJa("both", false)).toContain("まだありません");
    expect(emptyListJa("both", true)).toBe("該当する商品がありません。");
  });

  it("says when the BASE states can be old, and not for one failed read", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const ago = (minutes: number) => ({ connected: true, unreadSince: new Date(now - minutes * 60_000).toISOString() });
    const on = [{ baseListingState: "published" }];
    expect(oldBaseStateJa({ connected: true, unreadSince: null }, on, now)).toBeNull();
    expect(oldBaseStateJa(ago(14), on, now)).toBeNull();
    expect(oldBaseStateJa(ago(25), on, now)).toContain("25分前から");
    expect(oldBaseStateJa(ago(47 * 60 + 59), on, now)).toContain("47時間前から");
    expect(oldBaseStateJa(ago(72 * 60), on, now)).toContain("3日前から");
    expect(oldBaseStateJa({ connected: false, unreadSince: null }, on, now)).toContain("つながっていません");
    // Nothing from BASE on the page: nothing that could be old. An answer without it says nothing either.
    expect(oldBaseStateJa({ connected: false, unreadSince: null }, [{ baseListingState: null }], now)).toBeNull();
    expect(oldBaseStateJa(undefined, on, now)).toBeNull();
    expect(oldBaseStateJa({ connected: true, unreadSince: "?" }, on, now)).toBeNull();
  });

  it("keeps what was chosen on another page, with the newest state of what is on this one", () => {
    const chosen = new Map([["a", { id: "a", state: "old" }], ["b", { id: "b", state: "old" }]]);
    expect(chosenProducts(chosen, [{ id: "b", state: "new" }, { id: "c", state: "new" }])).toEqual([
      { id: "a", state: "old" },
      { id: "b", state: "new" },
    ]);
  });
});
