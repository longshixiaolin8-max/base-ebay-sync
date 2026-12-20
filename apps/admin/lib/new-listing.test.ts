import { NEW_LISTING_CONDITIONS, NEW_LISTING_MAX_PHOTOS, NEW_LISTING_TARGETS } from "@ai-ec/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase-client", () => ({ getSupabaseClient: () => ({}) }));
const { partialLines, appendAnswers, CONDITIONS, defaultTarget, fillEmptyFromDraft, missingChannels, fitSize, inBatches, MAX_PHOTOS, photoDraftCacheKey, publishProgressText, serverMessage, TARGETS } = await import(
  "./new-listing"
);

describe("new listing screen helpers", () => {
  it("offers exactly the conditions and targets the server accepts", () => {
    expect(CONDITIONS.map((c) => [c.key, c.label])).toEqual(NEW_LISTING_CONDITIONS.map((c) => [c.key, c.label]));
    expect(TARGETS.map((t) => t.key).sort()).toEqual([...NEW_LISTING_TARGETS].sort());
    expect(MAX_PHOTOS).toBe(NEW_LISTING_MAX_PHOTOS);
  });

  it("shrinks to 1600px on the longest side and never enlarges", () => {
    expect(fitSize(4032, 3024)).toEqual({ width: 1600, height: 1200 });
    expect(fitSize(3024, 4032)).toEqual({ width: 1200, height: 1600 });
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("runs work a few at a time and covers every item once", async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await inBatches([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      seen.push(n);
      running--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("says where publishing got to, and shows the server's own message", () => {
    expect(publishProgressText({ status: "continuing", imagesAdded: 2, photoCount: 5 }, 5)).toContain("2 / 5");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "drafting" }, 3)).toContain("確認待ち");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "not_requested" }, 3)).toContain("写真 3 枚");
    expect(publishProgressText({ status: "continuing", imagesAdded: 1, photoCount: 4 }, 4, "ebay")).toBe("写真を eBay に送っています(1 / 4 枚)…");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "drafting" }, 4, "ebay")).not.toContain("BASE");
    expect(publishProgressText(null, 4, "ebay")).not.toContain("BASE");
    expect(serverMessage(new Error(JSON.stringify({ error: "invalid", message: "商品名を入力してください。" })))).toBe("商品名を入力してください。");
    expect(serverMessage(new Error("plain"))).toBe("plain");
  });

  it("fills only the fields the seller left empty with the photo draft", () => {
    const draft = { titleJa: " PS4 ストリートファイター6 ", descriptionJa: "PS4用ソフトです。" };
    expect(fillEmptyFromDraft({ titleJa: "", descriptionJa: "  ", price: "3500" }, draft)).toEqual({
      titleJa: "PS4 ストリートファイター6",
      descriptionJa: "PS4用ソフトです。",
      price: "3500",
    });
    expect(fillEmptyFromDraft({ titleJa: "自分の名前", descriptionJa: "自分の説明" }, draft)).toEqual({ titleJa: "自分の名前", descriptionJa: "自分の説明" });
    expect(fillEmptyFromDraft({ titleJa: "", descriptionJa: "" }, { titleJa: "", descriptionJa: "" })).toEqual({ titleJa: "", descriptionJa: "" });
  });

  it("adds the seller's answers to the description as lines, in code, once each", () => {
    const answers = [
      { field: "size", answer: " 全長 18cm " },
      { field: "brand", answer: "" },
      { field: "accessories_note", answer: "箱\nあり" },
    ];
    expect(appendAnswers("シルバーのブレスレットです。\n", answers)).toBe("シルバーのブレスレットです。\n\n・サイズ: 全長 18cm\n・補足: 箱 あり");
    expect(appendAnswers("", [{ field: "condition", answer: "動作確認済み" }])).toBe("・状態: 動作確認済み");
    const once = appendAnswers("説明", [{ field: "size", answer: "M" }]);
    expect(appendAnswers(once, [{ field: "size", answer: "M" }])).toBe(once);
    expect(appendAnswers("説明", [{ field: "size", answer: "  " }])).toBe("説明");
  });

  it("keys a kept draft by the listing and its photos, so new photos ask again", () => {
    expect(photoDraftCacheKey("l1", ["a.jpg", "b.jpg"])).not.toBe(photoDraftCacheKey("l1", ["a.jpg"]));
  });
});

describe("出品先 by connected channels", () => {
  it("starts on the channel the seller actually uses", () => {
    expect(defaultTarget({ base: true, ebay: false })).toBe("base");
    expect(defaultTarget({ base: false, ebay: true })).toBe("ebay");
    expect(defaultTarget({ base: true, ebay: true })).toBe("both");
    expect(defaultTarget(null)).toBe("both");
  });

  it("names the channels a target still needs", () => {
    expect(missingChannels("both", { base: true, ebay: false })).toEqual(["eBay"]);
    expect(missingChannels("base", { base: true, ebay: false })).toEqual([]);
    expect(missingChannels("ebay", { base: true, ebay: false })).toEqual(["eBay"]);
    expect(missingChannels("ebay", null)).toEqual([]);
  });
});

describe("「BASE と eBay」 sent to each site", () => {
  it("says which site is through and why the other is not", () => {
    const r = { status: "partial" as const, productId: "p", base: { state: "done" as const }, ebay: { state: "waiting" as const, message: "eBay が接続されていません。" } };
    expect(partialLines(r)).toEqual(["BASE: 出品しました。", "eBay: 待機中です。eBay が接続されていません。"]);
    expect(publishProgressText(r, 1, "both")).toContain("BASE: 出品しました。");
    expect(publishProgressText({ status: "continuing", imagesAdded: 3, photoCount: 4 }, 2, "both")).toContain("BASE と eBay");
  });
});
