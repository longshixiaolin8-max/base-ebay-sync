import { jstDate } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { japanDate, shortDate } from "./japan-date";

describe("japanDate", () => {
  it("is the server's day, also in the morning when UTC is still at yesterday", () => {
    for (const at of ["2026-12-31T14:59:59Z", "2026-12-31T15:00:00Z", "2027-01-01T01:00:00Z"]) expect(japanDate(0, Date.parse(at))).toBe(jstDate(new Date(at)));
    expect(japanDate(29, Date.parse("2026-12-31T15:00:00Z"))).toBe("2026-12-03");
  });
});

describe("shortDate", () => {
  it("is the month and day without zeros in front", () => {
    expect([shortDate("2026-12-05"), shortDate("2026-01-10")]).toEqual(["12/5", "1/10"]);
  });
});
