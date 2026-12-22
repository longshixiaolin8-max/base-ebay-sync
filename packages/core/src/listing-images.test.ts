import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EBAY_MAX_IMAGES, ebayImagePlan, ebayImagePlanNote, readImageSize, ebayHostedImageSize, isEbayHostedImage } from "./listing-images.js";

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

describe("photos already on eBay's picture server", () => {
  const SANDBOX_1280 = "https://i.sandbox.ebayimg.com/00/s/MTI4MFgxMjgw/z/IVIAAeSwgyFrKOMu/$_1.JPG?set_id=8800005007";
  const LIVE_1600x1200 = "https://i.ebayimg.com/00/s/MTYwMFgxMjAw/z/abcAAOSw/$_1.JPG";

  it("reads the size eBay stored the photo at from the URL", () => {
    expect(ebayHostedImageSize(SANDBOX_1280)).toEqual([1280, 1280]);
    expect(ebayHostedImageSize(LIVE_1600x1200)).toEqual([1600, 1200]);
    expect(ebayHostedImageSize("https://i.ebayimg.com/images/g/abc/s-l1600.jpg")).toBeNull();
    expect(ebayHostedImageSize("https://base-ec2.akamaized.net/00/s/MTI4MFgxMjgw/z/a.jpg")).toBeNull();
    expect(ebayHostedImageSize("https://i.ebayimg.com/00/s/!!!/z/a.jpg")).toBeNull();
    expect(isEbayHostedImage(SANDBOX_1280)).toBe(true);
    expect(isEbayHostedImage("https://ebayimg.com.evil.example/a.jpg")).toBe(false);
  });

  it("never calls them too small from the 400px thumbnail measured at the URL", () => {
    // What production had saved for a real product: every photo measured at 400x400.
    const plan = ebayImagePlan([SANDBOX_1280, "https://i.ebayimg.com/images/g/abc/s-l1600.jpg"], {
      [SANDBOX_1280]: [400, 400],
      "https://i.ebayimg.com/images/g/abc/s-l1600.jpg": [400, 400],
    });
    expect(plan.tooSmall).toEqual([]);
    expect(plan.use).toHaveLength(2);
    expect(plan.unmeasured).toEqual(["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]);
  });

  it("still leaves a genuinely small eBay photo off", () => {
    const small = "https://i.ebayimg.com/00/s/MzAwWDIwMA==/z/a/$_1.JPG"; // 300X200
    expect(ebayImagePlan([small], {}).tooSmall).toEqual([small]);
  });
});
