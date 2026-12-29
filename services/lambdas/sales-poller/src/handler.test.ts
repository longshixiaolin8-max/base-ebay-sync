import { describe, expect, it, vi } from "vitest";

const isChannelIsolatedMock = vi.fn();
const listWorkerEligibleTenantsMock = vi.fn().mockResolvedValue([]);
vi.mock("@ai-ec/db", () => ({
  isChannelIsolated: (...args: unknown[]) => isChannelIsolatedMock(...args),
  listWorkerEligibleTenants: (...args: unknown[]) => listWorkerEligibleTenantsMock(...args),
}));

const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const resolveRecoveredSyncErrorsMock = vi.fn().mockResolvedValue(0);
const emitChannelIsolatedMetricMock = vi.fn();
const getAppCredentialsMock = vi.fn();
const listConnectedAccountIdsMock = vi.fn();
const pollChannelSalesMock = vi.fn().mockResolvedValue({ complete: true });
let budget = Infinity;
const createEbayAdapterMock = vi.fn((..._args: unknown[]): unknown => undefined);
const checkOrderCancellationsMock = vi.fn(async (..._args: unknown[]) => ({ cancelled: 0, requested: 0 }));
const stretchMock = vi.fn(async (..._args: unknown[]) => 1);
const cancelCheckDueMock = vi.fn((..._args: unknown[]) => false);
vi.mock("@ai-ec/lambda-shared", () => ({
  currentEbayCheckStretch: (...args: unknown[]) => stretchMock(...args),
  cancelCheckDue: (...args: unknown[]) => cancelCheckDueMock(...args),
  checkOrderCancellations: (...args: unknown[]) => checkOrderCancellationsMock(...args),
  baseQuotaScope: (shop: string) => `base:${shop}`,
  createEbayAdapter: (...args: unknown[]) => createEbayAdapterMock(...args),
  emitChannelIsolatedMetric: (...args: unknown[]) => emitChannelIsolatedMetricMock(...args),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: vi.fn(),
  getQueueUrls: vi.fn().mockReturnValue({ inventorySync: "inventory_sync" }),
  hasSubrequestBudget: (needed: number) => budget >= needed,
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  pollChannelSales: (...args: unknown[]) => pollChannelSalesMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSitePause: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  resolveRecoveredSyncErrors: (...args: unknown[]) => resolveRecoveredSyncErrorsMock(...args),
}));

const { handler, rotateForMinute, pollChannelIfHealthy, isPollDue, staggerMinute, parseSalesPollCursor } = await import("./handler.js");

describe("handler", () => {
  it("skips a channel the tenant has not connected: no credentials read, no error recorded", async () => {
    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a", plan: "standard" }]);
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
    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a", plan: "standard" }]);
    listConnectedAccountIdsMock.mockImplementation(async (_db: unknown, _t: string, channel: string) => (channel === "ebay" ? ["seller-1"] : []));
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "sec", ruName: "r", merchantLocationKey: "" });
    pollChannelSalesMock.mockClear();

    await handler();

    expect(getAppCredentialsMock).toHaveBeenCalledTimes(1);
    expect(getAppCredentialsMock).toHaveBeenCalledWith("ebay");
    expect(pollChannelSalesMock).toHaveBeenCalledTimes(1);
    // After a gap it catches up, a week at most.
    expect(pollChannelSalesMock.mock.calls[0]?.[5]).toMatchObject({ catchUp: { marginMs: 4 * 60_000, maxMs: 7 * 24 * 3600_000 } });
  });

  it("looks for cancelled orders on the shop's own minute, on the sites it connected, and a failure there stops nothing", async () => {
    const connected = async (_db: unknown, _t: string, channel: string) => (channel === "ebay" ? ["seller-1"] : []);
    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a", plan: "standard" }]);
    listConnectedAccountIdsMock.mockImplementation(connected);
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "sec", ruName: "r", merchantLocationKey: "" });
    pollChannelSalesMock.mockReset().mockResolvedValue({ complete: true });
    checkOrderCancellationsMock.mockClear();

    cancelCheckDueMock.mockReturnValueOnce(false);
    await handler();
    expect(checkOrderCancellationsMock).not.toHaveBeenCalled();

    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a", plan: "standard" }]);
    cancelCheckDueMock.mockReturnValueOnce(true);
    await handler();
    expect(checkOrderCancellationsMock).toHaveBeenCalledTimes(1);
    const [, tenantId, sites] = checkOrderCancellationsMock.mock.calls[0]! as [unknown, string, Record<string, unknown>];
    expect(tenantId).toBe("tenant-a");
    expect(Object.keys(sites)).toEqual(["ebay"]);

    listWorkerEligibleTenantsMock.mockResolvedValueOnce([{ id: "tenant-a", plan: "standard" }]);
    cancelCheckDueMock.mockReturnValueOnce(true);
    checkOrderCancellationsMock.mockRejectedValueOnce(new Error("eBay 500"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handler()).resolves.toEqual({});
    quiet.mockRestore();
  });
});

