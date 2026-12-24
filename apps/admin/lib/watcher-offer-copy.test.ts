import { describe, expect, it } from "vitest";
import { sentText } from "./watcher-offer-copy";

describe("watcher offer wording", () => {
  it("gives the number only when eBay returned one", () => {
    const base = { percent: 10, priceUsdCents: 7965, sentAt: "2026-12-24T03:00:00Z" };
    expect(sentText({ ...base, offers: 3 })).toBe("$79.65(10%引き)のオファーを 3件送りました。");
    expect(sentText({ ...base, offers: 0 })).toContain("件数は返ってきませんでした");
  });
});
