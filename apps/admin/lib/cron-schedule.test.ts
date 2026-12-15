import { describe, expect, it } from "vitest";
import { dueRoutes, SCHEDULED_ROUTES } from "./cron-schedule";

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
