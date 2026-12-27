import { describe, expect, it } from "vitest";
import { type OrderShipToData, shipToCountryJa, shipToLines, shipToNotices, deliveryWish } from "./order-ship-to";

const base: OrderShipToData = {
  address: { name: "Pat Doe", company: null, line1: "1 Main St", line2: "Apt 2", city: "Austin", stateOrProvince: "TX", postalCode: "78701", countryCode: "US", phone: "512" },
  viaEbayPartner: false,
  referenceId: null,
  cancelled: false,
  cancelRequested: false,
  unpaid: false,
};

describe("order ship-to", () => {
  it("writes the address as on a parcel, with nothing to warn about", () => {
    expect(shipToLines(base)).toEqual(["Pat Doe", "1 Main St", "Apt 2", "Austin, TX 78701", "UNITED STATES"]);
    expect(shipToCountryJa(base)).toBe("アメリカ合衆国");
    expect(shipToNotices(base)).toEqual([]);
  });

  it("puts eBay's reference right above the street", () => {
    const via = { ...base, viaEbayPartner: true, referenceId: "Reference #123" };
    const lines = shipToLines(via);
    expect(lines[lines.indexOf("1 Main St") - 1]).toBe("Reference #123");
    expect(shipToNotices(via)[0]!.text).toContain("Reference #123");
  });

  it("leaves out what eBay did not give", () => {
    expect(shipToLines({ ...base, address: { ...base.address!, line2: null, stateOrProvince: null, postalCode: null, countryCode: null } })).toEqual(["Pat Doe", "1 Main St", "Austin"]);
    expect(shipToLines({ ...base, address: null })).toEqual([]);
    expect(shipToNotices({ ...base, address: null })[0]!.text).toContain("90日");
  });

  it("writes a parcel inside Japan the Japanese way, and one from BASE going abroad like any other", () => {
    const wishes = { sent: false, notStarted: false, codTotalJpy: null, remark: null, deliveryDate: null, deliveryTimeZone: null, shippingMethods: [], items: [] };
    const jp: OrderShipToData = { ...base, base: wishes, address: { ...base.address!, name: "見本 花子", line1: "渋谷区2-2", line2: "101号", city: null, stateOrProvince: "東京都", postalCode: "150-0001", countryCode: "JP" } };
    expect(shipToLines(jp)).toEqual(["〒150-0001", "東京都渋谷区2-2", "101号", "見本 花子 様"]);
    expect(shipToLines({ ...jp, address: { ...jp.address!, countryCode: null } })[0]).toBe("〒150-0001");
    expect(shipToCountryJa(jp)).toBeNull();
    expect(shipToLines({ ...base, base: wishes }).at(-1)).toBe("UNITED STATES");
    expect(shipToNotices({ ...jp, address: null })[0]!.text).toContain("BASE の管理画面");
    expect(shipToNotices({ ...jp, base: { ...wishes, sent: true } }).map((n) => n.stop)).toEqual([true]);
    expect(shipToNotices({ ...jp, base: { ...wishes, notStarted: true, codTotalJpy: 8800 } }).map((n) => n.stop)).toEqual([true, false]);
  });

  it("says when the buyer wants it", () => {
    expect([deliveryWish("2026-12-30", "0812"), deliveryWish("2026-12-05", "1820"), deliveryWish(null, "1214"), deliveryWish("2026-12-30", null), deliveryWish(null, null), deliveryWish("お正月", "夜")]).toEqual([
      "12/30 午前中",
      "12/5 18時〜20時",
      "12時〜14時",
      "12/30",
      null,
      "お正月 夜",
    ]);
  });

  it("stops the parcel for cancelled, cancelling and unpaid orders", () => {
    expect(shipToNotices({ ...base, cancelled: true, unpaid: true }).map((n) => n.stop)).toEqual([true]);
    expect(shipToNotices({ ...base, cancelRequested: true, unpaid: true }).map((n) => n.stop)).toEqual([true, true]);
  });
});
