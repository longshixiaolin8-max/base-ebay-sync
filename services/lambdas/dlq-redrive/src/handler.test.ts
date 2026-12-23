import { beforeEach, describe, expect, it, vi } from "vitest";

const redriveFailedJobsMock = vi.fn();
const isEbayProductSyncRetryableMock = vi.fn();
const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const getDbMock = vi.fn(() => ({}));
const resolveOutdatedPhotoErrorsMock = vi.fn().mockResolvedValue(0);

vi.mock("@ai-ec/lambda-shared", () => ({
  getDb: () => getDbMock(),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  redriveFailedJobs: (...args: unknown[]) => redriveFailedJobsMock(...args),
  isEbayProductSyncRetryable: (...args: unknown[]) => isEbayProductSyncRetryableMock(...args),
  resolveOutdatedPhotoErrors: (...args: unknown[]) => resolveOutdatedPhotoErrorsMock(...args),
}));

const { handler } = await import("./handler.js");

describe("dlq-redrive handler", () => {
  beforeEach(() => {
    redriveFailedJobsMock.mockReset().mockResolvedValue({ redriven: 0, skipped: 0 });
    isEbayProductSyncRetryableMock.mockReset();
    recordAuditLogMock.mockClear();
    delete process.env.EBAY_SYNC_AUTO_REDRIVE_ENABLED;
  });

  it("redrives ai_generate/inventory_sync wholesale and records an audit log entry only for the ones that actually redrove something", async () => {
    redriveFailedJobsMock
      .mockResolvedValueOnce({ redriven: 2, skipped: 0 }) // ai_generate
      .mockResolvedValueOnce({ redriven: 0, skipped: 0 }); // inventory_sync

    await handler();

    expect(redriveFailedJobsMock).toHaveBeenCalledWith("ai_generate");
    expect(redriveFailedJobsMock).toHaveBeenCalledWith("inventory_sync");
    expect(recordAuditLogMock).toHaveBeenCalledTimes(1);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "dlq_redrive_started", entityId: "ai_generate" }),
    );
    // eBay doesn't go through this wholesale path at all -- see the selective-redrive tests below.
    expect(redriveFailedJobsMock).not.toHaveBeenCalledWith("ebay_sync", expect.anything());
  });

  it("never touches eBay's dead jobs while EBAY_SYNC_AUTO_REDRIVE_ENABLED is unset", async () => {
    await handler();

    expect(redriveFailedJobsMock).toHaveBeenCalledTimes(2); // ai_generate + inventory_sync only
    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("selectively redrives eBay's dead jobs when enabled, classifying each by its own sync_errors history", async () => {
    process.env.EBAY_SYNC_AUTO_REDRIVE_ENABLED = "true";

    redriveFailedJobsMock
      .mockResolvedValueOnce({ redriven: 0, skipped: 0 }) // ai_generate
      .mockResolvedValueOnce({ redriven: 0, skipped: 0 }) // inventory_sync
      .mockImplementationOnce(async (type: string, isRetryable: (payload: { tenantId: string; productId: string }) => Promise<boolean>) => {
        expect(type).toBe("ebay_sync");
        isEbayProductSyncRetryableMock.mockResolvedValueOnce(true);
        const retryable = await isRetryable({ tenantId: "tenant-a", productId: "product-1" });
        expect(retryable).toBe(true);
        expect(isEbayProductSyncRetryableMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", "product-1");
        return { redriven: 1, skipped: 0 };
      });

    await handler();

    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "dlq_redrive_selective", entityId: "EBAY_SYNC", after: { redriven: 1, skipped: 0 } }),
    );
  });

  it("does not record an audit log entry when nothing was redriven or skipped", async () => {
    process.env.EBAY_SYNC_AUTO_REDRIVE_ENABLED = "true";
    redriveFailedJobsMock.mockResolvedValue({ redriven: 0, skipped: 0 });

    await handler();

    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("still recovers unrelated AI and inventory jobs even while eBay's dead jobs are held for seller-setup messages", async () => {
    redriveFailedJobsMock
      .mockResolvedValueOnce({ redriven: 2, skipped: 0 }) // ai_generate
      .mockResolvedValueOnce({ redriven: 1, skipped: 0 }); // inventory_sync

    await handler();

    expect(redriveFailedJobsMock).toHaveBeenCalledWith("ai_generate");
    expect(redriveFailedJobsMock).toHaveBeenCalledWith("inventory_sync");
    expect(recordAuditLogMock).toHaveBeenCalledTimes(2);
  });

  it("closes the photo errors the photos no longer bear out, for every shop, and a failure there stops nothing", async () => {
    resolveOutdatedPhotoErrorsMock.mockClear().mockResolvedValueOnce(2);
    await handler();
    expect(resolveOutdatedPhotoErrorsMock).toHaveBeenCalledWith(expect.anything(), null);
    resolveOutdatedPhotoErrorsMock.mockRejectedValueOnce(new Error("db down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handler()).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});
