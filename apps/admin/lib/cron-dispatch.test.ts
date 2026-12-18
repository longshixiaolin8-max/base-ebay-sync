import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchRoute, type DispatchDeps } from "./cron-dispatch";
import type { QueueSignal } from "./cron-schedule";

vi.mock("@ai-ec/db", () => ({ jobWorkSignals: vi.fn(), recordScheduledRunsOk: vi.fn(), claimCatchUpRuns: vi.fn() }));
vi.mock("@ai-ec/lambda-shared", () => ({ getDb: vi.fn() }));

const ORDINARY_MINUTE = Date.parse("2026-12-08T03:07:00Z");

function request(at: number | string, auth = "Bearer s3cret-value"): NextRequest {
  return new NextRequest(`https://scheduled.internal/api/cron/dispatch?at=${at}`, { method: "POST", headers: { authorization: auth } });
}

function deps(signals: Map<string, QueueSignal>): DispatchDeps & { recorded: string[][] } {
  const recorded: string[][] = [];
  return {
    recorded,
    signals: vi.fn(async () => signals),
    recordIdle: vi.fn(async (routes: string[]) => {
      recorded.push(routes);
    }),
    claimCatchUp: vi.fn(async () => []),
  };
}

describe("POST /api/cron/dispatch", () => {
  const original = process.env.CRON_SECRET;
  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret-value";
  });
  afterEach(() => {
    process.env.CRON_SECRET = original;
  });

  it("refuses a caller without the cron secret, before touching the database", async () => {
    const d = deps(new Map());
    const res = await dispatchRoute(request(ORDINARY_MINUTE, "Bearer wrong-value!"), d);
    expect(res.status).toBe(401);
    expect(d.signals).not.toHaveBeenCalled();
  });

  it("answers with the routes that have work, and records the idle ones as checked", async () => {
    const d = deps(
      new Map([
        ["ai_generate", { ready: true, dead: false }],
        ["ebay_sync", { ready: false, dead: false }],
        ["shopify_sync", { ready: false, dead: false }],
        ["inventory_sync", { ready: false, dead: false }],
        ["ebay_platform_notification_poll", { ready: false, dead: false }],
      ]),
    );
    const res = await dispatchRoute(request(ORDINARY_MINUTE), d);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      result: {
        call: ["/api/jobs/ai-generate", "/api/cron/sales-poller"],
        idle: ["/api/jobs/ebay-sync", "/api/jobs/shopify-sync", "/api/jobs/inventory-sync", "/api/jobs/ebay-platform-notification-poll"],
      },
    });
    expect(d.signals).toHaveBeenCalledWith(["ai_generate", "ebay_platform_notification_poll", "ebay_sync", "inventory_sync", "shopify_sync"]);
    expect(d.recorded).toEqual([["/api/jobs/ebay-sync", "/api/jobs/shopify-sync", "/api/jobs/inventory-sync", "/api/jobs/ebay-platform-notification-poll"]]);
  });

  it("asks about the missed daily governor run, and adds it to the call when claimed", async () => {
    const d = deps(new Map());
    d.claimCatchUp = vi.fn(async () => ["/api/cron/capacity-governor"]);
    const res = await dispatchRoute(request(ORDINARY_MINUTE), d);
    expect(d.claimCatchUp).toHaveBeenCalledWith([{ route: "/api/cron/capacity-governor", staleAfterMinutes: 24 * 60 + 60 }]);
    const body = (await res.json()) as { result: { call: string[] } };
    expect(body.result.call).toContain("/api/cron/capacity-governor");
  });

  it("leaves the governor to its own run at 00:17 UTC (no catch-up check that minute)", async () => {
    const d = deps(new Map());
    const res = await dispatchRoute(request(Date.parse("2026-12-19T00:17:00Z")), d);
    expect(d.claimCatchUp).not.toHaveBeenCalled();
    const body = (await res.json()) as { result: { call: string[] } };
    expect(body.result.call.filter((p) => p === "/api/cron/capacity-governor")).toHaveLength(1);
  });

  it("still answers, without catch-up, when the catch-up check fails", async () => {
    const d = deps(new Map());
    d.claimCatchUp = vi.fn(async () => {
      throw new Error("connection reset");
    });
    const res = await dispatchRoute(request(ORDINARY_MINUTE), d);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { call: string[] } };
    expect(body.result.call).toEqual([
      "/api/jobs/ai-generate",
      "/api/jobs/ebay-sync",
      "/api/jobs/shopify-sync",
      "/api/jobs/inventory-sync",
      "/api/jobs/ebay-platform-notification-poll",
      "/api/cron/sales-poller",
    ]);
  });

  it("still answers when recording the idle routes fails", async () => {
    const d = deps(new Map());
    d.recordIdle = vi.fn(async () => {
      throw new Error("write failed");
    });
    const res = await dispatchRoute(request(ORDINARY_MINUTE), d);
    expect(res.status).toBe(200);
  });

  it("fails with 500 when the queues cannot be read, so worker.ts wakes every due route", async () => {
    const d = deps(new Map());
    d.signals = vi.fn(async () => {
      throw new Error("connection refused");
    });
    const res = await dispatchRoute(request(ORDINARY_MINUTE), d);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "connection refused" });
  });

  it("uses the current time when `at` is missing or not a number", async () => {
    const d = deps(new Map());
    const res = await dispatchRoute(request("garbage"), d);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { call: string[] } };
    expect(body.result.call).toContain("/api/cron/sales-poller");
  });
});
