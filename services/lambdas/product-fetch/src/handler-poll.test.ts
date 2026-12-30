import type { ExternalProduct } from "@ai-ec/core";
import { contentHash } from "@ai-ec/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The scheduled entry point (handler -> pollTenant), with everything below it mocked: which
 * tenants get polled, when BASE's app credentials are needed at all, which products need a
 * detail call, and how work is handed on when the subrequest budget runs out.
 */
const listConnectedAccountIdsMock = vi.fn();
const getAppCredentialsMock = vi.fn();
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");
const selectWhereMock = vi.fn().mockResolvedValue([]);
/** Rows loadKnownProducts reads (product_master joined with inventory_master). */
let knownRows: Array<{ sku: string; contentHash: string; listKey: string; lastBaseSeq: Date | null }> = [];
const db = {
  select: () => ({
    from: () => ({
      where: selectWhereMock,
      leftJoin: () => ({ where: async () => knownRows }),
    }),
  }),
};

const countManagedProductsMock = vi.fn().mockResolvedValue(0);

/** Fetches left in the simulated invocation; the mocked adapter spends them. */
let budget = Infinity;
let spent = 0;
function spend(): void {
  budget -= 1;
  spent += 1;
}

const insertImportedBaseProductMock = vi.fn(async (..._args: unknown[]) => "new-product-id");
const hasPendingChangeMock = vi.fn().mockResolvedValue(false);
const baseItemsToLeaveAloneMock = vi.fn(async (..._args: unknown[]) => new Set<string>());
vi.mock("@ai-ec/db", async (importOriginal) => ({
  // The shared import itself is covered by @ai-ec/db's new-listings.pg.test.ts.
  baseItemContentHash: (await importOriginal<typeof import("@ai-ec/db")>()).baseItemContentHash,
  lockProductQuota: async () => undefined,
  baseItemsToLeaveAlone: (...args: unknown[]) => baseItemsToLeaveAloneMock(...args),
  insertImportedBaseProduct: (...args: unknown[]) => insertImportedBaseProductMock(...args),
  hasPendingChange: (...args: unknown[]) => hasPendingChangeMock(...args),
  syncJobs: { tenantId: "tenantId", type: "type", status: "status" },
  productMaster: { sku: "sku", tenantId: "tenantId", id: "id", contentHash: "contentHash", images: "images" },
  inventoryMaster: { productId: "productId", lastBaseSeq: "lastBaseSeq" },
  isChannelIsolated: vi.fn().mockResolvedValue({ isolated: false, reasons: [] }),
  listWorkerEligibleTenants: vi.fn().mockResolvedValue([{ id: "tenant-b" }, { id: "tenant-a" }]),
  tenantSyncCapabilities: () => ({ syncExistingInventory: true, onboardNewProducts: true }),
  getTenantBillingStatus: vi.fn().mockResolvedValue({ plan: "standard" }),
  countManagedProducts: (...args: unknown[]) => countManagedProductsMock(...args),
  getImportSelection: (...args: unknown[]) => getImportSelectionMock(...args),
  recordProductCandidates: (...args: unknown[]) => recordProductCandidatesMock(...args),
  removeProductCandidates: async () => undefined,
}));
const getImportSelectionMock = vi.fn(async (..._args: unknown[]) => ({ selective: false, pinned: new Set<string>() }));
const recordProductCandidatesMock = vi.fn(async (..._args: unknown[]) => undefined);
/** BASE calls left under the shop's quota share (Infinity: no quota pressure). */
let quotaLeft = Infinity;
const resolveOutdatedPhotoErrorsMock = vi.fn(async (..._args: unknown[]) => 0);
vi.mock("@ai-ec/lambda-shared", () => ({
  resolveOutdatedPhotoErrors: (...args: unknown[]) => resolveOutdatedPhotoErrorsMock(...args),
  resolveRecoveredSyncErrors: async () => 0,
  baseQuotaScope: (shop: string) => `base:${shop}`,
  runResumableJob: (_db: unknown, _job: string, after: string | undefined, run: (a?: string) => unknown) => run(after),
  runWithApiQuota: async (_db: unknown, _scope: string, fn: (g: unknown) => Promise<unknown>, opts: { minCalls?: number } = {}) => {
    if (quotaLeft < (opts.minCalls ?? 1)) return { ran: false, reason: "quota" };
    const startSpent = spent;
    const startQuota = quotaLeft;
    const remaining = () => startQuota - (spent - startSpent);
    return { ran: true, value: await fn({ allowance: startQuota, remaining, canCall: () => remaining() > 0 }) };
  },
  emitChannelIsolatedMetric: vi.fn(),
  enqueue: vi.fn(),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: () => db,
  getQueueUrls: () => ({}),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  hasSubrequestBudget: (needed: number) => budget >= needed,
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  recordAuditLog: vi.fn(),
  recordSitePause: vi.fn(),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
}));
const listProductsMock = vi.fn();
const getProductMock = vi.fn();
vi.mock("@ai-ec/adapter-base", () => ({
  BaseAdapter: class {
    listProducts = (...args: unknown[]) => {
      spend();
      return listProductsMock(...args);
    };
    getProduct = (...args: unknown[]) => {
      spend();
      return getProductMock(...args);
    };
  },
}));

