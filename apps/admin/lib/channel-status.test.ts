import { describe, expect, it } from "vitest";
import { channelStatusList, channelStatusView, productOriginLabel } from "./channel-status";

describe("channelStatusView", () => {
  it("says where each site is, and why it is not through", () => {
    expect(channelStatusView({ channel: "base", status: "published", lastError: "old" })).toEqual({ site: "BASE", label: "出品中", tone: "ok", detail: null });
    expect(channelStatusView({ channel: "ebay", status: "pending_approval" })).toMatchObject({ site: "eBay", tone: "wait", label: expect.stringContaining("確認待ち") });
    expect(channelStatusView({ channel: "base", status: "failed", lastError: "BASE が一時的に応答しませんでした。" })).toMatchObject({
      tone: "bad",
      detail: "BASE が一時的に応答しませんでした。",
    });
    expect(channelStatusView({ channel: "ebay", status: "retry_queued" })).toMatchObject({ label: "再試行中", tone: "wait" });
    expect(channelStatusView({ channel: "base", status: "waiting", lastError: "BASE が接続されていません。" })).toMatchObject({ label: "接続待ち", detail: "BASE が接続されていません。" });
    expect(channelStatusView({ channel: "ebay", status: "something_new" })).toMatchObject({ label: "something_new", tone: "wait" });
  });

  it("says a live eBay listing is still selling when its last change was refused, and why", () => {
    expect(channelStatusView({ channel: "ebay", status: "published", lastError: "Listing titles are limited to 80 characters." })).toEqual({
      site: "eBay",
      label: "出品中(最後の変更は届いていません)",
      tone: "bad",
      detail: "英語のタイトルが長すぎます(80文字まで)。商品名を短くしてください。\n届いた英語の文: Listing titles are limited to 80 characters.",
    });
    expect(channelStatusView({ channel: "ebay", status: "published", lastError: null })).toMatchObject({ label: "出品中", tone: "ok", detail: null });
  });

  it("lists BASE before eBay", () => {
    expect(channelStatusList([{ channel: "ebay", status: "published" }, { channel: "base", status: "published" }]).map((v) => v.site)).toEqual(["BASE", "eBay"]);
  });

  it("shows why a product is not on eBay yet when there is no eBay row (the first real listing)", () => {
    const base = [{ channel: "base", status: "published" }];
    const held = channelStatusList(base, { hold: { reasons: ["商品の状態の記載が矛盾しています（新品と中古の両方など）"] } });
    expect(held.map((v) => [v.site, v.tone])).toEqual([["BASE", "ok"], ["eBay", "bad"]]);
    expect(held[1]!.detail).toMatch(/矛盾/);
    expect(channelStatusList(base, { hasDraft: true })[1]).toMatchObject({ site: "eBay", tone: "wait" });
    // Nothing known about eBay: nothing invented. A real eBay row always wins.
    expect(channelStatusList(base)).toHaveLength(1);
    expect(channelStatusList([...base, { channel: "ebay", status: "published" }], { hold: { reasons: ["x"] } })[1]).toMatchObject({ label: "出品中" });
  });

  it("says that a change on BASE has not reached a live listing, and why", () => {
    const live = { channel: "ebay", status: "published", lastError: null };
    const view = channelStatusList([live], { hold: { reasons: ["状態が書かれていません"] }, outdated: true })[0]!;
    expect(view).toMatchObject({ label: "出品中(直した内容は届いていません)", tone: "bad" });
    expect(view.detail).toContain("状態が書かれていません");
    // Being written now, or refused by eBay for a reason of its own: not this.
    expect(channelStatusList([live], { hold: null, outdated: true })[0]).toMatchObject({ label: "出品中", tone: "ok" });
    expect(channelStatusList([{ ...live, status: "delisted" }], { hold: { reasons: ["x"] }, outdated: true })[0]).toMatchObject({ label: "出品は終了しています" });
  });
});

describe("productOriginLabel", () => {
  it("never says a product made in this app came from eBay", () => {
    expect(productOriginLabel({ sku: "app-NL00000000000000A1", sourceChannel: "ebay" })).toMatch(/^このサービス/);
    expect(productOriginLabel({ sku: "base-100000001", sourceChannel: "base" })).toBe("BASE");
    expect(productOriginLabel({ sku: "EB-1", sourceChannel: "ebay" })).toBe("eBay");
  });

  it("does not call a BASE item on sale when BASE hides it or no longer has it", () => {
    const base = (lastError: string | null) => channelStatusView({ channel: "base", status: "published", lastError });
    expect(base(null).label).toBe("出品中");
    expect(base("hidden")).toMatchObject({ label: "非公開(BASE のお店には出ていません)", tone: "wait" });
    expect(base("gone")).toMatchObject({ label: "BASE のお店に見つかりません", tone: "bad" });
  });
});
