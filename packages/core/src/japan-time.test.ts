import { describe, expect, it } from "vitest";
import { jstDate, parseJstDate, startOfJstDay, startOfJstMonth } from "./japan-time.js";

describe("days and months in Japan", () => {
  it("change at 15:00 UTC", () => {
    const before = new Date("2026-12-31T14:59:59.999Z");
    const after = new Date("2026-12-31T15:00:00Z");
    expect([jstDate(before), jstDate(after)]).toEqual(["2026-12-31", "2027-01-01"]);
    expect([startOfJstDay(before), startOfJstDay(after)].map((d) => d.toISOString())).toEqual(["2026-12-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
    expect([startOfJstMonth(before), startOfJstMonth(after)].map((d) => d.toISOString())).toEqual(["2026-11-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
  });

  it("are counted back over the new year, also from the 31st", () => {
    expect([0, -1, -2, 1].map((n) => jstDate(startOfJstMonth(new Date("2026-12-31T16:00:00Z"), n)))).toEqual(["2027-01-01", "2026-12-01", "2026-11-01", "2027-02-01"]);
    expect(jstDate(startOfJstMonth(new Date("2027-03-31T03:00:00Z"), -1))).toBe("2027-02-01");
  });

  it("are read only when they exist", () => {
    expect(parseJstDate("2026-12-27")?.toISOString()).toBe("2026-12-26T15:00:00.000Z");
    for (const wrong of [undefined, "", "2026-02-30", "2026-13-01", "2026-12-27T00:00:00Z", "きょう", "2026-1-1"]) expect(parseJstDate(wrong), String(wrong)).toBeNull();
  });
});
