import type { ChannelAdapter, ChannelType } from "@ai-ec/core";
import { stableSlot } from "@ai-ec/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getValidAccessTokenMock = vi.fn();
const listConnectedAccountIdsMock = vi.fn();
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const listWorkerEligibleTenantsMock = vi.fn();
/** Fetches left in the simulated invocation; the fake adapters spend them. */
let budget = Infinity;
let quotaLeft = Infinity;
const quotaScopes: string[] = [];
vi.mock("@ai-ec/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/db")>()),
  listWorkerEligibleTenants: (...args: unknown[]) => listWorkerEligibleTenantsMock(...args),
}));
const refreshEbayBuyerShippingMock = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@ai-ec/lambda-shared", () => ({
  refreshEbayBuyerShipping: (...args: unknown[]) => refreshEbayBuyerShippingMock(...args),
  baseQuotaScope: (shop: string) => `base:${shop}`,
  getDb: () => currentDb,
  getValidAccessToken: (...args: unknown[]) => {
    budget -= 1;
    return getValidAccessTokenMock(...args);
  },
  hasSubrequestBudget: (n: number) => budget >= n,
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  loadImplementedChannelAdapters: async () => currentAdapters,
  resolveProductSyncErrors: async () => 0,
  resolveRecoveredSyncErrors: async () => 0,
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  recordRepeatedSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  runResumableJob: (_db: unknown, _job: string, after: string | undefined, run: (a?: string) => unknown) => run(after),
  runWithApiQuota: async (_db: unknown, scope: string, fn: (g: unknown) => Promise<unknown>, opts: { minCalls?: number } = {}) => {
    quotaScopes.push(scope);
    if (quotaLeft < (opts.minCalls ?? 1)) return { ran: false, reason: "quota" };
    const startBudget = budget;
    const startQuota = quotaLeft;
    return { ran: true, value: await fn({ remaining: () => startQuota - (startBudget - budget) }) };
  },
}));

const { checkTenant, currentRound, handler, ITEM_PAGE, ROUNDS_PER_DAY } = await import("./handler.js");

let currentDb: unknown;
let currentAdapters: Partial<Record<ChannelType, ChannelAdapter>> = {};

interface ListingRow {
  channel: string;
  productId: string;
  externalId: string | null;
  status: string;
}

interface MasterRow {
  quantity: number;
  safetyStockBuffer: number;
}

interface ProductRow {
  sourceChannel: string;
}

/** A fake db for checkTenant's one query shape: published listings joined with their stock
 *  and product, filtered by channel and paged by listing id (offset taken from the call
 *  count, since drizzle's SQL filters are not evaluated here). */
function fakeDb(listings: ListingRow[], master: MasterRow, product: ProductRow, ids?: string[]) {
  const rows = listings.map((l, i) => ({
    listingId: ids?.[i] ?? `listing-${String(i).padStart(4, "0")}`,
    productId: l.productId,
    channel: l.channel,
    externalId: l.externalId,
    quantity: master.quantity,
    safetyStockBuffer: master.safetyStockBuffer,
    sourceChannel: product.sourceChannel,
  }));
  let served = 0;
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => ({ ...chain, then: (r: (rows: unknown[]) => void) => r([]) }), // no open reports
    orderBy: () => chain,
    limit: async (n: number) => {
      const page = rows.slice(served, served + n);
      served += page.length;
      return page;
    },
  };
  return { select: () => chain } as never;
}

/** A channel whose live quantity is `liveQuantity` for every listing: per listing
 *  (getInventory) and, for BASE, 100 per list call (listProducts). */
function fakeAdapter(liveQuantity: number | null, externalIds: string[] = ["ext-1"]): ChannelAdapter {
  return {
    getInventory: vi.fn().mockImplementation(async () => {
      budget -= 1;
      return liveQuantity;
    }),
    listProducts: vi.fn().mockImplementation(async (_t: string, { cursor }: { cursor?: string }) => {
      budget -= 1;
      const offset = Number(cursor ?? 0);
      const page = liveQuantity === null ? [] : externalIds.slice(offset, offset + 100);
      return {
        items: page.map((externalId) => ({ externalId, quantity: liveQuantity })),
        nextCursor: offset + 100 < externalIds.length ? String(offset + 100) : undefined,
      };
    }),
  } as unknown as ChannelAdapter;
}

beforeEach(() => {
  budget = Infinity;
  quotaLeft = Infinity;
  quotaScopes.length = 0;
});

const TENANT_ID = "tenant-a";
const PRODUCT_ID = "product-1";

