import * as core from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { japanDateTimeInput, japanInputToIso, japanTimeText, PUBLISH_SCHEDULE_MAX_DAYS, scheduleProblem, scheduleRange, usEastTimeText } from "./publish-schedule";

const now = Date.parse("2026-12-27T15:30:00Z"); // already the 28th in Japan

describe("choosing when a listing goes out", () => {
  it("reads and writes the field in Japan time", () => {
    expect(japanDateTimeInput(now)).toBe("2026-12-28T00:30");
    expect(japanInputToIso("2026-12-30T21:00")).toBe("2026-12-30T21:00:00+09:00");
    expect(["", "2026-12-30", "2026-13-40T21:00"].map(japanInputToIso)).toEqual([null, null, null]);
  });

  it("agrees with the server on what can be reserved", () => {
    expect(PUBLISH_SCHEDULE_MAX_DAYS).toBe(core.PUBLISH_SCHEDULE_MAX_DAYS);
    const { min, max } = scheduleRange(now);
    for (const v of [min, max, "2026-12-28T00:30", "2026-12-27T21:00", "2027-01-11T00:31", "2027-06-01T00:00"]) {
      expect(scheduleProblem(v, now) === null).toBe(core.parsePublishAt(japanInputToIso(v), new Date(now)).ok);
    }
    expect([scheduleProblem(min, now), scheduleProblem(max, now)]).toEqual([null, null]);
    expect(scheduleProblem("", now)).toContain("選んでください");
  });

  it("says the same moment in Japan and in New York, summer time included", () => {
    expect(japanTimeText("2026-12-30T21:00:00+09:00")).toContain("21:00");
    expect(usEastTimeText("2026-12-30T21:00:00+09:00")).toMatch(/12\/30.*7:00/);
    expect(usEastTimeText("2026-07-01T09:00:00+09:00")).toMatch(/6\/30.*20:00/);
  });
});
