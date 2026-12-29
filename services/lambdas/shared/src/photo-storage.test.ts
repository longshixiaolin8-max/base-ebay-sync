import { LISTING_PHOTO_MAX_BYTES } from "@ai-ec/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newPhotoPath, ownsPhotoPath, photoPathPrefix } from "./photo-storage.js";

const storage = {
  getBucket: vi.fn(),
  createBucket: vi.fn(async (..._a: unknown[]) => ({ error: null })),
  updateBucket: vi.fn(async (..._a: unknown[]): Promise<{ error: { message: string } | null }> => ({ error: null })),
  from: () => ({ createSignedUploadUrl: async () => ({ data: { token: "t", signedUrl: "u" }, error: null }) }),
};
vi.mock("./auth.js", () => ({ supabaseAdmin: () => ({ storage }) }));

const T = "11111111-2222-4333-8444-555555555555";
const L = "11111111-0000-4000-8000-000000000001";

describe("listing photo paths", () => {
  it("names each photo under its own tenant and listing", () => {
    const path = newPhotoPath(T, L);
    expect(path.startsWith(photoPathPrefix(T, L))).toBe(true);
    expect(ownsPhotoPath(T, L, path)).toBe(true);
    expect(newPhotoPath(T, L)).not.toBe(path);
  });

  it("refuses a path of another shop or listing, or one that climbs out of its folder", () => {
    const other = newPhotoPath("99999999-0000-4000-8000-000000000000", L);
    expect(ownsPhotoPath(T, L, other)).toBe(false);
    expect(ownsPhotoPath(T, "22222222-0000-4000-8000-000000000002", newPhotoPath(T, L))).toBe(false);
    expect(ownsPhotoPath(T, L, `${photoPathPrefix(T, L)}../../${T}/x.jpg`)).toBe(false);
    expect(ownsPhotoPath(T, L, `${photoPathPrefix(T, L)}a/b.jpg`)).toBe(false);
    expect(ownsPhotoPath(T, L, `${photoPathPrefix(T, L)}a.png`)).toBe(false);
  });
});

describe("how large a stored photo may be", () => {
  const limit = expect.objectContaining({ public: false, fileSizeLimit: LISTING_PHOTO_MAX_BYTES });
  // Each run starts as a new server does: the check is made once per server.
  async function upload() {
    vi.resetModules();
    const { supabasePhotoStorage } = await import("./photo-storage.js");
    return supabasePhotoStorage().createUploadSlots(["p"]);
  }
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("is set on the storage itself, which refuses more whatever the browser sends", async () => {
    storage.getBucket.mockResolvedValue({ data: null, error: { message: "Bucket not found" } });
    await upload();
    expect(storage.createBucket).toHaveBeenCalledWith("listing-photos", limit);
  });

  it("is brought down on storage made earlier with 4 MB, once", async () => {
    storage.getBucket.mockResolvedValue({ data: { file_size_limit: 4 * 1024 * 1024 }, error: null });
    await upload();
    expect(storage.updateBucket).toHaveBeenCalledWith("listing-photos", limit);
    storage.updateBucket.mockClear();
    storage.getBucket.mockResolvedValue({ data: { file_size_limit: LISTING_PHOTO_MAX_BYTES }, error: null });
    await upload();
    expect(storage.updateBucket).not.toHaveBeenCalled();
  });

  it("does not keep a seller from adding photos when the limit cannot be changed", async () => {
    storage.getBucket.mockResolvedValue({ data: { file_size_limit: null }, error: null });
    storage.updateBucket.mockResolvedValueOnce({ error: { message: "not now" } });
    expect(await upload()).toHaveLength(1);
  });
});
