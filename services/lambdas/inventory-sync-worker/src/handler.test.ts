import type { ChannelAdapter, IdempotencyStore, SaleEvent } from "@ai-ec/core";
import type { ApplySaleWithOutboxResult } from "@ai-ec/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const applySaleWithOutboxMock = vi.fn();
const isChannelIsolatedMock = vi.fn().mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
const upsertOrderReceivedMock = vi.fn().mockResolvedValue(undefined);

const closeOrderRecordErrorsMock = vi.fn().mockResolvedValue(0);
const closeJobErrorsMock = vi.fn().mockResolvedValue(0);
const isLeftOutBaseProductMock = vi.fn().mockResolvedValue(false);
const addApiUsageMock = vi.fn().mockResolvedValue(undefined);
const markApiQuotaSpentMock = vi.fn().mockResolvedValue(undefined);
const writeSoldElsewhereToBaseMock = vi.fn();
vi.mock("@ai-ec/db", async () => ({
  addApiUsage: (...args: unknown[]) => addApiUsageMock(...args),
  markApiQuotaSpent: (...args: unknown[]) => markApiQuotaSpentMock(...args),
  applySaleWithOutbox: (...args: unknown[]) => applySaleWithOutboxMock(...args),
  // the real rule: a copy here kept passing after the rule changed
  calculateChannelAvailableQuantity: (await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db")).calculateChannelAvailableQuantity,
  channelListings: {},
  isLeftOutBaseProduct: (...args: unknown[]) => isLeftOutBaseProductMock(...args),
  closeJobErrors: (...args: unknown[]) => closeJobErrorsMock(...args),
  closeOrderRecordErrors: (...args: unknown[]) => closeOrderRecordErrorsMock(...args),
  inventoryMaster: {},
  productMaster: {},
  syncJobs: {},
  isChannelIsolated: (...args: unknown[]) => isChannelIsolatedMock(...args),
  upsertOrderReceived: (...args: unknown[]) => upsertOrderReceivedMock(...args),
  writeSoldElsewhereToBase: (...args: unknown[]) => writeSoldElsewhereToBaseMock(...args),
}));

const getValidAccessTokenMock = vi.fn().mockResolvedValue("token-123");
const listConnectedAccountIdsMock = vi.fn().mockResolvedValue(["acct-1"]);
const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const alertDoubleSaleMock = vi.fn().mockResolvedValue({ recorded: true, emailed: true });
const getIdempotencyStoreMock = vi.fn();
const getDbMock = vi.fn();
const loadImplementedChannelAdaptersMock = vi.fn().mockResolvedValue({ base: {}, ebay: {} });
const claimJobsMock = vi.fn().mockResolvedValue([]);
let budget = Infinity;
const completeJobMock = vi.fn().mockResolvedValue(undefined);
const deferJobMock = vi.fn().mockResolvedValue(undefined);
const failJobMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@ai-ec/lambda-shared", () => ({
  alertDoubleSale: (...args: unknown[]) => alertDoubleSaleMock(...args),
  baseQuotaScope: (shop: string) => `base:${shop}`,
  getDb: (...args: unknown[]) => getDbMock(...args),
  getIdempotencyStore: (...args: unknown[]) => getIdempotencyStoreMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  loadImplementedChannelAdapters: (...args: unknown[]) => loadImplementedChannelAdaptersMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSitePause: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  claimJobs: (...args: unknown[]) => claimJobsMock(...args),
  hasSubrequestBudget: (needed: number) => budget >= needed,
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  deferJob: (...args: unknown[]) => deferJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
}));

const { runPhaseA, dispatchPhaseB, handler, orderRetrySeconds } = await import("./handler.js");

const TENANT_ID = "tenant-a";

/** Each entry is the array `select().from().where().limit()` resolves to for one call,
 *  consumed in call order — mirrors the real query sequence in runPhaseA/dispatchPhaseB. */
function createFakeDb(selectResults: unknown[][]) {
  let i = 0;
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => selectResults[i++] ?? [],
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => undefined,
      }),
    }),
  } as never;
}

const sale: SaleEvent = {
  channel: "base",
  externalProductId: "base-item-1",
  externalOrderId: "order-1",
  quantitySold: 1,
  occurredAt: new Date("2026-08-28T00:00:00Z"),
};

describe("runPhaseA", () => {
  beforeEach(() => {
    applySaleWithOutboxMock.mockReset();
    upsertOrderReceivedMock.mockClear();
    upsertOrderReceivedMock.mockResolvedValue(undefined);
    recordSyncErrorMock.mockClear();
  });

  it("calls applySaleWithOutbox with the sale's own channel as the `channel` and every other implemented channel", async () => {
    applySaleWithOutboxMock.mockResolvedValue({ sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] });

    await runPhaseA(createFakeDb([[]]), TENANT_ID, "product-1", sale);

    expect(applySaleWithOutboxMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "product-1", 1, {
      channel: "base",
      sequenceAt: sale.occurredAt,
      externalEventId: "order-1",
      otherChannels: ["ebay", "shopify"],
    });
  });
});

