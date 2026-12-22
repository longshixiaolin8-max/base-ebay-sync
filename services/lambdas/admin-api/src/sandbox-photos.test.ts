import { describe, expect, it, vi } from "vitest";
import { movePhotosOffEbaySandbox, type SandboxPhotoDeps } from "./sandbox-photos.js";

const SANDBOX = ["https://i.sandbox.ebayimg.com/images/g/a/s-l1600.jpg", "https://i.sandbox.ebayimg.com/images/g/b/s-l1600.jpg"];
const BASE = ["https://base-ec2.akamaized.net/a.jpg", "https://base-ec2.akamaized.net/b.jpg"];

function deps(over: Partial<SandboxPhotoDeps> = {}): SandboxPhotoDeps & { [K in keyof SandboxPhotoDeps]: ReturnType<typeof vi.fn> } {
  return {
    ebaySandbox: vi.fn().mockResolvedValue(false),
    product: vi.fn().mockResolvedValue({ sku: "app-NL1", images: SANDBOX }),
    baseItemId: vi.fn().mockResolvedValue("170504351"),
    baseImages: vi.fn().mockResolvedValue(BASE),
    replace: vi.fn().mockResolvedValue(true),
    ...over,
  } as never;
}

describe("moving a product's photos off eBay's Sandbox before it goes to the real eBay", () => {
  it("uses BASE's copies of the same photos, in order", async () => {
    const d = deps();
    expect(await movePhotosOffEbaySandbox(d)).toEqual({ kind: "replaced", count: 2 });
    expect(d.baseImages).toHaveBeenCalledWith("170504351");
    expect(d.replace).toHaveBeenCalledWith(SANDBOX, BASE);
  });

  it("does nothing (and calls nobody) when the photos are not on the Sandbox, or for a BASE item", async () => {
    for (const product of [{ sku: "app-NL1", images: BASE }, { sku: "base-1", images: SANDBOX }, null]) {
      const d = deps({ product: vi.fn().mockResolvedValue(product) });
      expect(await movePhotosOffEbaySandbox(d)).toEqual({ kind: "none" });
      expect(d.baseImages).not.toHaveBeenCalled();
      expect(d.replace).not.toHaveBeenCalled();
    }
  });

  it("keeps Sandbox photos while this service itself is on the Sandbox", async () => {
    const d = deps({ ebaySandbox: vi.fn().mockResolvedValue(true) });
    expect(await movePhotosOffEbaySandbox(d)).toEqual({ kind: "none" });
    expect(d.baseImages).not.toHaveBeenCalled();
  });

  it("stops with a plain reason when there is no usable copy", async () => {
    const noBase = await movePhotosOffEbaySandbox(deps({ baseItemId: vi.fn().mockResolvedValue(null) }));
    expect(noBase).toMatchObject({ kind: "blocked", message: expect.stringContaining("BASE にも出ていない") });

    const notConnected = await movePhotosOffEbaySandbox(deps({ baseImages: vi.fn().mockResolvedValue(null) }));
    expect(notConnected).toMatchObject({ kind: "blocked", message: expect.stringContaining("BASE をつないで") });

    const d = deps({ baseImages: vi.fn().mockResolvedValue([BASE[0]]) });
    expect(await movePhotosOffEbaySandbox(d)).toMatchObject({ kind: "blocked", message: expect.stringContaining("BASE の写真(1枚)がこの商品の写真(2枚)") });
    expect(d.replace).not.toHaveBeenCalled();

    const changed = await movePhotosOffEbaySandbox(deps({ replace: vi.fn().mockResolvedValue(false) }));
    expect(changed).toMatchObject({ kind: "blocked" });
  });
});