const handlerModule = await import("./handler.js");
const { listKey } = await import("./list-key.js");
const { handler, resolveListedItem, parseProductFetchCursor, formatProductFetchCursor, pollDeps } = handlerModule;
const upsertSpy = vi.spyOn(pollDeps, "upsertProducts").mockResolvedValue([]);
// Reading the BASE listings of this service's own products is tested on Postgres (app-base-edits.pg.test.ts).
const reconcileSpy = vi.spyOn(pollDeps, "reconcileAppBaseItems").mockResolvedValue(0);
// Likewise the notice about variations added to an item on eBay (live-variations.pg.test.ts).
const variationsSpy = vi.spyOn(pollDeps, "reportLiveVariations").mockResolvedValue({ reported: 0, closed: 0 });

// And those about items hidden or deleted on BASE (off-base.pg.test.ts).
const hiddenSpy = vi.spyOn(pollDeps, "reportHiddenOnBase").mockResolvedValue({ reported: 0, closed: 0 });
const visibilitySpy = vi.spyOn(pollDeps, "recordBaseVisibility").mockResolvedValue(undefined);
const markGoneSpy = vi.spyOn(pollDeps, "markGoneFromBase").mockResolvedValue(0);
const deletedSpy = vi.spyOn(pollDeps, "reportDeletedOnBase").mockResolvedValue({ reported: 0, closed: 0 });
// Candidates no longer on BASE are let go (product-selection.pg.test.ts).
const goneSpy = vi.spyOn(pollDeps, "forgetGoneCandidates").mockResolvedValue(0);

// And those about products BASE cannot show (unread-products.pg.test.ts).
vi.spyOn(pollDeps, "openUnreadProducts").mockResolvedValue([]);

// And the notice about products left out (limit-notice.pg.test.ts).
const closeLeftOutSpy = vi.spyOn(pollDeps, "closeLeftOut").mockResolvedValue(undefined);

const T0 = new Date("2026-12-01T00:00:00Z");
function product(id: string, images: number, updatedAt = T0): ExternalProduct {
  return {
    externalId: id,
    title: `item ${id}`,
    descriptionHtml: "",
    priceJpy: 1000,
    quantity: 1,
    images: Array.from({ length: images }, (_, i) => `https://img/${id}/${i}`),
    updatedAt,
  };
}
function hashOf(p: ExternalProduct): string {
  return contentHash({ title: p.title, descriptionHtml: p.descriptionHtml, priceJpy: p.priceJpy, images: p.images });
}

