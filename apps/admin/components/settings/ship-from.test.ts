import { describe, expect, it } from "vitest";
import { jpPostcode, placeText } from "./ship-from";

describe("the ship-from place", () => {
  it("reads a postcode however it was typed", () => {
    expect(jpPostcode("5360022")).toBe("536-0022");
    expect(jpPostcode("〒５３６－００２２")).toBe("536-0022");
    expect(jpPostcode("536-002")).toBeNull();
    expect(jpPostcode("")).toBeNull();
  });

  it("is told apart without the street", () => {
    const place = { merchantLocationKey: "warehouse-1", usable: true, location: { address: { country: "JP", postalCode: "100-0001", stateOrProvince: "東京都", city: "千代田区", addressLine1: "1-1" } } };
    expect(placeText(place)).toBe("〒100-0001 東京都 千代田区 日本");
    expect(placeText({ merchantLocationKey: "x", usable: false })).toBe("住所が登録されていません");
  });
});
