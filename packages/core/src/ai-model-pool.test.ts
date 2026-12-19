import { describe, expect, it } from "vitest";
import {
  freePoolDailyLimit,
  freePoolOrder,
  GEMINI_FREE_POOL,
  minuteWindowStart,
  nextPacificDayStart,
  pacificDayWindowStart,
} from "./ai-model-pool.js";
import { AI_MODEL_PRICES } from "./provider-pricing.js";

describe("Pacific day window (Gemini's daily quota reset)", () => {
  it("starts at 08:00 UTC in winter (17:00 JST) and 07:00 UTC in summer", () => {
    expect(pacificDayWindowStart(new Date("2026-12-19T09:30:00Z")).toISOString()).toBe("2026-12-19T08:00:00.000Z");
    expect(pacificDayWindowStart(new Date("2026-12-19T07:59:59Z")).toISOString()).toBe("2026-12-18T08:00:00.000Z");
    expect(pacificDayWindowStart(new Date("2026-07-01T12:00:00Z")).toISOString()).toBe("2026-07-01T07:00:00.000Z");
  });

  it("handles the daylight-saving change days (23h and 25h long)", () => {
    // 2026-03-08: clocks go forward at 02:00 PST; the day started at 08:00Z (PST).
    expect(pacificDayWindowStart(new Date("2026-03-08T20:00:00Z")).toISOString()).toBe("2026-03-08T08:00:00.000Z");
    expect(nextPacificDayStart(new Date("2026-03-08T20:00:00Z")).toISOString()).toBe("2026-03-09T07:00:00.000Z");
    // 2026-11-01: clocks go back; the day started at 07:00Z (PDT) and the next at 08:00Z.
    expect(pacificDayWindowStart(new Date("2026-11-01T20:00:00Z")).toISOString()).toBe("2026-11-01T07:00:00.000Z");
    expect(nextPacificDayStart(new Date("2026-11-01T20:00:00Z")).toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });

  it("rounds to the minute", () => {
    expect(minuteWindowStart(new Date("2026-12-19T09:30:59.900Z")).toISOString()).toBe("2026-12-19T09:30:00.000Z");
  });
});

describe("free model pool", () => {
  it("tries the Flash-Lite models first, then Gemma, for both kinds of work", () => {
    expect(freePoolOrder("photo").map((q) => q.model)).toEqual(["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemma-4-26b-a4b-it", "gemma-4-31b-it"]);
    expect(freePoolOrder("text").map((q) => q.model).slice(0, 2)).toEqual(["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]);
  });

  it("keeps half of each Flash-Lite model for paying customers", () => {
    const lite = GEMINI_FREE_POOL.find((q) => q.model === "gemini-3.1-flash-lite")!;
    expect(freePoolDailyLimit(lite, "free")).toBe(250);
    expect(freePoolDailyLimit(lite, "standard")).toBe(500);
    const gemma = GEMINI_FREE_POOL.find((q) => q.model === "gemma-4-31b-it")!;
    expect(freePoolDailyLimit(gemma, "free")).toBe(14_400);
  });

  it("serves the Free plan's full allowance for about 1,500+ users even at every user's monthly maximum", () => {
    // 20 runs a month each = 2/3 a day on average.
    const freePerDay = GEMINI_FREE_POOL.reduce((s, q) => s + freePoolDailyLimit(q, "free"), 0);
    expect(Math.floor(freePerDay / (20 / 30))).toBeGreaterThan(1_500);
  });

  it("has a price for both Flash-Lite models (a Gemma call is priced at the highest known rate if ever billed)", () => {
    expect(AI_MODEL_PRICES["gemini-3.1-flash-lite"]).toBeDefined();
    expect(AI_MODEL_PRICES["gemini-3.5-flash-lite"]).toBeDefined();
  });
});