describe("product-fetch handler", () => {
  beforeEach(() => {
    // A cycle in which none of the test products is due for its daily verification.
    const taken = new Set(Array.from({ length: 20 }, (_, i) => handlerModule.verifySlotOf(`base-${i}`)));
    const slot = Array.from({ length: 96 }, (_, i) => i).find((i) => !taken.has(i))!;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(slot * 15 * 60_000));
    budget = Infinity;
    quotaLeft = Infinity;
    knownRows = [];
    listConnectedAccountIdsMock.mockReset();
    getAppCredentialsMock.mockReset();
    recordSyncErrorMock.mockClear();
    closeLeftOutSpy.mockClear();
    selectWhereMock.mockClear();
    listProductsMock.mockReset().mockResolvedValue({ items: [], nextCursor: undefined });
    getProductMock.mockReset().mockImplementation(async (_t: string, id: string) => product(id, 8));
  });

  it("does not need BASE's app credentials, or record an error, for a tenant with no BASE shop connected", async () => {
    listConnectedAccountIdsMock.mockResolvedValue([]);
    getAppCredentialsMock.mockRejectedValue(new Error("Missing BASE_APP_CREDENTIALS"));
    await expect(handler()).resolves.toEqual({});
    expect(getAppCredentialsMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    // The outbox pass still runs for each tenant.
    expect(selectWhereMock).toHaveBeenCalledTimes(2);
  });

  it("fetches products for a connected shop", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    await handler();
    expect(getAppCredentialsMock).toHaveBeenCalledWith("base");
    expect(listProductsMock).toHaveBeenCalledWith("token", { cursor: undefined });
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("checks every listed item for variations added after it went to eBay; a failure there does not stop the import", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    const varied = { ...product("1", 1), hasVariations: true };
    listProductsMock.mockResolvedValue({ items: [varied], nextCursor: undefined });
    variationsSpy.mockRejectedValueOnce(new Error("db down"));
    upsertSpy.mockClear();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await handler();
    expect(quiet).toHaveBeenCalledWith("live variations check failed", expect.objectContaining({ error: "db down" }));
    quiet.mockRestore();
    expect(variationsSpy).toHaveBeenCalledWith(db, expect.any(String), [varied]);
    expect(upsertSpy).toHaveBeenCalledTimes(2); // once per tenant
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("looks for deleted items only when one shop's whole list was read in one go", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    const pages = () => listProductsMock.mockImplementation(async (_t: string, { cursor }: { cursor?: string }) => (cursor ? { items: [product("2", 1)] } : { items: [product("1", 1)], nextCursor: "100" }));
    pages();
    deletedSpy.mockClear();
    hiddenSpy.mockClear();
    visibilitySpy.mockClear();
    markGoneSpy.mockClear();
    await handler({ after: "tenant-b|0|0" });
    expect(hiddenSpy).toHaveBeenCalledTimes(2); // once per page
    expect(visibilitySpy.mock.calls.map((c) => c[2].map((i) => i.externalId))).toEqual([["1"], ["2"]]);
    expect(markGoneSpy).toHaveBeenCalledOnce();
    expect(deletedSpy).toHaveBeenCalledOnce();
    expect([...deletedSpy.mock.calls[0]![2]]).toEqual(["1", "2"]);
    expect([...goneSpy.mock.calls.at(-1)![2]]).toEqual(["1", "2"]);
    const ask = deletedSpy.mock.calls[0]![3];
    getProductMock.mockResolvedValueOnce(null);
    expect(await ask("9")).toBeNull();
    budget = 0;
    expect(await ask("9")).toBeUndefined();

    budget = Infinity;
    markGoneSpy.mockClear();
    deletedSpy.mockClear();
    goneSpy.mockClear();
    await handler({ after: "tenant-b|0|100" }); // the rest of a list begun earlier
    quotaLeft = 3;
    listProductsMock.mockResolvedValue({ items: [product("1", 1)], nextCursor: "100" }); // BASE's limit is spent on the way
    await handler({ after: "tenant-b|0|0" });
    quotaLeft = Infinity;
    pages();
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1", "acct-2"]); // which shop a product is from is not known
    await handler({ after: "tenant-b|0|0" });
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    listProductsMock.mockReset().mockRejectedValue(new Error("BASE 500"));
    await handler({ after: "tenant-b|0|0" });
    expect(deletedSpy).not.toHaveBeenCalled();
    expect(markGoneSpy).not.toHaveBeenCalled();
    expect(goneSpy).not.toHaveBeenCalled();
  });

  it("closes, for every shop, the photo errors the photos no longer bear out once every shop is done; a failure there stops nothing", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    resolveOutdatedPhotoErrorsMock.mockClear();
    await handler();
    expect(resolveOutdatedPhotoErrorsMock).toHaveBeenCalledWith(expect.anything(), null);

    resolveOutdatedPhotoErrorsMock.mockRejectedValueOnce(new Error("db down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handler()).resolves.toEqual({});
    quiet.mockRestore();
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

  it("fetches details only for new or changed products whose list entry may be missing images", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    const fewImages = product("1", 3); // complete in the list
    const unchangedMany = { ...product("2", 5) }; // stored with 8 images, same modified
    const changedMany = product("3", 5, new Date(T0.getTime() + 60_000));
    const newMany = product("4", 5);
    const stored2 = { ...unchangedMany, images: [...unchangedMany.images, "x", "y", "z"] };
    knownRows = [
      { sku: "base-2", contentHash: hashOf(stored2), listKey: listKey(stored2), lastBaseSeq: T0 },
      { sku: "base-3", contentHash: "old", listKey: listKey(changedMany), lastBaseSeq: T0 },
    ];
    listProductsMock.mockResolvedValue({ items: [fewImages, unchangedMany, changedMany, newMany], nextCursor: undefined });

    await handler();

    expect(getProductMock.mock.calls.map((c) => c[1])).toEqual(["3", "4", "3", "4"]); // once per tenant
  });

  it("hands the rest of the work to a follow-up call when the budget runs out, and resumes on the same page", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    const items = Array.from({ length: 10 }, (_, i) => product(String(i), 6));
    listProductsMock.mockResolvedValue({ items, nextCursor: undefined });

    budget = 5; // 1 list call + 4 detail calls
    const first = await handler();
    expect(first.next).toBe(formatProductFetchCursor({ tenantId: "tenant-a", accountIndex: 0, offset: 0 }));
    expect(getProductMock).toHaveBeenCalledTimes(4);
    // The 4 fetched products were upserted before handing on.
    expect(upsertSpy.mock.calls.at(-1)?.[2]).toHaveLength(4);
  });

  it("leaves the photo-error clean-up to the call that finishes the round", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    listProductsMock.mockResolvedValue({ items: Array.from({ length: 10 }, (_, i) => product(String(i), 6)), nextCursor: undefined });
    resolveOutdatedPhotoErrorsMock.mockClear();
    budget = 5;
    expect((await handler()).next).toBeDefined();
    expect(resolveOutdatedPhotoErrorsMock).not.toHaveBeenCalled();
  });

  it("skips BASE items that are another product's BASE listing (sent there from this service): no detail call, no import", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    listProductsMock.mockResolvedValue({ items: [product("7", 6), product("8", 6)], nextCursor: undefined });
    baseItemsToLeaveAloneMock.mockResolvedValue(new Set(["7"]));

    await handler();

    expect(getProductMock.mock.calls.map((c) => c[1])).toEqual(["8", "8"]); // once per tenant
    expect(upsertSpy.mock.calls.at(-1)?.[2].map((p: ExternalProduct) => p.externalId)).toEqual(["8"]);
    // The listing's item still goes to the check for changes the seller made on BASE itself.
    expect(reconcileSpy.mock.calls.at(-1)?.[2].map((p: ExternalProduct) => p.externalId)).toEqual(["7"]);
    baseItemsToLeaveAloneMock.mockResolvedValue(new Set());
  });

  it("does not fetch details of new products the plan has no room for", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    countManagedProductsMock.mockResolvedValueOnce(1499).mockResolvedValueOnce(1500); // standard: 1,500
    listProductsMock.mockResolvedValue({ items: [product("1", 6), product("2", 6)], nextCursor: undefined });

    await handler();

    // Neither shop has a free slot left at the end.
    expect(closeLeftOutSpy.mock.calls.map((c) => [c[1], c[2]])).toEqual([["tenant-a", false], ["tenant-b", false]]);
    // tenant-a: room for one; tenant-b: none. Unfetched entries still reach the upsert,
    // which reports them as over the limit.
    expect(getProductMock).toHaveBeenCalledTimes(1);
    expect(upsertSpy.mock.calls.at(-1)?.[2]).toHaveLength(2);
  });

  it("tells the notice about products left out whether a slot is free after the import; a failure there stops nothing", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    countManagedProductsMock.mockResolvedValueOnce(1497).mockResolvedValueOnce(1498);
    listProductsMock.mockResolvedValue({ items: [product("1", 6), product("2", 6)], nextCursor: undefined });
    closeLeftOutSpy.mockRejectedValueOnce(new Error("connection reset"));

    await handler();

    // tenant-a has one slot left; tenant-b's last two were just taken.
    expect(closeLeftOutSpy.mock.calls.map((c) => [c[1], c[2]])).toEqual([["tenant-a", true], ["tenant-b", false]]);
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
  });

  it("resumes at the cursor's tenant and page, skipping tenants before it", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    listProductsMock.mockResolvedValue({ items: [], nextCursor: undefined });

    await handler({ after: "tenant-b|0|200" });

    expect(listProductsMock).toHaveBeenCalledTimes(1);
    expect(listProductsMock).toHaveBeenCalledWith("token", { cursor: "200" });
  });

  it("waits for the quota window when the shop's share is spent, without handing on a cursor", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    listProductsMock.mockResolvedValue({ items: Array.from({ length: 10 }, (_, i) => product(String(i), 6)), nextCursor: "100" });

    quotaLeft = 4; // 1 list call + 3 detail calls, per shop and tenant
    await expect(handler()).resolves.toEqual({});
    expect(getProductMock).toHaveBeenCalledTimes(6);
    expect(listProductsMock).toHaveBeenCalledTimes(2); // the next page waits for the reset

    getProductMock.mockClear();
    quotaLeft = 2; // below what a tenant needs to start
    await expect(handler()).resolves.toEqual({});
    expect(getProductMock).not.toHaveBeenCalled();
  });

  it("does not start a tenant it cannot make progress on", async () => {
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    budget = 2;
    await expect(handler()).resolves.toEqual({ next: "tenant-a|0|0" });
    expect(listProductsMock).not.toHaveBeenCalled();
  });
});