describe("handler: cadence and subrequest budget", () => {
  const connectedEverywhere = async () => ["acct"];
  function setup(tenants: Array<{ id: string; plan: string }>) {
    budget = Infinity;
    listWorkerEligibleTenantsMock.mockResolvedValueOnce(tenants);
    listConnectedAccountIdsMock.mockReset().mockImplementation(connectedEverywhere);
    isChannelIsolatedMock.mockResolvedValue({ isolated: false, reasons: [], windowMinutes: 15 });
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "sec" });
    pollChannelSalesMock.mockReset().mockResolvedValue({ complete: true });
  }

  it("polls a Free tenant only at its own minute of every 5, with a lookback covering the gap", async () => {
    const id = "free-tenant";
    const due = staggerMinute(id, 5);
    vi.useFakeTimers();
    try {
      for (let m = 0; m < 5; m++) {
        setup([{ id, plan: "free" }]);
        vi.setSystemTime(new Date((1_000_000 * 5 + m) * 60_000));
        await handler();
        expect(pollChannelSalesMock).toHaveBeenCalledTimes(m === due ? 2 : 0);
        if (m === due) {
          const since = pollChannelSalesMock.mock.calls[0]?.[2] as Date;
          expect(Date.now() - since.getTime()).toBe(9 * 60_000); // 5-minute interval + 4-minute margin
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([["standard", 1, 8], ["free", 5, 40]])("with many shops, asks eBay less often and BASE as often as before (%s)", async (plan, baseEvery, ebayEvery) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      stretchMock.mockResolvedValue(8);
      const asked = { base: 0, ebay: 0 };
      for (let m = 0; m < 40; m++) {
        setup([{ id: "shop", plan }]);
        createEbayAdapterMock.mockReturnValue("ebay");
        vi.setSystemTime(new Date((1_000_000 * 40 + m) * 60_000));
        await handler();
        for (const [, adapter, since] of pollChannelSalesMock.mock.calls as [string, unknown, Date][]) {
          const site = adapter === "ebay" ? "ebay" : "base";
          asked[site]++;
          // Each look goes back to before the one before it.
          expect(Date.now() - since.getTime()).toBe(((site === "ebay" ? ebayEvery : baseEvery) + 4) * 60_000);
        }
      }
      expect(asked).toEqual({ base: 40 / baseEvery, ebay: 40 / ebayEvery });
    } finally {
      stretchMock.mockResolvedValue(1);
      vi.useRealTimers();
    }
  });

  it("hands on to a follow-up call when the budget cannot start the next tenant", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0); // minute 0: the rotation starts at the first tenant
    setup([{ id: "t-1", plan: "standard" }, { id: "t-2", plan: "standard" }]);
    budget = 3;
    const result = await handler();
    expect(result.next).toMatch(/^\d+\|t-1$/);
    expect(pollChannelSalesMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("resumes the tenant a stopped poll left, in the same tick's minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0);
    setup([{ id: "t-1", plan: "standard" }, { id: "t-2", plan: "standard" }]);
    pollChannelSalesMock.mockResolvedValueOnce({ complete: false });
    const first = await handler();
    expect(first.next).toMatch(/\|t-1$/);

    setup([{ id: "t-1", plan: "standard" }, { id: "t-2", plan: "standard" }]);
    const second = await handler({ after: first.next });
    expect(second).toEqual({});
    expect(parseSalesPollCursor(first.next)?.tenantId).toBe("t-1");
    expect(pollChannelSalesMock).toHaveBeenCalledTimes(4); // t-1 again, then t-2, both channels
    vi.useRealTimers();
  });

  it("starts each minute at a different tenant, so a tick that cannot reach everyone misses different ones", () => {
    const ids = ["a", "b", "c"];
    expect(rotateForMinute(ids, 0)).toEqual(["a", "b", "c"]);
    expect(rotateForMinute(ids, 1)).toEqual(["b", "c", "a"]);
    expect(rotateForMinute(ids, 5)).toEqual(["c", "a", "b"]);
    expect(rotateForMinute([], 5)).toEqual([]);
  });

  it("gives every plan but Free a 1-minute interval, and spreads Free tenants over the 5 minutes", () => {
    expect(isPollDue("x", "standard", 7)).toBe(true);
    expect(isPollDue("x", "pro", 7)).toBe(true);
    expect([0, 1, 2, 3, 4].filter((m) => isPollDue("x", "free", m))).toHaveLength(1);
    const counts = [0, 0, 0, 0, 0];
    for (let i = 0; i < 1000; i++) counts[staggerMinute(`tenant-${i}`, 5)]! += 1;
    for (const c of counts) expect(c).toBeGreaterThan(150); // ~200 each
  });
});

describe("pollChannelIfHealthy", () => {
  it("polls the channel when it is not isolated", async () => {
    isChannelIsolatedMock.mockResolvedValue({ channel: "base", isolated: false, reasons: [], windowMinutes: 15 });
    const poll = vi.fn().mockResolvedValue(undefined);

    await pollChannelIfHealthy({} as never, "tenant-a", "base", poll);

    expect(poll).toHaveBeenCalledTimes(1);
    expect(recordAuditLogMock).not.toHaveBeenCalled();
    // The poll went through: earlier whole-poll failures on this channel are closed.
    expect(resolveRecoveredSyncErrorsMock).toHaveBeenCalledWith({}, { tenantId: "tenant-a", channel: "base", errorCode: "sales_poll_failed" });
  });

  it("records a failed poll and does not close earlier failures", async () => {
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    resolveRecoveredSyncErrorsMock.mockClear();
    recordSyncErrorMock.mockClear();
    await pollChannelIfHealthy({} as never, "tenant-a", "ebay", vi.fn().mockRejectedValue(new Error("HTTP request timed out")));
    expect(recordSyncErrorMock).toHaveBeenCalledWith({}, expect.objectContaining({ errorCode: "sales_poll_failed", channel: "ebay" }));
    expect(resolveRecoveredSyncErrorsMock).not.toHaveBeenCalled();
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
