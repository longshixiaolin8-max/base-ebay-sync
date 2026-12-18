import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EBAY_MAX_IMAGES, ebayImagePlan, ebayImagePlanNote, readImageSize } from "./listing-images.js";

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, "__fixtures__", "images", name)));

describe("readImageSize", () => {
  it.each([
    ["photo-1280x960.jpg", 1280, 960],
    ["photo-480x360.jpg", 480, 360],
    ["photo-exif-640x800.jpg", 640, 800],
    ["progressive-1000x500.jpg", 1000, 500],
    ["photo-1200x1200.png", 1200, 1200],
    ["photo-300x200.gif", 300, 200],
    ["photo-800x600.webp", 800, 600],
    ["photo-512x700.webp", 512, 700],
  ])("reads %s", (name, width, height) => {
    expect(readImageSize(fixture(name))).toEqual({ width, height });
  });

  it("reads a JPEG whose frame comes after a 30KB EXIF block, from the first 64KB only", () => {
    const bytes = fixture("photo-exif-640x800.jpg");
    expect(bytes.length).toBeGreaterThan(30_000);
    expect(readImageSize(bytes.slice(0, 64 * 1024))).toEqual({ width: 640, height: 800 });
  });

  it("returns null when the bytes stop before the size, or are not an image", () => {
    expect(readImageSize(fixture("photo-exif-640x800.jpg").slice(0, 1000))).toBeNull();
    expect(readImageSize(fixture("photo-1200x1200.png").slice(0, 10))).toBeNull();
    expect(readImageSize(new TextEncoder().encode("<html>not found</html>"))).toBeNull();
    expect(readImageSize(new Uint8Array())).toBeNull();
  });
});

describe("ebayImagePlan", () => {
  const big: [number, number] = [1280, 1280];

  it("sends every BASE photo (up to 20) when each is at least 500px on its longest side", () => {
    const images = Array.from({ length: 20 }, (_, i) => `https://img/${i}.jpg`);
    const sizes = Object.fromEntries(images.map((u) => [u, big] as const));
    const plan = ebayImagePlan(images, sizes);
    expect(plan.use).toEqual(images);
    expect(plan.tooSmall).toEqual([]);
    expect(ebayImagePlanNote(plan)).toBeUndefined();
  });

  it("leaves off photos under 500px on the longest side, keeping BASE's order", () => {
    const plan = ebayImagePlan(["a", "b", "c", "d"], { a: big, b: [480, 360], c: [360, 500], d: [499, 499] });
    expect(plan.use).toEqual(["a", "c"]);
    expect(plan.tooSmall).toEqual(["b", "d"]);
    expect(ebayImagePlanNote(plan)).toContain("写真2枚は小さすぎるため");
  });

  it("sends photos it could not measure and lets eBay decide", () => {
    const plan = ebayImagePlan(["a", "b"], { a: null });
    expect(plan.use).toEqual(["a", "b"]);
    expect(plan.unmeasured).toEqual(["a", "b"]);
    expect(ebayImagePlan(["a"], undefined).use).toEqual(["a"]);
  });

  it("stops at eBay's 24", () => {
    const images = Array.from({ length: 30 }, (_, i) => `u${i}`);
    const plan = ebayImagePlan(images, {});
    expect(plan.use).toHaveLength(EBAY_MAX_IMAGES);
    expect(plan.overLimit).toEqual(images.slice(24));
  });
});