describe("checkTenant (safety-stock-aware drift detection)", () => {
  it("BASE source / BASE live -- source channel is unbuffered, exact match -> no drift", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    recordSyncErrorMock.mockClear();

    const listing: ListingRow = { channel: "base", productId: PRODUCT_ID, externalId: "ext-1", status: "published" };
    const master: MasterRow = { quantity: 10, safetyStockBuffer: 0 };
    const product: ProductRow = { sourceChannel: "base" };
    const db = fakeDb([listing], master, product);
    const adapter = fakeAdapter(10);

    await checkTenant(db, TENANT_ID, { base: adapter } as Partial<Record<ChannelType, ChannelAdapter>>);

    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("secondary channel (eBay) live quantity matches central minus safety buffer -> no drift", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    recordSyncErrorMock.mockClear();

    const listing: ListingRow = { channel: "ebay", productId: PRODUCT_ID, externalId: "ext-1", status: "published" };
    const master: MasterRow = { quantity: 10, safetyStockBuffer: 2 };
    const product: ProductRow = { sourceChannel: "base" };
    const db = fakeDb([listing], master, product);
    const adapter = fakeAdapter(8);

    refreshEbayBuyerShippingMock.mockClear();
    await checkTenant(db, TENANT_ID, { ebay: adapter } as Partial<Record<ChannelType, ChannelAdapter>>);

    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    // The shipping setting is read once a round, not again where a long shop is taken up again.
    expect(refreshEbayBuyerShippingMock).toHaveBeenCalledTimes(1);
    await checkTenant(db, TENANT_ID, { ebay: adapter } as Partial<Record<ChannelType, ChannelAdapter>>, { channel: "ebay", position: "later" });
    expect(refreshEbayBuyerShippingMock).toHaveBeenCalledTimes(1);
  });

  it("secondary channel (eBay) live quantity does not match central minus safety buffer -> drift recorded", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    recordSyncErrorMock.mockClear();

    const listing: ListingRow = { channel: "ebay", productId: PRODUCT_ID, externalId: "ext-1", status: "published" };
    const master: MasterRow = { quantity: 10, safetyStockBuffer: 2 };
    const product: ProductRow = { sourceChannel: "base" };
    const db = fakeDb([listing], master, product);
    const adapter = fakeAdapter(9);

    await checkTenant(db, TENANT_ID, { ebay: adapter } as Partial<Record<ChannelType, ChannelAdapter>>);

    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        tenantId: TENANT_ID,
        channel: "ebay",
        productId: PRODUCT_ID,
        errorCode: "inventory_drift",
        payload: expect.objectContaining({
          liveQuantity: 9,
          expectedQuantity: 8,
          centralQuantity: 10,
          safetyStockBuffer: 2,
          sourceChannel: "base",
          channel: "ebay",
        }),
      }),
    );
  });

  it("safety buffer larger than central quantity still leaves the last unit for sale, never a negative number", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    recordSyncErrorMock.mockClear();

    const listing: ListingRow = { channel: "ebay", productId: PRODUCT_ID, externalId: "ext-1", status: "published" };
    const master: MasterRow = { quantity: 5, safetyStockBuffer: 10 };
    const product: ProductRow = { sourceChannel: "base" };
    const db = fakeDb([listing], master, product);

    // Live quantity 1 matches the expected value -> no drift.
    const adapterAtFloor = fakeAdapter(1);
    await checkTenant(db, TENANT_ID, { ebay: adapterAtFloor } as Partial<Record<ChannelType, ChannelAdapter>>);
    expect(recordSyncErrorMock).not.toHaveBeenCalled();

    // Sold out on eBay while there is stock: flagged.
    recordSyncErrorMock.mockClear();
    const adapterOffFloor = fakeAdapter(0);
    const db2 = fakeDb([listing], master, product);
    await checkTenant(db2, TENANT_ID, { ebay: adapterOffFloor } as Partial<Record<ChannelType, ChannelAdapter>>);
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      db2,
      expect.objectContaining({
        payload: expect.objectContaining({ liveQuantity: 0, expectedQuantity: 1, centralQuantity: 5, safetyStockBuffer: 10 }),
      }),
    );
  });
});