describe("dispatchPhaseB", () => {
  beforeEach(() => {
    getValidAccessTokenMock.mockClear();
    listConnectedAccountIdsMock.mockClear();
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
    isChannelIsolatedMock.mockClear();
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
  });

  it("does nothing when there is no outbox job (no listing published on the other channel)", async () => {
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [] };

    await dispatchPhaseB(createFakeDb([]), TENANT_ID, adapters as never, "product-1", sale, phaseA);

    expect(setInventory).not.toHaveBeenCalled();
  });

  it("an order that found only part of its units is reported, and the other site is still told", async () => {
    alertDoubleSaleMock.mockClear();
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: false, short: 1 }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };
    const db = createFakeDb([[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }], [{ sourceChannel: "base" }], [{ quantity: 0, safetyStockBuffer: 0 }]]);

    await dispatchPhaseB(db, TENANT_ID, adapters as never, "product-1", { ...sale, quantitySold: 3 }, phaseA);

    expect(alertDoubleSaleMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ productId: "product-1", quantitySold: 3, short: 1 }));
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
  });

  it("says nothing when no stock was left here but nothing sold elsewhere (the shop put more in on BASE)", async () => {
    alertDoubleSaleMock.mockClear();
    await dispatchPhaseB(createFakeDb([]), TENANT_ID, {} as never, "product-1", sale, { sale: { quantity: 0, soldOut: true, alreadyZero: true, short: 0 }, outboxJobs: [] });
    expect(alertDoubleSaleMock).not.toHaveBeenCalled();
  });

  it("records a possible-double-sale error and does not dispatch when the sale lost the race (alreadyZero)", async () => {
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: true }, outboxJobs: [] };

    await dispatchPhaseB(createFakeDb([]), TENANT_ID, adapters as never, "product-1", sale, phaseA);

    expect(setInventory).not.toHaveBeenCalled();
    expect(alertDoubleSaleMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId: TENANT_ID, productId: "product-1", externalOrderId: "order-1" }),
    );
  });

  it("skips dispatch when the outbox job was already marked completed (concurrent/earlier attempt)", async () => {
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await dispatchPhaseB(
      createFakeDb([[{ id: "job-1", status: "completed", attempts: 0 }]]), // sync_jobs lookup
      TENANT_ID,
      adapters as never,
      "product-1",
      sale,
      phaseA,
    );

    expect(setInventory).not.toHaveBeenCalled();
  });

  it("normalizes a legacy cached Phase A result (outboxJobId, singular) from before the N-channel fan-out migration, without re-running Phase A", async () => {
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    // Exactly the shape withIdempotency would replay from a "completed" record cached by the
    // pre-migration code -- no outboxJobs array at all.
    const legacyPhaseA = { sale: { quantity: 0, soldOut: true, alreadyZero: false }, outboxJobId: "job-1" } as unknown as ApplySaleWithOutboxResult;

    await dispatchPhaseB(
      createFakeDb([
        [{ id: "job-1", payload: { otherChannel: "ebay" } }], // resolveOutboxJobs' own legacy-row lookup
        [{ id: "job-1", status: "pending", attempts: 0 }], // dispatchToChannel's own sync_jobs re-check
        [{ status: "published", externalId: "ebay-sku-1" }], // otherListing
      ]),
      TENANT_ID,
      adapters as never,
      "product-1",
      sale,
      legacyPhaseA,
    );

    expect(setInventory).toHaveBeenCalledTimes(1);
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
  });

  it("zeroes out the other channel's published listing exactly once when a sale drove stock to zero", async () => {
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await dispatchPhaseB(
      createFakeDb([
        [{ id: "job-1", status: "pending", attempts: 0 }], // sync_jobs lookup
        [{ status: "published", externalId: "ebay-sku-1" }], // otherListing
      ]),
      TENANT_ID,
      adapters as never,
      "product-1",
      sale,
      phaseA,
    );

    expect(setInventory).toHaveBeenCalledTimes(1);
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
    expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "inventory_zeroed_due_to_sale" }));
  });

  it("sends the stock there is now when a sold-out item was restocked before the sale could be sent", async () => {
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };
    const push = (quantity: number) =>
      dispatchPhaseB(
        createFakeDb([
          [{ id: "job-1", status: "pending", attempts: 0 }],
          [{ status: "published", externalId: "ebay-sku-1" }],
          [{ sourceChannel: "base" }],
          [{ quantity, safetyStockBuffer: 1 }],
        ]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      );
    await push(3);
    await push(0);
    expect(setInventory.mock.calls.map((c) => c[2])).toEqual([2, 0]);
  });

  it("tells BASE about an eBay sale relative to BASE's own number, counting both calls against the BASE quota", async () => {
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const getProduct = vi.fn().mockResolvedValue({ quantity: 5, hasVariations: undefined });
    const adapters = { base: { setInventory, getProduct }, ebay: {} } as unknown as Record<string, ChannelAdapter>;
    const ebaySale: SaleEvent = { ...sale, channel: "ebay" };
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "base", jobId: "job-1" }] };
    writeSoldElsewhereToBaseMock.mockReset().mockImplementation(async (_db, _tenant, _product, io) => {
      const remote = await io.readBaseStock();
      await io.writeBaseStock(remote.quantity - 1);
      return { written: remote.quantity - 1, covered: 1 };
    });
    addApiUsageMock.mockClear();

    await dispatchPhaseB(
      createFakeDb([
        [{ id: "job-1", status: "pending", attempts: 0 }], // sync_jobs lookup
        [{ status: "published", externalId: "100000001" }], // otherListing (BASE)
      ]),
      TENANT_ID,
      adapters as never,
      "product-1",
      ebaySale,
      phaseA,
    );

    expect(writeSoldElsewhereToBaseMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "product-1", expect.anything());
    expect(getProduct).toHaveBeenCalledWith("token-123", "100000001");
    expect(setInventory).toHaveBeenCalledTimes(1); // only through writeSoldElsewhereToBase, never an absolute push
    expect(setInventory).toHaveBeenCalledWith("token-123", "100000001", 4);
    expect(addApiUsageMock).toHaveBeenCalledTimes(2);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "inventory_immediate_sync_after_sale", after: expect.objectContaining({ syncedChannel: "base", pushedQuantity: 4 }) }),
    );
  });

  it("is done, without an error or a word of stock set right, when the item was deleted on BASE", async () => {
    const adapters = { base: { setInventory: vi.fn(), getProduct: vi.fn() }, ebay: {} } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "base", jobId: "job-1" }] };
    writeSoldElsewhereToBaseMock.mockReset().mockResolvedValue({ written: null, covered: 0, gone: true });
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
    await dispatchPhaseB(
      createFakeDb([[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "100000001" }]]),
      TENANT_ID,
      adapters as never,
      "product-1",
      { ...sale, channel: "ebay" },
      phaseA,
    );
    expect(recordAuditLogMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("writes nothing to BASE when another push already covered the sale", async () => {
    const setInventory = vi.fn();
    const adapters = { base: { setInventory, getProduct: vi.fn() }, ebay: {} } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "base", jobId: "job-1" }] };
    writeSoldElsewhereToBaseMock.mockReset().mockResolvedValue({ written: null, covered: 0 });

    await dispatchPhaseB(
      createFakeDb([
        [{ id: "job-1", status: "pending", attempts: 0 }],
        [{ status: "published", externalId: "100000001" }],
      ]),
      TENANT_ID,
      adapters as never,
      "product-1",
      { ...sale, channel: "ebay" },
      phaseA,
    );

    expect(setInventory).not.toHaveBeenCalled();
  });

  it("pushes the freshly-reduced available quantity immediately on a partial decrement", async () => {
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await dispatchPhaseB(
      createFakeDb([
        [{ id: "job-1", status: "pending", attempts: 0 }], // sync_jobs lookup
        [{ status: "published", externalId: "ebay-sku-1" }], // otherListing
        [{ sourceChannel: "base" }], // product_master
        [{ quantity: 4, safetyStockBuffer: 1 }], // inventory_master
      ]),
      TENANT_ID,
      adapters as never,
      "product-1",
      sale,
      phaseA,
    );

    expect(setInventory).toHaveBeenCalledTimes(1);
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 3); // 4 true stock - 1 buffer
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "inventory_immediate_sync_after_sale", after: expect.objectContaining({ pushedQuantity: 3 }) }),
    );
  });

  it("does not push and does not throw when a partial decrement's other-channel account isn't connected", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await expect(
      dispatchPhaseB(
        createFakeDb([[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }]]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      ),
    ).resolves.toBeUndefined();

    expect(setInventory).not.toHaveBeenCalled();
  });

  it("marks the outbox job failed and rethrows PhaseBDispatchError when sold-out and no account is connected", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await expect(
      dispatchPhaseB(
        createFakeDb([[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }]]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      ),
    ).rejects.toThrow(/no ebay account is connected/);

    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ errorCode: "channel_inventory_push_failed", jobId: "job-1" }),
    );
  });

  it("marks the outbox job failed and rethrows when setInventory itself fails", async () => {
    const setInventory = vi.fn().mockRejectedValue(new Error("eBay API error 500: boom"));
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 4, soldOut: false, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await expect(
      dispatchPhaseB(
        createFakeDb([
          [{ id: "job-1", status: "pending", attempts: 2 }],
          [{ status: "published", externalId: "ebay-sku-1" }],
          [{ sourceChannel: "base" }],
          [{ quantity: 4, safetyStockBuffer: 1 }],
        ]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      ),
    ).rejects.toThrow(/boom/);

    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ errorCode: "channel_inventory_push_failed", jobId: "job-1" }),
    );
  });

  it("waits, recording no failure, when the other channel is isolated, even on a sellout", async () => {
    isChannelIsolatedMock.mockResolvedValue({
      channel: "ebay",
      isolated: true,
      reasons: ["an authentication failure was recorded for ebay in the last 15min"],
      windowMinutes: 15,
    });
    const setInventory = vi.fn();
    const adapters = { base: {}, ebay: { setInventory } } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = { sale: { quantity: 0, soldOut: true, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };

    await expect(
      dispatchPhaseB(
        createFakeDb([[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }]]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      ),
    ).rejects.toMatchObject({ name: "ChannelPausedError" });

    expect(setInventory).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    expect(listConnectedAccountIdsMock).not.toHaveBeenCalled();
    expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "other_channel_isolated_skip" }));
  });

  it("N-channel fan-out: dispatches every other channel independently -- one channel's failure doesn't block another's success", async () => {
    const setInventoryEbay = vi.fn().mockRejectedValue(new Error("eBay API error 500: boom"));
    const setInventoryShopify = vi.fn().mockResolvedValue(undefined);
    const adapters = {
      base: {},
      ebay: { setInventory: setInventoryEbay },
      shopify: { setInventory: setInventoryShopify },
    } as unknown as Record<string, ChannelAdapter>;
    const phaseA: ApplySaleWithOutboxResult = {
      sale: { quantity: 3, soldOut: false, alreadyZero: false },
      outboxJobs: [
        { channel: "ebay", jobId: "job-ebay" },
        { channel: "shopify", jobId: "job-shopify" },
      ],
    };

    await expect(
      dispatchPhaseB(
        createFakeDb([
          // ebay (fails): sync_jobs, otherListing, product_master, inventory_master
          [{ id: "job-ebay", status: "pending", attempts: 0 }],
          [{ status: "published", externalId: "ebay-sku-1" }],
          [{ sourceChannel: "base" }],
          [{ quantity: 3, safetyStockBuffer: 1 }],
          // shopify (succeeds): same 4-query sequence
          [{ id: "job-shopify", status: "pending", attempts: 0 }],
          [{ status: "published", externalId: "shopify-sku-1" }],
          [{ sourceChannel: "base" }],
          [{ quantity: 3, safetyStockBuffer: 1 }],
        ]),
        TENANT_ID,
        adapters as never,
        "product-1",
        sale,
        phaseA,
      ),
    ).rejects.toThrow(/boom/);

    // Shopify's push still happened and succeeded despite eBay's failing first in the loop.
    expect(setInventoryEbay).toHaveBeenCalledTimes(1);
    expect(setInventoryShopify).toHaveBeenCalledTimes(1);
    expect(setInventoryShopify).toHaveBeenCalledWith("token-123", "shopify-sku-1", 2);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "inventory_immediate_sync_after_sale", after: expect.objectContaining({ syncedChannel: "shopify" }) }),
    );
    // Counted against eBay, which failed -- not against BASE, where the item sold.
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ errorCode: "channel_inventory_push_failed", jobId: "job-ebay", channel: "ebay" }),
    );
  });
});