describe("daily verification in the poll", () => {
  afterEach(() => vi.useRealTimers());
  it("re-reads a stored product in its slot although the list shows no change", async () => {
    const p = product("7", 6);
    budget = Infinity;
    quotaLeft = Infinity;
    knownRows = [{ sku: "base-7", contentHash: hashOf(p), listKey: listKey(p), lastBaseSeq: T0 }];
    listConnectedAccountIdsMock.mockResolvedValue(["acct-1"]);
    getAppCredentialsMock.mockResolvedValue({ clientId: "id", clientSecret: "secret" });
    listProductsMock.mockReset().mockResolvedValue({ items: [p], nextCursor: undefined });
    getProductMock.mockReset().mockResolvedValue(p);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(handlerModule.verifySlotOf("base-7") * 15 * 60_000));
    await handler();
    expect(getProductMock).toHaveBeenCalledWith("token", "7");
  });
});

describe("verify slots", () => {
  it("spreads SKUs over the day's 96 cycles", () => {
    const counts = new Array(handlerModule.VERIFY_SLOTS_PER_DAY).fill(0);
    for (let i = 0; i < 9600; i++) counts[handlerModule.verifySlotOf(`base-${100000 + i}`)]++;
    // Expected 100 per slot; a fair hash stays well within +-50%.
    expect(Math.min(...counts)).toBeGreaterThan(50);
    expect(Math.max(...counts)).toBeLessThan(150);
  });

  it("walks one slot per 15-minute cycle", () => {
    const t = Date.UTC(2026, 11, 15, 0, 0);
    expect(handlerModule.currentVerifySlot(new Date(t + 15 * 60_000))).toBe((handlerModule.currentVerifySlot(new Date(t)) + 1) % 96);
  });
});

