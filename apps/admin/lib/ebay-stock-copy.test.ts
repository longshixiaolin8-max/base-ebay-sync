import { describe, expect, it } from "vitest";
import { ebayStockConfirm, ebayStockText } from "./ebay-stock-copy";

describe("eBay stock texts", () => {
  it("warns about overselling only when eBay shows more, and about a fresh sale only when fewer", () => {
    expect(ebayStockText({ live: 2, expected: 1 })).toContain("無い分まで売れて");
    expect(ebayStockText({ live: 0, expected: 1 })).toContain("売れた直後");
    expect(ebayStockText({ live: 0, expected: 1 })).not.toContain("無い分まで");
    expect(ebayStockText({ live: 1, expected: 1 })).toContain("合っています");
  });
  it("asks with both numbers", () => {
    expect(ebayStockConfirm({ live: 2, expected: 1 })).toBe("eBay の在庫を 2 個から 1 個に減らします。BASE の在庫は変わりません。よろしいですか?");
    expect(ebayStockConfirm({ live: 2, expected: 0 })).toContain("買えなくなります");
  });
});
