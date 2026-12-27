import { describe, expect, it } from "vitest";
import { exchangeText, workText } from "./health-copy";

describe("how the exchange with a site went", () => {
  const of = (score: number, successCount: number, failureCount = 0, totalEventCount = 0) => exchangeText({ score, successCount, failureCount, totalEventCount }).label;
  it("does not call it good when nothing has been exchanged", () => {
    expect(of(100, 0)).toBe("まだ記録なし");
    expect(of(100, 0, 0, 3)).toBe("順調");
    expect(of(100, 1)).toBe("順調");
    expect(of(79, 4, 1)).toBe("ときどき失敗");
    expect(of(0, 0, 1)).toBe("失敗が多い");
  });
  it("names every kind of work", () => {
    expect(["ai_generate", "ebay_sync", "inventory_sync", "new_kind"].map(workText)).toEqual(["英語の出品文づくり", "eBay への出品と更新", "在庫の数の連絡", "そのほかの作業"]);
  });
});
