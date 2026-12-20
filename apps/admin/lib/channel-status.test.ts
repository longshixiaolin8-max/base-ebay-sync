import { describe, expect, it } from "vitest";
import { channelStatusList, channelStatusView } from "./channel-status";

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

  it("lists BASE before eBay", () => {
    expect(channelStatusList([{ channel: "ebay", status: "published" }, { channel: "base", status: "published" }]).map((v) => v.site)).toEqual(["BASE", "eBay"]);
  });
});
