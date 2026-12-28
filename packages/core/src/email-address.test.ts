import { describe, expect, it } from "vitest";
import { readEmailAddress } from "./email-address.js";

describe("readEmailAddress", () => {
  it("reads an address as a Japanese keyboard or a paste gives it", () => {
    expect(readEmailAddress(" seller@Example.com ")).toBe("seller@example.com");
    expect(readEmailAddress("ｓｅｌｌｅｒ＠ｅｘａｍｐｌｅ．ｃｏｍ")).toBe("seller@example.com");
    expect(readEmailAddress("\u200bseller@example.com\ufeff")).toBe("seller@example.com");
    // Real ones some Japanese carriers gave out.
    for (const real of ["a..b@docomo.example", "shop.@example.co.jp", "Shop+ebay@example.co.jp", "a@xn--eckwd4c7cu47r2wf.jp"]) expect(readEmailAddress(real), real).toBe(real);
  });

  it("refuses what no notice can reach", () => {
    for (const bad of [
      "", "abc", "seller@", "@example.com", "seller@gmail", "seller@example..com", "seller@.com", "seller@example.com.", "a b@example.com",
      "a@example.com, b@example.com", "a@example.com b@example.com", "Shop <a@example.com>", "店@example.com", "a@例え.jp", "a@192.168.0.1", "a@example.c",
      "a@example.com\nBcc: b", `${"a".repeat(65)}@example.com`, `a@${"b.".repeat(130)}com`, "https://example.com/@a", null, 12, ["a@example.com"], { a: 1 },
    ]) expect(readEmailAddress(bad), String(bad)).toBeNull();
  });
});
