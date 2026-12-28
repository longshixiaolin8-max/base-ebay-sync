import { describe, expect, it } from "vitest";
import { plainNumber, typedNumber } from "./typed-number";

describe("a number as a seller types it", () => {
  it("reads full-width digits, commas and units", () => {
    expect(["3000", "３，０００円", "¥3,000", " 12.5% ", "0", "1,234,567", "$8"].map(typedNumber)).toEqual([3000, 3000, 3000, 12.5, 0, 1234567, 8]);
  });
  it("does not take an empty box for 0", () => {
    expect([typedNumber(""), typedNumber("  ")]).toEqual([null, null]);
  });
  it("refuses what is no clear number", () => {
    for (const text of ["1,5", "-100", "3千", "1e5", "0x10", "1.2.3", "円", "約3000", "3000-4000"]) expect(typedNumber(text), text).toBe("invalid");
  });
});

describe("the same number in plain digits, for forms checked later", () => {
  it("cleans a clear number and leaves the rest as typed, to be refused there", () => {
    expect(["６.６%", "2,500円", "0", "", "1,5", "約3000", "-5"].map(plainNumber)).toEqual(["6.6", "2500", "0", "", "1,5", "約3000", "-5"]);
  });
});
