import { describe, expect, it } from "vitest";
import { parsePublishAt } from "./publish-schedule.js";

const now = new Date("2026-12-27T00:00:00Z");
const ok = (v: unknown) => {
  const r = parsePublishAt(v, now);
  return r.ok ? (r.at?.toISOString() ?? null) : r.message;
};

describe("parsePublishAt", () => {
  it("takes no time as now, and a Japan time as that instant", () => {
    expect([ok(undefined), ok(null)]).toEqual([null, null]);
    expect(ok("2026-12-30T21:00:00+09:00")).toBe("2026-12-30T12:00:00.000Z");
  });

  it("never takes something unclear as now", () => {
    // Without a time zone it would be read in the server's: nine hours off.
    for (const v of ["", "2026-12-30T21:00", "2026-12-30", "あした", 0, 1798000000000, false, {}, "2026-13-40T21:00:00+09:00"]) expect(ok(v)).toContain("正しくありません");
  });

  it("refuses the past, now, and more than 14 days ahead", () => {
    expect(ok("2026-12-26T23:59:00Z")).toContain("過ぎた");
    expect(ok("2026-12-27T00:00:00Z")).toContain("過ぎた");
    expect(ok("2027-01-10T00:00:00Z")).toBe("2027-01-10T00:00:00.000Z");
    expect(ok("2027-01-10T00:01:00Z")).toContain("14日先まで");
  });
});
