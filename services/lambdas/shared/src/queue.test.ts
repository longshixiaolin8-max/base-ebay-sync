import { describe, expect, it, vi } from "vitest";

const enqueueJobMock = vi.fn().mockResolvedValue(undefined);
const claimPendingJobsMock = vi.fn().mockResolvedValue([]);
const completeJobMock = vi.fn().mockResolvedValue(undefined);
const failJobMock = vi.fn().mockResolvedValue(undefined);
const countJobsMock = vi.fn().mockResolvedValue(0);
const redriveDeadJobsMock = vi.fn().mockResolvedValue({ redriven: 0, skipped: 0 });

vi.mock("@ai-ec/db", () => ({
  enqueueJob: (...args: unknown[]) => enqueueJobMock(...args),
  claimPendingJobs: (...args: unknown[]) => claimPendingJobsMock(...args),
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
  countJobs: (...args: unknown[]) => countJobsMock(...args),
  redriveDeadJobs: (...args: unknown[]) => redriveDeadJobsMock(...args),
}));

const dbMock = { fake: "db" };
vi.mock("./db.js", () => ({
  getDb: () => dbMock,
}));

const { getQueueUrls, enqueue, getApproximateMessageCount, getDeadJobCount, claimJobs, redriveFailedJobs } = await import("./queue.js");

describe("getQueueUrls", () => {
  it("returns a stable set of job type tags", () => {
    expect(getQueueUrls()).toEqual({
      aiGenerate: "ai_generate",
      ebaySync: "ebay_sync",
      shopifySync: "shopify_sync",
      inventorySync: "inventory_sync",
      ebayPlatformNotificationPoll: "ebay_platform_notification_poll",
    });
  });
});

describe("enqueue", () => {
  it("inserts a job of the given type via getDb()", async () => {
    await enqueue("ebay_sync", { tenantId: "t1" }, "some-dedupe-id-that-is-ignored");
    expect(enqueueJobMock).toHaveBeenCalledWith(dbMock, "ebay_sync", { tenantId: "t1" });
  });
});

describe("getApproximateMessageCount / getDeadJobCount", () => {
  it("counts pending jobs for the message count", async () => {
    countJobsMock.mockResolvedValueOnce(3);
    await expect(getApproximateMessageCount("ai_generate")).resolves.toBe(3);
    expect(countJobsMock).toHaveBeenCalledWith(dbMock, "ai_generate", "pending");
  });

  it("counts dead jobs for the dead-job count", async () => {
    countJobsMock.mockResolvedValueOnce(2);
    await expect(getDeadJobCount("ai_generate")).resolves.toBe(2);
    expect(countJobsMock).toHaveBeenCalledWith(dbMock, "ai_generate", "dead");
  });
});

describe("claimJobs", () => {
  it("delegates to claimPendingJobs with the db and limit", async () => {
    await claimJobs("inventory_sync", 5);
    expect(claimPendingJobsMock).toHaveBeenCalledWith(dbMock, "inventory_sync", 5);
  });
});

describe("redriveFailedJobs", () => {
  it("delegates to redriveDeadJobs", async () => {
    const isRetryable = vi.fn();
    await redriveFailedJobs("ebay_sync", isRetryable);
    expect(redriveDeadJobsMock).toHaveBeenCalledWith(dbMock, "ebay_sync", isRetryable);
  });
});
