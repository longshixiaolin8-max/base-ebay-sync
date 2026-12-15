import { describe, expect, it } from "vitest";
import { dueRoutes, maxGapMinutes, runHealth, SCHEDULED_ROUTES, type ScheduledRunRecord } from "./cron-schedule";

const at = (iso: string) => Date.parse(iso);

describe("dueRoutes", () => {
  it("runs only the per-minute routes on an ordinary minute", () => {
    expect(dueRoutes(at("2026-12-08T03:07:00Z"))).toEqual([
      "/api/jobs/ai-generate",
      "/api/jobs/ebay-sync",
      "/api/jobs/shopify-sync",
      "/api/jobs/inventory-sync",
      "/api/jobs/ebay-platform-notification-poll",
      "/api/cron/sales-poller",
    ]);
  });

  it("adds the 15/30-minute, hourly and 6-hourly routes on their minutes", () => {
    expect(dueRoutes(at("2026-12-08T03:15:00Z"))).toContain("/api/cron/product-fetch");
    expect(dueRoutes(at("2026-12-08T03:15:00Z"))).not.toContain("/api/cron/dlq-redrive");
    const sixAm = dueRoutes(at("2026-12-08T06:00:00Z"));
    expect(sixAm).toEqual(expect.arrayContaining(["/api/cron/product-fetch", "/api/cron/dlq-redrive", "/api/cron/tenant-offboarding", "/api/cron/inventory-diff-check"]));
    expect(dueRoutes(at("2026-12-08T07:00:00Z"))).not.toContain("/api/cron/inventory-diff-check");
  });

  it("runs the capacity governor once a day, at 09:17 JST", () => {
    let runs = 0;
    for (let m = 0; m < 24 * 60; m++) {
      if (dueRoutes(at("2026-12-08T00:00:00Z") + m * 60_000).includes("/api/cron/capacity-governor")) runs++;
    }
    expect(runs).toBe(1);
    expect(dueRoutes(at("2026-12-08T00:17:00Z"))).toContain("/api/cron/capacity-governor");
  });

  it("runs automatic repricing hourly at :23", () => {
    expect(dueRoutes(at("2026-12-08T05:23:00Z"))).toContain("/api/cron/price-guard");
    expect(dueRoutes(at("2026-12-08T05:24:00Z"))).not.toContain("/api/cron/price-guard");
  });

  it("fires about 8,800 route calls a day (the Workers Free plan allows 100,000 requests a day)", () => {
    let calls = 0;
    for (let m = 0; m < 24 * 60; m++) calls += dueRoutes(at("2026-12-08T00:00:00Z") + m * 60_000).length;
    expect(calls).toBe(6 * 1440 + 96 + 48 + 24 + 24 + 4 + 1);
  });

  it("every scheduled path exists as a route in this app", async () => {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const r of SCHEDULED_ROUTES) {
      expect(existsSync(join(__dirname, "..", "app", r.path, "route.ts")), r.path).toBe(true);
    }
  });
});

describe("run health", () => {
  const route = (path: string) => SCHEDULED_ROUTES.find((r) => r.path === path)!;
  const now = Date.parse("2026-12-15T12:00:00Z");
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const record = (over: Partial<ScheduledRunRecord>): ScheduledRunRecord => ({
    route: "x", lastOkAt: ago(1), lastErrorAt: null, lastError: null, lastDurationMs: 10, consecutiveFailures: 0, ...over,
  });

  it("knows each route's longest wait between runs", () => {
    expect(maxGapMinutes(route("/api/jobs/ai-generate"))).toBe(1);
    expect(maxGapMinutes(route("/api/cron/product-fetch"))).toBe(15);
    expect(maxGapMinutes(route("/api/cron/price-guard"))).toBe(60);
    expect(maxGapMinutes(route("/api/cron/inventory-diff-check"))).toBe(360);
    expect(maxGapMinutes(route("/api/cron/capacity-governor"))).toBe(1440);
  });

  it("allows for the 5-minute write throttle on a per-minute route but flags a stopped one", () => {
    const perMinute = route("/api/jobs/ai-generate");
    expect(runHealth(perMinute, record({ lastOkAt: ago(6) }), now)).toBe("ok");
    expect(runHealth(perMinute, record({ lastOkAt: ago(15) }), now)).toBe("late");
  });

  it("waits a full day for the daily route, and reports failures and missing records first", () => {
    const daily = route("/api/cron/capacity-governor");
    expect(runHealth(daily, record({ lastOkAt: ago(20 * 60) }), now)).toBe("ok");
    expect(runHealth(daily, record({ lastOkAt: ago(25 * 60) }), now)).toBe("late");
    expect(runHealth(daily, record({ consecutiveFailures: 2 }), now)).toBe("failing");
    expect(runHealth(daily, undefined, now)).toBe("never");
  });
});
