import { describe, expect, it } from "vitest";
import { dispatchedRoutes, lastErrorCell, dueRoutes, dueScheduledRoutes, EBAY_NOTIFICATION_FOLLOW_UP, gatedJobTypes, isEbayNotificationDelivery, maxGapMinutes, needsDispatch, planDispatch, runHealth, SCHEDULED_ROUTES, type QueueSignal, type ScheduledRunRecord } from "./cron-schedule";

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

describe("waking only routes with work", () => {
  const empty = (types: string[]) => new Map<string, QueueSignal>(types.map((t) => [t, { ready: false, dead: false }]));

  it("gates every queue route on the job type its worker claims, and dlq-redrive on dead jobs", () => {
    const gates = Object.fromEntries(SCHEDULED_ROUTES.filter((r) => r.onlyWhen).map((r) => [r.path, r.onlyWhen]));
    expect(gates).toEqual({
      "/api/jobs/ai-generate": { jobType: "ai_generate" },
      "/api/jobs/ebay-sync": { jobType: "ebay_sync" },
      "/api/jobs/shopify-sync": { jobType: "shopify_sync" },
      "/api/jobs/inventory-sync": { jobType: "inventory_sync" },
      "/api/jobs/ebay-platform-notification-poll": { jobType: "ebay_platform_notification_poll" },
      "/api/cron/dlq-redrive": { deadJobTypes: ["ai_generate", "inventory_sync", "ebay_sync"] },
    });
  });

  it("on an idle ordinary minute wakes only the sales poller", () => {
    const due = dueScheduledRoutes(at("2026-12-08T03:07:00Z"));
    const types = gatedJobTypes(due);
    expect(types).toEqual(["ai_generate", "ebay_platform_notification_poll", "ebay_sync", "inventory_sync", "shopify_sync"]);
    const plan = planDispatch(due, empty(types));
    expect(plan.call).toEqual(["/api/cron/sales-poller"]);
    expect(plan.idle).toHaveLength(5);
  });

  it("wakes a queue route when its queue is ready, and dlq-redrive when any of its types has a dead job", () => {
    const due = dueScheduledRoutes(at("2026-12-08T06:00:00Z"));
    const signals = empty(gatedJobTypes(due));
    signals.set("inventory_sync", { ready: true, dead: false });
    signals.set("ebay_sync", { ready: false, dead: true });
    const plan = planDispatch(due, signals);
    expect(plan.call).toEqual([
      "/api/jobs/inventory-sync",
      "/api/cron/sales-poller",
      "/api/cron/product-fetch",
      "/api/cron/dlq-redrive",
      "/api/cron/tenant-offboarding",
      "/api/cron/inventory-diff-check",
    ]);
    expect(plan.idle).toEqual(["/api/jobs/ai-generate", "/api/jobs/ebay-sync", "/api/jobs/shopify-sync", "/api/jobs/ebay-platform-notification-poll"]);
  });

  it("wakes a route whose job type is missing from the answer (when in doubt, wake)", () => {
    const due = dueScheduledRoutes(at("2026-12-08T03:30:00Z"));
    expect(planDispatch(due, new Map()).call).toEqual(due.map((r) => r.path));
  });

  it("asks the dispatcher every minute (every minute has queue routes due)", () => {
    for (let m = 0; m < 60; m++) expect(needsDispatch(at("2026-12-08T03:00:00Z") + m * 60_000)).toBe(true);
  });

  it("reads the dispatcher's answer, keeping only due routes, and rejects an unusable one", () => {
    const due = ["/api/jobs/ai-generate", "/api/cron/sales-poller"];
    expect(dispatchedRoutes(JSON.stringify({ ok: true, result: { call: ["/api/cron/sales-poller", "/api/elsewhere"] } }), due)).toEqual([
      "/api/cron/sales-poller",
    ]);
    expect(dispatchedRoutes(JSON.stringify({ ok: true, result: { call: [] } }), due)).toEqual([]);
    expect(dispatchedRoutes("not json", due)).toBeUndefined();
    expect(dispatchedRoutes(JSON.stringify({ ok: false, error: "db down" }), due)).toBeUndefined();
    expect(dispatchedRoutes(JSON.stringify({ result: { call: [1] } }), due)).toBeUndefined();
  });
});

describe("eBay sale notification follow-up", () => {
  it("is set off by a notification delivery on either path, not by the ownership check or anything else", () => {
    expect(isEbayNotificationDelivery("POST", "/webhooks/ebay/notifications")).toBe(true);
    expect(isEbayNotificationDelivery("POST", "/webhooks/ebay/notifications/tok")).toBe(true);
    expect(isEbayNotificationDelivery("POST", "/webhooks/ebay/platform-notifications/tok")).toBe(true);
    expect(isEbayNotificationDelivery("GET", "/webhooks/ebay/notifications/tok")).toBe(false);
    expect(isEbayNotificationDelivery("POST", "/webhooks/stripe")).toBe(false);
    expect(isEbayNotificationDelivery("POST", "/webhooks/ebay/notificationsX")).toBe(false);
  });

  it("checks the order first, then changes the stock, using routes the schedule already runs", () => {
    expect(EBAY_NOTIFICATION_FOLLOW_UP).toEqual(["/api/jobs/ebay-platform-notification-poll", "/api/jobs/inventory-sync"]);
    for (const path of EBAY_NOTIFICATION_FOLLOW_UP) expect(SCHEDULED_ROUTES.some((r) => r.path === path)).toBe(true);
  });
});

describe("the last error cell", () => {
  const record = (over: Partial<ScheduledRunRecord>): ScheduledRunRecord => ({
    route: "/api/cron/price-guard",
    lastOkAt: "2026-12-23T15:23:34Z",
    lastErrorAt: "2026-12-18T04:23:32Z",
    lastError: "Failed query: select cursor from job_cursors",
    lastDurationMs: 100,
    consecutiveFailures: 0,
    ...over,
  });
  it("shows an error the route has run fine since as past", () => {
    expect(lastErrorCell(record({}))).toEqual({ text: "Failed query: select cursor from job_cursors", recovered: true });
  });
  it("keeps a current failure as a problem", () => {
    expect(lastErrorCell(record({ consecutiveFailures: 2 }))?.recovered).toBe(false);
    expect(lastErrorCell(record({ lastOkAt: "2026-12-17T00:00:00Z" }))?.recovered).toBe(false);
    expect(lastErrorCell(record({ lastOkAt: null }))?.recovered).toBe(false);
  });
  it("has nothing to show without an error", () => {
    expect(lastErrorCell(record({ lastError: null }))).toBeNull();
    expect(lastErrorCell(undefined)).toBeNull();
  });
});