describe("checkTenant: fetch cost", () => {
  beforeEach(() => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["shop-1"]);
    recordSyncErrorMock.mockClear();
  });

  it("reads BASE stock 100 products per list call, under the shop's quota", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `ext-${i}`);
    const listings = ids.map((externalId) => ({ channel: "base", productId: "p", externalId, status: "published" }));
    const db = fakeDb(listings, { quantity: 3, safetyStockBuffer: 0 }, { sourceChannel: "base" });
    const adapter = fakeAdapter(3, ids);

    await expect(checkTenant(db, TENANT_ID, { base: adapter })).resolves.toBeUndefined();

    expect(adapter.listProducts).toHaveBeenCalledTimes(3);
    expect(adapter.getInventory).not.toHaveBeenCalled();
    expect(quotaScopes).toEqual(["base:shop-1"]);
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("leaves BASE for the next round when the shop's quota share is spent", async () => {
    quotaLeft = 1;
    const adapter = fakeAdapter(3);
    await expect(checkTenant(fakeDb([], { quantity: 3, safetyStockBuffer: 0 }, { sourceChannel: "base" }), TENANT_ID, { base: adapter })).resolves.toBeUndefined();
    expect(adapter.listProducts).not.toHaveBeenCalled();
  });

  it("stops at the fetch budget and resumes after the last listing checked", async () => {
    const listings = Array.from({ length: 10 }, (_, i) => ({ channel: "ebay", productId: `p${i}`, externalId: `e${i}`, status: "published" }));
    const db = fakeDb(listings, { quantity: 5, safetyStockBuffer: 0 }, { sourceChannel: "base" });
    const adapter = fakeAdapter(5);
    budget = 5; // token + 4 listings

    const stopped = await checkTenant(db, TENANT_ID, { ebay: adapter });

    expect(stopped).toEqual({ channel: "ebay", position: "listing-0003" });
    expect(adapter.getInventory).toHaveBeenCalledTimes(4);
  });

  it("pages listings from the database", async () => {
    const n = ITEM_PAGE + 5;
    const listings = Array.from({ length: n }, (_, i) => ({ channel: "ebay", productId: `p${i}`, externalId: `e${i}`, status: "published" }));
    const adapter = fakeAdapter(5);
    await checkTenant(fakeDb(listings, { quantity: 5, safetyStockBuffer: 0 }, { sourceChannel: "base" }), TENANT_ID, { ebay: adapter });
    expect(adapter.getInventory).toHaveBeenCalledTimes(n);
  });
});

describe("rounds", () => {
  it("reads each per-listing channel's listing once a day: in its own round only", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    const listings = Array.from({ length: 40 }, (_, i) => ({ channel: "ebay", productId: `p${i}`, externalId: `e${i}`, status: "published" }));
    let calls = 0;
    for (let round = 0; round < ROUNDS_PER_DAY; round++) {
      const adapter = fakeAdapter(5);
      await checkTenant(fakeDb(listings, { quantity: 5, safetyStockBuffer: 0 }, { sourceChannel: "base" }), TENANT_ID, { ebay: adapter }, undefined, round);
      calls += (adapter.getInventory as ReturnType<typeof vi.fn>).mock.calls.length;
    }
    expect(calls).toBe(40);
  });

  it("moves to the next round every 6 hours", () => {
    const t = Date.UTC(2026, 11, 15, 0, 0);
    expect(currentRound(new Date(t + 6 * 3_600_000))).toBe((currentRound(new Date(t)) + 1) % ROUNDS_PER_DAY);
  });
});

describe("handler", () => {
  it("hands on a cursor when the budget runs out, and resumes at that tenant", async () => {
    getValidAccessTokenMock.mockResolvedValue("token-abc");
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    listWorkerEligibleTenantsMock.mockResolvedValue([{ id: "tenant-b" }, { id: "tenant-a" }]);
    const listings = Array.from({ length: 40 }, (_, i) => ({ channel: "ebay", productId: `p${i}`, externalId: `e${i}`, status: "published" }));
    currentDb = fakeDb(listings, { quantity: 5, safetyStockBuffer: 0 }, { sourceChannel: "base" });
    currentAdapters = { ebay: fakeAdapter(5) };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0); // round 0
    const ids = listings.map((_, i) => `listing-${String(i).padStart(4, "0")}`);
    const inRound = ids.filter((id) => stableSlot(id, ROUNDS_PER_DAY) === 0);

    budget = 3; // token + 2 of tenant-a's listings due this round
    // Stops before the third due listing, after the last one passed over.
    expect(await handler()).toEqual({ next: `tenant-a|ebay|${ids[ids.indexOf(inRound[2]!) - 1]}` });
    vi.useRealTimers();

    budget = 1; // not enough to start tenant-b
    currentDb = fakeDb(listings, { quantity: 5, safetyStockBuffer: 0 }, { sourceChannel: "base" });
    expect(await handler({ after: "tenant-b|base|" })).toEqual({ next: "tenant-b|base|" });
  });
});
