import { beforeEach, describe, expect, it, vi } from "vitest";

const usage = { hour: 0, day: 0 };
const addApiUsageMock = vi.fn().mockResolvedValue(undefined);
const markApiQuotaSpentMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@ai-ec/db", () => ({
  readApiUsage: async () => usage,
  addApiUsage: (...a: unknown[]) => addApiUsageMock(...a),
  markApiQuotaSpent: (...a: unknown[]) => markApiQuotaSpentMock(...a),
}));

const { runWithApiQuota } = await import("./api-quota.js");
const { noteSubrequest, runInRequestScope } = await import("./request-scope.js");

describe("runWithApiQuota", () => {
  beforeEach(() => {
    usage.hour = 0;
    usage.day = 0;
    addApiUsageMock.mockClear();
    markApiQuotaSpentMock.mockClear();
  });

  it("counts the calls the work made and adds them in one write", async () => {
    await runInRequestScope(async () => {
      const r = await runWithApiQuota({} as never, "base:s", async () => {
        noteSubrequest();
        noteSubrequest();
        return "done";
      });
      expect(r).toEqual({ ran: true, value: "done" });
    });
    expect(addApiUsageMock).toHaveBeenCalledWith({}, "base:s", 2, expect.any(Date));
  });

  it("does not start when background work has used its share of the hour", async () => {
    usage.hour = 4_000;
    const fn = vi.fn();
    expect(await runWithApiQuota({} as never, "base:s", fn)).toEqual({ ran: false, reason: "quota" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("stops granting calls at the allowance", async () => {
    usage.hour = 3_998; // allowance 2
    await runInRequestScope(async () => {
      await runWithApiQuota({} as never, "base:s", async (grant) => {
        expect(grant.allowance).toBe(2);
        let calls = 0;
        while (grant.canCall()) {
          noteSubrequest();
          calls++;
        }
        expect(calls).toBe(2);
      });
    });
  });

  it("turns the provider's quota error into a wait, recording the window as spent", async () => {
    const r = await runWithApiQuota({} as never, "base:s", async () => {
      throw new Error('BASE API error 400: {"error":"hour_api_limit"}');
    });
    expect(r).toEqual({ ran: false, reason: "quota" });
    expect(markApiQuotaSpentMock).toHaveBeenCalledWith({}, "base:s", "hour", expect.anything(), expect.any(Date));
  });

  it("rethrows any other error", async () => {
    await expect(runWithApiQuota({} as never, "base:s", async () => {
      throw new Error("BASE API error 500");
    })).rejects.toThrow("500");
  });
});
