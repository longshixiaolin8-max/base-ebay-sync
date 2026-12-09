import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The scheduled entry point (handler -> pollTenant), with everything below it mocked: which
 * tenants get polled, and when BASE's app credentials are needed at all.
 */
const listConnectedAccountIdsMock = vi.fn();
const getAppCredentialsMock = vi.fn();
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");
const selectWhereMock = vi.fn().mockResolvedValue([]);
const db = { select: () => ({ from: () => ({ where: selectWhereMock }) }) };

vi.mock("@ai-ec/db", () => ({
  syncJobs: { tenantId: "tenantId", type: "type", status: "status" },
  isChannelIsolated: vi.fn().mockResolvedValue({ isolated: false, reasons: [] }),
  listWorkerEligibleTenants: vi.fn().mockResolvedValue([{ id: "tenant-a" }]),
  tenantSyncCapabilities: () => ({ syncExistingInventory: true, onboardNewProducts: true }),
}));
vi.mock("@ai-ec/lambda-shared", () => ({
  emitChannelIsolatedMetric: vi.fn(),
  enqueue: vi.fn(),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: () => db,
  getQueueUrls: () => ({}),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  recordAuditLog: vi.fn(),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
}));
const listProductsMock = vi.fn().mockResolvedValue({ items: [], nextCursor: undefined });
vi.mock("@ai-ec/adapter-base", () => ({
  BaseAdapter: class {
    listProducts = listProductsMock;
    getProduct = vi.fn();
  },
}));

const { handler } = await import("./handler.js");

describe("product-fetch handler", () => {
  beforeEach(() => {
    listConnectedAccountIdsMock.mockReset();
    getAppCredentialsMock.mockReset();
    recordSyncErrorMock.mockClear();
    selectWhereMock.mockClear();
    listProductsMock.mockClear();
  });

  it("does not need BASE's app credentials, or record an error, for a tenant with no BASE shop connected", async () => {
    listConnectedAccountIdsMock.mockResolvedValue([]);
    getAppCredentialsMock.mockRejectedValue(new Error("Missing BASE_APP_CREDENTIALS"));
    await handler();
    expect(getAppCredentialsMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    // The outbox pass still runs for the tenant.
    expect(selectWhereMock).toHaveBeenCalledTimes(1);
  });

  it("fetches products for a connected shop", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    await handler();
    expect(getAppCredentialsMock).toHaveBeenCalledWith("base");
    expect(listProductsMock).toHaveBeenCalledWith("token", { cursor: undefined });
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("still records product_fetch_failed when a connected shop's credentials are missing", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockRejectedValue(new Error("Missing BASE_APP_CREDENTIALS"));
    await handler();
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ channel: "base", errorCode: "product_fetch_failed" }),
    );
  });
});
