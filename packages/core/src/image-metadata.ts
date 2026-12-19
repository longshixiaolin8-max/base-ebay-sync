/**
 * Removes the metadata a photo carries besides its pixels -- GPS position, camera serials,
 * owner names, captions, edit history -- before the photo leaves this platform for an AI
 * provider. Gemini's free tier may have people read what is sent to it ("Do not submit
 * sensitive, confidential, or personal information to the Unpaid Services"), and a phone
 * photo's EXIF often holds the seller's home position. The pixels are copied byte for
 * byte: nothing is re-encoded, so nothing is lost and no image library is needed on
 * Cloudflare Workers.
 *
 * What is kept:
 *  - JPEG: every segment that decodes the image (DQT, SOF, DHT, SOS and the scan data),
 *    JFIF (APP0), the ICC colour profile (APP2) and Adobe's colour transform (APP14).
 *    EXIF Orientation is kept as a minimal new EXIF block holding that one tag, because
 *    phone photos are stored sideways and rely on it to be shown upright.
 *  - PNG: every chunk except eXIf, tEXt, zTXt, iTXt and tIME.
 *  - WebP: every chunk except EXIF and XMP, with the VP8X flags and RIFF size fixed up.
 *    (WebP decoders ignore EXIF Orientation, so nothing is lost by dropping it.)
 *  - GIF: has no EXIF or GPS block, but can carry comments and XMP in extensions; those
 *    are removed, keeping the frames and the NETSCAPE loop extension.
 * Any other format, and any file that does not parse cleanly, gives null: a photo that
 * cannot be cleaned is not sent at all.
 */

export interface StrippedImage {
  bytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  /** Names of the metadata blocks that were removed, e.g. ["EXIF", "XMP"]. */
  removed: string[];
}

export function stripImageMetadata(input: Uint8Array): StrippedImage | null {
  const b = input;
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return stripJpeg(b);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return stripPng(b);
  if (b.length >= 6 && ascii(b, 0, 6).startsWith("GIF8")) return stripGif(b);
  if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return stripWebp(b);
  return null;
}

function ascii(b: Uint8Array, at: number, len: number): string {
  let s = "";
  for (let i = at; i < at + len && i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- JPEG

/** APPn markers kept: APP0 (JFIF), APP2 (ICC profile), APP14 (Adobe colour transform). */
const JPEG_KEPT_APP = new Set([0xe0, 0xe2, 0xee]);

function stripJpeg(b: Uint8Array): StrippedImage | null {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  const removed = new Set<string>();
  let orientation: number | null = null;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    let marker = b[i + 1];
    // Fill bytes (0xFF 0xFF ...) may pad between segments.
    while (marker === 0xff && i + 2 < b.length) {
      i++;
      marker = b[i + 1];
    }
    if (marker === undefined) return null;
    // Markers with no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (marker === 0xd9) {
      parts.push(b.subarray(i, i + 2));
      i += 2;
      break;
    }
    if (i + 4 > b.length) return null;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    const end = i + 2 + len;
    if (len < 2 || end > b.length) return null;
    if (marker === 0xda) {
      // Start of scan: everything from here (entropy-coded data, later scans of a
      // progressive JPEG, EOI) is image data. Metadata segments after the first scan
      // are not written by cameras or editors, so the rest is copied as is.
      parts.push(b.subarray(i));
      i = b.length;
      break;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xfe) {
      removed.add("comment");
    } else if (isApp && !JPEG_KEPT_APP.has(marker)) {
      const seg = b.subarray(i + 4, end);
      if (marker === 0xe1 && ascii(seg, 0, 6) === "Exif\0\0") {
        removed.add("EXIF");
        orientation ??= readExifOrientation(seg.subarray(6));
      } else if (marker === 0xe1) {
        removed.add("XMP");
      } else if (marker === 0xed) {
        removed.add("IPTC");
      } else {
        removed.add(`APP${marker - 0xe0}`);
      }
    } else {
      parts.push(b.subarray(i, end));
    }
    i = end;
  }
  if (orientation !== null && orientation !== 1) {
    // Right after SOI (and JFIF, when present) so viewers find it where they expect.
    const at = parts.length > 1 && parts[1]![1] === 0xe0 ? 2 : 1;
    parts.splice(at, 0, orientationExif(orientation));
  }
  return { bytes: concat(parts), mimeType: "image/jpeg", removed: [...removed] };
}

