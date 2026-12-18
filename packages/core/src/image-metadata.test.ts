import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readExifOrientation, stripImageMetadata } from "./image-metadata.js";
import { readImageSize } from "./listing-images.js";

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, "__fixtures__", "images", name)));
const contains = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle, "latin1"));

/** Bytes from the first JPEG start-of-scan marker to the end: the compressed pixels. */
function jpegScan(b: Uint8Array): Uint8Array {
  for (let i = 2; i < b.length - 1; ) {
    if (b[i + 1] === 0xda) return b.subarray(i);
    i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
  }
  throw new Error("no scan");
}

/** The orientation the stripped JPEG still declares, read the same way a viewer would. */
function jpegOrientation(b: Uint8Array): number | null {
  for (let i = 2; i < b.length - 1; ) {
    const marker = b[i + 1]!;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker === 0xda) return null;
    if (marker === 0xe1 && Buffer.from(b.subarray(i + 4, i + 10)).toString("latin1") === "Exif\0\0") {
      return readExifOrientation(b.subarray(i + 10, i + 2 + len));
    }
    i += 2 + len;
  }
  return null;
}

describe("stripImageMetadata: JPEG", () => {
  it("removes GPS, camera, comment and XMP, keeps the pixels and the sideways orientation", () => {
    const input = fixture("meta-gps-orient6.jpg");
    expect(contains(input, "TestCam")).toBe(true);
    expect(contains(input, "Taro")).toBe(true);

    const out = stripImageMetadata(input)!;

    expect(out.mimeType).toBe("image/jpeg");
    expect(out.removed.sort()).toEqual(["EXIF", "XMP", "comment"]);
    for (const leak of ["TestCam", "Model-X", "Taro", "xmpmeta", "Software"]) expect(contains(out.bytes, leak)).toBe(false);
    // The only EXIF left is the Orientation tag, which holds no position.
    expect(jpegOrientation(out.bytes)).toBe(6);
    expect(Buffer.from(jpegScan(out.bytes)).equals(Buffer.from(jpegScan(input)))).toBe(true);
    expect(readImageSize(out.bytes)).toEqual(readImageSize(input));
    expect(out.bytes.length).toBeLessThan(input.length);
  });

  it("drops EXIF entirely when the photo is already upright", () => {
    const out = stripImageMetadata(fixture("meta-gps-orient1.jpg"))!;
    expect(out.removed).toEqual(["EXIF"]);
    expect(contains(out.bytes, "Exif")).toBe(false);
  });

  it("leaves a clean photo's bytes as they were, and a second pass changes nothing", () => {
    const clean = fixture("photo-1280x960.jpg");
    const once = stripImageMetadata(clean)!;
    expect(once.removed).toEqual([]);
    expect(Buffer.from(once.bytes).equals(Buffer.from(clean))).toBe(true);

    const stripped = stripImageMetadata(fixture("meta-gps-orient6.jpg"))!.bytes;
    const twice = stripImageMetadata(stripped)!;
    expect(twice.removed).toEqual(["EXIF"]); // only the orientation block, rebuilt identically
    expect(Buffer.from(twice.bytes).equals(Buffer.from(stripped))).toBe(true);
  });

  it("handles progressive JPEGs (several scans) and large EXIF blocks", () => {
    for (const name of ["progressive-1000x500.jpg", "photo-exif-640x800.jpg"]) {
      const input = fixture(name);
      const out = stripImageMetadata(input)!;
      expect(Buffer.from(jpegScan(out.bytes)).equals(Buffer.from(jpegScan(input)))).toBe(true);
      expect(readImageSize(out.bytes)).toEqual(readImageSize(input));
    }
  });

  it("reads little-endian EXIF orientation too", () => {
    const le = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0]);
    expect(readExifOrientation(le)).toBe(8);
    expect(readExifOrientation(le.subarray(0, 12))).toBeNull();
  });

  it("refuses a truncated file instead of sending it half-cleaned", () => {
    const input = fixture("meta-gps-orient6.jpg");
    expect(stripImageMetadata(input.subarray(0, 40))).toBeNull();
  });
});

describe("stripImageMetadata: PNG, WebP, GIF", () => {
  it("PNG: removes eXIf and text chunks, keeps image chunks", () => {
    const input = fixture("meta-text.png");
    const out = stripImageMetadata(input)!;
    expect(out.mimeType).toBe("image/png");
    expect(out.removed.sort()).toEqual(["EXIF", "text"]);
    for (const chunk of ["eXIf", "tEXt", "iTXt", "Taro", "TestCam"]) expect(contains(out.bytes, chunk)).toBe(false);
    for (const chunk of ["IHDR", "IDAT", "IEND"]) expect(contains(out.bytes, chunk)).toBe(true);
    expect(readImageSize(out.bytes)).toEqual({ width: 64, height: 48 });
  });

  it("WebP: removes EXIF and XMP chunks and fixes the container header", () => {
    const input = fixture("meta-exif.webp");
    const out = stripImageMetadata(input)!;
    expect(out.mimeType).toBe("image/webp");
    expect(out.removed.sort()).toEqual(["EXIF", "XMP"]);
    for (const leak of ["EXIF", "XMP ", "TestCam", "xmpmeta"]) expect(contains(out.bytes, leak)).toBe(false);
    const riffSize = Buffer.from(out.bytes).readUInt32LE(4);
    expect(riffSize).toBe(out.bytes.length - 8);
    expect(out.bytes[20]! & 0x0c).toBe(0); // VP8X no longer announces EXIF/XMP
    expect(readImageSize(out.bytes)).toEqual({ width: 64, height: 48 });
  });

  it("GIF: removes comments, keeps frames and the loop setting", () => {
    for (const name of ["meta-comment.gif", "meta-animated.gif"]) {
      const out = stripImageMetadata(fixture(name))!;
      expect(out.mimeType).toBe("image/gif");
      expect(out.removed).toEqual(["comment"]);
      expect(contains(out.bytes, "Taro")).toBe(false);
      expect(out.bytes[out.bytes.length - 1]).toBe(0x3b);
    }
    expect(contains(stripImageMetadata(fixture("meta-animated.gif"))!.bytes, "NETSCAPE")).toBe(true);
    expect(stripImageMetadata(fixture("photo-300x200.gif"))!.removed).toEqual([]);
  });

  it("refuses formats it cannot clean", () => {
    expect(stripImageMetadata(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(stripImageMetadata(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]))).toBeNull(); // HEIC
    expect(stripImageMetadata(new Uint8Array())).toBeNull();
  });
});
