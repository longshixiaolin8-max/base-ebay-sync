import { ebayHostedImageSize, isEbayHostedImage, readImageSize, type ImageSize } from "@ai-ec/core";

/** Enough for any JPEG header in practice (EXIF blocks are capped at 64KB). */
export const IMAGE_HEADER_MAX_BYTES = 256 * 1024;
export const IMAGE_MEASURE_TIMEOUT_MS = 8_000;

/**
 * Width and height of the photo at `url`, from its first bytes only: the body is read in
 * chunks until the header is readable and the rest is never downloaded (a Range header asks
 * the server for just that part; a server that ignores it is cut off). Null when the photo
 * cannot be fetched or read -- never an error, so one bad photo does not stop a sync.
 * One fetch per call.
 */
export async function measureImageSize(
  url: string,
  fetchImpl: typeof fetch = fetch,
  maxBytes: number = IMAGE_HEADER_MAX_BYTES,
  timeoutMs: number = IMAGE_MEASURE_TIMEOUT_MS,
): Promise<ImageSize | null> {
  // eBay's picture server serves a thumbnail at the URL; the photo's real size is in the URL.
  if (isEbayHostedImage(url)) {
    const size = ebayHostedImageSize(url);
    return size ? { width: size[0], height: size[1] } : null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { range: `bytes=0-${maxBytes - 1}` }, signal: controller.signal });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const reader = res.body.getReader();
    let buffer = new Uint8Array(0);
    let size: ImageSize | null = null;
    while (buffer.length < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = new Uint8Array(buffer.length + value.length);
      next.set(buffer);
      next.set(value, buffer.length);
      buffer = next;
      size = readImageSize(buffer);
      if (size) break;
    }
    await reader.cancel().catch(() => undefined);
    return size ?? readImageSize(buffer);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