/** A real (in-memory) IdempotencyStore, not a stub -- this is what actually proves the fix:
 *  a "completed" key's cached result is replayed without calling `fn` again, and a "failed"
 *  key IS re-claimable, mirroring createDbIdempotencyStore's real semantics exactly. */
function createInMemoryIdempotencyStore(): IdempotencyStore {
  const rows = new Map<string, { status: "in_progress" | "completed" | "failed"; result: unknown }>();
  return {
    async tryClaim(key) {
      const existing = rows.get(key);
      if (existing && existing.status !== "failed") return { key, ...existing };
      rows.set(key, { status: "in_progress", result: null });
      return null;
    },
    async complete(key, result) {
      rows.set(key, { status: "completed", result });
    },
    async fail(key) {
      rows.set(key, { status: "failed", result: null });
    },
  };
}

describe("handler (end-to-end idempotency, using a real in-memory IdempotencyStore)", () => {
  function job(saleEvent: SaleEvent, id = "job-1") {
    return { id, type: "inventory_sync", payload: { type: "sale_detected", tenantId: TENANT_ID, sale: saleEvent }, attempts: 0, maxAttempts: 5 };
  }

  /** Tracks a real, mutable central-stock counter: only decrements when actually invoked,
   *  so a test can assert the true post-condition (stock) rather than just call counts. */
  function createStockTracker(initialStock: number) {
    let stock = initialStock;
    return {
      get stock() {
        return stock;
      },
      apply: vi.fn(async (_db: unknown, _tenantId: string, _productId: string, quantitySold: number) => {
        if (stock <= 0) return { sale: { quantity: 0, soldOut: true, alreadyZero: true }, outboxJobs: [] };
        stock = Math.max(0, stock - quantitySold);
        return { sale: { quantity: stock, soldOut: stock === 0, alreadyZero: false }, outboxJobs: [{ channel: "ebay", jobId: "job-1" }] };
      }),
    };
  }

  beforeEach(() => {
    recordSyncErrorMock.mockClear();
    upsertOrderReceivedMock.mockClear().mockResolvedValue(undefined);
    closeOrderRecordErrorsMock.mockClear();
    listConnectedAccountIdsMock.mockClear().mockResolvedValue(["acct-1"]);
    isChannelIsolatedMock.mockClear().mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    loadImplementedChannelAdaptersMock.mockReset().mockResolvedValue({ base: {}, ebay: {} });
    getDbMock.mockReset();
    applySaleWithOutboxMock.mockReset();
    claimJobsMock.mockReset().mockResolvedValue([]);
    budget = Infinity;
    completeJobMock.mockClear();
    failJobMock.mockClear();
  });

  it("a sale made while eBay is not answering waits, and its stock goes out once eBay answers", async () => {
    const tracker = createStockTracker(1);
    applySaleWithOutboxMock.mockImplementation(tracker.apply);
    getIdempotencyStoreMock.mockReturnValue(createInMemoryIdempotencyStore());
    deferJobMock.mockClear();
    const setInventory = vi.fn().mockResolvedValue(undefined);
    loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });
    const outbox = [[{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }]];

    isChannelIsolatedMock.mockResolvedValueOnce({ channel: "ebay", isolated: true, reasons: ["3 server errors"], windowMinutes: 15 });
    claimJobsMock.mockResolvedValueOnce([job(sale)]);
    getDbMock.mockReturnValue(createFakeDb([[{ productId: "product-1" }], [{ costJpy: null }], ...outbox]));
    expect(await handler()).toEqual({ processed: 0, failed: 0 });
    expect(deferJobMock).toHaveBeenCalledWith(expect.anything(), "job-1", expect.any(Date), expect.stringContaining("paused"));
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(failJobMock).not.toHaveBeenCalled();

    claimJobsMock.mockResolvedValueOnce([job(sale)]);
    getDbMock.mockReturnValue(createFakeDb([[{ productId: "product-1" }], [{ costJpy: null }], ...outbox, [{ sourceChannel: "base" }], [{ quantity: 0, safetyStockBuffer: 0 }]]));
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
    expect(tracker.stock).toBe(0);
    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(1);
  });

  describe("a stock notice sent again from the screen", () => {
    const record = { id: "out-1", tenantId: TENANT_ID, type: "channel_inventory_push", idempotencyKey: "channel_inventory_push:base:order-1:product-1:ebay", productId: "product-1", status: "pending", attempts: 5, payload: { soldChannel: "base", otherChannel: "ebay", soldOut: true } };
    const again = (payload: object = {}) => ({ id: "queued-1", type: "inventory_sync", payload: { ...record.payload, type: "channel_inventory_push", tenantId: TENANT_ID, productId: "product-1", jobId: "out-1", ...payload }, attempts: 0, maxAttempts: 5 });

    it("reaches the other site without counting the sale a second time", async () => {
      const setInventory = vi.fn().mockResolvedValue(undefined);
      loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });
      claimJobsMock.mockResolvedValueOnce([again()]);
      getDbMock.mockReturnValue(createFakeDb([[record], [record], [{ status: "published", externalId: "ebay-sku-1" }], [{ sourceChannel: "base" }], [{ quantity: 0, safetyStockBuffer: 0 }]]));
      expect(await handler()).toEqual({ processed: 1, failed: 0 });
      expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
      expect(applySaleWithOutboxMock).not.toHaveBeenCalled();
      expect(upsertOrderReceivedMock).not.toHaveBeenCalled();
      expect(completeJobMock).toHaveBeenCalledWith(expect.anything(), "queued-1");
    });

    it("says so again when the site still refuses, naming the order it came from", async () => {
      loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory: vi.fn().mockRejectedValue(new Error("503")) } });
      claimJobsMock.mockResolvedValueOnce([again()]);
      getDbMock.mockReturnValue(createFakeDb([[record], [record], [{ status: "published", externalId: "ebay-sku-1" }], [{ sourceChannel: "base" }], [{ quantity: 0, safetyStockBuffer: 0 }]]));
      expect(await handler()).toEqual({ processed: 0, failed: 1 });
      expect(recordSyncErrorMock).toHaveBeenCalledTimes(1);
      expect(recordSyncErrorMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ errorCode: "channel_inventory_push_failed", channel: "ebay", jobId: "out-1", payload: { externalOrderId: "order-1" } }));
      expect(failJobMock).toHaveBeenCalledWith(expect.anything(), "queued-1", "503");
    });

    it("is not dropped in silence when the site is no longer connected", async () => {
      listConnectedAccountIdsMock.mockResolvedValue([]);
      claimJobsMock.mockResolvedValueOnce([again()]);
      const notSoldOut = { ...record, payload: { ...record.payload, soldOut: false } };
      getDbMock.mockReturnValue(createFakeDb([[notSoldOut], [notSoldOut], [{ status: "published", externalId: "ebay-sku-1" }]]));
      expect(await handler()).toEqual({ processed: 0, failed: 1 });
      expect(recordSyncErrorMock).toHaveBeenCalledTimes(1);
    });

    it("a message that is no sale at all never stops the sales behind it", async () => {
      const setInventory = vi.fn().mockResolvedValue(undefined);
      loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });
      applySaleWithOutboxMock.mockImplementation(createStockTracker(1).apply);
      getIdempotencyStoreMock.mockReturnValue(createInMemoryIdempotencyStore());
      // As the button used to send it: no jobId, so there is nothing to look up.
      claimJobsMock.mockResolvedValueOnce([again({ jobId: undefined })]).mockResolvedValueOnce([job(sale)]);
      getDbMock.mockReturnValue(
        createFakeDb([[{ productId: "product-1" }], [{ costJpy: null }], [{ id: "job-1", status: "pending", attempts: 0 }], [{ status: "published", externalId: "ebay-sku-1" }], [{ sourceChannel: "base" }], [{ quantity: 0, safetyStockBuffer: 0 }]]),
      );
      expect(await handler()).toEqual({ processed: 2, failed: 0 });
      expect(setInventory).toHaveBeenCalledTimes(1);
    });
  });

  it("records the order of a sale that found no stock left", async () => {
    applySaleWithOutboxMock.mockResolvedValue({ sale: { quantity: 0, soldOut: true, alreadyZero: true }, outboxJobs: [] });
    getIdempotencyStoreMock.mockReturnValue(createInMemoryIdempotencyStore());
    claimJobsMock.mockResolvedValueOnce([job(sale)]);
    getDbMock.mockReturnValue(createFakeDb([[{ productId: "product-1" }], [{ costJpy: 3000 }]]));
    closeOrderRecordErrorsMock.mockRejectedValueOnce(new Error("a leftover notice is no reason to retry"));
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(upsertOrderReceivedMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productId: "product-1", channel: "base", externalOrderId: "order-1", quantity: 1, costJpy: 3000 }),
    );
  });

  it("an order that could not be recorded is recorded on the retry, without taking the stock twice", async () => {
    const tracker = createStockTracker(1);
    applySaleWithOutboxMock.mockImplementation(tracker.apply);
    getIdempotencyStoreMock.mockReturnValue(createInMemoryIdempotencyStore());
    const setInventory = vi.fn().mockResolvedValue(undefined);
    loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });
    upsertOrderReceivedMock.mockRejectedValueOnce(new Error("connection reset"));

    claimJobsMock.mockResolvedValueOnce([{ ...job(sale), attempts: 1 }]);
    getDbMock.mockReturnValue(
      createFakeDb([
        [{ productId: "product-1" }],
        [{ costJpy: 3000 }],
        [{ id: "job-1", status: "pending", attempts: 0 }],
        [{ status: "published", externalId: "ebay-sku-1" }],
        [{ sourceChannel: "base" }],
        [{ quantity: 0, safetyStockBuffer: 0 }],
      ]),
    );
    expect(await handler()).toEqual({ processed: 0, failed: 1 });
    // The other site is still told at once: the order's record never holds back the stock.
    expect(setInventory).toHaveBeenCalledWith("token-123", "ebay-sku-1", 0);
    expect(completeJobMock).not.toHaveBeenCalled();
    // Later each time, so a longer outage is outlasted too.
    expect(failJobMock).toHaveBeenCalledWith(expect.anything(), "job-1", "connection reset", 240);
    expect(recordSyncErrorMock.mock.calls.map((c) => (c[1] as { errorCode: string }).errorCode)).toEqual(["order_record_failed"]);
    expect(closeOrderRecordErrorsMock).not.toHaveBeenCalled();

    claimJobsMock.mockResolvedValueOnce([{ ...job(sale), attempts: 2 }]);
    getDbMock.mockReturnValue(createFakeDb([[{ productId: "product-1" }], [{ costJpy: 3000 }], [{ id: "job-1", status: "completed" }]]));
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(upsertOrderReceivedMock).toHaveBeenCalledTimes(2);
    expect(upsertOrderReceivedMock).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ externalOrderId: "order-1", productId: "product-1", costJpy: 3000 }));
    expect(closeOrderRecordErrorsMock).toHaveBeenCalledWith(expect.anything(), { tenantId: TENANT_ID, channel: "base", externalOrderId: "order-1", productId: "product-1" });
    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(1);
    expect(setInventory).toHaveBeenCalledTimes(1);
    expect(tracker.stock).toBe(0);
  });

  it("never decrements central stock more than once for the same sale, even across repeated job redeliveries where the external push keeps failing", async () => {
    const tracker = createStockTracker(5);
    applySaleWithOutboxMock.mockImplementation(tracker.apply);
    const store = createInMemoryIdempotencyStore();
    getIdempotencyStoreMock.mockReturnValue(store);

    const setInventory = vi.fn().mockRejectedValue(new Error("eBay API error 503: temporarily unavailable"));
    loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });
    claimJobsMock.mockResolvedValueOnce([job(sale)]);
    getDbMock.mockReturnValue(
      createFakeDb([
        // First delivery: listing lookup, then runPhaseA's productForOrder select, then
        // dispatchPhaseB's sync_jobs + otherListing + product_master + inventory_master.
        [{ productId: "product-1" }],
        [{ costJpy: null }],
        [{ id: "job-1", status: "pending", attempts: 0 }],
        [{ status: "published", externalId: "ebay-sku-1" }],
        [{ sourceChannel: "base" }],
        [{ quantity: 4, safetyStockBuffer: 0 }],
      ]),
    );

    const result1 = await handler();
    expect(result1.failed).toBe(1);
    expect(failJobMock).toHaveBeenCalledWith(expect.anything(), "job-1", expect.any(String));
    expect(tracker.stock).toBe(4);
    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(1);

    // Simulate 5 more redeliveries of the exact same job (same idempotency key). Each one
    // re-reads the DB for its own dispatchPhaseB attempt (fresh fake db per call, same
    // running total), while sharing the same idempotency store instance across all six calls.
    for (let attempt = 0; attempt < 5; attempt++) {
      claimJobsMock.mockResolvedValueOnce([job(sale)]);
      getDbMock.mockReturnValue(
        createFakeDb([
          [{ productId: "product-1" }],
          [{ costJpy: null }],
          [{ id: "job-1", status: "pending", attempts: attempt }],
          [{ status: "published", externalId: "ebay-sku-1" }],
          [{ sourceChannel: "base" }],
          [{ quantity: tracker.stock, safetyStockBuffer: 0 }],
        ]),
      );
      await handler();
    }

    // The core assertion: 6 total handler() invocations for the same real-world sale, and
    // central stock decremented exactly once.
    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(1);
    expect(tracker.stock).toBe(4);
  });

  it("holds stock at 0 (never negative) across repeated redeliveries of a sellout sale whose external push keeps failing", async () => {
    const tracker = createStockTracker(1);
    applySaleWithOutboxMock.mockImplementation(tracker.apply);
    const store = createInMemoryIdempotencyStore();
    getIdempotencyStoreMock.mockReturnValue(store);

    const setInventory = vi.fn().mockRejectedValue(new Error("eBay API error 503: temporarily unavailable"));
    loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });

    for (let attempt = 0; attempt < 6; attempt++) {
      claimJobsMock.mockResolvedValueOnce([job(sale)]);
      getDbMock.mockReturnValue(
        createFakeDb([
          [{ productId: "product-1" }],
          [{ costJpy: null }],
          [{ id: "job-1", status: "pending", attempts: attempt }],
          [{ status: "published", externalId: "ebay-sku-1" }],
        ]),
      );
      await handler();
    }

    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(1);
    expect(tracker.stock).toBe(0);
  });

  it("applies a genuinely different order's sale normally, decrementing again", async () => {
    const tracker = createStockTracker(5);
    applySaleWithOutboxMock.mockImplementation(tracker.apply);
    const store = createInMemoryIdempotencyStore();
    getIdempotencyStoreMock.mockReturnValue(store);
    const setInventory = vi.fn().mockResolvedValue(undefined);
    loadImplementedChannelAdaptersMock.mockResolvedValue({ base: {}, ebay: { setInventory } });

    claimJobsMock.mockResolvedValueOnce([job(sale, "job-1")]);
    getDbMock.mockReturnValue(
      createFakeDb([
        [{ productId: "product-1" }],
        [{ costJpy: null }],
        [{ id: "job-1", status: "pending", attempts: 0 }],
        [{ status: "published", externalId: "ebay-sku-1" }],
        [{ sourceChannel: "base" }],
        [{ quantity: 4, safetyStockBuffer: 0 }],
      ]),
    );
    await handler();
    expect(tracker.stock).toBe(4);

    const secondSale: SaleEvent = { ...sale, externalOrderId: "order-2" };
    claimJobsMock.mockResolvedValueOnce([job(secondSale, "job-2")]);
    getDbMock.mockReturnValue(
      createFakeDb([
        [{ productId: "product-1" }],
        [{ costJpy: null }],
        [{ id: "job-2", status: "pending", attempts: 0 }],
        [{ status: "published", externalId: "ebay-sku-1" }],
        [{ sourceChannel: "base" }],
        [{ quantity: 3, safetyStockBuffer: 0 }],
      ]),
    );
    await handler();

    expect(applySaleWithOutboxMock).toHaveBeenCalledTimes(2);
    expect(tracker.stock).toBe(3);
  });
});

