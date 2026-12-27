/**
 * Which BASE photos can go on an eBay listing, by eBay's own published picture rules
 * (checked 2026-12-18 on developer.ebay.com):
 *  - Sell Inventory API, Product.imageUrls: "In almost any category at no cost, sellers can
 *    include up to 24 pictures in one listing." (12 per item in a multiple-variation group,
 *    which this platform does not create.) "URLs must use the "HTTPS" protocol."
 *  - Trading API PictureDetailsType: "all images must be at least 500 pixels on its longest
 *    side. If the image does not satisfy the 500 pixels requirement, the listing may be
 *    blocked."
 * BASE allows up to 20 photos (JPG, PNG, GIF; 10MB each), so the count always fits; GIF, PNG
 * and JPG keep their format on eBay. The rule this platform can break without checking is
 * the size: BASE takes photos of any size, so a small one is measured and left off eBay
 * instead of risking a blocked listing.
 */
export const EBAY_MAX_IMAGES = 24;
export const EBAY_MIN_IMAGE_LONG_SIDE_PX = 500;

export interface ImageSize {
  width: number;
  height: number;
}

/** Measured sizes by URL: [width, height], or null when the photo could not be read. */
export type ImageSizeMap = Record<string, [number, number] | null>;

/**
 * Width and height from the first bytes of a JPEG, PNG, GIF or WebP file, or null when
 * the bytes are not enough or not one of those formats. Reads headers only.
 */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  const b = bytes;
  const u16be = (i: number) => (b[i]! << 8) | b[i + 1]!;
  const u16le = (i: number) => b[i]! | (b[i + 1]! << 8);
  const u32be = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
  const valid = (s: ImageSize | null) => (s && s.width > 0 && s.height > 0 ? s : null);

  // PNG: signature, then IHDR's width and height.
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return valid({ width: u32be(16), height: u32be(20) });
  }
  // GIF87a / GIF89a: logical screen size.
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return valid({ width: u16le(6), height: u16le(8) });
  }
  // WebP (RIFF....WEBP): VP8 (lossy), VP8L (lossless) or VP8X (extended).
  if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (chunk === "VP8 ") return valid({ width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff });
    if (chunk === "VP8L") {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return valid({ width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 });
    }
    if (chunk === "VP8X") {
      return valid({ width: (b[24]! | (b[25]! << 8) | (b[26]! << 16)) + 1, height: (b[27]! | (b[28]! << 8) | (b[29]! << 16)) + 1 });
    }
    return null;
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) {
        i += 1; // fill byte
        continue;
      }
      // Markers without a length: TEM and RST0-7.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) return null; // end of image / start of scan before any frame
      const length = u16be(i + 2);
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        if (i + 8 >= b.length) return null;
        return valid({ width: u16be(i + 7), height: u16be(i + 5) });
      }
      i += 2 + length;
    }
    return null;
  }
  return null;
}

export interface EbayImagePlan {
  /** The photos to send to eBay, in BASE's order. */
  use: string[];
  /** Measured, and the longest side is under EBAY_MIN_IMAGE_LONG_SIDE_PX. */
  tooSmall: string[];
  /** Beyond EBAY_MAX_IMAGES (cannot happen with BASE's 20, kept for other sources). */
  overLimit: string[];
  /** Not measured or unreadable: sent, and eBay itself decides. */
  unmeasured: string[];
}

/** The photos eBay can take, from the product's photos and their measured sizes. */
const EBAY_PICTURE_HOSTS: ReadonlySet<string> = new Set(["i.ebayimg.com", "i.sandbox.ebayimg.com"]);

/** Whether the photo is on eBay's own picture server (where photos sent to eBay end up). */
export function isEbayHostedImage(url: string): boolean {
  try {
    return EBAY_PICTURE_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The size eBay stored a photo at, read from its picture-server URL: the path carries it in
 * base64 after "/s/" (".../00/s/MTI4MFgxMjgw/z/..." is "1280X1280"). Fetching that URL serves
 * a 400px thumbnail ("$_1.JPG"), so measuring it would call every eBay photo too small.
 * Null when the URL is not eBay's or does not carry a readable size.
 */
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Plain base64 (or its URL-safe form) to ASCII text; null when it is not valid base64. */
function decodeBase64Ascii(input: string): string | null {
  const clean = input.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  if (clean.length % 4 === 1) return null;
  let bits = 0;
  let value = 0;
  let out = "";
  for (const ch of clean) {
    const n = BASE64_ALPHABET.indexOf(ch);
    if (n < 0) return null;
    value = (value << 6) | n;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  return out;
}

export function ebayHostedImageSize(url: string): [number, number] | null {
  if (!isEbayHostedImage(url)) return null;
  const match = /\/s\/([A-Za-z0-9+_-]+={0,2})\//.exec(new URL(url).pathname);
  if (!match) return null;
  const text = decodeBase64Ascii(match[1]!);
  if (text === null) return null;
  const size = /^(\d{1,5})[xX](\d{1,5})$/.exec(text);
  if (!size) return null;
  const width = Number(size[1]);
  const height = Number(size[2]);
  return width > 0 && height > 0 ? [width, height] : null;
}

export function ebayImagePlan(images: readonly string[], sizes: ImageSizeMap | null | undefined): EbayImagePlan {
  const plan: EbayImagePlan = { use: [], tooSmall: [], overLimit: [], unmeasured: [] };
  for (const url of images) {
    // A photo already on eBay's picture server: its stored size is in the URL, and a size
    // measured from the URL itself is only the thumbnail eBay serves there, never the photo.
    const size = isEbayHostedImage(url) ? ebayHostedImageSize(url) : sizes?.[url];
    if (!size) plan.unmeasured.push(url);
    if (size && Math.max(size[0], size[1]) < EBAY_MIN_IMAGE_LONG_SIDE_PX) {
      plan.tooSmall.push(url);
      continue;
    }
    if (plan.use.length >= EBAY_MAX_IMAGES) {
      plan.overLimit.push(url);
      continue;
    }
    plan.use.push(url);
  }
  return plan;
}

/** Seller-facing note about photos left off eBay, or undefined when every photo goes. */
export function ebayImagePlanNote(plan: EbayImagePlan): string | undefined {
  const parts: string[] = [];
  if (plan.tooSmall.length > 0) {
    parts.push(
      `写真${plan.tooSmall.length}枚は小さすぎるため(長い辺が${EBAY_MIN_IMAGE_LONG_SIDE_PX}ピクセル未満)eBayに載せていません。商品のページで大きい写真(推奨1280×1280)を足し、小さい写真を外してください。`,
    );
  }
  if (plan.overLimit.length > 0) parts.push(`写真${plan.overLimit.length}枚はeBayの上限(${EBAY_MAX_IMAGES}枚)を超えるため載せていません。`);
  return parts.length > 0 ? parts.join(" ") : undefined;
}
