import { describe, expect, it } from "vitest";
import { type OrderShipToData, shipToCountryJa, shipToLines, shipToNotices } from "./order-ship-to";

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

  it("stops the parcel for cancelled, cancelling and unpaid orders", () => {
    expect(shipToNotices({ ...base, cancelled: true, unpaid: true }).map((n) => n.stop)).toEqual([true]);
    expect(shipToNotices({ ...base, cancelRequested: true, unpaid: true }).map((n) => n.stop)).toEqual([true, true]);
  });
});