describe("handler: a sale of a product this service does not have", () => {
  const run = async (saleEvent: SaleEvent, attempts: number) => {
    claimJobsMock.mockResolvedValueOnce([{ id: "job-9", type: "inventory_sync", payload: { type: "sale_detected", tenantId: TENANT_ID, sale: saleEvent }, attempts, maxAttempts: 5 }]);
    getDbMock.mockReturnValue(createFakeDb([[]]));
    return handler();
  };
  const ebaySale: SaleEvent = { ...sale, channel: "ebay", externalProductId: "SHOP-1", title: "Vintage Ring" };

  beforeEach(() => {
    for (const m of [recordSyncErrorMock, completeJobMock, failJobMock, applySaleWithOutboxMock, upsertOrderReceivedMock]) m.mockClear();
    isLeftOutBaseProductMock.mockReset().mockResolvedValue(false);
  });

  it("is nothing to do when the seller left that BASE product out: no error, no retry", async () => {
    isLeftOutBaseProductMock.mockResolvedValue(true);
    expect(await run(sale, 0)).toEqual({ processed: 1, failed: 0 });
    expect(isLeftOutBaseProductMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "base-item-1");
    expect(completeJobMock).toHaveBeenCalledWith(expect.anything(), "job-9");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    expect(applySaleWithOutboxMock).not.toHaveBeenCalled();
  });

  it("waits, saying nothing, while a new product may still be read in; then lets the BASE sale go", async () => {
    await run(sale, 0);
    expect(failJobMock).toHaveBeenCalledWith(expect.anything(), "job-9", expect.any(String), 300);
    expect(completeJobMock).not.toHaveBeenCalled();
    await run(sale, 4);
    expect(failJobMock).toHaveBeenCalledTimes(1);
    expect(completeJobMock).toHaveBeenCalledTimes(1);
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("tells the seller once about an eBay sale, by its title: the same item may still be for sale on BASE", async () => {
    await run(ebaySale, 0);
    expect(failJobMock).toHaveBeenCalledWith(expect.anything(), "job-9", expect.any(String), 60);
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    await run(ebaySale, 4);
    expect(completeJobMock).toHaveBeenCalledTimes(1);
    expect(isLeftOutBaseProductMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledTimes(1);
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channel: "ebay", errorCode: "ebay_sale_not_linked", errorMessage: "売れた商品: Vintage Ring(eBay の注文 order-1)" }),
    );
  });

  it("does the same for an eBay listing without a SKU, never matching it to a product", async () => {
    await run(JSON.parse(JSON.stringify({ ...ebaySale, externalProductId: undefined, title: undefined })) as SaleEvent, 4);
    expect(recordSyncErrorMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ errorCode: "ebay_sale_not_linked", errorMessage: "売れた商品: eBay の注文 order-1" }));
  });
});