/** EXIF Orientation (tag 0x0112) from a TIFF block, or null when absent or malformed. */
export function readExifOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (at: number) => (le ? tiff[at]! | (tiff[at + 1]! << 8) : (tiff[at]! << 8) | tiff[at + 1]!);
  const u32 = (at: number) =>
    le
      ? (tiff[at]! | (tiff[at + 1]! << 8) | (tiff[at + 2]! << 16) | (tiff[at + 3]! << 24)) >>> 0
      : ((tiff[at]! << 24) | (tiff[at + 1]! << 16) | (tiff[at + 2]! << 8) | tiff[at + 3]!) >>> 0;
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12;
    if (entry + 12 > tiff.length) return null;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** A complete APP1 segment holding EXIF with Orientation as its only tag. */
function orientationExif(orientation: number): Uint8Array {
  const tiff = [
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // "MM", 42, IFD0 at offset 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, // Orientation, SHORT, count 1
    0x00, orientation, 0x00, 0x00, // value, padded to 4 bytes
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff]; // "Exif\0\0"
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

// ---------------------------------------------------------------- PNG

const PNG_DROPPED = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(b: Uint8Array): StrippedImage | null {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  const removed = new Set<string>();
  let i = 8;
  let sawEnd = false;
  while (i + 12 <= b.length) {
    const len = ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len; // length + type + data + CRC
    if (end > b.length) return null;
    if (PNG_DROPPED.has(type)) removed.add(type === "eXIf" ? "EXIF" : type === "tIME" ? "time" : "text");
    else parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) return null;
  return { bytes: concat(parts), mimeType: "image/png", removed: [...removed] };
}

// ---------------------------------------------------------------- GIF

function stripGif(b: Uint8Array): StrippedImage | null {
  if (b.length < 13) return null;
  const removed = new Set<string>();
  const parts: Uint8Array[] = [];
  // Header (6) + logical screen descriptor (7) + global colour table.
  let i = 13;
  if (b[10]! & 0x80) i += 3 * (1 << ((b[10]! & 0x07) + 1));
  if (i > b.length) return null;
  parts.push(b.subarray(0, i));
  const skipSubBlocks = (at: number): number => {
    while (at < b.length && b[at] !== 0) at += b[at]! + 1;
    return at + 1; // past the terminator
  };
  while (i < b.length) {
    const intro = b[i];
    if (intro === 0x3b) {
      parts.push(b.subarray(i, i + 1));
      return { bytes: concat(parts), mimeType: "image/gif", removed: [...removed] };
    }
    if (intro === 0x21) {
      const label = b[i + 1];
      const end = skipSubBlocks(i + 2);
      if (end > b.length) return null;
      // 0xFE comment, 0xFF application (XMP lives here; NETSCAPE looping too).
      // Keep NETSCAPE/ANIMEXTS so animations still loop; drop the rest.
      const appId = label === 0xff ? ascii(b, i + 3, 8) : "";
      if (label === 0xfe) removed.add("comment");
      else if (label === 0xff && appId !== "NETSCAPE" && appId !== "ANIMEXTS") removed.add(appId === "XMP Data" ? "XMP" : "application");
      else parts.push(b.subarray(i, end));
      i = end;
      continue;
    }
    if (intro === 0x2c) {
      // Image descriptor (10) + local colour table + LZW min code size + data sub-blocks.
      let at = i + 10;
      if (at > b.length) return null;
      const packed = b[i + 9]!;
      if (packed & 0x80) at += 3 * (1 << ((packed & 0x07) + 1));
      const end = skipSubBlocks(at + 1);
      if (end > b.length) return null;
      parts.push(b.subarray(i, end));
      i = end;
      continue;
    }
    return null;
  }
  return null;
}

// ---------------------------------------------------------------- WebP

function stripWebp(b: Uint8Array): StrippedImage | null {
  const removed = new Set<string>();
  const chunks: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4);
    const len = (b[i + 4]! | (b[i + 5]! << 8) | (b[i + 6]! << 16) | (b[i + 7]! << 24)) >>> 0;
    const end = i + 8 + len + (len & 1); // chunks are padded to an even size
    if (i + 8 + len > b.length) return null;
    if (type === "EXIF") removed.add("EXIF");
    else if (type === "XMP ") removed.add("XMP");
    else chunks.push(b.slice(i, Math.min(end, b.length)));
    i = end;
  }
  if (chunks.length === 0) return null;
  const first = chunks[0]!;
  if (ascii(first, 0, 4) === "VP8X" && first.length >= 9) first[8] = first[8]! & ~0x0c; // clear EXIF (0x08) and XMP (0x04) flags
  const body = concat(chunks);
  const size = body.length + 4;
  const header = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
  return { bytes: concat([header, body]), mimeType: "image/webp", removed: [...removed] };
}
