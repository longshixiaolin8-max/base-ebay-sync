import { describe, expect, it } from "vitest";
import { likelyAddress } from "./email-typo";

describe("likelyAddress", () => {
  it("offers the address probably meant", () => {
    expect(likelyAddress("seller@gmail.con")).toBe("seller@gmail.com");
    expect(likelyAddress(" seller＠Gmial.com ")).toBe("seller@gmail.com");
    expect(likelyAddress("seller@docomo.co.jp")).toBe("seller@docomo.ne.jp");
  });

  it("leaves right addresses and a shop's own domain alone", () => {
    for (const ok of ["seller@gmail.com", "seller@yahoo.co.jp", "seller@yahoo.com", "seller@ymail.ne.jp", "seller@gmails.example", "seller@constructor", "gmail.con", "a@b@gmail.con", ""]) expect(likelyAddress(ok), ok).toBeNull();
  });
});