describe("handler: draining several sales per run", () => {
  const sale = { channel: "base", externalProductId: "p", externalOrderId: "o", quantitySold: 1, occurredAt: new Date() } as SaleEvent;
  const job = (id: string) => ({ id, type: "inventory_sync", payload: { type: "sale_detected", tenantId: TENANT_ID, sale }, attempts: 0, maxAttempts: 5 });

  beforeEach(() => {
    // Every job ends at once here (a product left out): enough to count the loop's claims.
    isLeftOutBaseProductMock.mockResolvedValue(true);
    getDbMock.mockReturnValue(createFakeDb([]));
    getIdempotencyStoreMock.mockReturnValue(createInMemoryIdempotencyStore());
    loadImplementedChannelAdaptersMock.mockReset().mockResolvedValue({ base: {}, ebay: {} });
    claimJobsMock.mockReset().mockResolvedValue([]);
    budget = Infinity;
  });

  it("claims one sale at a time until the queue is empty", async () => {
    claimJobsMock.mockResolvedValueOnce([job("1")]).mockResolvedValueOnce([job("2")]).mockResolvedValueOnce([job("3")]);
    const result = await handler();
    expect(result.processed + result.failed).toBe(3);
    expect(claimJobsMock).toHaveBeenCalledTimes(4);
    expect(claimJobsMock).toHaveBeenCalledWith("inventory_sync", 1);
  });

  it("stops at MAX_SALES_PER_RUN", async () => {
    const { MAX_SALES_PER_RUN } = await import("./handler.js");
    claimJobsMock.mockImplementation(async () => [job("n")]);
    const result = await handler();
    expect(result.processed + result.failed).toBe(MAX_SALES_PER_RUN);
  });

  it("does not claim a sale the remaining subrequest budget could not push", async () => {
    const { FETCHES_PER_SALE } = await import("./handler.js");
    budget = FETCHES_PER_SALE - 1;
    claimJobsMock.mockImplementation(async () => [job("n")]);
    const result = await handler();
    expect(result).toEqual({ processed: 0, failed: 0 });
    expect(claimJobsMock).not.toHaveBeenCalled();
  });
});

