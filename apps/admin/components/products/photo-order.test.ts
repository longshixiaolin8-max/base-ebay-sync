import { describe, expect, it } from "vitest";
import { movePhoto, photoEditPlace } from "./photo-order";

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
