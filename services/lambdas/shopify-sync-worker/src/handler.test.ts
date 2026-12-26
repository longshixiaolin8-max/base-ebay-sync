import { beforeEach, describe, expect, it, vi } from "vitest";

const isChannelIsolatedMock = vi.fn().mockResolvedValue({ channel: "shopify", isolated: false, reasons: [], windowMinutes: 15 });

vi.mock("@ai-ec/db", async () => ({
  statusAfterFailedSend: () => "status-after-failed-send",
  productMaster: {},
  aiListingDraft: {},
  channelListings: { productId: "productId", channel: "channel" },
  inventoryMaster: {},
  // the real rule: a copy here kept passing after the rule changed
  calculateChannelAvailableQuantity: (await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db")).calculateChannelAvailableQuantity,
  isChannelIsolated: (...args: unknown[]) => isChannelIsolatedMock(...args),
}));

const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const fetchFxRateMock = vi.fn().mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
const listConnectedAccountIdsMock = vi.fn().mockResolvedValue(["my-store"]);
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const createShopifyAdapterMock = vi.fn();
const enqueueMock = vi.fn().mockResolvedValue(undefined);
const getQueueUrlsMock = vi.fn().mockReturnValue({ aiGenerate: "ai-generate-url" });
const claimJobsMock = vi.fn().mockResolvedValue([]);
const completeJobMock = vi.fn().mockResolvedValue(undefined);
const failJobMock = vi.fn().mockResolvedValue(undefined);
const getDbMock = vi.fn();
function fakeIdempotencyStore() {
  return { tryClaim: async () => null, complete: async () => undefined, fail: async () => undefined };
}
const getAppCredentialsMock = vi.fn().mockResolvedValue({ clientId: "cid", clientSecret: "secret" });
vi.mock("@ai-ec/lambda-shared", () => ({
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  fetchFxRate: (...args: unknown[]) => fetchFxRateMock(...args),
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  createShopifyAdapter: (...args: unknown[]) => createShopifyAdapterMock(...args),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: (...args: unknown[]) => getDbMock(...args),
  getIdempotencyStore: () => fakeIdempotencyStore(),
  enqueue: (...args: unknown[]) => enqueueMock(...args),
  getQueueUrls: (...args: unknown[]) => getQueueUrlsMock(...args),
  claimJobs: (...args: unknown[]) => claimJobsMock(...args),
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
}));

const { publish, update, handler } = await import("./handler.js");

const TENANT_ID = "tenant-a";

/** A drizzle-style query chain that resolves to `result` no matter which methods are chained. */
function chain(result: unknown) {
  const self: Record<string, unknown> = {
    from: () => self,
    where: () => self,
    orderBy: () => self,
    limit: () => self,
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  return self;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double, deliberately untyped like the Database it stands in for
function createFakeDb(selectResults: unknown[]): any {
  let i = 0;
  const setMock = vi.fn(() => ({ where: async () => undefined }));
  return {
    select: () => chain(selectResults[i++]),
    update: vi.fn(() => ({ set: setMock })),
    setMock,
  };
}

const product = {
  id: "p1",
  sku: "base-1",
  sourceChannel: "base",
  priceJpy: 10000,
  contentHash: "hash-1",
  images: ["https://img.example/1.jpg"],
  shippingCostUsdCents: null,
  targetMarginBasisPoints: null,
};
const draft = {
  titleEn: "Item",
  descriptionHtmlEn: "<p>d</p>",
  suggestedPriceUsd: 5000, // $50.00
  categoryCandidates: [{ ebayCategoryId: "1", label: "Cat" }],
  itemSpecifics: {},
  condition: "USED_GOOD",
  sourceContentHash: "hash-1",
};

describe("publish", () => {
  beforeEach(() => {
    recordAuditLogMock.mockClear();
    isChannelIsolatedMock.mockClear().mockResolvedValue({ channel: "shopify", isolated: false, reasons: [], windowMinutes: 15 });
  });

  it("creates a Shopify listing from the same AI draft eBay uses, applying the safety-stock buffer against the available quantity", async () => {
    const createListingMock = vi.fn().mockResolvedValue({ externalId: "my-store::111" });
    const adapter = { createListing: createListingMock } as never;
    const inventory = { quantity: 10, safetyStockBuffer: 2, version: 1 };

    const db = createFakeDb([[product], [draft], [inventory]]);
    await publish(db, TENANT_ID, adapter, "token-1", "p1");

    expect(createListingMock).toHaveBeenCalledWith(
      "token-1",
      expect.objectContaining({
        productId: "p1",
        sku: "base-1",
        titleEn: "Item",
        descriptionHtmlEn: "<p>d</p>",
        priceUsd: 50,
        quantity: 8, // 10 - safetyStockBuffer(2), since shopify !== sourceChannel("base")
        images: ["https://img.example/1.jpg"],
      }),
    );
    expect(db.setMock).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "my-store::111", status: "published", lastSyncedPriceJpy: 10000 }),
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "shopify_listing_published", entityId: "p1" }),
    );
  });

  it("refuses to publish a stale draft (sourceContentHash no longer matches the product's current contentHash) and enqueues regeneration instead", async () => {
    enqueueMock.mockClear();
    const createListingMock = vi.fn();
    const adapter = { createListing: createListingMock } as never;
    const staleDraft = { ...draft, sourceContentHash: "hash-OLD" };
    const db = createFakeDb([[product], [staleDraft]]);

    await expect(publish(db, TENANT_ID, adapter, "token-1", "p1")).rejects.toThrow(/no longer matches/);

    expect(createListingMock).not.toHaveBeenCalled();
    expect(enqueueMock).toHaveBeenCalledWith(
      "ai-generate-url",
      { type: "ai_generate", tenantId: TENANT_ID, productId: "p1" },
      `${TENANT_ID}:ai-generate:p1:hash-1`,
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "ai_draft_stale_regeneration_triggered", entityId: "p1" }),
    );
  });

  it("refuses to publish and never calls the adapter when Shopify is currently isolated", async () => {
    isChannelIsolatedMock.mockResolvedValueOnce({ channel: "shopify", isolated: true, reasons: ["too many failures"], windowMinutes: 15 });
    const createListingMock = vi.fn();
    const adapter = { createListing: createListingMock } as never;
    const db = createFakeDb([[product], [draft], [{ quantity: 10, safetyStockBuffer: 0 }]]);

    await expect(publish(db, TENANT_ID, adapter, "token-1", "p1")).rejects.toThrow(/isolated/);
    expect(createListingMock).not.toHaveBeenCalled();
  });

  it("falls back to the dynamic FX-based price when the draft has no suggestedPriceUsd", async () => {
    const createListingMock = vi.fn().mockResolvedValue({ externalId: "my-store::111" });
    const adapter = { createListing: createListingMock } as never;
    const draftNoPrice = { ...draft, suggestedPriceUsd: null };
    const db = createFakeDb([[product], [draftNoPrice], [{ quantity: 10, safetyStockBuffer: 0 }]]);

    await publish(db, TENANT_ID, adapter, "token-1", "p1");

    expect(fetchFxRateMock).toHaveBeenCalled();
    expect(createListingMock).toHaveBeenCalledWith("token-1", expect.objectContaining({ priceUsd: expect.any(Number) }));
  });
});