describe("resolveListedItem", () => {
  it("uses a list entry with fewer than 5 images as complete, even when changed", () => {
    const p = product("1", 4);
    expect(resolveListedItem(p, undefined)).toEqual({ kind: "use", item: p });
  });

  it("reports an entry with the same BASE state and content as unchanged", () => {
    const p = product("1", 2);
    expect(resolveListedItem(p, { contentHash: hashOf(p), listKey: listKey(p), lastBaseSeq: T0 })).toEqual({ kind: "unchanged" });
  });

  it("still uses an entry whose content changed although `modified` did not", () => {
    const p = product("1", 2);
    expect(resolveListedItem(p, { contentHash: "different", listKey: "different", lastBaseSeq: T0 })).toEqual({ kind: "use", item: p });
  });

  it("takes a possibly cut-off image list as unchanged when all it shows is what is stored", () => {
    const p = product("1", 5);
    const known = { contentHash: "of all seven photos", listKey: listKey({ ...p, images: [...p.images, "6", "7"] }), lastBaseSeq: T0 };
    expect(resolveListedItem(p, known)).toEqual({ kind: "unchanged" });
  });

  it("fetches the detail when any one thing the list shows differs from what is stored", () => {
    const p = product("1", 5);
    const known = { contentHash: "h", listKey: listKey(p), lastBaseSeq: T0 };
    const swapped = [p.images[1]!, p.images[0]!, ...p.images.slice(2)];
    for (const changed of [{ title: `${p.title} ` }, { descriptionHtml: "x" }, { priceJpy: p.priceJpy + 1 }, { images: swapped }]) {
      expect(resolveListedItem({ ...p, ...changed }, known)).toEqual({ kind: "fetch_detail" });
    }
    // Text that moves from the title to the description is a change too.
    expect(listKey({ ...p, title: "ab", descriptionHtml: "c" })).not.toBe(listKey({ ...p, title: "a", descriptionHtml: "bc" }));
  });

  it("fetches the detail of a possibly cut-off entry in the product's daily verify slot", () => {
    const p = product("1", 5);
    const known = { contentHash: hashOf(p), listKey: listKey(p), lastBaseSeq: T0 };
    expect(resolveListedItem(p, known, true)).toEqual({ kind: "fetch_detail" });
    // Complete in the list: nothing to verify.
    const few = product("2", 3);
    expect(resolveListedItem(few, { contentHash: hashOf(few), listKey: listKey(few), lastBaseSeq: T0 }, true)).toEqual({ kind: "unchanged" });
  });

  it("fetches the detail for a new product, a newer `modified`, or different first images", () => {
    const p = product("1", 5);
    expect(resolveListedItem(p, undefined)).toEqual({ kind: "fetch_detail" });
    expect(resolveListedItem(p, { contentHash: "h", listKey: listKey(p), lastBaseSeq: new Date(T0.getTime() - 1) })).toEqual({ kind: "fetch_detail" });
    expect(resolveListedItem(p, { contentHash: "h", listKey: listKey({ ...p, images: ["other", ...p.images.slice(1)] }), lastBaseSeq: T0 })).toEqual({ kind: "fetch_detail" });
  });
});

describe("product-fetch cursor", () => {
  it("round-trips and rejects malformed values", () => {
    const c = { tenantId: "t-1", accountIndex: 1, offset: 300 };
    expect(parseProductFetchCursor(formatProductFetchCursor(c))).toEqual(c);
    expect(parseProductFetchCursor(undefined)).toBeUndefined();
    expect(parseProductFetchCursor("t-1|x|0")).toBeUndefined();
    expect(parseProductFetchCursor("|0|0")).toBeUndefined();
    expect(parseProductFetchCursor("t|0|-1")).toBeUndefined();
  });
});
