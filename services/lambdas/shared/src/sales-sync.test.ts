import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueueMock = vi.fn().mockResolvedValue(undefined);
const listConnectedAccountIdsMock = vi.fn();
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");

const findHandledMock = vi.fn().mockResolvedValue(new Set());

// One call per batch written at once; most tests look at the sales inside.
const batches: unknown[][] = [];
vi.mock("./queue.js", () => ({
  enqueueTogether: async (queue: string, payloads: unknown[]) => {
    batches.push(payloads);
    for (const p of payloads) await enqueueMock(queue, p);
  },
}));
const runWithApiQuotaMock = vi.fn();
const cursors = new Map<string, string>();
vi.mock("@ai-ec/db", () => ({
  findHandledSaleOrderIds: (...args: unknown[]) => findHandledMock(...args),
  readJobCursor: async (_db: unknown, job: string) => cursors.get(job),
  saveJobCursor: async (_db: unknown, job: string, cursor: string) => void cursors.set(job, cursor),
}));
vi.mock("./api-quota.js", () => ({ runWithApiQuota: (...args: unknown[]) => runWithApiQuotaMock(...args) }));
const openUnreadMock = vi.fn(async (..._args: unknown[]) => ({ all: [] as string[], now: [] as string[] }));
vi.mock("./unread-orders.js", () => ({ openUnreadOrders: (...args: unknown[]) => openUnreadMock(...args), saveUnreadOrders: async () => undefined }));
vi.mock("./secrets.js", () => ({
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
}));

const { pollChannelSales } = await import("./sales-sync.js");

describe("pollChannelSales", () => {
  beforeEach(() => {
    enqueueMock.mockClear();
    batches.length = 0;
    listConnectedAccountIdsMock.mockReset();
    findHandledMock.mockReset().mockResolvedValue(new Set());
  });

  it("counts every line of the same product in an order, and writes an order's lines all at once", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["shop-1"]);
    const line = (order: string, product: string, quantitySold: number, salePriceJpy: number) => ({ channel: "base", externalProductId: product, externalOrderId: order, quantitySold, salePriceJpy, occurredAt: new Date() });
    // Ring 1 twice, engraved differently: the worker knows a sale by order and product, so the
    // second line used to look like the first one again, and its stock was never taken.
    const adapter = { channel: "base" as const, listRecentSales: vi.fn().mockResolvedValue([line("B-1", "ring", 1, 3000), line("B-1", "bag", 1, 5000), line("B-1", "ring", 2, 7000), line("B-2", "ring", 1, 3000)]) };
    await pollChannelSales("tenant-a", adapter as never, new Date(0), {} as never, "queue-url");
    const sent = enqueueMock.mock.calls.map((c) => (c[1] as { sale: Record<string, unknown> }).sale);
    expect(sent.map((x) => [x.externalOrderId, x.externalProductId, x.quantitySold, x.salePriceJpy])).toEqual([
      ["B-1", "ring", 3, 10000],
      ["B-1", "bag", 1, 5000],
      ["B-2", "ring", 1, 3000],
    ]);
    expect(batches).toHaveLength(1);
  });

  it("never splits one order between two writes", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce(["shop-1"]);
    const sales = Array.from({ length: 150 }, (_, o) => ["a", "b", "c"].map((product) => ({ channel: "base", externalProductId: product, externalOrderId: `B-${o}`, quantitySold: 1, occurredAt: new Date() }))).flat();
    await pollChannelSales("tenant-a", { channel: "base" as const, listRecentSales: vi.fn().mockResolvedValue(sales) } as never, new Date(0), {} as never, "queue-url");
    const orders = batches.map((b) => new Set(b.map((x) => (x as { sale: { externalOrderId: string } }).sale.externalOrderId)));
    expect(batches.flat()).toHaveLength(450);
    expect(batches.length).toBeGreaterThan(1);
    expect(orders.reduce((n, o) => n + o.size, 0)).toBe(150);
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

  it("enqueues one sale_detected message per sale", async () => {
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

describe("pollChannelSales: catching up after a gap", () => {
  const MIN = 60_000;
  const DAY = 24 * 60 * MIN;
  const start = Date.parse("2026-12-26T00:00:00Z");
  const listed = vi.fn();
  const adapter = { channel: "ebay" as const, listRecentSales: listed };
  /** One poll at `at`, looking back 5 minutes by default. Returns how far back it asked. */
  async function poll(at: number, options: Record<string, unknown> = {}, channelAdapter: unknown = adapter): Promise<number | undefined> {
    listed.mockClear();
    await pollChannelSales("tenant-a", channelAdapter as never, new Date(at - 5 * MIN), {} as never, "queue-url", {
      catchUp: { marginMs: 4 * MIN, maxMs: 7 * DAY, now: new Date(at) },
      ...options,
    });
    const since = listed.mock.calls[0]?.[1] as Date | undefined;
    return since && (at - since.getTime()) / MIN;
  }

  beforeEach(() => {
    cursors.clear();
    listed.mockReset().mockResolvedValue([]);
    listConnectedAccountIdsMock.mockReset().mockResolvedValue(["acct-1"]);
    findHandledMock.mockReset().mockResolvedValue(new Set());
    enqueueMock.mockClear();
  });

  it("looks back the usual 5 minutes on the first poll and while polls keep working", async () => {
    expect(await poll(start)).toBe(5);
    expect(await poll(start + MIN)).toBe(5);
  });

  it("looks back over the whole time nobody looked, then the usual 5 minutes again", async () => {
    await poll(start);
    expect(await poll(start + 40 * MIN)).toBe(44);
    expect(await poll(start + 41 * MIN)).toBe(5);
  });

  it("does not count a failed poll as having looked", async () => {
    await poll(start);
    listed.mockRejectedValueOnce(new Error("503"));
    await expect(poll(start + 10 * MIN)).rejects.toThrow("503");
    expect(await poll(start + 20 * MIN)).toBe(24);
  });

  it("does not count a poll that ran out of requests or of the shop's quota", async () => {
    const base = { channel: "base" as const, listRecentSales: listed };
    await poll(start, {}, base);
    const stops = async (_t: string, _s: Date, o: { canFetchMore: () => boolean }) => (o.canFetchMore(), []);

    let allowed = 1;
    listed.mockImplementationOnce(stops);
    await poll(start + 10 * MIN, { canFetchMore: () => allowed-- > 0 }, base);
    listed.mockImplementationOnce(stops);
    runWithApiQuotaMock.mockImplementationOnce(async (_db, _scope, fn) => ({ ran: true, value: await fn({ remaining: () => 0 }) }));
    await poll(start + 20 * MIN, { quotaScope: () => "base:shop" }, base);
    runWithApiQuotaMock.mockResolvedValueOnce({ ran: false, reason: "quota" });
    await poll(start + 30 * MIN, { quotaScope: () => "base:shop" }, base);

    expect(await poll(start + 40 * MIN, {}, base)).toBe(44);
  });

  it("goes back a week at most, and starts afresh for another account", async () => {
    await poll(start);
    expect(await poll(start + 30 * DAY)).toBe(7 * 24 * 60);
    listConnectedAccountIdsMock.mockResolvedValue(["acct-2"]);
    expect(await poll(start + 40 * DAY)).toBe(5);
  });

  it("keeps no account id in the cursor's name", async () => {
    await poll(start);
    expect([...cursors.keys()]).toHaveLength(1);
    expect([...cursors.keys()][0]).not.toContain("acct-1");
  });
});
