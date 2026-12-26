import { describe, expect, it } from "vitest";
import { newPhotoPath, ownsPhotoPath, photoPathPrefix } from "./photo-storage.js";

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