describe("update", () => {
  beforeEach(() => {
    recordAuditLogMock.mockClear();
    isChannelIsolatedMock.mockClear().mockResolvedValue({ channel: "shopify", isolated: false, reasons: [], windowMinutes: 15 });
  });

  it("sends only title/description/price to updateListing -- never quantity, which goes through its own separate setInventory call instead", async () => {
    const updateListingMock = vi.fn().mockResolvedValue(undefined);
    const setInventoryMock = vi.fn().mockResolvedValue(undefined);
    const adapter = { updateListing: updateListingMock, setInventory: setInventoryMock } as never;
    const inventory = { quantity: 10, safetyStockBuffer: 2, version: 1 };
    const db = createFakeDb([[product], [draft], [inventory]]);

    await update(db, TENANT_ID, adapter, "token-1", "p1", "my-store::111");

    expect(updateListingMock).toHaveBeenCalledWith("token-1", "my-store::111", {
      titleEn: "Item",
      descriptionHtmlEn: "<p>d</p>",
      priceUsd: 50,
    });
    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "published", lastSyncedPriceJpy: 10000 }));
    expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "shopify_listing_updated" }));
  });

  it("re-syncs the current available quantity via setInventory on every update -- found missing by Codex review: a BASE stock-only change routed here by product-fetch used to never actually reach Shopify's inventory", async () => {
    const updateListingMock = vi.fn().mockResolvedValue(undefined);
    const setInventoryMock = vi.fn().mockResolvedValue(undefined);
    const adapter = { updateListing: updateListingMock, setInventory: setInventoryMock } as never;
    const inventory = { quantity: 10, safetyStockBuffer: 2, version: 1 };
    const db = createFakeDb([[product], [draft], [inventory]]);

    await update(db, TENANT_ID, adapter, "token-1", "p1", "my-store::111");

    // shopify !== product.sourceChannel ("base"), so the safety-stock buffer applies: 10 - 2.
    expect(setInventoryMock).toHaveBeenCalledWith("token-1", "my-store::111", 8);
  });

  it("refuses to update when Shopify is currently isolated", async () => {
    isChannelIsolatedMock.mockResolvedValueOnce({ channel: "shopify", isolated: true, reasons: ["too many failures"], windowMinutes: 15 });
    const updateListingMock = vi.fn();
    const adapter = { updateListing: updateListingMock } as never;
    const db = createFakeDb([[product], [draft]]);

    await expect(update(db, TENANT_ID, adapter, "token-1", "p1", "my-store::111")).rejects.toThrow(/isolated/);
    expect(updateListingMock).not.toHaveBeenCalled();
  });
});

