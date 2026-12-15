import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueueMock = vi.fn().mockResolvedValue(undefined);
const listConnectedAccountIdsMock = vi.fn();
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");

const findHandledMock = vi.fn().mockResolvedValue(new Set());

vi.mock("./queue.js", () => ({ enqueue: (...args: unknown[]) => enqueueMock(...args) }));
const runWithApiQuotaMock = vi.fn();
vi.mock("@ai-ec/db", () => ({ findHandledSaleOrderIds: (...args: unknown[]) => findHandledMock(...args) }));
vi.mock("./api-quota.js", () => ({ runWithApiQuota: (...args: unknown[]) => runWithApiQuotaMock(...args) }));
vi.mock("./secrets.js", () => ({
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
}));

const { pollChannelSales } = await import("./sales-sync.js");

describe("pollChannelSales", () => {
  beforeEach(() => {
    enqueueMock.mockClear();
    listConnectedAccountIdsMock.mockReset();
    findHandledMock.mockReset().mockResolvedValue(new Set());
  });

  it("does not enqueue a sale whose order is already recorded or queued", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["acct-1"]);
    findHandledMock.mockResolvedValue(new Set(["order-1"]));
    const sale = (order: string) => ({ channel: "ebay", externalProductId: "SKU-1", externalOrderId: order, quantitySold: 1, occurredAt: new Date() });
    const adapter = { channel: "ebay" as const, listRecentSales: vi.fn().mockResolvedValue([sale("order-1"), sale("order-2")]) };

    await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url");

    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock.mock.calls[0]?.[1]).toMatchObject({ sale: { externalOrderId: "order-2" } });
    // The adapter gets the same lookup to skip per-order calls.
    const options = adapter.listRecentSales.mock.calls[0]?.[2] as { knownOrderIds: (ids: string[]) => Promise<Set<string>> };
    await options.knownOrderIds(["x"]);
    expect(findHandledMock).toHaveBeenLastCalledWith({}, "tenant-a", "ebay", ["x"]);
  });

  it("polls an account under its quota scope, and a spent quota waits instead of reporting incomplete", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["shop-1", "shop-2"]);
    const adapter = { channel: "base" as const, listRecentSales: vi.fn().mockResolvedValue([]) };
    runWithApiQuotaMock
      .mockImplementationOnce(async (_db, _scope, fn) => ({ ran: true, value: await fn({ remaining: () => 0 }) }))
      .mockResolvedValueOnce({ ran: false, reason: "quota" });

    const result = await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url", {
      canFetchMore: () => true,
      quotaScope: (id) => `base:${id}`,
    });

    expect(runWithApiQuotaMock.mock.calls.map((c) => c[1])).toEqual(["base:shop-1", "base:shop-2"]);
    expect(runWithApiQuotaMock.mock.calls[0]?.[3]).toMatchObject({ share: 1 });
    // Out of quota, the per-order calls are refused, but the poll is not "incomplete".
    const opts = adapter.listRecentSales.mock.calls[0]?.[2] as { canFetchMore: () => boolean };
    expect(opts.canFetchMore()).toBe(false);
    expect(result).toEqual({ complete: true });
  });

  it("reports an incomplete poll when the budget stops it", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["acct-1"]);
    const adapter = { channel: "base" as const, listRecentSales: vi.fn() };
    const result = await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url", { canFetchMore: () => false });
    expect(result).toEqual({ complete: false });
    expect(adapter.listRecentSales).not.toHaveBeenCalled();
  });

  it("enqueues one sale_detected message per sale, deduped on channel+order+sku", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["acct-1"]);
    const adapter = {
      channel: "ebay" as const,
      listRecentSales: vi.fn().mockResolvedValue([
        { channel: "ebay", externalProductId: "SKU-1", externalOrderId: "order-1", quantitySold: 1, occurredAt: new Date() },
      ]),
    };

    await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url");

    expect(enqueueMock).toHaveBeenCalledWith(
      "queue-url",
      { type: "sale_detected", tenantId: "tenant-a", sale: expect.objectContaining({ externalOrderId: "order-1" }) },
      "tenant-a:ebay:order-1:SKU-1",
    );
  });

  it("does nothing when the channel has no connected account", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    const adapter = { channel: "base" as const, listRecentSales: vi.fn() };

    await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url");

    expect(adapter.listRecentSales).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});
