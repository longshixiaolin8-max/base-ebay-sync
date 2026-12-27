import { listingFeeHoldMessage } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { CHANGED_AFTER_APPROVAL, REWRITING_AFTER_APPROVAL, sellerMustConfirm } from "./approved-content.js";
import { EBAY_ACCOUNT_SWITCH_NOTE } from "./ebay-account-switch.js";

describe("sellerMustConfirm", () => {
  it("keeps auto-publish off a listing the seller was asked about", () => {
    for (const lastError of [listingFeeHoldMessage(2000), CHANGED_AFTER_APPROVAL, REWRITING_AFTER_APPROVAL, EBAY_ACCOUNT_SWITCH_NOTE]) {
      expect(sellerMustConfirm({ status: "pending_approval", lastError })).toBe(true);
    }
    expect(sellerMustConfirm({ status: "error", lastError: "refused" })).toBe(true);
  });

  it("does not ask about one that only lacked a fact", () => {
    for (const lastError of [null, "写真が小さすぎます"]) expect(sellerMustConfirm({ status: "pending_approval", lastError })).toBe(false);
    expect(sellerMustConfirm(undefined)).toBe(false);
  });
});
