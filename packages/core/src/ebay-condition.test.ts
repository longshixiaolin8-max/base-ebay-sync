import { describe, expect, it } from "vitest";
import { ItemCondition } from "./ai.js";
import { checkEbayCondition, EBAY_CONDITION_IDS, ebayConditionValue } from "./ebay-condition.js";
import { withConditionLine } from "./rule-listing.js";

const category = (...ids: string[]) => ids.map((conditionId) => ({ conditionId, needsDetails: false }));
const JEWELRY = category("1000", "1500", "1750", "2990", "3000", "3010");
const MOST = category("1000", "1500", "2500", "3000", "7000");
const BOOKS = category("1000", "2750", "4000", "5000", "6000");

describe("whether eBay takes a condition in a category", () => {
  it("knows eBay's number for every condition a draft can hold", () => {
    for (const c of ItemCondition.options) expect(EBAY_CONDITION_IDS[ebayConditionValue(c)], c).toMatch(/^\d{4}$/);
    // eBay has no PRE_OWNED_GOOD: "Pre-owned - Good" is 3000.
    expect(checkEbayCondition("PRE_OWNED_GOOD", JEWELRY)).toEqual({ status: "ok", send: "USED_EXCELLENT" });
  });

  it("sends a condition the category has as it is", () => {
    expect(checkEbayCondition("NEW", JEWELRY)).toEqual({ status: "ok", send: "NEW" });
    expect(checkEbayCondition("USED_GOOD", BOOKS)).toEqual({ status: "ok", send: "USED_GOOD" });
  });

  it("uses 'Used' where it is the only used grade", () => {
    for (const c of ["USED_VERY_GOOD", "USED_GOOD", "USED_ACCEPTABLE"]) {
      expect(checkEbayCondition(c, MOST), c).toEqual({ status: "ok", send: "USED_EXCELLENT" });
    }
  });

  it("asks the merchant when the category's grades would need judging the item", () => {
    expect(checkEbayCondition("USED_VERY_GOOD", JEWELRY)).toEqual({ status: "ok", send: "USED_EXCELLENT" });
    expect(checkEbayCondition("USED_ACCEPTABLE", JEWELRY)).toEqual({ status: "ok", send: "PRE_OWNED_FAIR" });
    const asked = checkEbayCondition("USED_GOOD", JEWELRY);
    expect(asked).toEqual({
      status: "not_allowed",
      allowed: ["NEW", "NEW_OTHER", "NEW_WITH_DEFECTS", "PRE_OWNED_EXCELLENT", "USED_EXCELLENT", "PRE_OWNED_FAIR"],
    });
    expect(checkEbayCondition("USED_EXCELLENT", BOOKS).status).toBe("not_allowed");
  });

  it("never turns a broken or opened item into a better one", () => {
    expect(checkEbayCondition("FOR_PARTS_OR_NOT_WORKING", JEWELRY).status).toBe("not_allowed");
    expect(checkEbayCondition("NEW_OTHER", BOOKS).status).toBe("not_allowed");
    expect(checkEbayCondition("PRE_OWNED_FAIR", MOST).status).toBe("not_allowed");
  });

  it("stops where eBay requires details this service cannot send", () => {
    const cards = [{ conditionId: "2750", needsDetails: true }, { conditionId: "4000", needsDetails: true }];
    expect(checkEbayCondition("USED_VERY_GOOD", cards)).toEqual({ status: "needs_details" });
    expect(checkEbayCondition("NEW", cards)).toEqual({ status: "needs_details" });
  });

  it("blocks nothing when eBay gave no answer, or one that says nothing about this condition", () => {
    expect(checkEbayCondition("USED_GOOD", [])).toEqual({ status: "ok", send: "USED_GOOD" });
    expect(checkEbayCondition("USED_GOOD", category("9999"))).toEqual({ status: "ok", send: "USED_GOOD" });
    // Refurbished grades are only named to an approved seller, never to an application.
    expect(checkEbayCondition("CERTIFIED_REFURBISHED", MOST)).toEqual({ status: "ok", send: "CERTIFIED_REFURBISHED" });
  });
});

describe("the description's condition line", () => {
  it("follows the condition the merchant chose", () => {
    const html = "<h2>Ring</h2><ul><li>Condition: Used - Good (visible signs of use)</li><li>Size: 7</li></ul>";
    expect(withConditionLine(html, "PRE_OWNED_FAIR")).toBe("<h2>Ring</h2><ul><li>Condition: Pre-owned - Fair (significant signs of wear)</li><li>Size: 7</li></ul>");
  });
  it("leaves words this service did not write", () => {
    const html = "<ul><li>Condition: small scratch on the clasp</li></ul>";
    expect(withConditionLine(html, "NEW")).toBe(html);
  });
});
