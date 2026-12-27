import { describe, expect, it } from "vitest";
import { orderRange } from "./order-range.js";

/** 08:00 on 27 December in Japan, still the 26th in UTC. */
const NOW = new Date("2026-12-26T23:00:00Z");
const days = (query: Parameters<typeof orderRange>[0]) => {
  const r = orderRange(query, NOW);
  return [r.from, r.to, r.days, r.askedFrom?.toISOString() ?? null];
};

describe("orderRange", () => {
  it("is exactly the days chosen, in Japan", () => {
    expect(days({ from: "2026-11-01", to: "2026-11-30" })).toEqual(["2026-11-01", "2026-11-30", 30, null]);
    const one = orderRange({ from: "2026-11-05", to: "2026-11-05" }, NOW);
    expect([one.start.toISOString(), one.end.toISOString(), one.days]).toEqual(["2026-11-04T15:00:00.000Z", "2026-11-05T15:00:00.000Z", 1]);
  });

  it("ends today when the last day is not given or still to come", () => {
    expect(days({})).toEqual(["2026-11-28", "2026-12-27", 30, null]);
    expect(days({ from: "2026-12-20" })).toEqual(["2026-12-20", "2026-12-27", 8, null]);
    expect(days({ from: "2026-12-20", to: "2027-03-01" })).toEqual(["2026-12-20", "2026-12-27", 8, null]);
    expect(days({ from: "2027-01-05", to: "2027-01-09" })).toEqual(["2026-12-27", "2026-12-27", 1, null]);
    expect(days({ days: "7" })).toEqual(["2026-12-21", "2026-12-27", 7, null]);
  });

  it("goes 30 days back from the last day when the first is not given or is no day", () => {
    expect(days({ to: "2026-11-30" })).toEqual(["2026-11-01", "2026-11-30", 30, null]);
    expect(days({ from: "", to: "2026-11-30" })).toEqual(["2026-11-01", "2026-11-30", 30, null]);
    expect(days({ from: "2026-02-31", to: "2026-11-30", days: "NaN" })).toEqual(["2026-11-01", "2026-11-30", 30, null]);
  });

  it("takes the last 90 days of a longer period, and says where that one started", () => {
    expect(days({ from: "2025-12-28", to: "2026-12-27" })).toEqual(["2026-09-29", "2026-12-27", 90, "2025-12-27T15:00:00.000Z"]);
    expect(days({ from: "2026-09-29", to: "2026-12-27" })).toEqual(["2026-09-29", "2026-12-27", 90, null]);
    expect(days({ days: "400" })).toEqual(["2026-09-29", "2026-12-27", 90, null]);
  });

  it("shows the last day alone when the two are the wrong way round", () => {
    expect(days({ from: "2026-11-30", to: "2026-11-01" })).toEqual(["2026-11-01", "2026-11-01", 1, null]);
  });
});
