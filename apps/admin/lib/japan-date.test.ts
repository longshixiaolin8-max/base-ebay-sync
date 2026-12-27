import { jstDate } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { japanDate } from "./japan-date";

describe("japanDate", () => {
  it("is the server's day, also in the morning when UTC is still at yesterday", () => {
    for (const at of ["2026-12-31T14:59:59Z", "2026-12-31T15:00:00Z", "2027-01-01T01:00:00Z"]) expect(japanDate(0, Date.parse(at))).toBe(jstDate(new Date(at)));
    expect(japanDate(29, Date.parse("2026-12-31T15:00:00Z"))).toBe("2026-12-03");
  });
});
