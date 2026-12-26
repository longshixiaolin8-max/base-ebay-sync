import { describe, expect, it } from "vitest";
import { ebayCarrierLabel, toEbayCarrierCode, toEbayTrackingNumber } from "./ebay-tracking.js";

describe("tracking as eBay takes it", () => {
  it.each([
    ["1234-5678-9012", "123456789012"],
    [" EN 123 456 789 JP ", "EN123456789JP"],
    ["ＥＮ１２３４５６７８９ｊｐ", "EN123456789JP"],
    ["1234ー5678", "12345678"],
    ["なし", ""],
  ])("%s", (typed, sent) => expect(toEbayTrackingNumber(typed)).toBe(sent));

  it.each([
    ["Japan Post", "JapanPost"],
    ["japanpost", "JapanPost"],
    ["日本郵便", "JapanPost"],
    ["EMS", "JapanPost"],
    ["国際eパケット", "JapanPost"],
    ["DHL Express", "DHL"],
    ["fedex", "FedEx"],
    ["UPS", "UPS"],
    ["USPS", "USPS"],
    ["ヤマト運輸", "Other"],
    ["Yamato", "Other"],
  ])("%s", (typed, code) => expect(toEbayCarrierCode(typed)).toBe(code));

  it("shows a listed carrier in Japanese and anything else as written", () => {
    expect(ebayCarrierLabel("JapanPost")).toContain("日本郵便");
    expect(ebayCarrierLabel("ヤマト")).toBe("ヤマト");
    expect(ebayCarrierLabel(null)).toBe("—");
  });
});
