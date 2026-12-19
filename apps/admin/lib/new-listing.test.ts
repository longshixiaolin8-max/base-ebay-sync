import { NEW_LISTING_CONDITIONS, NEW_LISTING_MAX_PHOTOS, NEW_LISTING_TARGETS } from "@ai-ec/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase-client", () => ({ getSupabaseClient: () => ({}) }));
const { CONDITIONS, fitSize, inBatches, MAX_PHOTOS, publishProgressText, serverMessage, TARGETS } = await import("./new-listing");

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
    expect(serverMessage(new Error(JSON.stringify({ error: "invalid", message: "商品名を入力してください。" })))).toBe("商品名を入力してください。");
    expect(serverMessage(new Error("plain"))).toBe("plain");
  });
});
