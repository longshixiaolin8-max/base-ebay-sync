import { describe, expect, it } from "vitest";
import { dropIndex, movePhoto, movePhotoTo, photoEditPlace } from "./photo-order";
import { baseReorderEndMessage, progressPercent } from "./photo-order";

describe("photo order", () => {
  it("moves one photo a place earlier or later, never off the ends", () => {
    expect(movePhoto(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(movePhoto(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(movePhoto(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(movePhoto(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });

  it("says where a product's photos are changed", () => {
    expect(photoEditPlace({ sku: "base-1", sourceChannel: "base" }, false)).toBe("base");
    expect(photoEditPlace({ sku: "app-1", sourceChannel: "ebay" }, false)).toBe("here");
    expect(photoEditPlace({ sku: "app-1", sourceChannel: "ebay" }, true)).toBe("app_on_base");
    expect(photoEditPlace({ sku: "shopify-1", sourceChannel: "shopify" }, false)).toBe("none");
  });
});

describe("moving a photo by dragging", () => {
  it("puts the photo at its new place, the others keeping their order", () => {
    expect(movePhotoTo(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(movePhotoTo(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(movePhotoTo(["a", "b"], 1, 1)).toEqual(["a", "b"]);
    expect(movePhotoTo(["a", "b"], 0, 9)).toEqual(["b", "a"]);
  });

  it("finds the place under the finger from the other photos' middles", () => {
    const mids = [50, 150, 250, 350];
    expect(dropIndex(mids, 3, 10)).toBe(0);
    expect(dropIndex(mids, 3, 200)).toBe(2);
    expect(dropIndex(mids, 0, 160)).toBe(1);
    expect(dropIndex(mids, 0, 40)).toBe(0);
    expect(dropIndex(mids, 1, 999)).toBe(3);
  });
});

describe("BASE reorder messages", () => {
  it("says what happened, and how to carry on after a stop", () => {
    expect(baseReorderEndMessage({ status: "done", ebay: "queued" })).toEqual({ text: expect.stringContaining("eBay にも送りました"), ok: true });
    expect(baseReorderEndMessage({ status: "done", ebay: "not_listed" }).text).toBe("BASE の写真を新しい並びにしました。");
    expect(baseReorderEndMessage({ status: "conflict", message: "BASE 側で写真が先に変わっていた" })).toEqual({ text: "BASE 側で写真が先に変わっていた", ok: false });
    expect(baseReorderEndMessage({ status: "error", message: "止まりました。", progress: { done: 2, total: 7 } }).text).toContain("「続ける」");
  });
  it("turns steps into a percent", () => {
    expect(progressPercent({ done: 2, total: 7 })).toBe(29);
    expect(progressPercent({ done: 0, total: 0 })).toBe(0);
    expect(progressPercent({ done: 9, total: 7 })).toBe(100);
  });
});