describe("reviveSale", () => {
  it("turns the ISO date a queued payload carries back into a Date", async () => {
    const { reviveSale } = await import("./handler.js");
    const fromQueue = JSON.parse(JSON.stringify({ channel: "base", externalProductId: "p", externalOrderId: "o", quantitySold: 1, occurredAt: new Date("2027-01-04T00:10:00Z") }));
    const sale = reviveSale(fromQueue);
    expect(sale.occurredAt).toBeInstanceOf(Date);
    expect(sale.occurredAt.toISOString()).toBe("2027-01-04T00:10:00.000Z");
  });
});

describe("pushStock", () => {
  it("counts a BASE stock push against the shop's quota without holding it back", async () => {
    const { pushStock } = await import("./handler.js");
    addApiUsageMock.mockClear();
    const push = vi.fn().mockResolvedValue(undefined);
    await pushStock({} as never, "base", "shop-1", push);
    expect(push).toHaveBeenCalled();
    expect(addApiUsageMock).toHaveBeenCalledWith({}, "base:shop-1", 1);
  });

  it("marks the window spent on BASE's quota error and still fails the push, for a retry", async () => {
    const { pushStock } = await import("./handler.js");
    const push = vi.fn().mockRejectedValue(new Error('BASE 400 {"error":"day_api_limit"}'));
    await expect(pushStock({} as never, "base", "shop-1", push)).rejects.toThrow("day_api_limit");
    expect(markApiQuotaSpentMock).toHaveBeenCalledWith({}, "base:shop-1", "day", expect.anything());
  });

  it("does not count other channels' pushes", async () => {
    const { pushStock } = await import("./handler.js");
    addApiUsageMock.mockClear();
    await pushStock({} as never, "ebay", "acct", vi.fn().mockResolvedValue(undefined));
    expect(addApiUsageMock).not.toHaveBeenCalled();
  });
});

describe("orderRetrySeconds", () => {
  it("waits longer each time, over an hour in all before the job gives up", () => {
    const waits = [0, 1, 2, 3].map(orderRetrySeconds);
    expect(waits).toEqual([60, 240, 960, 3840]);
    expect(waits.reduce((a, b) => a + b)).toBeGreaterThan(3600);
    expect(orderRetrySeconds(40)).toBe(3840);
  });
});
