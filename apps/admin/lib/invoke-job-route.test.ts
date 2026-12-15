import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeJobRoute, type RunRecorder } from "./invoke-job-route";

vi.mock("@ai-ec/db", () => ({ recordScheduledRun: vi.fn() }));
vi.mock("@ai-ec/lambda-shared", () => ({ getDb: vi.fn() }));

function makeRequest(): NextRequest {
  return new NextRequest("https://admin.example/api/jobs/ai-generate", { headers: { Authorization: "Bearer s3cret-value" } });
}

describe("invokeJobRoute", () => {
  const original = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret-value";
  });

  afterEach(() => {
    process.env.CRON_SECRET = original;
  });

  it("rejects before ever running the handler when the cron secret check fails", async () => {
    const run = vi.fn();
    const record = vi.fn<RunRecorder>();
    const res = await invokeJobRoute(new NextRequest("https://admin.example/api/jobs/ai-generate"), run, record);

    expect(res.status).toBe(401);
    expect(run).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("runs the handler and reports its result as JSON on success", async () => {
    const run = vi.fn().mockResolvedValue({ processed: 3, failed: 0 });
    const record = vi.fn<RunRecorder>().mockResolvedValue(undefined);
    const res = await invokeJobRoute(makeRequest(), run, record);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: { processed: 3, failed: 0 } });
    expect(record).toHaveBeenCalledWith({ route: "/api/jobs/ai-generate", ok: true, durationMs: expect.any(Number) });
  });

  it("reports a thrown error as a 500 JSON body instead of an unhandled rejection", async () => {
    const run = vi.fn().mockRejectedValue(new Error("DB connection refused"));
    const record = vi.fn<RunRecorder>().mockResolvedValue(undefined);
    const res = await invokeJobRoute(makeRequest(), run, record);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "DB connection refused" });
    expect(record).toHaveBeenCalledWith({ route: "/api/jobs/ai-generate", ok: false, durationMs: expect.any(Number), error: "DB connection refused" });
  });

  it("still answers with the run's own result when recording the run fails", async () => {
    const run = vi.fn().mockResolvedValue({ processed: 1 });
    const record = vi.fn<RunRecorder>().mockRejectedValue(new Error("too many connections"));
    const res = await invokeJobRoute(makeRequest(), run, record);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: { processed: 1 } });
  });
});

describe("continuationCursor", () => {
  it("reads ?after= and ignores a missing or oversized value", async () => {
    const { continuationCursor } = await import("./invoke-job-route");
    expect(continuationCursor(new NextRequest("https://a.example/api/cron/x?after=t1%7C0%7C100"))).toBe("t1|0|100");
    expect(continuationCursor(new NextRequest("https://a.example/api/cron/x"))).toBeUndefined();
    expect(continuationCursor(new NextRequest(`https://a.example/api/cron/x?after=${"a".repeat(201)}`))).toBeUndefined();
  });
});