function job(type: "shopify_publish" | "shopify_update", productId: string, id = "job-1") {
  return { id, type, payload: { type, tenantId: TENANT_ID, productId }, attempts: 0, maxAttempts: 5 };
}

describe("handler", () => {
  beforeEach(() => {
    claimJobsMock.mockReset().mockResolvedValue([]);
    completeJobMock.mockClear();
    failJobMock.mockClear();
    recordSyncErrorMock.mockClear();
    recordAuditLogMock.mockClear();
    listConnectedAccountIdsMock.mockClear().mockResolvedValue(["my-store"]);
    getValidAccessTokenMock.mockClear().mockResolvedValue("token");
    createShopifyAdapterMock.mockReset();
    isChannelIsolatedMock.mockClear().mockResolvedValue({ channel: "shopify", isolated: false, reasons: [], windowMinutes: 15 });
  });

  it("does nothing, and doesn't need Shopify's app credentials, when there are no jobs", async () => {
    getAppCredentialsMock.mockClear().mockRejectedValueOnce(new Error("Missing SHOPIFY_APP_CREDENTIALS"));
    await expect(handler()).resolves.toEqual({ processed: 0, failed: 0 });
    expect(getAppCredentialsMock).not.toHaveBeenCalled();
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "secret" });
  });

  it("completes a shopify_publish job that succeeds", async () => {
    const createListingMock = vi.fn().mockResolvedValue({ externalId: "my-store::999" });
    createShopifyAdapterMock.mockReturnValue({ createListing: createListingMock });
    const listing = { externalId: null };
    const inventory = { quantity: 10, safetyStockBuffer: 2, version: 1 };
    const db = createFakeDb([[product], [listing], [product], [draft], [inventory]]);
    getDbMock.mockReturnValue(db);
    claimJobsMock.mockResolvedValue([job("shopify_publish", "p1")]);

    const result = await handler();

    expect(createListingMock).toHaveBeenCalled();
    expect(completeJobMock).toHaveBeenCalledWith(db, "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 1, failed: 0 });
  });

  it("fails (retryable) a job when no Shopify account is connected, without ever calling the adapter", async () => {
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    const db = createFakeDb([]);
    getDbMock.mockReturnValue(db);
    claimJobsMock.mockResolvedValue([job("shopify_publish", "p1")]);

    const result = await handler();

    expect(createShopifyAdapterMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ errorCode: "shopify_publish_failed", tenantId: TENANT_ID }),
    );
    expect(failJobMock).toHaveBeenCalledWith(db, "job-1", expect.stringContaining("No Shopify account connected"));
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 1 });
  });

  it("completes a shopify_update job that succeeds, re-syncing inventory via setInventory", async () => {
    const updateListingMock = vi.fn().mockResolvedValue(undefined);
    const setInventoryMock = vi.fn().mockResolvedValue(undefined);
    createShopifyAdapterMock.mockReturnValue({ updateListing: updateListingMock, setInventory: setInventoryMock });
    const listing = { externalId: "my-store::111" };
    const inventory = { quantity: 10, safetyStockBuffer: 2, version: 1 };
    const db = createFakeDb([[product], [listing], [inventory], [product], [draft], [inventory]]);
    getDbMock.mockReturnValue(db);
    claimJobsMock.mockResolvedValue([job("shopify_update", "p1")]);

    const result = await handler();

    expect(updateListingMock).toHaveBeenCalledWith("token", "my-store::111", {
      titleEn: "Item",
      descriptionHtmlEn: "<p>d</p>",
      priceUsd: 50,
    });
    expect(setInventoryMock).toHaveBeenCalledWith("token", "my-store::111", 8);
    expect(completeJobMock).toHaveBeenCalledWith(db, "job-1");
    expect(result).toEqual({ processed: 1, failed: 0 });
  });
});
