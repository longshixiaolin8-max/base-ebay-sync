import { describe, expect, it } from "vitest";
import { afterTrial, freeForGood, priceShown } from "./discount-copy";

const base = { priceAmount: 2980, priceCurrency: "jpy", priceInterval: "month" };
const UNTIL = "2027-03-06T20:00:00Z"; // the 7th in Japan
const at = (priceAmount: number | null, until: string | null = null) => ({ ...base, discount: { priceAmount, until } });
const text = (s: Parameters<typeof priceShown>[0]) => `${priceShown(s)?.price} ${priceShown(s)?.note ?? ""}`;

describe("the price of a contract with a discount", () => {
  it("shows 0 for one that is free for good, and promises no charge", () => {
    expect(priceShown(at(0))?.price).toMatch(/^[¥￥]0 \/ 月$/);
    expect(priceShown(at(0))?.note).toMatch(/割引の前は[¥￥]2,980 \/ 月/);
    expect(afterTrial(at(0))).toContain("請求はありません");
    expect(freeForGood(at(0))).toBe(true);
  });
  it("says when a discount ends, on the day in Japan, and that it is charged after that", () => {
    expect(text(at(0, UNTIL))).toMatch(/2027\/3\/7まで.*2,980/);
    expect(afterTrial(at(0, UNTIL))).toMatch(/2027\/3\/7まで.*自動的に請求/);
    expect(freeForGood(at(0, UNTIL))).toBe(false);
  });
  it("shows a part taken off as what is charged", () => {
    expect(priceShown(at(1490))?.price).toMatch(/1,490/);
    expect(afterTrial(at(1490))).toMatch(/1,490.*自動的に請求/);
  });
  it("names no figure for one it is not sure of, and never calls it free", () => {
    expect(text(at(null))).toMatch(/2,980.*割引が付いていて/);
    expect(text(at(null)) + afterTrial(at(null))).not.toMatch(/null|0円/);
    expect(freeForGood(at(null))).toBe(false);
  });
  it("is as before without a discount, or from an API that does not tell", () => {
    for (const s of [{ ...base, discount: null }, base]) {
      expect(priceShown(s)?.price).toMatch(/2,980 \/ 月/);
      expect(priceShown(s)?.note).toBeNull();
      expect(afterTrial(s)).toBe("それ以降は登録済みのお支払い方法へ自動的に請求されます。");
      expect(freeForGood(s)).toBe(false);
    }
    expect(priceShown({ ...base, priceAmount: null, discount: null })).toBeNull();
  });
});
