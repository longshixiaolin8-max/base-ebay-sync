import { describe, expect, it } from "vitest";
import { classifyStaleness, daysWithoutSale } from "./stale.js";

describe("classifyStaleness", () => {
  it("is fresh at and below 30 days", () => {
    expect(classifyStaleness(0)).toBe("fresh");
    expect(classifyStaleness(30)).toBe("fresh");
  });

  it("crosses into stale_30 just past 30 days", () => {
    expect(classifyStaleness(31)).toBe("stale_30");
    expect(classifyStaleness(60)).toBe("stale_30");
  });

  it("crosses into stale_60 just past 60 days", () => {
    expect(classifyStaleness(61)).toBe("stale_60");
    expect(classifyStaleness(90)).toBe("stale_60");
  });

  it("crosses into stale_90 just past 90 days", () => {
    expect(classifyStaleness(91)).toBe("stale_90");
    expect(classifyStaleness(365)).toBe("stale_90");
  });
});

describe("daysWithoutSale", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));

  it("counts from the last sale, or from registration when there is none", () => {
    expect(daysWithoutSale(day(1), null, day(31))).toBe(30);
    expect(daysWithoutSale(day(1), day(29), day(31))).toBe(2);
    // an old order brought in with a product registered here later
    expect(daysWithoutSale(day(20), day(2), day(31))).toBe(11);
    expect(daysWithoutSale(day(31), null, day(30))).toBe(0);
  });
});
