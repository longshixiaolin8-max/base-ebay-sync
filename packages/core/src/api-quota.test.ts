import { describe, expect, it } from "vitest";
import { BASE_API_QUOTA, backgroundAllowance, failsForAll, hourWindowStart, jstDayWindowStart, quotaErrorKind } from "./api-quota.js";

describe("api quota", () => {
  it("lets background work use 80% of the tighter window", () => {
    expect(backgroundAllowance({ hour: 0, day: 0 })).toBe(4_000);
    expect(backgroundAllowance({ hour: 3_900, day: 0 })).toBe(100);
    expect(backgroundAllowance({ hour: 0, day: 79_950 })).toBe(50);
    expect(backgroundAllowance({ hour: 4_500, day: 0 })).toBe(0);
    expect(BASE_API_QUOTA).toEqual({ perHour: 5_000, perDay: 100_000 });
  });

  it("cuts hours at minute 00 and days at JST midnight", () => {
    expect(hourWindowStart(new Date("2026-12-15T08:59:59Z")).toISOString()).toBe("2026-12-15T08:00:00.000Z");
    expect(jstDayWindowStart(new Date("2026-12-15T14:59:59Z")).toISOString()).toBe("2026-12-14T15:00:00.000Z");
    expect(jstDayWindowStart(new Date("2026-12-15T15:00:00Z")).toISOString()).toBe("2026-12-15T15:00:00.000Z");
  });

  it("recognizes BASE's quota errors", () => {
    expect(quotaErrorKind('BASE API error 400: {"error":"hour_api_limit"}')).toBe("hour");
    expect(quotaErrorKind('BASE API error 400: {"error":"day_api_limit"}')).toBe("day");
    expect(quotaErrorKind("BASE API error 500: oops")).toBeNull();
  });
});

describe("failsForAll", () => {
  const err = (message: string, status?: number) => Object.assign(new Error(message), { status });
  it("is true only for what every other request would meet too", () => {
    for (const e of [err("x", 401), err("x", 403), err("x", 429), err('BASE API error 400: {"error":"hour_api_limit"}', 400), err("アクセストークンが無効です。", 400), new Error("access token expired and no refresh token is stored")]) expect(failsForAll(e), e.message).toBe(true);
    for (const e of [err("x", 404), err("x", 400), err("x", 500), err("x", 503), new Error("timed out"), new TypeError("Cannot read properties of undefined"), null]) expect(failsForAll(e), String(e)).toBe(false);
  });
});
