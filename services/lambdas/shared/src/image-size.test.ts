import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { measureImageSize } from "./image-size.js";

const FIXTURES = join(__dirname, "..", "..", "..", "..", "packages", "core", "src", "__fixtures__", "images");
const photo = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

/** A response whose body arrives in `chunk`-byte pieces, recording how much was pulled. */
function streamed(bytes: Uint8Array, chunk: number, status = 200) {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= bytes.length) return controller.close();
      const piece = bytes.slice(pulled, pulled + chunk);
      pulled += piece.length;
      controller.enqueue(piece);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { res: new Response(body, { status }), stats: () => ({ pulled, cancelled }) };
}

describe("measureImageSize", () => {
  it("asks for the first bytes only and stops reading once the size is known", async () => {
    const bytes = photo("photo-exif-640x800.jpg");
    const { res, stats } = streamed(bytes, 4096);
    const fetchImpl = vi.fn(async () => res) as unknown as typeof fetch;
    expect(await measureImageSize("https://img.example/p.jpg", fetchImpl)).toEqual({ width: 640, height: 800 });
    const init = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1];
    expect((init.headers as Record<string, string>).range).toBe("bytes=0-262143");
    expect(stats().pulled).toBeLessThan(bytes.length);
    expect(stats().cancelled).toBe(true);
  });

  it("reads PNG, GIF and small JPEG photos", async () => {
    for (const [name, w, h] of [
      ["photo-1200x1200.png", 1200, 1200],
      ["photo-300x200.gif", 300, 200],
      ["photo-480x360.jpg", 480, 360],
    ] as const) {
      const fetchImpl = (async () => streamed(photo(name), 512).res) as unknown as typeof fetch;
      expect(await measureImageSize(`https://img.example/${name}`, fetchImpl)).toEqual({ width: w, height: h });
    }
  });

  it("gives null, not an error, for a missing photo, a non-image or a failed fetch", async () => {
    expect(await measureImageSize("u", (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch)).toBeNull();
    expect(await measureImageSize("u", (async () => new Response("<html></html>")) as unknown as typeof fetch)).toBeNull();
    expect(
      await measureImageSize("u", (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch),
    ).toBeNull();
  });

  it("stops at the byte cap when the header never ends", async () => {
    const endless = new Uint8Array(600_000);
    endless.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]); // a JPEG whose first segment claims 64KB, then zeros
    const { res, stats } = streamed(endless, 65_536);
    expect(await measureImageSize("u", (async () => res) as unknown as typeof fetch)).toBeNull();
    expect(stats().pulled).toBeLessThanOrEqual(262_144 + 65_536);
  });

  it("gives up after the timeout", async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await measureImageSize("u", hanging, 1024, 20)).toBeNull();
  });
});

describe("measureImageSize on eBay's picture server", () => {
  it("reads the stored size from the URL and fetches nothing (the URL serves a 400px thumbnail)", async () => {
    const fetchImpl = vi.fn();
    expect(await measureImageSize("https://i.ebayimg.com/00/s/MTI4MFgxMjgw/z/IVIAAeSw/$_1.JPG", fetchImpl as never)).toEqual({ width: 1280, height: 1280 });
    expect(await measureImageSize("https://i.ebayimg.com/images/g/abc/s-l1600.jpg", fetchImpl as never)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
