import { describe, expect, it, vi } from "vitest";

const isChannelIsolatedMock = vi.fn();
const listWorkerEligibleTenantsMock = vi.fn().mockResolvedValue([]);
vi.mock("@ai-ec/db", () => ({
  isChannelIsolated: (...args: unknown[]) => isChannelIsolatedMock(...args),
  listWorkerEligibleTenants: (...args: unknown[]) => listWorkerEligibleTenantsMock(...args),
}));

const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const emitChannelIsolatedMetricMock = vi.fn();
const getAppCredentialsMock = vi.fn();
const listConnectedAccountIdsMock = vi.fn();
const pollChannelSalesMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@ai-ec/lambda-shared", () => ({
  createEbayAdapter: vi.fn(),
  emitChannelIsolatedMetric: (...args: unknown[]) => emitChannelIsolatedMetricMock(...args),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: vi.fn(),
  getQueueUrls: vi.fn().mockReturnValue({ inventorySync: "inventory_sync" }),
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  pollChannelSales: (...args: unknown[]) => pollChannelSalesMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
}));

const { handler, pollChannelIfHealthy } = await import("./handler.js");

describe("handler", () => {
  it("skips a channel the tenant has not connected: no credentials read, no error recorded", async () => {
    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a" }]);
    listConnectedAccountIdsMock.mockResolvedValue([]);
    getAppCredentialsMock.mockRejectedValue(new Error("Missing EBAY_APP_CREDENTIALS"));
    recordSyncErrorMock.mockClear();

    await handler();

    expect(listConnectedAccountIdsMock).toHaveBeenCalledWith(undefined, "tenant-a", "base");
    expect(listConnectedAccountIdsMock).toHaveBeenCalledWith(undefined, "tenant-a", "ebay");
    expect(getAppCredentialsMock).not.toHaveBeenCalled();
    expect(isChannelIsolatedMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("polls only the channels the tenant has connected", async () => {
    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a" }]);
    listConnectedAccountIdsMock.mockImplementation(async (_db: unknown, _t: string, channel: string) => (channel === "ebay" ? ["seller-1"] : []));
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "sec", ruName: "r", merchantLocationKey: "" });
    pollChannelSalesMock.mockClear();

    await handler();

    expect(getAppCredentialsMock).toHaveBeenCalledTimes(1);
    expect(getAppCredentialsMock).toHaveBeenCalledWith("ebay");
    expect(pollChannelSalesMock).toHaveBeenCalledTimes(1);
  });
});

describe("pollChannelIfHealthy", () => {
  it("polls the channel when it is not isolated", async () => {
    isChannelIsolatedMock.mockResolvedValue({ channel: "base", isolated: false, reasons: [], windowMinutes: 15 });
    const poll = vi.fn().mockResolvedValue(undefined);

    await pollChannelIfHealthy({} as never, "tenant-a", "base", poll);

    expect(poll).toHaveBeenCalledTimes(1);
    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("skips polling and records an audit log when the channel is isolated", async () => {
    isChannelIsolatedMock.mockResolvedValue({
      channel: "ebay",
      isolated: true,
      reasons: ["an authentication failure was recorded for ebay in the last 15min"],
      windowMinutes: 15,
    });
    const poll = vi.fn().mockResolvedValue(undefined);

    await pollChannelIfHealthy({} as never, "tenant-a", "ebay", poll);

    expect(poll).not.toHaveBeenCalled();
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId: "tenant-a", action: "channel_isolated_skip", entityId: "ebay" }),
    );
    expect(emitChannelIsolatedMetricMock).toHaveBeenCalledWith("ebay");
  });

  it("does not let one channel's isolation affect the other channel's own decision", async () => {
    isChannelIsolatedMock
      .mockResolvedValueOnce({ channel: "base", isolated: true, reasons: ["x"], windowMinutes: 15 })
      .mockResolvedValueOnce({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    const pollBase = vi.fn().mockResolvedValue(undefined);
    const pollEbay = vi.fn().mockResolvedValue(undefined);

    await pollChannelIfHealthy({} as never, "tenant-a", "base", pollBase);
    await pollChannelIfHealthy({} as never, "tenant-a", "ebay", pollEbay);

    expect(pollBase).not.toHaveBeenCalled();
    expect(pollEbay).toHaveBeenCalledTimes(1);
  });

  it("records the failure as a channel-tagged sync error instead of letting it escape uncaught", async () => {
    // Regression: confirmed live that an unhandled poll() failure here used to abort the
    // whole Lambda invocation (an opaque top-level "Invoke Error"), invisible to
    // isChannelIsolated/computeSyncConfidence since they only read sync_errors.
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    const poll = vi.fn().mockRejectedValue(new Error("Access token for ebay/default expired and no refresh token is stored"));

    await expect(pollChannelIfHealthy({} as never, "tenant-a", "ebay", poll)).resolves.toBeUndefined();

    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "tenant-a",
        channel: "ebay",
        errorCode: "sales_poll_failed",
        errorMessage: "Access token for ebay/default expired and no refresh token is stored",
      }),
    );
  });

  it("never lets a failed poll for one channel propagate and block the next channel's own poll", async () => {
    isChannelIsolatedMock.mockResolvedValue({ channel: "base", isolated: false, reasons: [], windowMinutes: 15 });
    const pollBase = vi.fn().mockRejectedValue(new Error("boom"));
    const pollEbay = vi.fn().mockResolvedValue(undefined);

    await pollChannelIfHealthy({} as never, "tenant-a", "base", pollBase);
    await pollChannelIfHealthy({} as never, "tenant-a", "ebay", pollEbay);

    expect(pollEbay).toHaveBeenCalledTimes(1);
  });
});
